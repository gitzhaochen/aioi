import type { ZoneTieBreak } from '../domain/types';
import { DEFAULT_LINZ_QUERY_URL } from '../geocoding/linz';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppConfig {
  tieBreak: ZoneTieBreak;
  allowedOrigins: string[];
  rateLimitRequestsPerMinute: number;
  rateLimitBurst: number;
  suggestionRateLimitRequestsPerMinute: number;
  suggestionRateLimitBurst: number;
  geocoderQueryUrl: string;
  logLevel: LogLevel;
  googleMapsApiKey: string | null;
  placeAutocompleteEnabled: boolean;
}

/**
 * These values are referenced statically so Next can inline them at build time.
 * Amplify Hosting does not automatically expose console environment variables
 * to Next.js server components at runtime; next.config.ts also writes the same
 * values into its `env` block. Changing them therefore needs a rebuild/redeploy.
 * They are non-secret configuration (the browser map key is browser-visible).
 */
const buildTimeEnv: NodeJS.ProcessEnv = {
  NODE_ENV: process.env.NODE_ENV,
  GOOGLE_MAPS_EMBED_API_KEY: process.env.GOOGLE_MAPS_EMBED_API_KEY,
  GOOGLE_MAPS_JS_API_KEY: process.env.GOOGLE_MAPS_JS_API_KEY,
  GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY,
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  ZONE_TIE_BREAK: process.env.ZONE_TIE_BREAK,
  RATE_LIMIT_REQUESTS_PER_MINUTE: process.env.RATE_LIMIT_REQUESTS_PER_MINUTE,
  RATE_LIMIT_BURST: process.env.RATE_LIMIT_BURST,
  SUGGESTION_RATE_LIMIT_REQUESTS_PER_MINUTE: process.env.SUGGESTION_RATE_LIMIT_REQUESTS_PER_MINUTE,
  SUGGESTION_RATE_LIMIT_BURST: process.env.SUGGESTION_RATE_LIMIT_BURST,
  LINZ_ADDRESS_QUERY_URL: process.env.LINZ_ADDRESS_QUERY_URL,
  LOG_LEVEL: process.env.LOG_LEVEL,
};

function parseTieBreak(value: string | undefined): ZoneTieBreak {
  if (value === 'zone-id' || value === 'document-order' || value === 'area') return value;
  return 'area';
}

function parseLogLevel(value: string | undefined): LogLevel {
  if (value === 'debug' || value === 'info' || value === 'warn' || value === 'error') return value;
  return 'info';
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return parsed;
}

export function parseAllowedOrigins(value: string | undefined): string[] {
  if (!value) return [];
  const origins: string[] = [];
  for (const part of value.split(',')) {
    const candidate = part.trim().replace(/\/+$/, '');
    if (candidate.length === 0 || candidate === '*') continue;
    try {
      const url = new URL(candidate);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') continue;
      if (url.origin !== candidate) continue;
      origins.push(url.origin);
    } catch {
      // Ignore malformed entries rather than widening CORS accidentally.
    }
  }
  return [...new Set(origins)];
}

export function readConfig(env: NodeJS.ProcessEnv = buildTimeEnv): AppConfig {
  return {
    tieBreak: parseTieBreak(env.ZONE_TIE_BREAK),
    allowedOrigins: parseAllowedOrigins(env.ALLOWED_ORIGINS),
    rateLimitRequestsPerMinute: parsePositiveInteger(env.RATE_LIMIT_REQUESTS_PER_MINUTE, 30),
    rateLimitBurst: parsePositiveInteger(env.RATE_LIMIT_BURST, 10),
    suggestionRateLimitRequestsPerMinute: parsePositiveInteger(
      env.SUGGESTION_RATE_LIMIT_REQUESTS_PER_MINUTE,
      60,
    ),
    suggestionRateLimitBurst: parsePositiveInteger(env.SUGGESTION_RATE_LIMIT_BURST, 20),
    geocoderQueryUrl: env.LINZ_ADDRESS_QUERY_URL?.trim() || DEFAULT_LINZ_QUERY_URL,
    logLevel: parseLogLevel(env.LOG_LEVEL),
    googleMapsApiKey:
      env.GOOGLE_MAPS_JS_API_KEY?.trim() || env.GOOGLE_MAPS_EMBED_API_KEY?.trim() || null,
    placeAutocompleteEnabled: Boolean(env.GOOGLE_PLACES_API_KEY?.trim()),
  };
}

/**
 * Server-only Places key for address suggestions. Never add this value to the
 * AppConfig object or pass it to a client component.
 */
export function readGooglePlacesApiKey(env: NodeJS.ProcessEnv = buildTimeEnv): string | null {
  return env.GOOGLE_PLACES_API_KEY?.trim() || null;
}
