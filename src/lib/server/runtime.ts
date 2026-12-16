import type { Dataset } from '../domain/types';
import { loadDatasetFromDirectory } from '../domain/dataset';
import { createLocateService, type LocateService } from '../domain/locate';
import { CachingGeocoder } from '../geocoding/cache';
import { LinzGeocoder } from '../geocoding/linz';
import { readConfig, type AppConfig } from './config';
import { Logger } from './logger';
import { TokenBucketRateLimiter, type RateLimiter } from './rate-limiter';

export interface ApiRuntime {
  config: AppConfig;
  logger: Logger;
  rateLimiter: RateLimiter;
  dataset: Dataset | null;
  datasetError: Error | null;
  service: LocateService | null;
  version: string;
  now: () => Date;
}

let runtime: ApiRuntime | null = null;

export function buildRuntime(env: NodeJS.ProcessEnv = process.env): ApiRuntime {
  const config = readConfig(env);
  const logger = new Logger(config.logLevel);
  const now = (): Date => new Date();
  let dataset: Dataset | null = null;
  let datasetError: Error | null = null;
  let service: LocateService | null = null;

  try {
    dataset = loadDatasetFromDirectory(config.dataDir);
    const geocoder = new CachingGeocoder(new LinzGeocoder({ queryUrl: config.geocoderQueryUrl }));
    service = createLocateService({
      dataset,
      geocoder,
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
    dataset,
    datasetError,
    service,
    version: env.APP_VERSION?.trim() || 'dev',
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
