import crypto from 'crypto';

export interface PairingChallenge {
  code: string;
  token: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
  consumed: boolean;
  pairedDevice: Record<string, unknown> | null;
}

export type ConfirmPairingOutcome =
  | {
      ok: true;
      status: 200;
      device: Record<string, unknown>;
    }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 409 | 410;
      error: string;
    };

export const PAIRING_TTL_MS = 10 * 60 * 1000;
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generatePairingCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i += 1) {
    raw += PAIRING_ALPHABET[crypto.randomInt(0, PAIRING_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export class DevicePairingStore {
  private readonly challenges = new Map<string, PairingChallenge>();

  pruneExpired(now = Date.now()): void {
    for (const [code, entry] of this.challenges.entries()) {
      // Keep consumed challenges for 5 minutes so the waiting Web modal can observe 'paired' status
      if ((!entry.consumed && now > entry.expiresAt) || now > entry.expiresAt + 5 * 60 * 1000) {
        this.challenges.delete(code);
      }
    }
  }

  createChallenge(userId: string, now = Date.now()): PairingChallenge {
    this.pruneExpired(now);

    for (const [existingCode, entry] of this.challenges.entries()) {
      if (entry.userId === userId && !entry.consumed) {
        this.challenges.delete(existingCode);
      }
    }

    let code = generatePairingCode();
    while (this.challenges.has(code)) {
      code = generatePairingCode();
    }

    const challenge: PairingChallenge = {
      code,
      token: crypto.randomBytes(24).toString('base64url'),
      userId,
      createdAt: now,
      expiresAt: now + PAIRING_TTL_MS,
      consumed: false,
      pairedDevice: null,
    };
    this.challenges.set(code, challenge);
    return challenge;
  }

  getChallenge(code: string, now = Date.now()): PairingChallenge | null {
    this.pruneExpired(now);
    const normalizedCode = String(code || '')
      .trim()
      .toUpperCase();
    return this.challenges.get(normalizedCode) || null;
  }

  confirmChallenge(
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
  ): ConfirmPairingOutcome {
    if (!uid) {
      return { ok: false, status: 401, error: 'Authenticated user session is required.' };
    }

    this.pruneExpired(now);

    const normalizedCode = String(body.code || '')
      .trim()
      .toUpperCase();
    if (!normalizedCode) {
      return { ok: false, status: 400, error: 'Pairing code is required.' };
    }

    const challenge = this.challenges.get(normalizedCode);
    if (!challenge) {
      return { ok: false, status: 404, error: 'Pairing code is invalid or has expired.' };
    }
    if (challenge.userId !== uid) {
      return {
        ok: false,
        status: 403,
        error: 'This pairing code belongs to another account.',
      };
    }
    if (challenge.consumed) {
      return { ok: false, status: 409, error: 'This pairing code has already been used.' };
    }
    if (now > challenge.expiresAt) {
      this.challenges.delete(normalizedCode);
      return {
        ok: false,
        status: 410,
        error: 'Pairing code has expired. Generate a new code.',
      };
    }

    const providedToken = typeof body.token === 'string' ? body.token.trim() : '';
    if (!providedToken) {
      return { ok: false, status: 400, error: 'Pairing token is required.' };
    }
    const expectedBuf = Buffer.from(challenge.token, 'utf8');
    const providedBuf = Buffer.from(providedToken, 'utf8');
    if (
      expectedBuf.length !== providedBuf.length ||
      !crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      return { ok: false, status: 403, error: 'Invalid pairing token.' };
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

    challenge.consumed = true;
    challenge.pairedDevice = pairedDevice;

    return { ok: true, status: 200, device: pairedDevice };
  }
}
