import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import fs from 'node:fs/promises';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  computeSafeStoragePath,
  extractFileNameFromResponse,
  isPrivateOrReservedIp,
  resolveAndValidateHost,
  sanitizeImportedFileName,
  validateMimeAndExtensionForImport,
  validateRemoteUrlSyntax,
} from '../src/lib/remoteImportSecurity.ts';
import { RemoteImportWorker, type RemoteImportJobRow } from '../src/lib/remoteImportWorker.ts';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const FOLDER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FOLDER_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FOLDER_TRASHED = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PUBLIC_IP = '93.184.216.34';
const SUPABASE_TEST_ORIGIN = 'https://kadam-test.supabase.co';

type DbTableRow = Record<string, unknown>;

interface MockSupabaseState {
  profiles: DbTableRow[];
  folders: DbTableRow[];
  files: DbTableRow[];
  remote_import_jobs: RemoteImportJobRow[];
  removedStoragePaths: string[];
  failNextFileInsert: boolean;
}

function createMockSupabase(initial?: Partial<MockSupabaseState>) {
  const state: MockSupabaseState = {
    profiles: [
      { id: USER_A, storage_limit_bytes: 100 * 1024 * 1024 },
      { id: USER_B, storage_limit_bytes: 100 * 1024 * 1024 },
    ],
    folders: [
      { id: FOLDER_A, user_id: USER_A, deleted_at: null },
      { id: FOLDER_B, user_id: USER_B, deleted_at: null },
      { id: FOLDER_TRASHED, user_id: USER_A, deleted_at: new Date().toISOString() },
    ],
    files: [],
    remote_import_jobs: [],
    removedStoragePaths: [],
    failNextFileInsert: false,
    ...initial,
  };

  const makeQuery = (table: keyof MockSupabaseState & string) => {
    const getRows = () => state[table] as DbTableRow[];
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: DbTableRow | null = null;
    const filters: Array<(row: DbTableRow) => boolean> = [];
    let orderBy: { col: string; asc: boolean } | null = null;
    let limitCount: number | null = null;
    let rangeSlice: [number, number] | null = null;

    const applyFilters = (rows: DbTableRow[]) => {
      let out = rows.filter((r) => filters.every((fn) => fn(r)));
      if (orderBy) {
        const { col, asc } = orderBy;
        out = [...out].sort((a, b) => {
          const av = String(a[col] ?? '');
          const bv = String(b[col] ?? '');
          return asc ? av.localeCompare(bv) : bv.localeCompare(av);
        });
      }
      if (rangeSlice) {
        out = out.slice(rangeSlice[0], rangeSlice[1] + 1);
      } else if (limitCount !== null) {
        out = out.slice(0, limitCount);
      }
      return out;
    };

    const execute = async (mode: 'many' | 'single' | 'maybeSingle') => {
      const rows = getRows();
      if (op === 'insert' && payload) {
        if (table === 'files' && state.failNextFileInsert) {
          state.failNextFileInsert = false;
          return { data: null, error: { message: 'Simulated DB insert failure' } };
        }
        if (table === 'remote_import_jobs') {
          const activeSet = new Set(['waiting', 'connecting', 'downloading', 'uploading', 'paused']);
          const dup = state.remote_import_jobs.find(
            (j) =>
              j.user_id === payload?.user_id &&
              j.source_url_hash === payload?.source_url_hash &&
              (j.folder_id ?? null) === (payload?.folder_id ?? null) &&
              activeSet.has(j.status)
          );
          if (dup) {
            return { data: null, error: { code: '23505', message: 'duplicate key value' } };
          }
        }
        const now = new Date().toISOString();
        const newRow: DbTableRow = {
          id: crypto.randomUUID(),
          downloaded_bytes: 0,
          uploaded_bytes: 0,
          transferred_bytes: 0,
          progress_pct: 0,
          speed_bytes_per_sec: 0,
          eta_seconds: null,
          supports_range: false,
          storage_path: null,
          file_id: null,
          etag: null,
          last_modified: null,
          error_message: null,
          retry_count: 0,
          created_at: now,
          updated_at: now,
          completed_at: null,
          ...payload,
        };
        rows.push(newRow);
        const clone = { ...newRow };
        return { data: mode === 'many' ? [clone] : clone, error: null };
      }

      if (op === 'update' && payload) {
        const matched = applyFilters(rows);
        for (const row of matched) {
          Object.assign(row, payload);
        }
        const clones = matched.map((r) => ({ ...r }));
        if (mode === 'single') {
          return clones[0]
            ? { data: clones[0], error: null }
            : { data: null, error: { message: 'No row found' } };
        }
        if (mode === 'maybeSingle') {
          return { data: clones[0] ?? null, error: null };
        }
        return { data: clones, error: null };
      }

      const matched = applyFilters(rows).map((r) => ({ ...r }));
      if (mode === 'single') {
        return matched[0]
          ? { data: matched[0], error: null }
          : { data: null, error: { message: 'No row found' } };
      }
      if (mode === 'maybeSingle') {
        return { data: matched[0] ?? null, error: null };
      }
      return { data: matched, error: null };
    };

    const builder = {
      select: () => builder,
      insert: (row: DbTableRow) => {
        op = 'insert';
        payload = row;
        return builder;
      },
      update: (row: DbTableRow) => {
        op = 'update';
        payload = row;
        return builder;
      },
      delete: () => {
        op = 'delete';
        return builder;
      },
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      is: (col: string, val: unknown) => {
        filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      in: (col: string, vals: unknown[]) => {
        const set = new Set(vals);
        filters.push((r) => set.has(r[col]));
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderBy = { col, asc: opts?.ascending !== false };
        return builder;
      },
      limit: (n: number) => {
        limitCount = n;
        return builder;
      },
      range: (from: number, to: number) => {
        rangeSlice = [from, to];
        return builder;
      },
      single: () => execute('single'),
      maybeSingle: () => execute('maybeSingle'),
      then: (
        onFulfilled?: (val: { data: unknown; error: unknown }) => unknown,
        onRejected?: (err: unknown) => unknown
      ) => execute('many').then(onFulfilled, onRejected),
    };
    return builder;
  };

  const client = {
    from: (table: string) => makeQuery(table as keyof MockSupabaseState & string),
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          state.removedStoragePaths.push(...paths);
          return { data: paths, error: null };
        },
      }),
    },
  } as unknown as SupabaseClient;

  return { client, state };
}

type MockHandler = (
  url: string,
  method: string,
  headers: Record<string, string>,
  resStream: PassThrough
) => { statusCode: number; headers?: Record<string, string | undefined>; body?: Buffer; delayChunks?: { chunks: Buffer[]; intervalMs: number } };

async function withMockNetwork(
  handler: MockHandler,
  fn: (stats: { requests: Array<{ url: string; method: string; headers: Record<string, string> }>; tusUploads: Map<string, Buffer> }) => Promise<void>
) {
  const originalHttpsRequest = https.request;
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const tusUploads = new Map<string, Buffer>();
  const tusSessionTargets = new Map<string, string>();

  https.request = ((options: unknown, callback?: (res: PassThrough & { statusCode: number; headers: Record<string, string> }) => void) => {
    const opts = options as {
      protocol?: string;
      hostname?: string;
      port?: number | string;
      path?: string;
      method?: string;
      headers?: Record<string, string>;
    };
    const reqUrl = `${opts.protocol || 'https:'}//${opts.hostname || ''}${opts.path || '/'}`;
    const method = (opts.method || 'GET').toUpperCase();
    const hdrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.headers || {})) {
      hdrs[k.toLowerCase()] = String(v);
    }
    requests.push({ url: reqUrl, method, headers: hdrs });

    const req = new EventEmitter() as EventEmitter & {
      end: () => void;
      destroy: (err?: Error) => void;
      setTimeout: (ms: number, cb?: () => void) => unknown;
    };
    let destroyed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const resStream = Object.assign(new PassThrough(), {
      statusCode: 200,
      headers: {} as Record<string, string>,
    });

    req.setTimeout = () => req;
    req.destroy = (err?: Error) => {
      destroyed = true;
      if (timer) clearTimeout(timer);
      resStream.destroy();
      if (err) {
        queueMicrotask(() => req.emit('error', err));
      }
      queueMicrotask(() => req.emit('close'));
    };

    req.end = () => {
      queueMicrotask(() => {
        if (destroyed) return;
        const reply = handler(reqUrl, method, hdrs, resStream);
        resStream.statusCode = reply.statusCode;
        const normalizedHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(reply.headers || {})) {
          if (v !== undefined) normalizedHeaders[k.toLowerCase()] = v;
        }
        resStream.headers = normalizedHeaders;
        callback?.(resStream);

        if (method === 'HEAD') {
          resStream.end();
          req.emit('close');
          return;
        }

        if (reply.delayChunks) {
          let i = 0;
          const pushNext = () => {
            if (destroyed) return;
            if (i >= reply.delayChunks!.chunks.length) {
              resStream.end();
              req.emit('close');
              return;
            }
            resStream.write(reply.delayChunks!.chunks[i]);
            i += 1;
            timer = setTimeout(pushNext, reply.delayChunks!.intervalMs);
          };
          pushNext();
        } else {
          if (reply.body && reply.body.length > 0) {
            resStream.write(reply.body);
          }
          resStream.end();
          req.emit('close');
        }
      });
    };

    return req;
  }) as typeof https.request;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    if (urlStr === `${SUPABASE_TEST_ORIGIN}/storage/v1/upload/resumable` && method === 'POST') {
      const headers = new Headers(init?.headers);
      const meta = headers.get('upload-metadata') || '';
      const objMatch = /objectName\s+([A-Za-z0-9+/=]+)/.exec(meta);
      const objPath = objMatch ? Buffer.from(objMatch[1], 'base64').toString('utf8') : `obj-${Date.now()}`;
      const uploadId = crypto.randomUUID();
      tusSessionTargets.set(uploadId, objPath);
      tusUploads.set(objPath, Buffer.alloc(0));
      return new Response(null, {
        status: 201,
        headers: { Location: `${SUPABASE_TEST_ORIGIN}/storage/v1/upload/resumable/${uploadId}` },
      });
    }
    if (urlStr.startsWith(`${SUPABASE_TEST_ORIGIN}/storage/v1/upload/resumable/`) && method === 'PATCH') {
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const uploadId = urlStr.split('/').pop() || '';
      const objPath = tusSessionTargets.get(uploadId);
      if (!objPath) return new Response('Not found', { status: 404 });
      const bodyBytes = init?.body instanceof Uint8Array ? Buffer.from(init.body) : Buffer.alloc(0);
      const existing = tusUploads.get(objPath) || Buffer.alloc(0);
      const next = Buffer.concat([existing, bodyBytes]);
      tusUploads.set(objPath, next);
      return new Response(null, {
        status: 204,
        headers: { 'Upload-Offset': String(next.length) },
      });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    await fn({ requests, tusUploads });
  } finally {
    https.request = originalHttpsRequest;
    globalThis.fetch = originalFetch;
  }
}

async function waitForJobStatus(
  worker: RemoteImportWorker,
  userId: string,
  jobId: string,
  statuses: string[],
  timeoutMs = 5000
) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const res = await worker.getJob(userId, jobId);
    if (res.ok && statuses.includes(res.job.status)) {
      return res.job;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  const last = await worker.getJob(userId, jobId);
  throw new Error(
    `Timed out waiting for job ${jobId} to reach ${statuses.join('|')}, last status=${last.ok ? last.job.status : last.error}`
  );
}

test('RemoteImportWorker resolves only public video URLs exposed in HTML metadata and source tags', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kadam-ri-page-'));
  const { client } = createMockSupabase();
  const worker = new RemoteImportWorker({
    supabaseAdmin: client,
    supabaseUrl: SUPABASE_TEST_ORIGIN,
    serviceRoleKey: 'test-service-role',
    storageBucket: 'kadam-cloud-files',
    tempDir,
    hostLookupFn: async () => [{ address: PUBLIC_IP, family: 4 }],
  });
  try {
    await withMockNetwork((url, method) => {
      if (url.endsWith('/watch')) {
        return {
          statusCode: 200,
          headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': '180' },
          body: Buffer.from('<html><video><source src="/media/sample.mp4" type="video/mp4"></video><meta property="og:video" content="https://cdn.example.com/media/second.mp4"></html>'),
        };
      }
      if (url.endsWith('.mp4')) {
        return { statusCode: 200, headers: { 'content-type': 'video/mp4', 'content-length': '4096' } };
      }
      return { statusCode: 404, headers: {} };
    }, async ({ requests }) => {
      const result = await worker.resolvePublicVideoPage('https://site.example.com/watch');
      assert.equal(result.ok, true);
      if (result.ok) {
        assert.equal(result.data.length, 2);
        assert.ok(result.data.every((item) => item.mimeType === 'video/mp4'));
        assert.ok(result.data.some((item) => item.finalUrl === 'https://site.example.com/media/sample.mp4'));
        assert.ok(result.data.some((item) => item.finalUrl === 'https://cdn.example.com/media/second.mp4'));
      }
      assert.ok(requests.some((request) => request.url.endsWith('/watch') && request.method === 'GET'));
    });
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('validateRemoteUrlSyntax enforces HTTPS, blocks localhost/private/metadata/credentials/ports', () => {
  assert.equal(validateRemoteUrlSyntax('https://cdn.example.com/videos/demo.mp4').ok, true);

  const blocked = [
    '',
    'http://cdn.example.com/demo.mp4',
    'ftp://cdn.example.com/demo.mp4',
    'https://user:pass@cdn.example.com/demo.mp4',
    'https://cdn.example.com:8443/demo.mp4',
    'https://localhost/file.zip',
    'https://sub.localhost/file.zip',
    'https://printer.local/file.pdf',
    'https://service.internal/secret',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://127.0.0.1.nip.io/file.zip',
    'https://127.0.0.1/file.zip',
    'https://169.254.169.254/latest/meta-data/',
    'https://10.0.0.5/file.zip',
    'https://192.168.1.1/file.zip',
    'https://172.16.0.1/file.zip',
    'https://[::1]/file.zip',
    'https://[::ffff:127.0.0.1]/file.zip',
    'https://2130706433/file.zip',
    'https://0x7f000001/file.zip',
    `https://cdn.example.com/${'a'.repeat(2050)}.mp4`,
    'https://cdn.example.com/file.mp4\r\nX-Injected: 1',
  ];
  for (const url of blocked) {
    assert.equal(validateRemoteUrlSyntax(url).ok, false, `Expected URL to be blocked: ${url}`);
  }
});

test('isPrivateOrReservedIp blocks private IPv4/IPv6/mapped addresses and allows public IPs', () => {
  const blockedIps = [
    '0.0.0.0',
    '10.20.30.40',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'ff02::1',
    '2001:db8::1',
    '64:ff9b::127.0.0.1',
    '2002:7f00:0001::',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.2',
    '::127.0.0.1',
  ];
  for (const ip of blockedIps) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected IP to be blocked: ${ip}`);
  }

  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);
  assert.equal(isPrivateOrReservedIp('1.1.1.1'), false);
  assert.equal(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946'), false);
});

test('resolveAndValidateHost blocks DNS rebinding mixed records and pins public IP', async () => {
  const mixed = await resolveAndValidateHost('rebind.example.com', async () => [
    { address: '93.184.216.34', family: 4 },
    { address: '10.0.0.5', family: 4 },
  ]);
  assert.equal(mixed.ok, false);

  const valid = await resolveAndValidateHost('cdn.example.com', async () => [
    { address: '93.184.216.34', family: 4 },
  ]);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.pinned.address, '93.184.216.34');
    assert.equal(valid.pinned.family, 4);
  }

  const failing = await resolveAndValidateHost('missing.example.com', async () => {
    throw new Error('ENOTFOUND');
  });
  assert.equal(failing.ok, false);
});

test('filename sanitization, Content-Disposition parsing, and MIME/extension blocking work', () => {
  assert.equal(sanitizeImportedFileName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeImportedFileName('C:\\Windows\\System32\\report.pdf'), 'report.pdf');
  assert.equal(sanitizeImportedFileName('movie-file', 'video/mp4'), 'movie-file.mp4');

  const longName = sanitizeImportedFileName(`${'x'.repeat(240)}.zip`, 'application/zip');
  assert.ok(longName.length <= 180);
  assert.ok(longName.endsWith('.zip'));

  const rfc5987 = extractFileNameFromResponse(
    new URL('https://cdn.example.com/download?id=1'),
    "attachment; filename*=UTF-8''my%20video%20file.mp4",
    'video/mp4'
  );
  assert.equal(rfc5987, 'my video file.mp4');

  const quoted = extractFileNameFromResponse(
    new URL('https://cdn.example.com/download'),
    'attachment; filename="../safe-doc.pdf"',
    'application/pdf'
  );
  assert.equal(quoted, 'safe-doc.pdf');

  assert.equal(validateMimeAndExtensionForImport('text/html; charset=utf-8', 'index').ok, false);
  assert.equal(validateMimeAndExtensionForImport('application/xhtml+xml', 'page.xhtml').ok, false);
  assert.equal(validateMimeAndExtensionForImport('image/svg+xml', 'icon.svg').ok, false);
  assert.equal(validateMimeAndExtensionForImport('application/octet-stream', 'setup.exe').ok, false);
  assert.equal(validateMimeAndExtensionForImport('application/octet-stream', 'shell.sh').ok, false);
  assert.equal(validateMimeAndExtensionForImport('video/mp4', 'sample.mp4').ok, true);
  assert.equal(validateMimeAndExtensionForImport('application/pdf', 'report.pdf').ok, true);
  assert.equal(validateMimeAndExtensionForImport('application/zip', 'archive.zip').ok, true);

  const storagePath = computeSafeStoragePath(USER_A, 'job-123', '../../weird name?.mp4');
  assert.ok(storagePath.startsWith(`${USER_A}/imports/job-123-`));
  assert.ok(!storagePath.includes('..'));
});

test('RemoteImportWorker blocks SSRF redirects, HTML pages, and cross-user folder/job access', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kadam-ri-test-'));
  const { client } = createMockSupabase();

  const worker = new RemoteImportWorker({
    supabaseAdmin: client,
    supabaseUrl: SUPABASE_TEST_ORIGIN,
    serviceRoleKey: 'test-service-role',
    storageBucket: 'kadam-cloud-files',
    tempDir,
    hostLookupFn: async (host) => {
      if (host === 'rebind.example.com') return [{ address: '10.0.0.9', family: 4 }];
      return [{ address: PUBLIC_IP, family: 4 }];
    },
  });

  try {
    // Direct private/HTTP/DNS rebinding rejections
    assert.equal((await worker.inspectUrl('http://cdn.example.com/a.mp4')).ok, false);
    assert.equal((await worker.inspectUrl('https://127.0.0.1/a.mp4')).ok, false);
    assert.equal((await worker.inspectUrl('https://169.254.169.254/meta')).ok, false);
    assert.equal((await worker.inspectUrl('https://rebind.example.com/a.mp4')).ok, false);

    await withMockNetwork(
      (url) => {
        if (url.includes('/redirect-to-internal')) {
          return {
            statusCode: 302,
            headers: { location: 'https://169.254.169.254/latest/meta-data/' },
          };
        }
        if (url.includes('/web-page')) {
          return {
            statusCode: 200,
            headers: { 'content-type': 'text/html; charset=utf-8', 'content-length': '1200' },
          };
        }
        if (url.includes('/protected')) {
          return { statusCode: 403, headers: {} };
        }
        if (url.includes('/missing')) {
          return { statusCode: 404, headers: {} };
        }
        return { statusCode: 200, headers: { 'content-type': 'application/pdf', 'content-length': '2048' } };
      },
      async () => {
        const redir = await worker.inspectUrl('https://cdn.example.com/redirect-to-internal');
        assert.equal(redir.ok, false);

        const html = await worker.inspectUrl('https://cdn.example.com/web-page');
        assert.equal(html.ok, false);
        if (!html.ok) assert.match(html.error, /web page/i);

        const prot = await worker.inspectUrl('https://cdn.example.com/protected');
        assert.equal(prot.ok, false);

        const missing = await worker.inspectUrl('https://cdn.example.com/missing');
        assert.equal(missing.ok, false);

        // Ownership & trashed folder checks
        const otherFolder = await worker.createJob({
          userId: USER_A,
          sourceUrl: 'https://cdn.example.com/doc.pdf',
          folderId: FOLDER_B,
        });
        assert.equal(otherFolder.ok, false);
        if (!otherFolder.ok) assert.equal(otherFolder.status, 404);

        const trashedFolder = await worker.createJob({
          userId: USER_A,
          sourceUrl: 'https://cdn.example.com/doc.pdf',
          folderId: FOLDER_TRASHED,
        });
        assert.equal(trashedFolder.ok, false);
        if (!trashedFolder.ok) assert.equal(trashedFolder.status, 400);
      }
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('RemoteImportWorker handles full download, TUS upload, duplicate check, quota, cross-user isolation, and orphan cleanup', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kadam-ri-full-'));
  const { client, state } = createMockSupabase();
  const payloadBytes = crypto.randomBytes(700 * 1024); // > 2 chunks at 256 KB

  const worker = new RemoteImportWorker({
    supabaseAdmin: client,
    supabaseUrl: SUPABASE_TEST_ORIGIN,
    serviceRoleKey: 'test-service-role',
    storageBucket: 'kadam-cloud-files',
    tempDir,
    tusChunkBytes: 256 * 1024,
    hostLookupFn: async () => [{ address: PUBLIC_IP, family: 4 }],
  });

  try {
    await withMockNetwork(
      (url, method) => {
        if (url.includes('/huge.zip')) {
          return {
            statusCode: 200,
            headers: {
              'content-type': 'application/zip',
              'content-length': String(500 * 1024 * 1024),
            },
          };
        }
        return {
          statusCode: 200,
          headers: {
            'content-type': 'application/zip',
            'content-length': String(payloadBytes.length),
            'accept-ranges': 'bytes',
            etag: '"etag-v1"',
          },
          body: method === 'GET' ? payloadBytes : undefined,
        };
      },
      async ({ tusUploads }) => {
        // Quota rejection
        const overQuota = await worker.createJob({
          userId: USER_A,
          sourceUrl: 'https://cdn.example.com/huge.zip',
          folderId: FOLDER_A,
        });
        assert.equal(overQuota.ok, false);
        if (!overQuota.ok) assert.match(overQuota.error, /quota/i);

        // Valid remote import end-to-end
        const created = await worker.createJob({
          userId: USER_A,
          sourceUrl: 'https://cdn.example.com/archive.zip',
          folderId: FOLDER_A,
          fileName: 'My Archive.zip',
        });
        assert.equal(created.ok, true);
        if (!created.ok) return;

        // Cross-user access denied (returns 404)
        const crossGet = await worker.getJob(USER_B, created.job.id);
        assert.equal(crossGet.ok, false);
        if (!crossGet.ok) assert.equal(crossGet.status, 404);
        const crossPause = await worker.pauseJob(USER_B, created.job.id);
        assert.equal(crossPause.ok, false);
        if (!crossPause.ok) assert.equal(crossPause.status, 404);

        const doneJob = await waitForJobStatus(worker, USER_A, created.job.id, ['completed']);
        assert.equal(doneJob.progressPct, 100);
        assert.equal(doneJob.totalBytes, payloadBytes.length);
        assert.equal(doneJob.uploadedBytes, payloadBytes.length);
        assert.ok(doneJob.fileId);

        assert.equal(state.files.length, 1);
        const uploadedObj = tusUploads.get(String(state.files[0].storage_path));
        assert.ok(uploadedObj);
        assert.equal(Buffer.compare(uploadedObj, payloadBytes), 0);

        // Temp .part file must be deleted on completion
        const remainingTemp = await fs.readdir(tempDir);
        assert.equal(remainingTemp.length, 0);

        // DB insert failure triggers orphaned storage object removal
        state.failNextFileInsert = true;
        const failJobRes = await worker.createJob({
          userId: USER_A,
          sourceUrl: 'https://cdn.example.com/archive-2.zip',
          folderId: FOLDER_A,
        });
        assert.equal(failJobRes.ok, true);
        if (!failJobRes.ok) return;
        const failedJob = await waitForJobStatus(worker, USER_A, failJobRes.job.id, ['failed']);
        assert.match(failedJob.errorMessage || '', /simulated db insert failure/i);
        assert.equal(state.removedStoragePaths.length, 1);
        assert.ok(state.removedStoragePaths[0].startsWith(`${USER_A}/imports/${failJobRes.job.id}-`));
      }
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('RemoteImportWorker supports Pause/Resume with Range, Cancel cleanup, Retry, Duplicate check, and Restart Recovery', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'kadam-ri-ctrl-'));
  const { client, state } = createMockSupabase();
  const fullData = Buffer.concat([
    Buffer.alloc(128 * 1024, 0x41),
    Buffer.alloc(128 * 1024, 0x42),
    Buffer.alloc(128 * 1024, 0x43),
  ]);

  const worker = new RemoteImportWorker({
    supabaseAdmin: client,
    supabaseUrl: SUPABASE_TEST_ORIGIN,
    serviceRoleKey: 'test-service-role',
    storageBucket: 'kadam-cloud-files',
    tempDir,
    hostLookupFn: async () => [{ address: PUBLIC_IP, family: 4 }],
  });

  try {
    let seenRangeHeader: string | undefined;
    let seenIfRangeHeader: string | undefined;

    await withMockNetwork(
      (url, method, headers) => {
        if (method === 'HEAD') {
          return {
            statusCode: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'content-length': String(fullData.length),
              'accept-ranges': 'bytes',
              etag: '"resume-etag"',
            },
          };
        }
        if (headers.range) {
          seenRangeHeader = headers.range;
          seenIfRangeHeader = headers['if-range'];
          const m = /bytes=(\d+)-/.exec(headers.range);
          const start = m ? Number(m[1]) : 0;
          return {
            statusCode: 206,
            headers: {
              'content-type': 'application/octet-stream',
              'content-range': `bytes ${start}-${fullData.length - 1}/${fullData.length}`,
              'content-length': String(fullData.length - start),
              'accept-ranges': 'bytes',
              etag: '"resume-etag"',
            },
            body: fullData.subarray(start),
          };
        }
        return {
          statusCode: 200,
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(fullData.length),
            'accept-ranges': 'bytes',
            etag: '"resume-etag"',
          },
          delayChunks: {
            chunks: [
              fullData.subarray(0, 128 * 1024),
              fullData.subarray(128 * 1024, 256 * 1024),
              fullData.subarray(256 * 1024),
            ],
            intervalMs: 80,
          },
        };
      },
      async ({ tusUploads }) => {
        const created = await worker.createJob({
          userId: USER_A,
          sourceUrl: 'https://cdn.example.com/slow.bin',
          folderId: FOLDER_A,
        });
        assert.equal(created.ok, true);
        if (!created.ok) return;

        // Duplicate active job rejected with 409
        const dup = await worker.createJob({
          userId: USER_A,
          sourceUrl: 'https://cdn.example.com/slow.bin',
          folderId: FOLDER_A,
        });
        assert.equal(dup.ok, false);
        if (!dup.ok) assert.equal(dup.status, 409);

        await waitForJobStatus(worker, USER_A, created.job.id, ['downloading']);
        await new Promise((r) => setTimeout(r, 40));
        const paused = await worker.pauseJob(USER_A, created.job.id);
        assert.equal(paused.ok, true);
        if (paused.ok) assert.equal(paused.job.status, 'paused');

        // Resume should send Range + If-Range and finish with intact file bytes
        const resumed = await worker.resumeJob(USER_A, created.job.id);
        assert.equal(resumed.ok, true);
        const completed = await waitForJobStatus(worker, USER_A, created.job.id, ['completed']);
        assert.equal(completed.progressPct, 100);
        assert.ok(seenRangeHeader?.startsWith('bytes='), `Expected Range header, got ${seenRangeHeader}`);
        assert.equal(seenIfRangeHeader, '"resume-etag"');
        const stored = tusUploads.get(String(state.files[0].storage_path));
        assert.ok(stored);
        assert.equal(Buffer.compare(stored, fullData), 0);

        // Cancel & retry flow
        const cancelTarget = await worker.createJob({
          userId: USER_A,
          sourceUrl: 'https://cdn.example.com/cancel-me.bin',
          folderId: FOLDER_A,
        });
        assert.equal(cancelTarget.ok, true);
        if (!cancelTarget.ok) return;
        await waitForJobStatus(worker, USER_A, cancelTarget.job.id, ['downloading']);
        const cancelled = await worker.cancelJob(USER_A, cancelTarget.job.id);
        assert.equal(cancelled.ok, true);
        if (cancelled.ok) assert.equal(cancelled.job.status, 'cancelled');

        const retried = await worker.retryJob(USER_A, cancelTarget.job.id);
        assert.equal(retried.ok, true);
        if (retried.ok) assert.equal(retried.job.retryCount, 1);
        await waitForJobStatus(worker, USER_A, cancelTarget.job.id, ['completed']);
      }
    );

    // Restart recovery test
    const resumableId = crypto.randomUUID();
    const uploadingId = crypto.randomUUID();
    const orphanId = crypto.randomUUID();
    const now = new Date().toISOString();
    await fs.writeFile(path.join(tempDir, `${resumableId}.part`), Buffer.alloc(4096, 1));
    await fs.writeFile(path.join(tempDir, `${uploadingId}.part`), Buffer.alloc(4096, 2));
    await fs.writeFile(path.join(tempDir, `${orphanId}.part`), Buffer.alloc(1024, 3));

    state.remote_import_jobs.push(
      {
        id: resumableId,
        user_id: USER_A,
        source_url: 'https://cdn.example.com/r1.bin',
        source_url_hash: 'h1',
        folder_id: null,
        file_name: 'r1.bin',
        mime_type: 'application/octet-stream',
        storage_path: null,
        file_id: null,
        total_bytes: 8192,
        downloaded_bytes: 0,
        uploaded_bytes: 0,
        transferred_bytes: 0,
        progress_pct: 10,
        speed_bytes_per_sec: 1000,
        eta_seconds: 4,
        status: 'downloading',
        supports_range: true,
        etag: '"e1"',
        last_modified: null,
        error_message: null,
        retry_count: 0,
        created_at: now,
        updated_at: now,
        completed_at: null,
      },
      {
        id: uploadingId,
        user_id: USER_A,
        source_url: 'https://cdn.example.com/r2.bin',
        source_url_hash: 'h2',
        folder_id: null,
        file_name: 'r2.bin',
        mime_type: 'application/octet-stream',
        storage_path: `${USER_A}/imports/${uploadingId}-r2.bin`,
        file_id: null,
        total_bytes: 4096,
        downloaded_bytes: 4096,
        uploaded_bytes: 1024,
        transferred_bytes: 1024,
        progress_pct: 62,
        speed_bytes_per_sec: 500,
        eta_seconds: 6,
        status: 'uploading',
        supports_range: true,
        etag: '"e2"',
        last_modified: null,
        error_message: null,
        retry_count: 0,
        created_at: now,
        updated_at: now,
        completed_at: null,
      }
    );

    const recoveredCount = await worker.recoverInterruptedJobs();
    assert.equal(recoveredCount, 2);

    const r1 = await worker.getJob(USER_A, resumableId);
    assert.equal(r1.ok, true);
    if (r1.ok) {
      assert.equal(r1.job.status, 'paused');
      assert.equal(r1.job.downloadedBytes, 4096);
    }

    const r2 = await worker.getJob(USER_A, uploadingId);
    assert.equal(r2.ok, true);
    if (r2.ok) {
      assert.equal(r2.job.status, 'failed');
      assert.match(r2.job.errorMessage || '', /server restart/i);
    }

    // Orphan .part and interrupted uploading .part removed; resumable paused .part kept
    const leftover = await fs.readdir(tempDir);
    assert.deepEqual(leftover, [`${resumableId}.part`]);
    assert.ok(state.removedStoragePaths.includes(`${USER_A}/imports/${uploadingId}-r2.bin`));
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
