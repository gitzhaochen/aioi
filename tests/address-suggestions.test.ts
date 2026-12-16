import { describe, expect, it, vi } from 'vitest';
import { GooglePlacesAddressSuggestions } from '@/lib/address-suggestions/google';
import type { AddressSuggestion, AddressSuggestionProvider } from '@/lib/address-suggestions/types';
import { AddressSuggestionUnavailableError } from '@/lib/domain/errors';
import {
  handleAddressSuggestionsMethodNotAllowedRequest,
  handleAddressSuggestionsOptionsRequest,
  handleAddressSuggestionsRequest,
} from '@/lib/server/handlers';
import { readConfig } from '@/lib/server/config';
import { TokenBucketRateLimiter } from '@/lib/server/rate-limiter';
import { createTestRuntime } from './helpers';

const API_ORIGIN = 'https://api.example.com';
const CLIENT_IP = '203.0.113.10';
const suggestions: AddressSuggestion[] = [
  {
    placeId: 'place-1',
    label: '1 Queen Street, Auckland Central, Auckland 1010, New Zealand',
    primaryText: '1 Queen Street',
    secondaryText: 'Auckland Central, Auckland 1010, New Zealand',
  },
  {
    placeId: 'place-2',
    label: '2 Queen Street, Auckland Central, Auckland 1010, New Zealand',
    primaryText: '2 Queen Street',
    secondaryText: 'Auckland Central, Auckland 1010, New Zealand',
  },
];

class StaticSuggestionProvider implements AddressSuggestionProvider {
  calls: string[] = [];

  constructor(private readonly result: AddressSuggestion[] | Error) {}

  async suggest(query: string): Promise<AddressSuggestion[]> {
    this.calls.push(query);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

function suggestionRequest(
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

describe('Google Places address suggestions', () => {
  it('calls Places Autocomplete server-side and maps enumerated predictions', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          suggestions: [
            {
              placePrediction: {
                placeId: 'place-1',
                text: { text: suggestions[0]!.label },
                structuredFormat: {
                  mainText: { text: '1 Queen Street' },
                  secondaryText: { text: 'Auckland Central, Auckland 1010, New Zealand' },
                },
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const provider = new GooglePlacesAddressSuggestions({
      apiKey: 'server-secret',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const result = await provider.suggest('1 Queen Str');
    expect(result).toEqual([suggestions[0]]);
    expect(capturedUrl).toBe('https://places.googleapis.com/v1/places:autocomplete');
    expect(capturedInit?.method).toBe('POST');
    expect(capturedInit?.headers).toMatchObject({
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': 'server-secret',
    });
    expect(JSON.parse(String(capturedInit?.body))).toEqual({
      input: '1 Queen Str',
      languageCode: 'en',
      includedRegionCodes: ['nz'],
      includedPrimaryTypes: ['street_address', 'premise', 'subpremise', 'route'],
      includeQueryPredictions: false,
    });
    expect(capturedUrl).not.toContain('server-secret');
  });

  it('filters query predictions, removes duplicates and caps the list', async () => {
    const predictions = Array.from({ length: 6 }, (_, index) => ({
      placePrediction: {
        placeId: `place-${index}`,
        text: { text: `${index + 1} Queen Street, Auckland, New Zealand` },
        structuredFormat: {
          mainText: { text: `${index + 1} Queen Street` },
          secondaryText: { text: 'Auckland, New Zealand' },
        },
      },
    }));
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            suggestions: [
              { queryPrediction: { text: { text: 'queen street' } } },
              predictions[0],
              predictions[0],
              { placePrediction: { text: { text: 'No id' } } },
              ...predictions.slice(1),
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    const provider = new GooglePlacesAddressSuggestions({
      apiKey: 'server-secret',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const result = await provider.suggest('Queen Street');
    expect(result).toHaveLength(5);
    expect(result.map((item) => item.placeId)).toEqual([
      'place-0',
      'place-1',
      'place-2',
      'place-3',
      'place-4',
    ]);
  });

  it('maps Google failures to a safe suggestions error', async () => {
    const rejected = new GooglePlacesAddressSuggestions({
      apiKey: 'server-secret',
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }), {
            status: 403,
          }),
      ) as unknown as typeof fetch,
    });
    const rejection = await rejected.suggest('1 Queen Street').catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(AddressSuggestionUnavailableError);
    const rejectedError = rejection as AddressSuggestionUnavailableError;
    expect(rejectedError.upstreamStatus).toBe(403);
    expect(rejectedError.upstreamCode).toBe('PERMISSION_DENIED');

    const malformed = new GooglePlacesAddressSuggestions({
      apiKey: 'server-secret',
      fetchImpl: vi.fn(
        async () => new Response('not-json', { status: 200 }),
      ) as unknown as typeof fetch,
    });
    const malformedRejection = await malformed
      .suggest('1 Queen Street')
      .catch((error: unknown) => error);
    expect(malformedRejection).toBeInstanceOf(AddressSuggestionUnavailableError);
    expect((malformedRejection as AddressSuggestionUnavailableError).upstreamCode).toBe(
      'INVALID_RESPONSE',
    );

    const offline = new GooglePlacesAddressSuggestions({
      apiKey: 'server-secret',
      fetchImpl: vi.fn(async () => {
        throw new Error('socket closed');
      }) as unknown as typeof fetch,
    });
    const offlineRejection = await offline
      .suggest('1 Queen Street')
      .catch((error: unknown) => error);
    expect(offlineRejection).toBeInstanceOf(AddressSuggestionUnavailableError);
    expect((offlineRejection as AddressSuggestionUnavailableError).upstreamCode).toBe(
      'NETWORK_ERROR',
    );
  });
});

describe('address suggestions endpoint', () => {
  it('returns enumerated addresses and logs neither the query nor the key', async () => {
    const provider = new StaticSuggestionProvider(suggestions);
    const { runtime, logs } = createTestRuntime({ addressSuggestions: provider });
    const response = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: { query: '  1 Queen Str  ' } }),
      runtime,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe(API_ORIGIN);
    expect(await response.json()).toEqual({
      requestId: response.headers.get('x-request-id'),
      suggestions,
    });
    expect(provider.calls).toEqual(['1 Queen Str']);
    const combinedLogs = logs.join('\n');
    expect(combinedLogs).not.toContain('1 Queen Str');
    expect(combinedLogs).not.toContain('server-secret');
    expect(combinedLogs).toContain('address_suggestions_completed');
  });

  it('rejects malformed queries without calling Google', async () => {
    const provider = new StaticSuggestionProvider(suggestions);
    const { runtime } = createTestRuntime({ addressSuggestions: provider });

    const tooShort = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: { query: 'a' } }),
      runtime,
    );
    expect(tooShort.status).toBe(400);
    expect(((await tooShort.json()) as { error: { code: string } }).error.code).toBe(
      'QUERY_TOO_SHORT',
    );

    const missing = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: {} }),
      runtime,
    );
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe(
      'ADDRESS_REQUIRED',
    );

    const extra = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', {
        body: { query: '1 Queen Street', address: 'extra' },
      }),
      runtime,
    );
    expect(extra.status).toBe(400);

    const wrongType = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', {
        body: { query: '1 Queen Street' },
        headers: { 'content-type': 'text/plain' },
      }),
      runtime,
    );
    expect(wrongType.status).toBe(415);

    const tooLarge = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', {
        body: { query: `1 Queen Street ${'x'.repeat(5000)}` },
      }),
      runtime,
    );
    expect(tooLarge.status).toBe(413);

    const badJson = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: '{"query":' }),
      runtime,
    );
    expect(badJson.status).toBe(400);
    expect(((await badJson.json()) as { error: { code: string } }).error.code).toBe('INVALID_JSON');

    expect(provider.calls).toHaveLength(0);
  });

  it('has a separate per-IP rate limit', async () => {
    const provider = new StaticSuggestionProvider(suggestions);
    const limiter = new TokenBucketRateLimiter({
      requestsPerMinute: 60,
      burst: 1,
      now: () => 0,
    });
    const { runtime } = createTestRuntime({
      addressSuggestions: provider,
      suggestionRateLimiter: limiter,
    });
    const first = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: { query: '1 Queen Street' } }),
      runtime,
    );
    expect(first.status).toBe(200);
    const second = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: { query: '1 Queen Street' } }),
      runtime,
    );
    expect(second.status).toBe(429);
    expect(Number(second.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    const otherIp = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', {
        ip: '203.0.113.11',
        body: { query: '1 Queen Street' },
      }),
      runtime,
    );
    expect(otherIp.status).toBe(200);
  });

  it('maps an unavailable provider safely and returns 500 for unexpected failures', async () => {
    const unavailable = createTestRuntime({
      addressSuggestions: new StaticSuggestionProvider(
        new AddressSuggestionUnavailableError(undefined, {
          upstreamStatus: 403,
          upstreamCode: 'PERMISSION_DENIED',
        }),
      ),
    });
    const response = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: { query: '1 Queen Street' } }),
      unavailable.runtime,
    );
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'SUGGESTIONS_UNAVAILABLE',
    );
    expect(unavailable.logs.join('\n')).not.toContain('1 Queen Street');
    expect(unavailable.logs.join('\n')).toContain('"upstreamStatus":403');
    expect(unavailable.logs.join('\n')).toContain('"upstreamCode":"PERMISSION_DENIED"');

    const disabled = createTestRuntime();
    const disabledResponse = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: { query: '1 Queen Street' } }),
      disabled.runtime,
    );
    expect(disabledResponse.status).toBe(503);

    const broken = createTestRuntime({
      addressSuggestions: new StaticSuggestionProvider(new Error('boom')),
    });
    const internal = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { body: { query: '1 Queen Street' } }),
      broken.runtime,
    );
    expect(internal.status).toBe(500);
    const body = (await internal.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).not.toContain('boom');
    expect(broken.logs.join('\n')).not.toContain('1 Queen Street');
  });

  it('answers options and rejects non-POST methods', async () => {
    const { runtime } = createTestRuntime({
      addressSuggestions: new StaticSuggestionProvider(suggestions),
    });
    const options = handleAddressSuggestionsOptionsRequest(
      suggestionRequest('/v1/address-suggestions', { method: 'OPTIONS' }),
      runtime,
    );
    expect(options.status).toBe(204);
    expect(options.headers.get('access-control-allow-origin')).toBe(API_ORIGIN);

    const get = await handleAddressSuggestionsRequest(
      suggestionRequest('/v1/address-suggestions', { method: 'GET', body: undefined }),
      runtime,
    );
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toContain('POST');

    const directGet = handleAddressSuggestionsMethodNotAllowedRequest(
      suggestionRequest('/v1/address-suggestions', { method: 'GET', body: undefined }),
      runtime,
    );
    expect(directGet.status).toBe(405);
  });

  it('keeps the Places key out of the serialisable app config', () => {
    const config = readConfig({ NODE_ENV: 'test', GOOGLE_PLACES_API_KEY: 'server-secret' });
    expect(config.placeAutocompleteEnabled).toBe(true);
    expect(JSON.stringify(config)).not.toContain('server-secret');
  });

  it('prefers the Maps JavaScript key and falls back to the legacy map key', () => {
    expect(
      readConfig({
        NODE_ENV: 'test',
        GOOGLE_MAPS_JS_API_KEY: 'new-map-key',
        GOOGLE_MAPS_EMBED_API_KEY: 'old-map-key',
      }).googleMapsApiKey,
    ).toBe('new-map-key');
    expect(
      readConfig({ NODE_ENV: 'test', GOOGLE_MAPS_EMBED_API_KEY: 'old-map-key' }).googleMapsApiKey,
    ).toBe('old-map-key');
    expect(readConfig({ NODE_ENV: 'test' }).googleMapsApiKey).toBeNull();
  });
});
