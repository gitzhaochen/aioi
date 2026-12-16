import { describe, expect, it } from 'vitest';
import { GeocoderUnavailableError } from '@/lib/domain/errors';
import type { GeocodeResult } from '@/lib/geocoding/types';
import {
  handleHealthOptionsRequest,
  handleHealthRequest,
  handleLocateOptionsRequest,
  handleLocateRequest,
} from '@/lib/server/handlers';
import { TokenBucketRateLimiter } from '@/lib/server/rate-limiter';
import { createTestRuntime, StaticGeocoder, StaticReverseGeocoder, testNow } from './helpers';

const queen: GeocodeResult = {
  status: 'MATCHED',
  matchedAddress: '1 Queen Street, Auckland Central, Auckland',
  location: { lat: -36.843387, lon: 174.766421 },
  confidence: 1,
};

const API_ORIGIN = 'https://api.example.com';
const CLIENT_IP = '203.0.113.10';

function apiRequest(
  path: string,
  options: {
    method?: string;
    body?: string | Record<string, unknown>;
    origin?: string | null;
    ip?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers({
    'content-type': 'application/json',
    'x-forwarded-host': 'api.example.com',
    // Simulate CloudFront/Amplify appending the real viewer IP after a
    // client-supplied value. The right-most entry must win.
    'x-forwarded-for': `198.51.100.99, ${options.ip ?? CLIENT_IP}`,
  });
  const origin = options.origin === undefined ? API_ORIGIN : options.origin;
  if (origin !== null) headers.set('origin', origin);
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    headers.set(key, value);
  }

  const body =
    options.body === undefined
      ? undefined
      : typeof options.body === 'string'
        ? options.body
        : JSON.stringify(options.body);

  return new Request(`${API_ORIGIN}${path}`, {
    method: options.method ?? 'POST',
    headers,
    body,
  });
}

describe('health endpoint', () => {
  it('reports dataset counts and diagnostics over HTTPS', async () => {
    const { runtime } = createTestRuntime();
    const response = await handleHealthRequest(
      apiRequest('/v1/health', { method: 'GET' }),
      runtime,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe(API_ORIGIN);
    const body = (await response.json()) as {
      status: string;
      requestId: string;
      version: string;
      data: {
        zones: number;
        repairers: number;
        issues: number;
        issuesBySeverity: { INFO: number; WARNING: number; ERROR: number };
      };
    };
    expect(body.status).toBe('ok');
    expect(body.requestId).toBe(response.headers.get('x-request-id'));
    expect(body.version).toBe('test');
    expect(body.data.zones).toBe(8);
    expect(body.data.repairers).toBe(25);
    expect(body.data.issues).toBe(12);
    expect(body.data.issuesBySeverity).toEqual({ INFO: 4, WARNING: 8, ERROR: 0 });
  });

  it('returns 503 when reference data could not be loaded', async () => {
    const { runtime } = createTestRuntime({
      dataset: null,
      datasetError: new Error('files missing'),
    });
    const response = await handleHealthRequest(
      apiRequest('/v1/health', { method: 'GET' }),
      runtime,
    );
    expect(response.status).toBe(503);
    const body = (await response.json()) as { error: { code: string } };
    expect(body.error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('rejects non-GET methods and answers CORS preflight', async () => {
    const { runtime } = createTestRuntime();
    const post = await handleHealthRequest(apiRequest('/v1/health', { method: 'POST' }), runtime);
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toContain('GET');

    const options = handleHealthOptionsRequest(
      apiRequest('/v1/health', { method: 'OPTIONS' }),
      runtime,
    );
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-origin')).toBe(API_ORIGIN);
    expect(options.headers.get('access-control-allow-methods')).toContain('GET');
  });
});

describe('locate endpoint', () => {
  it('returns a matched address, zone and repairers and logs without the address', async () => {
    const { runtime, logs } = createTestRuntime({ geocoder: new StaticGeocoder(queen) });
    const response = await handleLocateRequest(
      apiRequest('/v1/locate', {
        body: { address: '1 Queen Street, Auckland Central, Auckland 1010' },
      }),
      runtime,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers.get('access-control-allow-origin')).toBe(API_ORIGIN);
    const body = (await response.json()) as {
      requestId: string;
      outcome: string;
      address: { matched: string };
      zone: { id: string };
      repairers: Array<{ id: string }>;
    };
    expect(body.requestId).toBe(response.headers.get('x-request-id'));
    expect(body.outcome).toBe('MATCHED');
    expect(body.address.matched).toBe('1 Queen Street, Auckland Central, Auckland');
    expect(body.zone.id).toBe('CEN');
    expect(body.repairers.map((repairer) => repairer.id)).toEqual(['R005', 'R008', 'R006']);

    const completed = logs
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((entry) => entry.message === 'locate_completed');
    expect(completed).toBeDefined();
    expect(completed?.requestId).toBe(body.requestId);
    expect(completed?.outcome).toBe('MATCHED');
    expect(completed?.cacheHit).toBe(false);
    const combinedLogs = logs.join('\n');
    expect(combinedLogs).not.toContain('1 Queen Street');
    expect(combinedLogs).not.toContain('-36.843');
    expect(combinedLogs).not.toContain(CLIENT_IP);
  });

  it('rejects malformed requests with not too much detail', async () => {
    const { runtime } = createTestRuntime({ geocoder: new StaticGeocoder(queen) });

    const wrongType = await handleLocateRequest(
      apiRequest('/v1/locate', {
        body: { address: '1 Queen Street, Auckland' },
        headers: { 'content-type': 'text/plain' },
      }),
      runtime,
    );
    expect(wrongType.status).toBe(415);

    const badJson = await handleLocateRequest(
      apiRequest('/v1/locate', { body: '{"address":' }),
      runtime,
    );
    expect(badJson.status).toBe(400);
    expect(((await badJson.json()) as { error: { code: string } }).error.code).toBe('INVALID_JSON');

    const wrongShape = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { address: '1 Queen Street', extra: true } }),
      runtime,
    );
    expect(wrongShape.status).toBe(400);

    const empty = await handleLocateRequest(apiRequest('/v1/locate', { body: {} }), runtime);
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: { code: string } }).error.code).toBe(
      'ADDRESS_REQUIRED',
    );

    const tooLarge = await handleLocateRequest(
      apiRequest('/v1/locate', {
        body: { address: `1 Queen Street ${'x'.repeat(5000)}` },
      }),
      runtime,
    );
    expect(tooLarge.status).toBe(413);

    const html = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { address: '<script>alert(1)</script>' } }),
      runtime,
    );
    expect(html.status).toBe(400);
  });

  it('locates from browser coordinates and uses the reverse address for display', async () => {
    const { runtime, logs } = createTestRuntime({
      geocoder: new StaticGeocoder(new Error('address geocoding must not run')),
      reverseGeocoder: new StaticReverseGeocoder('1 Queen Street, Auckland Central, Auckland'),
    });
    const response = await handleLocateRequest(
      apiRequest('/v1/locate', {
        body: { location: { lat: -36.843387, lon: 174.766421 } },
      }),
      runtime,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      outcome: string;
      address: { input: string; matched: string; status: string };
      location: { lat: number; lon: number };
      zone: { id: string };
      repairers: Array<{ id: string }>;
    };
    expect(body.outcome).toBe('MATCHED');
    expect(body.address).toMatchObject({
      input: 'Current location',
      status: 'MATCHED',
      matched: '1 Queen Street, Auckland Central, Auckland',
    });
    expect(body.location).toEqual({ lat: -36.843387, lon: 174.766421 });
    expect(body.zone.id).toBe('CEN');
    expect(body.repairers.map((repairer) => repairer.id)).toEqual(['R005', 'R008', 'R006']);

    const combinedLogs = logs.join('\n');
    expect(combinedLogs).not.toContain('1 Queen Street');
    expect(combinedLogs).not.toContain('-36.843');
    expect(combinedLogs).not.toContain(CLIENT_IP);
  });

  it('rejects malformed and outside-New-Zealand location payloads', async () => {
    const { runtime } = createTestRuntime({
      reverseGeocoder: new StaticReverseGeocoder('1 Queen Street, Auckland Central, Auckland'),
    });

    const outside = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { location: { lat: 0, lon: 0 } } }),
      runtime,
    );
    expect(outside.status).toBe(400);
    expect(((await outside.json()) as { error: { code: string } }).error.code).toBe(
      'OUTSIDE_NEW_ZEALAND',
    );

    const invalid = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { location: { lat: 91, lon: 174 } } }),
      runtime,
    );
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_LOCATION',
    );

    const extraLocationField = await handleLocateRequest(
      apiRequest('/v1/locate', {
        body: { location: { lat: -36.84, lon: 174.76, altitude: 12 } },
      }),
      runtime,
    );
    expect(extraLocationField.status).toBe(400);

    const both = await handleLocateRequest(
      apiRequest('/v1/locate', {
        body: {
          address: '1 Queen Street, Auckland',
          location: { lat: -36.84, lon: 174.76 },
        },
      }),
      runtime,
    );
    expect(both.status).toBe(400);
    expect(((await both.json()) as { error: { code: string } }).error.code).toBe('INVALID_REQUEST');
  });

  it('rejects cross-origin calls and returns CORS headers only for allowed origins', async () => {
    const { runtime } = createTestRuntime({ geocoder: new StaticGeocoder(queen) });
    const denied = await handleLocateRequest(
      apiRequest('/v1/locate', {
        origin: 'https://evil.example',
        body: { address: '1 Queen Street, Auckland Central, Auckland' },
      }),
      runtime,
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();

    const allowed = await handleLocateRequest(
      apiRequest('/v1/locate', {
        origin: 'https://app.example.com',
        body: { address: '1 Queen Street, Auckland Central, Auckland' },
      }),
      runtime,
    );
    expect(allowed.status).toBe(403);

    const configured = createTestRuntime({
      geocoder: new StaticGeocoder(queen),
      config: { allowedOrigins: ['https://app.example.com'] },
    });
    const cors = await handleLocateRequest(
      apiRequest('/v1/locate', {
        origin: 'https://app.example.com',
        body: { address: '1 Queen Street, Auckland Central, Auckland' },
      }),
      configured.runtime,
    );
    expect(cors.status).toBe(200);
    expect(cors.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(cors.headers.get('vary')).toBe('Origin');

    // Amplify/CloudFront can rewrite the origin host. A browser same-origin
    // signal is sufficient and cannot be forged by cross-origin JavaScript.
    const rewrittenHost = await handleLocateRequest(
      apiRequest('/v1/locate', {
        headers: {
          'x-forwarded-host': 'internal-ssr.example',
          'sec-fetch-site': 'same-origin',
        },
        body: { address: '1 Queen Street, Auckland Central, Auckland' },
      }),
      runtime,
    );
    expect(rewrittenHost.status).toBe(200);
    expect(rewrittenHost.headers.get('access-control-allow-origin')).toBe(API_ORIGIN);

    const options = handleLocateOptionsRequest(
      apiRequest('/v1/locate', { method: 'OPTIONS' }),
      runtime,
    );
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-origin')).toBe(API_ORIGIN);
  });

  it('returns 405 for a GET on the locate endpoint', async () => {
    const { runtime } = createTestRuntime({ geocoder: new StaticGeocoder(queen) });
    const response = await handleLocateRequest(
      apiRequest('/v1/locate', { method: 'GET', body: undefined }),
      runtime,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toContain('POST');
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'METHOD_NOT_ALLOWED',
    );
  });

  it('enforces the per-IP token bucket with Retry-After', async () => {
    const limiter = new TokenBucketRateLimiter({
      requestsPerMinute: 30,
      burst: 1,
      now: () => 0,
    });
    const { runtime } = createTestRuntime({
      geocoder: new StaticGeocoder(queen),
      rateLimiter: limiter,
    });
    const first = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { address: '1 Queen Street, Auckland' } }),
      runtime,
    );
    expect(first.status).toBe(200);
    const second = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { address: '1 Queen Street, Auckland' } }),
      runtime,
    );
    expect(second.status).toBe(429);
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(((await second.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');

    const otherIp = await handleLocateRequest(
      apiRequest('/v1/locate', {
        ip: '203.0.113.11',
        body: { address: '1 Queen Street, Auckland' },
      }),
      runtime,
    );
    expect(otherIp.status).toBe(200);
  });

  it('maps geocoder failure to 503 and unexpected failure to a safe 500', async () => {
    const unavailable = createTestRuntime({
      geocoder: new StaticGeocoder(new GeocoderUnavailableError()),
    });
    const serviceDown = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { address: '1 Queen Street, Auckland' } }),
      unavailable.runtime,
    );
    expect(serviceDown.status).toBe(503);
    expect(((await serviceDown.json()) as { error: { code: string } }).error.code).toBe(
      'SERVICE_UNAVAILABLE',
    );
    expect(unavailable.logs.join('\n')).not.toContain('1 Queen Street');

    const broken = createTestRuntime({ geocoder: new StaticGeocoder(new Error('boom')) });
    const internal = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { address: '1 Queen Street, Auckland' } }),
      broken.runtime,
    );
    expect(internal.status).toBe(500);
    const body = (await internal.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).not.toContain('boom');
    expect(broken.logs.join('\n')).not.toContain('1 Queen Street');
  });

  it('returns 503 when the service has no dataset', async () => {
    const { runtime } = createTestRuntime({ dataset: null, datasetError: new Error('missing') });
    const response = await handleLocateRequest(
      apiRequest('/v1/locate', { body: { address: '1 Queen Street, Auckland' } }),
      runtime,
    );
    expect(response.status).toBe(503);
  });
});

describe('runtime clock', () => {
  it('uses the injected clock for health timestamps', async () => {
    const { runtime } = createTestRuntime({ now: testNow });
    const response = await handleHealthRequest(
      apiRequest('/v1/health', { method: 'GET' }),
      runtime,
    );
    const body = (await response.json()) as { time: string };
    expect(body.time).toBe(testNow.toISOString());
  });
});
