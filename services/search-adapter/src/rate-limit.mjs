export function createTokenBucketLimiter({ limit, windowMs = 60_000, clock = () => Date.now() } = {}) {
  const capacity = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 1;
  const windowDuration = Number.isFinite(Number(windowMs)) && Number(windowMs) > 0 ? Number(windowMs) : 60_000;
  const refillPerMs = capacity / windowDuration;
  const buckets = new Map();

  function prune(now) {
    if (buckets.size <= 10_000) return;
    for (const [key, bucket] of buckets) {
      if (now - bucket.updatedAt > windowDuration) buckets.delete(key);
      if (buckets.size <= 10_000) return;
    }
    while (buckets.size > 10_000) {
      const oldest = buckets.keys().next().value;
      buckets.delete(oldest);
    }
  }

  function take(key) {
    const now = clock();
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { tokens: capacity, updatedAt: now };
      buckets.set(key, bucket);
    }
    const elapsed = Math.max(0, now - bucket.updatedAt);
    bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillPerMs);
    bucket.updatedAt = now;
    prune(now);
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterSeconds: 0 };
    }
    const retryAfterSeconds = Math.max(1, Math.ceil((1 - bucket.tokens) / refillPerMs / 1000));
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  return {
    take,
    limit: capacity,
    windowMs: windowDuration,
    reset() {
      buckets.clear();
    },
  };
}
