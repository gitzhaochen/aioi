import path from 'node:path';
import type { ZoneTieBreak } from '../domain/types';
import { DEFAULT_LINZ_QUERY_URL } from '../geocoding/linz';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AppConfig {
  tieBreak: ZoneTieBreak;
  allowedOrigins: string[];
  rateLimitRequestsPerMinute: number;
  rateLimitBurst: number;
  geocoderQueryUrl: string;
  logLevel: LogLevel;
  dataDir: string;
  googleMapsEmbedApiKey: string | null;
}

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

export function readConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    tieBreak: parseTieBreak(env.ZONE_TIE_BREAK),
    allowedOrigins: parseAllowedOrigins(env.ALLOWED_ORIGINS),
    rateLimitRequestsPerMinute: parsePositiveInteger(env.RATE_LIMIT_REQUESTS_PER_MINUTE, 30),
    rateLimitBurst: parsePositiveInteger(env.RATE_LIMIT_BURST, 10),
    geocoderQueryUrl: env.LINZ_ADDRESS_QUERY_URL?.trim() || DEFAULT_LINZ_QUERY_URL,
    logLevel: parseLogLevel(env.LOG_LEVEL),
    dataDir: env.DATA_DIR?.trim() || path.join(process.cwd(), 'data'),
    googleMapsEmbedApiKey: env.GOOGLE_MAPS_EMBED_API_KEY?.trim() || null,
  };
}
