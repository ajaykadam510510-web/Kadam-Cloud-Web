import type { SupabaseClient } from '@supabase/supabase-js';
import type { NextFunction, Request, Response } from 'express';

export interface RateLimitConsumeResult {
  allowed: boolean;
  currentCount: number;
  remaining: number;
  resetAtMs: number;
}

export interface RateLimitStore {
  consume(
    bucketKey: string,
    windowMs: number,
    maxRequests: number
  ): Promise<RateLimitConsumeResult>;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  store: RateLimitStore | null;
  keyGenerator?: (req: Request) => string;
}

export function extractClientIp(req: Request): string {
  // Prefer req.ip (derived safely by Express when app.set('trust proxy', 1) is enabled on Render)
  const raw = (req.ip || req.socket?.remoteAddress || 'unknown').trim();
  return raw.replace(/^::ffff:/i, '') || 'unknown';
}

export class SupabaseRateLimitStore implements RateLimitStore {
  private readonly adminClient: SupabaseClient;

  constructor(adminClient: SupabaseClient) {
    this.adminClient = adminClient;
  }

  async consume(
    bucketKey: string,
    windowMs: number,
    maxRequests: number
  ): Promise<RateLimitConsumeResult> {
    const { data, error } = await this.adminClient.rpc('consume_rate_limit', {
      p_bucket_key: bucketKey,
      p_window_ms: windowMs,
      p_max_requests: maxRequests,
    });

    if (error) {
      throw new Error('Persistent rate limiter backend failed.');
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.allowed !== 'boolean') {
      throw new Error('Invalid response from persistent rate limiter.');
    }

    return {
      allowed: row.allowed,
      currentCount: Number(row.current_count || 0),
      remaining: Number(row.remaining || 0),
      resetAtMs: new Date(String(row.reset_at)).getTime(),
    };
  }
}

export function createRateLimiter(options: RateLimiterOptions) {
  const { windowMs, maxRequests, keyPrefix, store, keyGenerator } = options;

  return async function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ) {
    // Fail closed if persistent store is unavailable rather than silently bypassing rate limits
    if (!store) {
      return res.status(503).json({
        error: 'Security rate-limit store is unavailable. Apply the security migration.',
      });
    }

    const identity = keyGenerator ? keyGenerator(req) : extractClientIp(req);
    const bucketKey = `${keyPrefix}:${identity || 'unknown'}`.slice(0, 200);

    try {
      const outcome = await store.consume(bucketKey, windowMs, maxRequests);
      const resetEpochSec = Math.max(1, Math.ceil(outcome.resetAtMs / 1000));
      const retryAfterSec = Math.max(1, Math.ceil((outcome.resetAtMs - Date.now()) / 1000));

      res.setHeader('X-RateLimit-Limit', String(maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, outcome.remaining)));
      res.setHeader('X-RateLimit-Reset', String(resetEpochSec));

      if (!outcome.allowed) {
        res.setHeader('Retry-After', String(retryAfterSec));
        return res.status(429).json({
          error: 'Too many requests. Please wait a moment and try again.',
        });
      }

      return next();
    } catch {
      return res.status(503).json({
        error: 'Rate-limiting service unavailable. Please retry shortly.',
      });
    }
  };
}
