export type AddressValidationResult =
  { ok: true; value: string } | { ok: false; code: string; message: string };

const MAX_ADDRESS_LENGTH = 200;
const MIN_SUGGESTION_QUERY_LENGTH = 3;

/**
 * Request-level address validation. Deeper trust decisions (geocoder
 * confidence, ambiguity, NZ-only matching) belong to the locate service; this
 * function only rejects input that is clearly not a safe address string.
 */
export function validateAddressInput(raw: unknown): AddressValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, code: 'ADDRESS_REQUIRED', message: 'Address must be a string.' };
  }
  if (/\p{Cc}/u.test(raw)) {
    return {
      ok: false,
      code: 'INVALID_ADDRESS',
      message: 'Address must not contain control characters.',
    };
  }
  const value = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (value.length === 0) {
    return { ok: false, code: 'ADDRESS_REQUIRED', message: 'Enter a street address.' };
  }
  if (value.length > MAX_ADDRESS_LENGTH) {
    return {
      ok: false,
      code: 'ADDRESS_TOO_LONG',
      message: `Address must be ${MAX_ADDRESS_LENGTH} characters or fewer.`,
    };
  }
  if (!/\p{L}/u.test(value)) {
    return { ok: false, code: 'INVALID_ADDRESS', message: 'Enter a valid street address.' };
  }
  if (/[<>]/.test(value)) {
    return {
      ok: false,
      code: 'INVALID_ADDRESS',
      message: 'Address must not contain angle brackets.',
    };
  }
  return { ok: true, value };
}

/**
 * Autocomplete queries are partial addresses, so they use the same character
 * safety rules but a minimum length to avoid a Google Places request for every
 * first keystroke.
 */
export function validateSuggestionQuery(raw: unknown): AddressValidationResult {
  const base = validateAddressInput(raw);
  if (!base.ok) return base;
  if (base.value.length < MIN_SUGGESTION_QUERY_LENGTH) {
    return {
      ok: false,
      code: 'QUERY_TOO_SHORT',
      message: `Type at least ${MIN_SUGGESTION_QUERY_LENGTH} characters for address suggestions.`,
    };
  }
  return base;
}
