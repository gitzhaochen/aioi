import { describe, expect, it } from 'vitest';
import { GeocoderUnavailableError } from '@/lib/domain/errors';
import { CachingGeocoder } from '@/lib/geocoding/cache';
import { LinzGeocoder } from '@/lib/geocoding/linz';
import {
  compactAddressTokens,
  normalizeAddress,
  sqlLiteral,
  tokenSimilarity,
} from '@/lib/geocoding/normalize';
import type { GeocodeResult, Geocoder } from '@/lib/geocoding/types';
import { StaticGeocoder } from './helpers';

describe('address normalisation', () => {
  it('strips the postcode and country and builds lookup variants', () => {
    const normalized = normalizeAddress('1 Queen Street, Auckland Central, Auckland 1010');
    expect(normalized.ascii).toBe('1 QUEEN STREET, AUCKLAND CENTRAL, AUCKLAND');
    expect(normalized.compact).toBe('1 QUEEN STREET AUCKLAND CENTRAL AUCKLAND');
    expect(normalized.prefix).toBe('1 QUEEN STREET');
    expect(normalized.additionalTokens).toEqual(['AUCKLAND', 'CENTRAL']);

    expect(normalizeAddress('1 Queen Street, Auckland Central, Auckland, New Zealand').ascii).toBe(
      '1 QUEEN STREET, AUCKLAND CENTRAL, AUCKLAND',
    );
  });

  it('maps Google Places CBD locality labels to the LINZ Central locality', () => {
    const normalized = normalizeAddress('1 Queen Street, Auckland CBD, Auckland 1010, New Zealand');
    expect(normalized.ascii).toBe('1 QUEEN STREET, AUCKLAND CENTRAL, AUCKLAND');
    expect(normalized.additionalTokens).toEqual(['AUCKLAND', 'CENTRAL']);
  });

  it('handles unmasked input without commas only when enough tokens identify the address', () => {
    const normalized = normalizeAddress('1 Queen Street Auckland Central Auckland 1010');
    expect(normalized.ascii).toBe('1 QUEEN STREET AUCKLAND CENTRAL AUCKLAND');
    expect(normalized.prefix).toBe('1 QUEEN STREET');
    expect(normalized.additionalTokens).toEqual(['AUCKLAND', 'CENTRAL']);
    expect(normalized.compact).toBe('1 QUEEN STREET AUCKLAND CENTRAL AUCKLAND');
  });

  it('normalises macrons for the ASCII lookup and retains apostrophes for escaping', () => {
    expect(normalizeAddress('48 Tāwhiri Road, Tākaka').ascii).toBe('48 TAWHIRI ROAD, TAKAKA');
    expect(normalizeAddress("1 O'Brien Street, Auckland").ascii).toBe("1 O'BRIEN STREET, AUCKLAND");
  });

  it('removes wildcard characters rather than passing them to the provider query', () => {
    expect(normalizeAddress('1 100%_Queen Street, Auckland').ascii).not.toMatch(/[%_]/);
  });

  it('escapes SQL string literals and compares tokens sensibly', () => {
    expect(sqlLiteral("O'Brien")).toBe("'O''Brien'");
    expect(tokenSimilarity(['A', 'B'], ['A', 'B', 'C'])).toBeGreaterThan(
      tokenSimilarity(['A', 'B'], ['X', 'Y']),
    );
    expect(compactAddressTokens('1 Queen Street, Auckland')).toEqual([
      '1',
      'QUEEN',
      'STREET',
      'AUCKLAND',
    ]);
  });
});

interface FakeResponse {
  status?: number;
  body?: unknown;
  throwError?: boolean;
}

function fakeFetch(responder: (url: URL) => FakeResponse): {
  fetchImpl: typeof fetch;
  calls: URL[];
} {
  const calls: URL[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input.toString());
    calls.push(url);
    const fake = responder(url);
    if (fake.throwError) throw new TypeError('network down');
    return new Response(JSON.stringify(fake.body ?? {}), {
      status: fake.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function feature(address: string, lat: number, lon: number, id = 1): unknown {
  return {
    attributes: { address_id: id, full_address: address },
    geometry: { x: lon, y: lat },
  };
}

describe('LINZ address provider', () => {
  const queryUrl = 'https://example.test/linz/query';

  it('returns a confirmed match for an exact normalised address', async () => {
    const exact = feature('1 Queen Street, Auckland Central, Auckland', -36.843387, 174.766421);
    const { fetchImpl, calls } = fakeFetch((url) => {
      if (url.searchParams.get('where')?.includes('full_address_ascii =')) {
        return { body: { features: [exact] } };
      }
      return { body: { features: [] } };
    });
    const geocoder = new LinzGeocoder({ queryUrl, fetchImpl });
    const result = await geocoder.geocode('1 Queen Street, Auckland Central, Auckland 1010');
    expect(result.status).toBe('MATCHED');
    if (result.status === 'MATCHED') {
      expect(result.matchedAddress).toBe('1 Queen Street, Auckland Central, Auckland');
      expect(result.location).toEqual({ lat: -36.843387, lon: 174.766421 });
      expect(result.confidence).toBe(1);
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]!.searchParams.get('where')).toContain(
      "full_address_ascii = '1 QUEEN STREET, AUCKLAND CENTRAL, AUCKLAND'",
    );
    expect(calls[0]!.searchParams.get('outSR')).toBe('4326');
  });

  it('returns candidates instead of confirming a partial address silently', async () => {
    const candidates = [
      feature('1 Queen Street, Auckland Central, Auckland', -36.843387, 174.766421, 10),
      feature('1 Queen Street, Northcote Point, Auckland', -36.826233, 174.747937, 11),
    ];
    const { fetchImpl, calls } = fakeFetch((url) => {
      const where = url.searchParams.get('where') ?? '';
      if (where.includes('LIKE') && where.includes('AUCKLAND')) {
        return { body: { features: candidates } };
      }
      return { body: { features: [] } };
    });
    const geocoder = new LinzGeocoder({ queryUrl, fetchImpl });
    const result = await geocoder.geocode('1 Queen Street, Auckland');
    expect(result.status).toBe('AMBIGUOUS');
    if (result.status === 'AMBIGUOUS') {
      expect(result.candidates).toHaveLength(2);
      expect(result.candidates.every((candidate) => candidate.confidence < 1)).toBe(true);
    }
    expect(calls).toHaveLength(2);
    expect(calls[1]!.searchParams.get('where')).toBe(
      "full_address_ascii LIKE '1 QUEEN STREET%' AND full_address_ascii LIKE '%AUCKLAND%'",
    );
  });

  it('can confirm a no-comma input when every token is present', async () => {
    const exactFeature = feature(
      '1 Queen Street, Auckland Central, Auckland',
      -36.843387,
      174.766421,
    );
    const { fetchImpl } = fakeFetch((url) => {
      const where = url.searchParams.get('where') ?? '';
      if (where.includes('LIKE')) return { body: { features: [exactFeature] } };
      return { body: { features: [] } };
    });
    const geocoder = new LinzGeocoder({ queryUrl, fetchImpl });
    const result = await geocoder.geocode('1 Queen Street Auckland Central Auckland 1010');
    expect(result.status).toBe('MATCHED');
  });

  it('resolves a Google Places CBD label through the LINZ Central locality', async () => {
    const exact = feature('1 Queen Street, Auckland Central, Auckland', -36.843387, 174.766421);
    const { fetchImpl, calls } = fakeFetch((url) => {
      if (url.searchParams.get('where')?.includes('full_address_ascii =')) {
        return { body: { features: [exact] } };
      }
      return { body: { features: [] } };
    });
    const geocoder = new LinzGeocoder({ queryUrl, fetchImpl });
    const result = await geocoder.geocode(
      '1 Queen Street, Auckland CBD, Auckland 1010, New Zealand',
    );
    expect(result.status).toBe('MATCHED');
    expect(calls[0]!.searchParams.get('where')).toContain(
      "full_address_ascii = '1 QUEEN STREET, AUCKLAND CENTRAL, AUCKLAND'",
    );
  });

  it('filters out a candidate from the wrong city', async () => {
    const wrongCity = feature('1 Queen Street, Auckland Central, Auckland', -36.843387, 174.766421);
    const { fetchImpl } = fakeFetch((url) => {
      const where = url.searchParams.get('where') ?? '';
      if (where.includes('LIKE')) return { body: { features: [wrongCity] } };
      return { body: { features: [] } };
    });
    const geocoder = new LinzGeocoder({ queryUrl, fetchImpl });
    const result = await geocoder.geocode('1 Queen Street, Waihi');
    expect(result.status).toBe('NOT_FOUND');
  });

  it('escapes apostrophes in provider queries', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({ body: { features: [] } }));
    const geocoder = new LinzGeocoder({ queryUrl, fetchImpl });
    const result = await geocoder.geocode("1 O'Brien Street, Auckland Central, Auckland");
    expect(result.status).toBe('NOT_FOUND');
    expect(calls.some((url) => url.searchParams.get('where')?.includes("O''BRIEN"))).toBe(true);
  });

  it('rejects results with coordinates outside New Zealand', async () => {
    const sydney = feature('1 Queen Street, Auckland Central, Auckland', -33.8688, 151.2093);
    const { fetchImpl } = fakeFetch(() => ({ body: { features: [sydney] } }));
    const geocoder = new LinzGeocoder({ queryUrl, fetchImpl });
    const result = await geocoder.geocode('1 Queen Street, Auckland Central, Auckland');
    expect(result.status).toBe('NOT_FOUND');
  });

  it('maps HTTP, network and provider errors to service unavailability', async () => {
    const failingHttp = new LinzGeocoder({
      queryUrl,
      fetchImpl: fakeFetch(() => ({ status: 503 })).fetchImpl,
    });
    await expect(
      failingHttp.geocode('1 Queen Street, Auckland Central, Auckland'),
    ).rejects.toBeInstanceOf(GeocoderUnavailableError);

    const network = new LinzGeocoder({
      queryUrl,
      fetchImpl: fakeFetch(() => ({ throwError: true })).fetchImpl,
    });
    await expect(
      network.geocode('1 Queen Street, Auckland Central, Auckland'),
    ).rejects.toBeInstanceOf(GeocoderUnavailableError);

    const providerError = new LinzGeocoder({
      queryUrl,
      fetchImpl: fakeFetch(() => ({ body: { error: { code: 400, message: 'bad query' } } }))
        .fetchImpl,
    });
    await expect(
      providerError.geocode('1 Queen Street, Auckland Central, Auckland'),
    ).rejects.toBeInstanceOf(GeocoderUnavailableError);
  });

  it('reverse-geocodes the nearest nearby address for current location', async () => {
    const { fetchImpl, calls } = fakeFetch(() => ({
      body: {
        features: [
          feature('16/1 Queen Street, Auckland Central, Auckland', -36.843354, 174.766394, 2),
          feature('1 Queen Street, Auckland Central, Auckland', -36.843387, 174.766421, 1),
        ],
      },
    }));
    const geocoder = new LinzGeocoder({ queryUrl, fetchImpl });
    const address = await geocoder.reverseGeocode({ lat: -36.843387, lon: 174.766421 });

    expect(address).toBe('1 Queen Street, Auckland Central, Auckland');
    const query = calls[0]!;
    expect(query.searchParams.get('geometry')).toBe('174.766421,-36.843387');
    expect(query.searchParams.get('distance')).toBe('100');
    expect(query.searchParams.get('units')).toBe('esriSRUnit_Meter');
    expect(query.searchParams.get('outFields')).toContain('full_address');
  });

  it('returns null when no address is close enough', async () => {
    const geocoder = new LinzGeocoder({
      queryUrl,
      fetchImpl: fakeFetch(() => ({ body: { features: [] } })).fetchImpl,
    });
    await expect(geocoder.reverseGeocode({ lat: -36.843387, lon: 174.766421 })).resolves.toBeNull();
  });
});

describe('geocoder cache', () => {
  const matched: GeocodeResult = {
    status: 'MATCHED',
    matchedAddress: '1 Queen Street, Auckland Central, Auckland',
    location: { lat: -36.843387, lon: 174.766421 },
    confidence: 1,
  };
  const notFound: GeocodeResult = { status: 'NOT_FOUND' };

  it('caches positive results by normalised address and respects TTL', async () => {
    let now = 0;
    const inner = new StaticGeocoder(matched);
    const cache = new CachingGeocoder(inner, {
      now: () => now,
      positiveTtlMs: 1000,
      negativeTtlMs: 500,
    });

    const first = await cache.geocode('1 Queen Street, Auckland Central, Auckland 1010');
    expect(first.cacheHit).toBe(false);
    const second = await cache.geocode('1 Queen Street, Auckland Central, Auckland');
    expect(second.cacheHit).toBe(true);
    expect(inner.calls).toBe(1);

    now += 1001;
    const third = await cache.geocode('1 Queen Street, Auckland Central, Auckland');
    expect(third.cacheHit).toBe(false);
    expect(inner.calls).toBe(2);
  });

  it('caches negative results for a shorter period', async () => {
    let now = 0;
    const inner = new StaticGeocoder(notFound);
    const cache = new CachingGeocoder(inner, {
      now: () => now,
      positiveTtlMs: 1000,
      negativeTtlMs: 500,
    });
    await cache.geocode('1 Queen Street, Auckland');
    const hit = await cache.geocode('1 Queen Street, Auckland');
    expect(hit.cacheHit).toBe(true);
    expect(inner.calls).toBe(1);
    now += 501;
    await cache.geocode('1 Queen Street, Auckland');
    expect(inner.calls).toBe(2);
  });

  it('coalesces concurrent identical lookups', async () => {
    let resolve!: (value: GeocodeResult) => void;
    let calls = 0;
    const inner: Geocoder = {
      geocode: () => {
        calls += 1;
        return new Promise<GeocodeResult>((resolver) => {
          resolve = resolver;
        });
      },
    };
    const cache = new CachingGeocoder(inner, { now: () => 0 });
    const first = cache.geocode('1 Queen Street, Auckland Central, Auckland');
    const second = cache.geocode('1 Queen Street, Auckland Central, Auckland 1010');
    await Promise.resolve();
    resolve(matched);
    const [a, b] = await Promise.all([first, second]);
    expect(calls).toBe(1);
    expect(a.status).toBe('MATCHED');
    expect(b.cacheHit).toBe(true);
  });
});
