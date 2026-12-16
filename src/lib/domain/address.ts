export type AddressValidationResult =
  { ok: true; value: string } | { ok: false; code: string; message: string };

const MAX_ADDRESS_LENGTH = 200;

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
