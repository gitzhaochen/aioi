export class DataFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DataFormatError';
  }
}

export class AppError extends Error {
  readonly httpStatus: number;
  readonly code: string;

  constructor(code: string, message: string, httpStatus: number) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class ValidationError extends AppError {
  constructor(code: string, message: string) {
    super(code, message, 400);
    this.name = 'ValidationError';
  }
}

export class GeocoderUnavailableError extends AppError {
  constructor(message = 'The address lookup service is temporarily unavailable.') {
    super('SERVICE_UNAVAILABLE', message, 503);
    this.name = 'GeocoderUnavailableError';
  }
}

export interface AddressSuggestionFailureDetails {
  upstreamStatus?: number | null;
  upstreamCode?: string | null;
}

export class AddressSuggestionUnavailableError extends AppError {
  readonly upstreamStatus: number | null;
  readonly upstreamCode: string | null;

  constructor(
    message = 'Address suggestions are temporarily unavailable.',
    details: AddressSuggestionFailureDetails = {},
  ) {
    super('SUGGESTIONS_UNAVAILABLE', message, 503);
    this.name = 'AddressSuggestionUnavailableError';
    this.upstreamStatus = details.upstreamStatus ?? null;
    this.upstreamCode = details.upstreamCode ?? null;
  }
}

export class PayloadTooLargeError extends AppError {
  constructor() {
    super('PAYLOAD_TOO_LARGE', 'The request body is too large.', 413);
    this.name = 'PayloadTooLargeError';
  }
}

export class UnsupportedMediaTypeError extends AppError {
  constructor() {
    super('UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.', 415);
    this.name = 'UnsupportedMediaTypeError';
  }
}
