import path from 'node:path';
import type { AddressSuggestionProvider } from '@/lib/address-suggestions/types';
import type { Dataset } from '@/lib/domain/types';
import { loadDatasetFromDirectory } from '@/lib/domain/dataset';
import { createLocateService, type LocateService } from '@/lib/domain/locate';
import type { GeocodeResult, Geocoder, ReverseGeocoder } from '@/lib/geocoding/types';
import type { ApiRuntime } from '@/lib/server/runtime';
import { readConfig, type AppConfig } from '@/lib/server/config';
import { Logger } from '@/lib/server/logger';
import { TokenBucketRateLimiter, type RateLimiter } from '@/lib/server/rate-limiter';

export const testNow = new Date('2026-12-16T03:00:00Z');

export function loadTestDataset(): Dataset {
  return loadDatasetFromDirectory(path.resolve(process.cwd(), 'data'), testNow);
}

export class StaticGeocoder implements Geocoder {
  calls = 0;

  constructor(private readonly result: GeocodeResult | Error) {}

  async geocode(): Promise<GeocodeResult> {
    this.calls += 1;
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

export class StaticReverseGeocoder implements ReverseGeocoder {
  constructor(private readonly result: string | null | Error) {}

  async reverseGeocode(): Promise<string | null> {
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

export interface TestRuntimeOptions {
  dataset?: Dataset | null;
  datasetError?: Error | null;
  geocoder?: Geocoder;
  reverseGeocoder?: ReverseGeocoder;
  config?: Partial<AppConfig>;
  rateLimiter?: RateLimiter;
  suggestionRateLimiter?: RateLimiter;
  addressSuggestions?: AddressSuggestionProvider | null;
  now?: Date;
}

export interface TestRuntime {
  runtime: ApiRuntime;
  logs: string[];
  geocoder: Geocoder;
}

export function createTestRuntime(options: TestRuntimeOptions = {}): TestRuntime {
  const logs: string[] = [];
  const logger = new Logger('debug', { log: (line) => logs.push(line) });
  const dataset = options.dataset === undefined ? loadTestDataset() : options.dataset;
  const now = options.now ?? testNow;

  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'test',
    RATE_LIMIT_REQUESTS_PER_MINUTE: '600',
    RATE_LIMIT_BURST: '100',
    SUGGESTION_RATE_LIMIT_REQUESTS_PER_MINUTE: '600',
    SUGGESTION_RATE_LIMIT_BURST: '100',
    LOG_LEVEL: 'debug',
  };
  const baseConfig = readConfig(env);
  const config: AppConfig = { ...baseConfig, ...options.config };

  const geocoder =
    options.geocoder ??
    new StaticGeocoder({
      status: 'NOT_FOUND',
    });
  const service: LocateService | null =
    dataset === null
      ? null
      : createLocateService({
          dataset,
          geocoder,
          reverseGeocoder: options.reverseGeocoder,
          tieBreak: config.tieBreak,
          now: () => now,
        });

  return {
    logs,
    geocoder,
    runtime: {
      config,
      logger,
      rateLimiter:
        options.rateLimiter ??
        new TokenBucketRateLimiter({
          requestsPerMinute: config.rateLimitRequestsPerMinute,
          burst: config.rateLimitBurst,
        }),
      suggestionRateLimiter:
        options.suggestionRateLimiter ??
        new TokenBucketRateLimiter({
          requestsPerMinute: config.suggestionRateLimitRequestsPerMinute,
          burst: config.suggestionRateLimitBurst,
        }),
      addressSuggestions: options.addressSuggestions ?? null,
      dataset,
      datasetError: options.datasetError ?? null,
      service,
      version: 'test',
      now: () => now,
    },
  };
}
