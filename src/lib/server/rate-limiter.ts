export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
}

export interface RateLimiter {
  consume(key: string): RateLimitDecision;
}

interface Bucket {
  tokens: number;
  lastRefill: number;
  lastSeen: number;
}

export interface TokenBucketOptions {
  requestsPerMinute: number;
  burst: number;
  maxEntries?: number;
  now?: () => number;
}

/**
 * Per-container token bucket keyed by a trusted client IP from the Lambda
 * bridge. It is a cheap first defence; API Gateway stage throttling is the
 * global backstop across containers.
 */
export class TokenBucketRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly refillPerSecond: number;
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(private readonly options: TokenBucketOptions) {
    this.refillPerSecond = options.requestsPerMinute / 60;
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? 5000;
  }

  consume(key: string): RateLimitDecision {
    const now = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.options.burst, lastRefill: now, lastSeen: now };
      this.buckets.set(key, bucket);
    }

    const elapsedSeconds = Math.max(0, (now - bucket.lastRefill) / 1000);
    bucket.tokens = Math.min(
      this.options.burst,
      bucket.tokens + elapsedSeconds * this.refillPerSecond,
    );
    bucket.lastRefill = now;
    bucket.lastSeen = now;

    let allowed = false;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      allowed = true;
    }

    // Refresh LRU order and keep memory bounded if addresses/IPs are rotated.
    this.buckets.delete(key);
    this.buckets.set(key, bucket);
    if (this.buckets.size > this.maxEntries) {
      this.prune(now);
    }

    const retryAfterSeconds = allowed
      ? 0
      : Math.max(1, Math.ceil((1 - bucket.tokens) / this.refillPerSecond));
    return {
      allowed,
      retryAfterSeconds,
      remaining: Math.max(0, Math.floor(bucket.tokens)),
    };
  }

  private prune(now: number): void {
    const idleThreshold = now - 10 * 60 * 1000;
    for (const [key, bucket] of this.buckets) {
      if (bucket.lastSeen < idleThreshold) this.buckets.delete(key);
    }
    while (this.buckets.size > this.maxEntries) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this.buckets.delete(oldestKey);
    }
  }
}
