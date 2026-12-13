import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isOwnedStoragePath,
  resolveShareLinkFromClient,
  type ShareSupabaseLikeClient,
} from '../src/lib/shareResolution.ts';

import { hashShareToken } from '../src/lib/shareToken.ts';

const BUCKET = 'kadam-cloud-files';

type TableName = 'shared_links' | 'files' | 'folders';
type Row = Record<string, unknown>;

interface MockDbOptions {
  enforceFilters?: boolean;
  missingSharedLinkColumns?: string[];
}

function createMockSupabase(
  seed: Record<TableName, Row[]>,
  options: MockDbOptions = {}
) {
  const enforceFilters = options.enforceFilters ?? true;
  const signedUrlCalls: Array<{ path: string; expiresIn: number; options?: unknown }> = [];
  const updateCalls: Array<{ table: string; id: unknown; patch: Row }> = [];

  const db: Record<TableName, Row[]> = {
    shared_links: seed.shared_links.map((r) => ({ ...r })),
    files: seed.files.map((r) => ({ ...r })),
    folders: seed.folders.map((r) => ({ ...r })),
  };

  const client: ShareSupabaseLikeClient = {
    from(table: string) {
      const tableName = table as TableName;
      let mode: 'select' | 'update' = 'select';
      let updatePatch: Row = {};
      const filters: Array<{ col: string; val: unknown }> = [];

      const applyFilters = (rows: Row[]) =>
        rows.filter((row) =>
          filters.every((f) => {
            if (!enforceFilters && tableName !== 'shared_links' && f.col === 'user_id') {
              // Simulate a bypassed DB user_id filter to verify in-memory defense-in-depth
              return true;
            }
            return row[f.col] === f.val;
          })
        );

      const builder: any = {
        select() {
          mode = 'select';
          return builder;
        },
        update(patch: Row) {
          mode = 'update';
          updatePatch = patch;
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push({ col, val });
          if (mode === 'update') {
            const matched = applyFilters(db[tableName] || []);
            for (const row of matched) {
              Object.assign(row, updatePatch);
              updateCalls.push({ table: tableName, id: row.id, patch: { ...updatePatch } });
            }
            return Promise.resolve({ data: matched, error: null });
          }
          return builder;
        },
        maybeSingle() {
          if (tableName === 'shared_links' && options.missingSharedLinkColumns?.length) {
            const missingFilter = filters.find((f) =>
              options.missingSharedLinkColumns!.includes(f.col)
            );
            if (missingFilter) {
              return Promise.resolve({
                data: null,
                error: {
                  code: '42703',
                  message: `column shared_links.${missingFilter.col} does not exist`,
                },
              });
            }
          }
          const matched = applyFilters(db[tableName] || []);
          return Promise.resolve({
            data: matched[0] ? { ...matched[0] } : null,
            error: null,
          });
        },
        then(
          resolve: (val: { data: Row[] | null; error: null }) => void,
          reject?: (err: unknown) => void
        ) {
          try {
            const matched = applyFilters(db[tableName] || []).map((r) => ({ ...r }));
            resolve({ data: matched, error: null });
          } catch (err) {
            reject?.(err);
          }
        },
      };

      return builder;
    },
    storage: {
      from(bucket: string) {
        return {
          async createSignedUrl(path: string, expiresIn: number, opts?: { download?: string | boolean }) {
            signedUrlCalls.push({ path, expiresIn, options: opts });
            const suffix = opts?.download ? `&download=${encodeURIComponent(String(opts.download))}` : '';
            return {
              data: {
                signedUrl: `https://storage.example.test/${bucket}/${path}?signed=1${suffix}`,
              },
              error: null,
            };
          },
        };
      },
    },
  };

  return { client, signedUrlCalls, updateCalls, db };
}

const baseSeed = (): Record<TableName, Row[]> => ({
  folders: [
    {
      id: 'folder-alice-root',
      user_id: 'user-alice',
      parent_id: null,
      name: 'Alice Projects',
      created_at: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'folder-alice-sub',
      user_id: 'user-alice',
      parent_id: 'folder-alice-root',
      name: 'Specs',
      created_at: '2026-01-02T00:00:00.000Z',
    },
    {
      id: 'folder-bob-private',
      user_id: 'user-bob',
      parent_id: null,
      name: 'Bob Tax Returns',
      created_at: '2026-01-03T00:00:00.000Z',
    },
  ],
  files: [
    {
      id: 'file-alice-1',
      user_id: 'user-alice',
      folder_id: 'folder-alice-sub',
      name: 'design-spec.pdf',
      storage_path: 'user-alice/uuid-1-design-spec.pdf',
      mime_type: 'application/pdf',
      size_bytes: 2048,
      category: 'pdf',
      created_at: '2026-01-04T00:00:00.000Z',
    },
    {
      id: 'file-alice-2',
      user_id: 'user-alice',
      folder_id: 'folder-alice-sub',
      name: 'diagram.png',
      storage_path: 'user-alice/uuid-2-diagram.png',
      mime_type: 'image/png',
      size_bytes: 1024,
      category: 'image',
      created_at: '2026-01-05T00:00:00.000Z',
    },
    {
      id: 'file-alice-trashed',
      user_id: 'user-alice',
      folder_id: 'folder-alice-sub',
      name: '.trashed-1700000000-old.txt',
      storage_path: 'user-alice/uuid-3-old.txt',
      mime_type: 'text/plain',
      size_bytes: 128,
      category: 'document',
      deleted_at: '2026-01-06T00:00:00.000Z',
      created_at: '2026-01-05T00:00:00.000Z',
    },
    {
      id: 'file-bob-secret',
      user_id: 'user-bob',
      folder_id: 'folder-bob-private',
      name: 'bob-ssn.pdf',
      storage_path: 'user-bob/uuid-9-bob-ssn.pdf',
      mime_type: 'application/pdf',
      size_bytes: 4096,
      category: 'pdf',
      created_at: '2026-01-05T00:00:00.000Z',
    },
    {
      // Foreign child file injected into Alice's folder
      id: 'file-bob-injected-into-alice-folder',
      user_id: 'user-bob',
      folder_id: 'folder-alice-sub',
      name: 'bob-private-in-alice.txt',
      storage_path: 'user-bob/uuid-10-private.txt',
      mime_type: 'text/plain',
      size_bytes: 512,
      category: 'document',
      created_at: '2026-01-05T00:00:00.000Z',
    },
    {
      // Attacker row claiming Eve ownership but pointing storage_path at Bob's object
      id: 'file-eve-spoofed-path',
      user_id: 'user-eve',
      folder_id: null,
      name: 'stolen.pdf',
      storage_path: 'user-bob/uuid-9-bob-ssn.pdf',
      mime_type: 'application/pdf',
      size_bytes: 4096,
      category: 'pdf',
      created_at: '2026-01-05T00:00:00.000Z',
    },
    {
      // Alice row with legacy bucket-prefixed storage_path
      id: 'file-alice-legacy',
      user_id: 'user-alice',
      folder_id: null,
      name: 'legacy-photo.jpg',
      storage_path: `${BUCKET}/user-alice/uuid-11-legacy.jpg`,
      mime_type: 'image/jpeg',
      size_bytes: 999,
      category: 'image',
      created_at: '2025-12-01T00:00:00.000Z',
    },
    {
      // Alice file with spoofed storage_path pointing to Bob inside Alice's folder
      id: 'file-alice-spoofed-child-path',
      user_id: 'user-alice',
      folder_id: 'folder-alice-sub',
      name: 'bad-child-path.pdf',
      storage_path: 'user-bob/uuid-9-bob-ssn.pdf',
      mime_type: 'application/pdf',
      size_bytes: 4096,
      category: 'pdf',
      created_at: '2026-01-05T00:00:00.000Z',
    },
  ],
  shared_links: [
    {
      id: 'share-alice-file',
      user_id: 'user-alice',
      file_id: 'file-alice-1',
      folder_id: null,
      token: 'tok-alice-file',
      is_public: true,
      expires_at: null,
      view_count: 2,
    },
    {
      id: 'share-alice-folder',
      user_id: 'user-alice',
      file_id: null,
      folder_id: 'folder-alice-sub',
      token: 'tok-alice-folder',
      is_public: true,
      expires_at: null,
      view_count: 5,
    },
    {
      id: 'share-eve-foreign-file',
      user_id: 'user-eve',
      file_id: 'file-bob-secret',
      folder_id: null,
      token: 'tok-eve-foreign-file',
      is_public: true,
      expires_at: null,
      view_count: 0,
    },
    {
      id: 'share-eve-foreign-folder',
      user_id: 'user-eve',
      file_id: null,
      folder_id: 'folder-bob-private',
      token: 'tok-eve-foreign-folder',
      is_public: true,
      expires_at: null,
      view_count: 0,
    },
    {
      id: 'share-eve-spoofed-path',
      user_id: 'user-eve',
      file_id: 'file-eve-spoofed-path',
      folder_id: null,
      token: 'tok-eve-spoofed-path',
      is_public: true,
      expires_at: null,
      view_count: 0,
    },
    {
      id: 'share-alice-legacy',
      user_id: 'user-alice',
      file_id: 'file-alice-legacy',
      folder_id: null,
      token: 'tok-alice-legacy',
      public: true,
      expires_at: null,
      view_count: 10,
    },
    {
      id: 'share-alice-paused',
      user_id: 'user-alice',
      file_id: 'file-alice-1',
      folder_id: null,
      token: 'tok-alice-paused',
      is_public: false,
      expires_at: null,
      view_count: 1,
    },
    {
      id: 'share-alice-expired',
      user_id: 'user-alice',
      file_id: 'file-alice-1',
      folder_id: null,
      token: 'tok-alice-expired',
      is_public: true,
      expires_at: '2020-01-01T00:00:00.000Z',
      view_count: 1,
    },
    {
      id: 'share-invalid-both',
      user_id: 'user-alice',
      file_id: 'file-alice-1',
      folder_id: 'folder-alice-sub',
      token: 'tok-invalid-both',
      is_public: true,
      expires_at: null,
      view_count: 0,
    },
    {
      id: 'share-missing-owner',
      user_id: null,
      file_id: 'file-bob-secret',
      folder_id: null,
      token: 'tok-missing-owner',
      is_public: true,
      expires_at: null,
      view_count: 0,
    },
  ],
});

test('isOwnedStoragePath enforces strict owner prefix and blocks traversal while allowing legitimate dots in filenames', () => {
  assert.equal(isOwnedStoragePath('user-alice/file.pdf', 'user-alice', BUCKET), true);
  assert.equal(isOwnedStoragePath('user-alice/report..final.pdf', 'user-alice', BUCKET), true);
  assert.equal(isOwnedStoragePath(`${BUCKET}/user-alice/nested/file.pdf`, 'user-alice', BUCKET), true);
  assert.equal(isOwnedStoragePath('user-bob/file.pdf', 'user-alice', BUCKET), false);
  assert.equal(isOwnedStoragePath('user-alice/../user-bob/file.pdf', 'user-alice', BUCKET), false);
  assert.equal(isOwnedStoragePath('user-alice/%2e%2e/user-bob/file.pdf', 'user-alice', BUCKET), false);
  assert.equal(isOwnedStoragePath('user-alice/.%2e/file.pdf', 'user-alice', BUCKET), false);
  assert.equal(isOwnedStoragePath('user-alice/..%2ffile.pdf', 'user-alice', BUCKET), false);
  assert.equal(isOwnedStoragePath('user-alice\\file.pdf', 'user-alice', BUCKET), false);
  assert.equal(isOwnedStoragePath('user-alice', 'user-alice', BUCKET), false);
  assert.equal(isOwnedStoragePath('', 'user-alice', BUCKET), false);
});

test('Authorized file sharing succeeds and signs only owner file', async () => {
  const { client, signedUrlCalls, updateCalls } = createMockSupabase(baseSeed());
  const res = await resolveShareLinkFromClient({
    client,
    token: 'tok-alice-file',
    storageBucket: BUCKET,
  });

  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.status, 200);
  assert.equal(res.payload.kind, 'file');
  assert.equal(res.payload.name, 'design-spec.pdf');
  assert.ok(res.payload.viewUrl?.includes('user-alice/uuid-1-design-spec.pdf'));
  assert.ok(res.payload.downloadUrl?.includes('user-alice/uuid-1-design-spec.pdf'));
  assert.equal(signedUrlCalls.length, 2);
  assert.ok(signedUrlCalls.every((c) => c.path.startsWith('user-alice/')));
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].patch.view_count, 3);
});

test('Authorized folder sharing returns only active owner child files and excludes foreign or trashed files', async () => {
  for (const enforceFilters of [true, false]) {
    const { client, signedUrlCalls } = createMockSupabase(baseSeed(), { enforceFilters });
    const res = await resolveShareLinkFromClient({
      client,
      token: 'tok-alice-folder',
      storageBucket: BUCKET,
    });

    assert.equal(res.ok, true);
    if (!res.ok) return;
    assert.equal(res.status, 200);
    assert.equal(res.payload.kind, 'folder');
    assert.equal(res.payload.name, 'Specs');
    const returnedIds = (res.payload.files || []).map((f) => f.id).sort();
    assert.deepEqual(returnedIds, ['file-alice-1', 'file-alice-2']);
    assert.equal(signedUrlCalls.length, 4);
    assert.ok(signedUrlCalls.every((c) => c.path.startsWith('user-alice/')));
    assert.ok(!signedUrlCalls.some((c) => c.path.includes('user-bob')));
  }
});

test('Unauthorized cross-user file sharing is rejected with zero signed URLs generated', async () => {
  for (const enforceFilters of [true, false]) {
    const { client, signedUrlCalls, updateCalls } = createMockSupabase(baseSeed(), {
      enforceFilters,
    });
    const res = await resolveShareLinkFromClient({
      client,
      token: 'tok-eve-foreign-file',
      storageBucket: BUCKET,
    });

    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.status, 404);
    assert.equal(res.error, 'Shared file no longer exists');
    assert.equal(signedUrlCalls.length, 0);
    assert.equal(updateCalls.length, 0);
  }
});

test('Unauthorized cross-user folder sharing is rejected with zero signed URLs generated', async () => {
  for (const enforceFilters of [true, false]) {
    const { client, signedUrlCalls, updateCalls } = createMockSupabase(baseSeed(), {
      enforceFilters,
    });
    const res = await resolveShareLinkFromClient({
      client,
      token: 'tok-eve-foreign-folder',
      storageBucket: BUCKET,
    });

    assert.equal(res.ok, false);
    if (res.ok) return;
    assert.equal(res.status, 404);
    assert.equal(res.error, 'Shared folder no longer exists');
    assert.equal(signedUrlCalls.length, 0);
    assert.equal(updateCalls.length, 0);
  }
});

test('Spoofed cross-user storage_path on own file record never generates signed URL', async () => {
  const { client, signedUrlCalls, updateCalls } = createMockSupabase(baseSeed());
  const res = await resolveShareLinkFromClient({
    client,
    token: 'tok-eve-spoofed-path',
    storageBucket: BUCKET,
  });

  assert.equal(res.ok, false);
  if (res.ok) return;
  assert.equal(res.status, 404);
  assert.equal(res.error, 'Shared file no longer exists');
  assert.equal(signedUrlCalls.length, 0);
  assert.equal(updateCalls.length, 0);
});

test('Existing legitimate legacy share links continue working and invalid/expired/paused links fail securely', async () => {
  const { client: c1, signedUrlCalls: s1 } = createMockSupabase(baseSeed());
  const legacyRes = await resolveShareLinkFromClient({
    client: c1,
    token: 'tok-alice-legacy',
    storageBucket: BUCKET,
  });
  assert.equal(legacyRes.ok, true);
  if (legacyRes.ok) {
    assert.equal(legacyRes.payload.name, 'legacy-photo.jpg');
    assert.ok(legacyRes.payload.viewUrl?.includes('user-alice/uuid-11-legacy.jpg'));
  }
  assert.equal(s1.length, 2);

  for (const [token, expectedStatus] of [
    ['tok-alice-paused', 404],
    ['tok-alice-expired', 410],
    ['tok-invalid-both', 404],
    ['tok-missing-owner', 404],
    ['', 400],
  ] as const) {
    const { client, signedUrlCalls } = createMockSupabase(baseSeed());
    const res = await resolveShareLinkFromClient({
      client,
      token,
      storageBucket: BUCKET,
    });
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, expectedStatus);
    }
    assert.equal(signedUrlCalls.length, 0);
  }
});

test('Legacy shared_links.share_token resolves safely even when token column is absent, and stale share_token fails after token_hash rotation', async () => {
  const rotatedNewToken = 'tok-alice-fresh-after-rotation';
  const rotatedNewHash = await hashShareToken(rotatedNewToken);
  const matchingHash = await hashShareToken('tok-alice-share-token-hashed');

  const seed = baseSeed();
  seed.shared_links.push(
    {
      id: 'share-alice-share-token-only',
      user_id: 'user-alice',
      file_id: 'file-alice-legacy',
      folder_id: null,
      share_token: 'tok-alice-share-token-only',
      is_public: true,
      expires_at: null,
      view_count: 3,
    },
    {
      id: 'share-alice-share-token-hashed',
      user_id: 'user-alice',
      file_id: 'file-alice-1',
      folder_id: null,
      share_token: 'tok-alice-share-token-hashed',
      token_hash: matchingHash,
      is_public: true,
      expires_at: null,
      view_count: 0,
    },
    {
      id: 'share-alice-share-token-rotated',
      user_id: 'user-alice',
      file_id: 'file-alice-1',
      folder_id: null,
      share_token: 'tok-alice-stale-share-token',
      token_hash: rotatedNewHash,
      is_public: true,
      expires_at: null,
      view_count: 1,
    }
  );

  // Simulate DB lacking the "token" column (only "share_token" + "token_hash" exist)
  const { client: cMissingTokenCol, signedUrlCalls: sMissing } = createMockSupabase(seed, {
    missingSharedLinkColumns: ['token'],
  });
  const resShareTokenOnly = await resolveShareLinkFromClient({
    client: cMissingTokenCol,
    token: 'tok-alice-share-token-only',
    storageBucket: BUCKET,
  });
  assert.equal(resShareTokenOnly.ok, true);
  if (resShareTokenOnly.ok) {
    assert.equal(resShareTokenOnly.payload.name, 'legacy-photo.jpg');
  }
  assert.equal(sMissing.length, 2);

  // Matching share_token + token_hash resolves cleanly via token_hash
  const { client: cMatching } = createMockSupabase(seed);
  const resMatching = await resolveShareLinkFromClient({
    client: cMatching,
    token: 'tok-alice-share-token-hashed',
    storageBucket: BUCKET,
  });
  assert.equal(resMatching.ok, true);

  // Stale share_token from before explicit rotation must be REJECTED
  const { client: cStale, signedUrlCalls: sStale } = createMockSupabase(seed, {
    missingSharedLinkColumns: ['token'],
  });
  const resStale = await resolveShareLinkFromClient({
    client: cStale,
    token: 'tok-alice-stale-share-token',
    storageBucket: BUCKET,
  });
  assert.equal(resStale.ok, false);
  if (!resStale.ok) {
    assert.equal(resStale.status, 404);
  }
  assert.equal(sStale.length, 0);

  // Fresh rotated token resolves cleanly via token_hash
  const { client: cFresh } = createMockSupabase(seed, {
    missingSharedLinkColumns: ['token'],
  });
  const resFresh = await resolveShareLinkFromClient({
    client: cFresh,
    token: rotatedNewToken,
    storageBucket: BUCKET,
  });
  assert.equal(resFresh.ok, true);
});
