export interface NormalizedAddress {
  /** Original-ish address used for the exact lookup, ASCII and comma-separated. */
  ascii: string;
  segments: string[];
  tokens: string[];
  /** Punctuation-free token key. Used for exact comparison and cache keys. */
  compact: string;
  /** Street-level prefix used to retrieve plausible candidates. */
  prefix: string;
  /** Suburb/city tokens used to narrow candidate retrieval. */
  additionalTokens: string[];
}

function asciiUpper(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[’‘]/g, "'")
    .replace(/[–—]/g, '-')
    .toUpperCase();
}

function tokensOf(value: string): string[] {
  return value
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/**
 * Strip a trailing country name and NZ postcode, then build the variants used
 * by the lookup. This is deliberately conservative: we never invent street
 * components, so a partial input stays partial and ends up as AMBIGUOUS.
 */
export function normalizeAddress(input: string): NormalizedAddress {
  let text = asciiUpper(input).trim();

  // Google Places labels a city's central business district as "<city> CBD"
  // (for example "Auckland CBD"), while LINZ uses "<city> Central". Normalise
  // the alias so a selected autocomplete label still resolves through LINZ.
  text = text.replace(/\bCBD\b/g, 'CENTRAL');

  // Remove a trailing country label, with or without a separating comma.
  text = text.replace(/\s*,?\s*(?:NEW\s+ZEALAND|NZ)\s*$/i, '').trim();

  // Remove a trailing four-digit NZ postcode from the last comma segment.
  let rawSegments = text.split(',');
  if (rawSegments.length > 0) {
    const last = rawSegments[rawSegments.length - 1]!.trim();
    if (/^\d{4}$/.test(last)) {
      rawSegments = rawSegments.slice(0, -1);
    } else if (/\s\d{4}$/.test(last)) {
      rawSegments[rawSegments.length - 1] = last.replace(/\s\d{4}$/, '').trim();
    }
  }
  let segments = rawSegments.map((segment) => segment.replace(/\s+/g, ' ').trim()).filter(Boolean);

  // With no commas, remove an obvious trailing postcode but never a short
  // address such as "1000 Queen Street".
  if (segments.length === 1) {
    const tokens = tokensOf(segments[0]!);
    if (tokens.length >= 5 && /^\d{4}$/.test(tokens[tokens.length - 1]!)) {
      segments = [tokens.slice(0, -1).join(' ')];
    }
  }

  // Keep only characters that occur in the address feed, and never let input
  // supply wildcards for the LIKE query.
  segments = segments
    .map((segment) =>
      segment
        .replace(/[%_\\;]/g, ' ')
        .replace(/[^A-Z0-9\s,'./&()#:-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);

  const ascii = segments.join(', ');
  const tokens = tokensOf(ascii);
  const compact = tokens.join(' ');

  let prefix: string;
  let additionalTokens: string[];
  if (segments.length >= 2) {
    prefix = segments[0]!;
    additionalTokens = tokensOf(segments.slice(1).join(' '));
  } else {
    prefix = tokens.slice(0, Math.min(3, tokens.length)).join(' ');
    additionalTokens = tokens.slice(3);
  }

  return {
    ascii,
    segments,
    tokens,
    compact,
    prefix,
    additionalTokens: [...new Set(additionalTokens.filter((token) => token.length >= 2))],
  };
}

export function compactAddressTokens(address: string): string[] {
  return tokensOf(asciiUpper(address));
}

export function tokenSimilarity(inputTokens: string[], candidateTokens: string[]): number {
  const inputSet = new Set(inputTokens);
  const candidateSet = new Set(candidateTokens);
  if (inputSet.size === 0 || candidateSet.size === 0) return 0;

  let overlap = 0;
  for (const token of inputSet) {
    if (candidateSet.has(token)) overlap += 1;
  }
  const dice = (2 * overlap) / (inputSet.size + candidateSet.size);
  const coverage = overlap / inputSet.size;
  return Math.max(0, Math.min(1, 0.6 * coverage + 0.4 * dice));
}

/** ArcGIS REST uses SQL string literals; only single quotes need doubling. */
export function sqlLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
