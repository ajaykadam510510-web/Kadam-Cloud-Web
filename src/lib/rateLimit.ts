import type { NextFunction, Request, Response } from 'express';

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
  maxEntries?: number;
  now?: () => number;
  keyGenerator?: (req: Request) => string;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export function extractClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0 && forwarded[0]) {
    return String(forwarded[0]).split(',')[0].trim();
  }
  return (req.ip || req.socket?.remoteAddress || 'unknown').trim();
}

export function createRateLimiter(options: RateLimiterOptions) {
  const {
    windowMs,
    maxRequests,
    keyPrefix,
    maxEntries = 10000,
    now = () => Date.now(),
    keyGenerator,
  } = options;

  const buckets = new Map<string, RateBucket>();

  const prune = (currentTime: number) => {
    for (const [key, bucket] of buckets.entries()) {
      if (currentTime >= bucket.resetAt) {
        buckets.delete(key);
      }
    }
    if (buckets.size > maxEntries) {
      const overflow = buckets.size - maxEntries;
      let removed = 0;
      for (const key of buckets.keys()) {
        buckets.delete(key);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  };

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
    const currentTime = now();
    if (buckets.size >= maxEntries) {
      prune(currentTime);
    }

    const identity = keyGenerator ? keyGenerator(req) : extractClientIp(req);
    const key = `${keyPrefix}:${identity || 'unknown'}`;

    let bucket = buckets.get(key);
    if (!bucket || currentTime >= bucket.resetAt) {
      bucket = {
        count: 0,
        resetAt: currentTime + windowMs,
      };
    }

    bucket.count += 1;
    buckets.set(key, bucket);

    const remaining = Math.max(0, maxRequests - bucket.count);
    const resetSeconds = Math.max(1, Math.ceil((bucket.resetAt - currentTime) / 1000));

    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > maxRequests) {
      res.setHeader('Retry-After', String(resetSeconds));
      return res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
      });
    }

    return next();
  };
}
