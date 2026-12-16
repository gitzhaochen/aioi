import type { Dataset } from '../domain/types';
import { createLocateService, type LocateService } from '../domain/locate';
import { CachingGeocoder } from '../geocoding/cache';
import { LinzGeocoder } from '../geocoding/linz';
import { GooglePlacesAddressSuggestions } from '../address-suggestions/google';
import type { AddressSuggestionProvider } from '../address-suggestions/types';
import { readConfig, readGooglePlacesApiKey, type AppConfig } from './config';
import { loadBundledDataset } from './bundled-data';
import { Logger } from './logger';
import { TokenBucketRateLimiter, type RateLimiter } from './rate-limiter';

export interface ApiRuntime {
  config: AppConfig;
  logger: Logger;
  rateLimiter: RateLimiter;
  suggestionRateLimiter: RateLimiter;
  addressSuggestions: AddressSuggestionProvider | null;
  dataset: Dataset | null;
  datasetError: Error | null;
  service: LocateService | null;
  version: string;
  now: () => Date;
}

let runtime: ApiRuntime | null = null;

export function buildRuntime(env?: NodeJS.ProcessEnv): ApiRuntime {
  const config = readConfig(env);
  const placesApiKey = readGooglePlacesApiKey(env);
  const logger = new Logger(config.logLevel);
  const now = (): Date => new Date();
  let dataset: Dataset | null = null;
  let datasetError: Error | null = null;
  let service: LocateService | null = null;

  try {
    dataset = loadBundledDataset();
    const linz = new LinzGeocoder({ queryUrl: config.geocoderQueryUrl });
    const geocoder = new CachingGeocoder(linz);
    service = createLocateService({
      dataset,
      geocoder,
      reverseGeocoder: linz,
      tieBreak: config.tieBreak,
      now,
    });
  } catch (error) {
    datasetError = error instanceof Error ? error : new Error('Dataset unavailable');
    logger.error('dataset_unavailable', {
      errorName: datasetError.name,
      errorMessage: datasetError.message,
    });
  }

  return {
    config,
    logger,
    rateLimiter: new TokenBucketRateLimiter({
      requestsPerMinute: config.rateLimitRequestsPerMinute,
      burst: config.rateLimitBurst,
    }),
    suggestionRateLimiter: new TokenBucketRateLimiter({
      requestsPerMinute: config.suggestionRateLimitRequestsPerMinute,
      burst: config.suggestionRateLimitBurst,
    }),
    addressSuggestions: placesApiKey
      ? new GooglePlacesAddressSuggestions({ apiKey: placesApiKey })
      : null,
    dataset,
    datasetError,
    service,
    version: env?.APP_VERSION?.trim() || process.env.APP_VERSION?.trim() || 'dev',
    now,
  };
}

export function getRuntime(): ApiRuntime {
  if (runtime === null) runtime = buildRuntime();
  return runtime;
}

/** Tests use isolated runtimes; this resets the process-wide singleton. */
export function resetRuntimeForTests(): void {
  runtime = null;
}
