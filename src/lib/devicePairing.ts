import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sanitizeSupabaseError } from './errorSanitizer.ts';

export const PAIRING_TTL_MS = 10 * 60 * 1000;
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface PersistedPairingChallenge {
  id?: string;
  userId: string;
  code: string;
  tokenHash: string;
  expiresAt: string;
  consumedAt: string | null;
  pairedDevice: Record<string, unknown> | null;
  createdAt: string;
}

export type AtomicConfirmOutcome =
  | {
      outcome: 'confirmed';
      expiresAt?: string;
      pairedDevice: Record<string, unknown>;
    }
  | {
      outcome:
        | 'not_found'
        | 'forbidden_owner'
        | 'already_consumed'
        | 'expired'
        | 'invalid_token';
      expiresAt?: string;
    };

export interface PairingPersistenceBackend {
  createChallenge(record: PersistedPairingChallenge): Promise<void>;
  getChallengeByCode(code: string): Promise<PersistedPairingChallenge | null>;
  confirmChallengeAtomic(params: {
    userId: string;
    code: string;
    tokenHash: string;
    pairedDevice: Record<string, unknown>;
  }): Promise<AtomicConfirmOutcome>;
  savePairedDevice(userId: string, device: Record<string, unknown>): Promise<void>;
}

export type CreatePairingResult =
  | {
      ok: true;
      code: string;
      token: string;
      expiresAt: string;
      ttlSeconds: number;
    }
  | {
      ok: false;
      status: 401 | 503;
      error: string;
    };

export type PairingStatusResult =
  | {
      ok: true;
      code: string;
      status: 'pending' | 'paired' | 'expired';
      expiresAt: string;
      pairedDevice: Record<string, unknown> | null;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 503;
      error: string;
    };

export type ConfirmPairingOutcome =
  | {
      ok: true;
      status: 200;
      device: Record<string, unknown>;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 409 | 410 | 500 | 503;
      error: string;
    };

function generatePairingCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += PAIRING_ALPHABET[crypto.randomInt(0, PAIRING_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function hashPairingToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim(), 'utf8').digest('hex');
}

export class SupabasePairingBackend implements PairingPersistenceBackend {
  private readonly adminClient: SupabaseClient;

  constructor(adminClient: SupabaseClient) {
    this.adminClient = adminClient;
  }

  async createChallenge(record: PersistedPairingChallenge): Promise<void> {
    // Clean up prior unconsumed challenges for this user
    await this.adminClient
      .from('device_pairing_challenges')
      .delete()
      .eq('user_id', record.userId)
      .is('consumed_at', null);

    const { error } = await this.adminClient.from('device_pairing_challenges').insert({
      user_id: record.userId,
      code: record.code,
      token_hash: record.tokenHash,
      expires_at: record.expiresAt,
      consumed_at: null,
      paired_device: null,
      created_at: record.createdAt,
    });
    if (error) {
      throw new Error(
        sanitizeSupabaseError(error, 'Unable to persist pairing challenge.')
      );
    }
  }

  async getChallengeByCode(code: string): Promise<PersistedPairingChallenge | null> {
    const { data, error } = await this.adminClient
      .from('device_pairing_challenges')
      .select('id, user_id, code, token_hash, expires_at, consumed_at, paired_device, created_at')
      .eq('code', code)
      .maybeSingle();

    if (error) {
      throw new Error(
        sanitizeSupabaseError(error, 'Unable to read pairing challenge status.')
      );
    }
    if (!data) return null;

    return {
      id: String(data.id),
      userId: String(data.user_id),
      code: String(data.code),
      tokenHash: String(data.token_hash),
      expiresAt: String(data.expires_at),
      consumedAt: data.consumed_at ? String(data.consumed_at) : null,
      pairedDevice:
        data.paired_device && typeof data.paired_device === 'object'
          ? (data.paired_device as Record<string, unknown>)
          : null,
      createdAt: String(data.created_at),
    };
  }

  async confirmChallengeAtomic(params: {
    userId: string;
    code: string;
    tokenHash: string;
    pairedDevice: Record<string, unknown>;
  }): Promise<AtomicConfirmOutcome> {
    const { data, error } = await this.adminClient.rpc('confirm_device_pairing', {
      p_user_id: params.userId,
      p_code: params.code,
      p_token_hash: params.tokenHash,
      p_paired_device: params.pairedDevice,
    });

    if (error) {
      throw new Error(
        sanitizeSupabaseError(error, 'Unable to confirm pairing challenge.')
      );
    }

    const row = Array.isArray(data) ? data[0] : data;
    const outcome = String(row?.outcome || 'not_found') as AtomicConfirmOutcome['outcome'];
    if (outcome === 'confirmed') {
      return {
        outcome: 'confirmed',
        expiresAt: row?.expires_at ? String(row.expires_at) : undefined,
        pairedDevice:
          row?.paired_device && typeof row.paired_device === 'object'
            ? (row.paired_device as Record<string, unknown>)
            : params.pairedDevice,
      };
    }

    return {
      outcome,
      expiresAt: row?.expires_at ? String(row.expires_at) : undefined,
    };
  }

  async savePairedDevice(userId: string, device: Record<string, unknown>): Promise<void> {
    const { error } = await this.adminClient.from('user_devices').insert({
      id: device.id,
      user_id: userId,
      folder_id: null,
      name: device.name,
      platform: device.platform,
      kind: device.kind,
      status: device.status,
      folder_ids: [],
      device_model: device.deviceModel ?? null,
      android_version: device.androidVersion ?? null,
      device_identifier: device.deviceIdentifier ?? null,
      paired_at: device.pairedAt,
      last_seen_at: device.lastSeenAt,
      created_at: device.createdAt,
      updated_at: device.updatedAt,
    });

    if (error) {
      // Fail closed: do NOT fall back to auth.users.user_metadata
      throw new Error(
        sanitizeSupabaseError(error, 'Unable to persist paired device record securely.')
      );
    }
  }
}

export class PersistentDevicePairingService {
  private readonly backend: PairingPersistenceBackend | null;

  constructor(backend: PairingPersistenceBackend | null) {
    this.backend = backend;
  }

  async createChallenge(userId: string, now = Date.now()): Promise<CreatePairingResult> {
    if (!userId) {
      return { ok: false, status: 401, error: 'Authenticated user session is required.' };
    }
    if (!this.backend) {
      return {
        ok: false,
        status: 503,
        error: 'Device pairing service is unavailable. Server admin configuration is required.',
      };
    }

    const code = generatePairingCode();
    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = hashPairingToken(rawToken);
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + PAIRING_TTL_MS).toISOString();

    try {
      await this.backend.createChallenge({
        userId,
        code,
        tokenHash,
        expiresAt,
        consumedAt: null,
        pairedDevice: null,
        createdAt,
      });
    } catch (err) {
      return {
        ok: false,
        status: 503,
        error:
          err instanceof Error
            ? err.message
            : 'Unable to store pairing challenge securely.',
      };
    }

    return {
      ok: true,
      code,
      token: rawToken,
      expiresAt,
      ttlSeconds: Math.floor(PAIRING_TTL_MS / 1000),
    };
  }

  async getChallengeStatus(
    userId: string,
    rawCode: string,
    now = Date.now()
  ): Promise<PairingStatusResult> {
    if (!userId) {
      return { ok: false, status: 401, error: 'Authenticated user session is required.' };
    }
    if (!this.backend) {
      return {
        ok: false,
        status: 503,
        error: 'Device pairing service is unavailable.',
      };
    }

    const code = String(rawCode || '')
      .trim()
      .toUpperCase();
    if (!code) {
      return { ok: false, status: 400, error: 'Pairing code is required.' };
    }

    let challenge: PersistedPairingChallenge | null;
    try {
      challenge = await this.backend.getChallengeByCode(code);
    } catch (err) {
      return {
        ok: false,
        status: 503,
        error: err instanceof Error ? err.message : 'Unable to check pairing status.',
      };
    }

    if (!challenge) {
      return { ok: false, status: 404, error: 'Pairing code not found or expired.' };
    }
    if (challenge.userId !== userId) {
      return { ok: false, status: 403, error: 'Access denied for this pairing code.' };
    }

    const expiresMs = new Date(challenge.expiresAt).getTime();
    if (!challenge.consumedAt && Number.isFinite(expiresMs) && now > expiresMs) {
      return {
        ok: true,
        code: challenge.code,
        status: 'expired',
        expiresAt: challenge.expiresAt,
        pairedDevice: null,
      };
    }

    return {
      ok: true,
      code: challenge.code,
      status: challenge.consumedAt ? 'paired' : 'pending',
      expiresAt: challenge.expiresAt,
      pairedDevice: challenge.pairedDevice,
    };
  }

  async confirmChallenge(
    uid: string,
    body: {
      code?: unknown;
      token?: unknown;
      deviceName?: unknown;
      deviceModel?: unknown;
      androidVersion?: unknown;
      deviceIdentifier?: unknown;
    },
    now = Date.now()
  ): Promise<ConfirmPairingOutcome> {
    if (!uid) {
      return { ok: false, status: 401, error: 'Authenticated user session is required.' };
    }
    if (!this.backend) {
      return {
        ok: false,
        status: 503,
        error: 'Device pairing service is unavailable. Server admin configuration is required.',
      };
    }

    const normalizedCode = String(body.code || '')
      .trim()
      .toUpperCase();
    if (!normalizedCode || normalizedCode.length > 24) {
      return { ok: false, status: 400, error: 'Pairing code is required.' };
    }

    const providedToken = typeof body.token === 'string' ? body.token.trim() : '';
    if (!providedToken || providedToken.length > 256) {
      return { ok: false, status: 400, error: 'Pairing token is required.' };
    }

    const rawName = String(body.deviceName || body.deviceModel || '').trim();
    if (!rawName) {
      return { ok: false, status: 400, error: 'Device name or model is required.' };
    }

    const nowIso = new Date(now).toISOString();
    const rawIdentifier = String(body.deviceIdentifier || '').trim();
    const maskedId = rawIdentifier
      ? rawIdentifier.length > 8
        ? `${rawIdentifier.slice(0, 4)}…${rawIdentifier.slice(-4)}`
        : rawIdentifier
      : undefined;

    const pairedDevice: Record<string, unknown> = {
      id: crypto.randomUUID(),
      name: rawName.slice(0, 80),
      platform: 'android',
      kind: 'backup',
      folderId: null,
      folderIds: [],
      status: 'active',
      deviceModel: body.deviceModel
        ? String(body.deviceModel).trim().slice(0, 80)
        : rawName.slice(0, 80),
      androidVersion: body.androidVersion
        ? String(body.androidVersion).trim().slice(0, 32)
        : undefined,
      deviceIdentifier: maskedId,
      pairedAt: nowIso,
      lastSeenAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const tokenHash = hashPairingToken(providedToken);

    let atomicRes: AtomicConfirmOutcome;
    try {
      atomicRes = await this.backend.confirmChallengeAtomic({
        userId: uid,
        code: normalizedCode,
        tokenHash,
        pairedDevice,
      });
    } catch (err) {
      return {
        ok: false,
        status: 503,
        error:
          err instanceof Error ? err.message : 'Unable to persist device pairing securely.',
      };
    }

    switch (atomicRes.outcome) {
      case 'not_found':
        return { ok: false, status: 404, error: 'Pairing code is invalid or has expired.' };
      case 'forbidden_owner':
        return { ok: false, status: 403, error: 'This pairing code belongs to another account.' };
      case 'already_consumed':
        return { ok: false, status: 409, error: 'This pairing code has already been used.' };
      case 'expired':
        return {
          ok: false,
          status: 410,
          error: 'Pairing code has expired. Generate a new code.',
        };
      case 'invalid_token':
        return { ok: false, status: 403, error: 'Invalid pairing token.' };
      case 'confirmed':
        break;
    }

    try {
      await this.backend.savePairedDevice(uid, atomicRes.pairedDevice);
    } catch (err) {
      return {
        ok: false,
        status: 500,
        error:
          err instanceof Error
            ? err.message
            : 'Device pairing confirmed, but saving device failed securely.',
      };
    }

    return { ok: true, status: 200, device: atomicRes.pairedDevice };
  }
}
