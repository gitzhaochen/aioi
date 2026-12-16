import { normalizeAddress } from './normalize';
import type { GeocodeResult, Geocoder } from './types';

export interface CachingGeocoderOptions {
  now?: () => number;
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  maxEntries?: number;
}

interface CacheEntry {
  result: GeocodeResult;
  expiresAt: number;
}

const DEFAULT_POSITIVE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_NEGATIVE_TTL_MS = 5 * 60 * 1000;

/**
 * Per-container TTL cache plus in-flight request coalescing. LINZ address data
 * is CC BY 4.0 and may be cached; keeping it only in memory avoids creating a
 * persistent store of customer addresses. A warm Lambda container can serve
 * repeat lookups during storms without touching the provider.
 */
export class CachingGeocoder implements Geocoder {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<GeocodeResult>>();
  private readonly now: () => number;
  private readonly positiveTtlMs: number;
  private readonly negativeTtlMs: number;
  private readonly maxEntries: number;

  constructor(
    private readonly inner: Geocoder,
    options: CachingGeocoderOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.positiveTtlMs = options.positiveTtlMs ?? DEFAULT_POSITIVE_TTL_MS;
    this.negativeTtlMs = options.negativeTtlMs ?? DEFAULT_NEGATIVE_TTL_MS;
    this.maxEntries = options.maxEntries ?? 1000;
  }

  async geocode(address: string): Promise<GeocodeResult> {
    const key = normalizeAddress(address).compact;
    if (key.length === 0) return this.inner.geocode(address);

    const entry = this.cache.get(key);
    if (entry) {
      if (entry.expiresAt > this.now()) {
        // Refresh LRU order.
        this.cache.delete(key);
        this.cache.set(key, entry);
        return { ...entry.result, cacheHit: true };
      }
      this.cache.delete(key);
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      const result = await pending;
      return { ...result, cacheHit: true };
    }

    const load = this.inner
      .geocode(address)
      .then((result) => {
        const ttl = result.status === 'MATCHED' ? this.positiveTtlMs : this.negativeTtlMs;
        this.cache.set(key, { result, expiresAt: this.now() + ttl });
        while (this.cache.size > this.maxEntries) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey === undefined) break;
          this.cache.delete(oldestKey);
        }
        return result;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, load);
    const result = await load;
    return { ...result, cacheHit: false };
  }
}
