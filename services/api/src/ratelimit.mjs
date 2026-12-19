// Per-actor fixed-window rate limiter (T-162 hardening slice). Keys are
// principal user ids (or 'anon'); the window resets lazily on access.
// In-memory per execution environment (skeleton) — the same interface
// fronts a shared limiter (API GW usage plans / ElastiCache) in prod.
export function createRateLimiter({ limit = 600, windowMs = 60000 } = {}) {
  const buckets = new Map();
  return {
    limit,
    windowMs,
    check(key, now = Date.now()) {
      let bucket = buckets.get(key);
      if (!bucket || now >= bucket.resetAt) {
        bucket = { count: 0, resetAt: now + windowMs };
        buckets.set(key, bucket);
      }
      if (bucket.count >= limit) {
        return { allowed: false, remaining: 0, retryAfterMs: Math.max(0, bucket.resetAt - now), resetAt: bucket.resetAt };
      }
      bucket.count += 1;
      return { allowed: true, remaining: limit - bucket.count, retryAfterMs: 0, resetAt: bucket.resetAt };
    },
    reset(key) { buckets.delete(key); },
  };
}
