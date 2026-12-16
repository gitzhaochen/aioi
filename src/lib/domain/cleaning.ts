import type { RepairerStatus } from './types';

export interface SanitizedText {
  value: string;
  changed: boolean;
}

/**
 * Names come from a business CSV/GeoJSON feed and are plain text. Strip markup
 * and control characters as defence in depth, then cap length. Output is still
 * escaped by React / JSON encoding; we never render data as HTML.
 */
export function sanitizeDisplayText(input: string, maxLength = 120): SanitizedText {
  const original = input;
  let value = input.normalize('NFC');

  // Drop script/style contents rather than leaving the JavaScript as visible text.
  value = value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
  value = value.replace(/<!--[\s\S]*?-->/g, ' ');

  // Strip tags (including malformed/partial ones) until stable, then neutralise
  // any angle brackets that were not part of a tag.
  let previous = '';
  let passes = 0;
  while (value !== previous && passes < 10) {
    previous = value;
    value = value.replace(/<[^>]*>/g, ' ');
    passes += 1;
  }
  value = value.replace(/[<>]/g, ' ');

  value = value
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\p{Cf}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (value.length > maxLength) {
    value = `${value.slice(0, maxLength - 1).trimEnd()}…`;
  }

  return { value, changed: value !== original };
}

export function normalizeIdentifier(value: string): string {
  return value.trim().toUpperCase();
}

export function normalizeRepairerStatus(value: string): RepairerStatus {
  const normalized = value.trim().toUpperCase();
  if (normalized === 'ACTIVE') return 'ACTIVE';
  if (normalized === 'SUSPENDED') return 'SUSPENDED';
  return 'UNKNOWN';
}

export function normalizeZoneIdList(value: string): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const part of value.split('|')) {
    const id = normalizeIdentifier(part);
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export function parseFiniteNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseNonNegativeInteger(value: string | undefined): number | null {
  const parsed = parseFiniteNumber(value);
  if (parsed === null || !Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}
