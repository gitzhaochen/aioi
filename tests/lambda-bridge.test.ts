import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

interface NormalizedEvent {
  headers: Record<string, string>;
  body: string;
  rawPath: string;
  rawQueryString: string;
}

const require = createRequire(import.meta.url);
const bridge = require(path.resolve(process.cwd(), 'lambda', 'handler.cjs')) as {
  __test: { normalizeEvent: (event: unknown) => NormalizedEvent };
};

function event(overrides: Record<string, unknown> = {}): unknown {
  return {
    version: '2.0',
    rawPath: '/v1/locate',
    rawQueryString: '',
    headers: {
      Host: 'client-supplied.example',
      'X-Forwarded-Host': 'evil.example',
      'X-Forwarded-Proto': 'http',
      'X-Claim-Client-IP': '198.51.100.99',
      'Content-Type': 'application/json',
    },
    requestContext: {
      domainName: 'api-id.execute-api.ap-southeast-6.amazonaws.com',
      http: {
        method: 'POST',
        path: '/v1/locate',
        sourceIp: '203.0.113.10',
      },
    },
    body: null,
    isBase64Encoded: false,
    ...overrides,
  };
}

describe('API Gateway v2 bridge', () => {
  it('normalises GET bodies and lowercases incoming headers', () => {
    const normalized = bridge.__test.normalizeEvent(event());
    expect(normalized.body).toBe('');
    expect(normalized.rawPath).toBe('/v1/locate');
    expect(normalized.headers['content-type']).toBe('application/json');
  });

  it('replaces client-supplied trusted headers with API Gateway context values', () => {
    const normalized = bridge.__test.normalizeEvent(event());
    expect(normalized.headers['x-claim-client-ip']).toBe('203.0.113.10');
    expect(normalized.headers.host).toBe('api-id.execute-api.ap-southeast-6.amazonaws.com');
    expect(normalized.headers['x-forwarded-host']).toBe(
      'api-id.execute-api.ap-southeast-6.amazonaws.com',
    );
    expect(normalized.headers['x-forwarded-proto']).toBe('https');
  });

  it('preserves normal request headers and bodies', () => {
    const normalized = bridge.__test.normalizeEvent(
      event({
        headers: { 'content-type': 'application/json', 'User-Agent': 'curl/8' },
        body: '{"address":"1 Queen Street"}',
        rawPath: '/v1/locate',
        rawQueryString: 'a=1',
      }),
    );
    expect(normalized.headers['user-agent']).toBe('curl/8');
    expect(normalized.body).toBe('{"address":"1 Queen Street"}');
    expect(normalized.rawQueryString).toBe('a=1');
  });

  it('does not mutate non-v2 events', () => {
    const v1 = { version: '1.0', httpMethod: 'GET' };
    expect(bridge.__test.normalizeEvent(v1)).toBe(v1);
  });
});
