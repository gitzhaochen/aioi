import { randomUUID } from 'node:crypto';
import type { AddressSuggestionsResponse, HealthResponse, LocateResponse } from '../api-types';
import {
  AppError,
  AddressSuggestionUnavailableError,
  PayloadTooLargeError,
  UnsupportedMediaTypeError,
  ValidationError,
} from '../domain/errors';
import { countIssuesBySeverity } from '../domain/dataset';
import {
  validateAddressInput,
  validateLocationInput,
  validateSuggestionQuery,
} from '../domain/address';
import { isRecord } from '../domain/guards';
import type { LocateResult } from '../domain/locate';
import type { ApiRuntime } from './runtime';
import { getRuntime } from './runtime';
import { apiSecurityHeaders, corsHeaders, decideOrigin, getClientIp } from './cors';

const MAX_BODY_BYTES = 4096;
const ALLOWED_LOCATE_METHODS = 'POST, OPTIONS';
const ALLOWED_HEALTH_METHODS = 'GET, OPTIONS';
const ALLOWED_SUGGESTION_METHODS = 'POST, OPTIONS';

function jsonResponse(
  request: Request,
  requestId: string,
  origin: string | null,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = new Headers();
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('x-request-id', requestId);
  for (const [key, value] of Object.entries(apiSecurityHeaders(request))) {
    headers.set(key, value);
  }
  for (const [key, value] of Object.entries(corsHeaders(origin))) {
    headers.set(key, value);
  }
  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function errorBody(requestId: string, code: string, message: string): unknown {
  return { error: { code, message }, requestId };
}

function durationMs(startedAt: number): number {
  return Math.round((performance.now() - startedAt) * 10) / 10;
}

async function readLimitedText(request: Request, maxBytes: number): Promise<string> {
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new PayloadTooLargeError();
  }
  if (!request.body) return '';

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const contentType = (request.headers.get('content-type') ?? '')
    .split(';')[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== 'application/json') {
    throw new UnsupportedMediaTypeError();
  }

  const text = await readLimitedText(request, MAX_BODY_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }
  if (!isRecord(parsed)) {
    throw new AppError('INVALID_REQUEST', 'Request body must be a JSON object.', 400);
  }
  return parsed;
}

async function readSingleFieldJson(request: Request, field: string): Promise<unknown> {
  const parsed = await readJsonObject(request);
  if (Object.keys(parsed).some((key) => key !== field)) {
    throw new AppError('INVALID_REQUEST', `Only the "${field}" field is accepted.`, 400);
  }
  return parsed[field];
}

function rejectsOrigin(
  request: Request,
  runtime: ApiRuntime,
  requestId: string,
  startedAt: number,
): Response | null {
  const decision = decideOrigin(request, runtime.config.allowedOrigins);
  if (decision.allowed) return null;
  runtime.logger.warn('request_origin_rejected', {
    requestId,
    route: new URL(request.url).pathname,
    durationMs: durationMs(startedAt),
  });
  return jsonResponse(
    request,
    requestId,
    null,
    403,
    errorBody(requestId, 'ORIGIN_NOT_ALLOWED', 'This origin is not allowed to call the API.'),
  );
}

function methodNotAllowedResponse(
  request: Request,
  runtime: ApiRuntime,
  requestId: string,
  allowedMethods: string,
): Response {
  const rejection = rejectsOrigin(request, runtime, requestId, performance.now());
  if (rejection) return rejection;
  const origin = decideOrigin(request, runtime.config.allowedOrigins).origin;
  return jsonResponse(
    request,
    requestId,
    origin,
    405,
    errorBody(requestId, 'METHOD_NOT_ALLOWED', 'This method is not allowed for this endpoint.'),
    { allow: allowedMethods },
  );
}

export async function handleLocateRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Promise<Response> {
  const requestId = randomUUID();
  const startedAt = performance.now();

  const rejection = rejectsOrigin(request, runtime, requestId, startedAt);
  if (rejection) return rejection;
  const origin = decideOrigin(request, runtime.config.allowedOrigins).origin;

  if (request.method !== 'POST') {
    return jsonResponse(
      request,
      requestId,
      origin,
      405,
      errorBody(requestId, 'METHOD_NOT_ALLOWED', 'Use POST for this endpoint.'),
      { allow: 'POST, OPTIONS' },
    );
  }

  try {
    const rateLimit = runtime.rateLimiter.consume(getClientIp(request));
    if (!rateLimit.allowed) {
      runtime.logger.warn('locate_rate_limited', {
        requestId,
        statusCode: 429,
        retryAfterSeconds: rateLimit.retryAfterSeconds,
        durationMs: durationMs(startedAt),
      });
      return jsonResponse(
        request,
        requestId,
        origin,
        429,
        errorBody(requestId, 'RATE_LIMITED', 'Too many requests. Please try again shortly.'),
        { 'retry-after': String(rateLimit.retryAfterSeconds) },
      );
    }

    if (!runtime.service) {
      throw new AppError(
        'SERVICE_UNAVAILABLE',
        'The service is temporarily unavailable. Please try again shortly.',
        503,
      );
    }

    const parsed = await readJsonObject(request);
    const keys = Object.keys(parsed);
    if (keys.some((key) => key !== 'address' && key !== 'location')) {
      throw new AppError('INVALID_REQUEST', 'Only "address" or "location" is accepted.', 400);
    }
    const hasAddress = Object.prototype.hasOwnProperty.call(parsed, 'address');
    const hasLocation = Object.prototype.hasOwnProperty.call(parsed, 'location');
    if (hasAddress && hasLocation) {
      throw new AppError('INVALID_REQUEST', 'Provide exactly one of "address" or "location".', 400);
    }

    let result: LocateResult;
    if (hasLocation) {
      const validation = validateLocationInput(parsed.location);
      if (!validation.ok) {
        throw new ValidationError(validation.code, validation.message);
      }
      result = await runtime.service.locateAt(validation.value);
    } else {
      const validation = validateAddressInput(parsed.address);
      if (!validation.ok) {
        throw new ValidationError(validation.code, validation.message);
      }
      result = await runtime.service.locate(validation.value);
    }
    runtime.logger.info('locate_completed', {
      requestId,
      statusCode: 200,
      outcome: result.body.outcome,
      ...result.meta,
      durationMs: durationMs(startedAt),
    });

    const body: LocateResponse = { ...result.body, requestId };
    return jsonResponse(request, requestId, origin, 200, body);
  } catch (error) {
    if (error instanceof AppError) {
      const fields = {
        requestId,
        statusCode: error.httpStatus,
        code: error.code,
        durationMs: durationMs(startedAt),
      };
      if (error.httpStatus >= 500) runtime.logger.error('locate_failed', fields);
      else runtime.logger.warn('locate_rejected', fields);
      return jsonResponse(
        request,
        requestId,
        origin,
        error.httpStatus,
        errorBody(requestId, error.code, error.message),
      );
    }

    runtime.logger.error('locate_internal_error', {
      requestId,
      statusCode: 500,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      durationMs: durationMs(startedAt),
    });
    return jsonResponse(
      request,
      requestId,
      origin,
      500,
      errorBody(requestId, 'INTERNAL_ERROR', 'An unexpected error occurred.'),
    );
  }
}

export async function handleAddressSuggestionsRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Promise<Response> {
  const requestId = randomUUID();
  const startedAt = performance.now();

  const rejection = rejectsOrigin(request, runtime, requestId, startedAt);
  if (rejection) return rejection;
  const origin = decideOrigin(request, runtime.config.allowedOrigins).origin;

  if (request.method !== 'POST') {
    return methodNotAllowedResponse(request, runtime, requestId, ALLOWED_SUGGESTION_METHODS);
  }

  if (!runtime.addressSuggestions) {
    runtime.logger.warn('address_suggestions_unavailable', {
      requestId,
      durationMs: durationMs(startedAt),
    });
    return jsonResponse(
      request,
      requestId,
      origin,
      503,
      errorBody(
        requestId,
        'SUGGESTIONS_UNAVAILABLE',
        'Address suggestions are not available. Enter the address manually.',
      ),
    );
  }

  try {
    const rateLimit = runtime.suggestionRateLimiter.consume(getClientIp(request));
    if (!rateLimit.allowed) {
      runtime.logger.warn('address_suggestions_rate_limited', {
        requestId,
        statusCode: 429,
        retryAfterSeconds: rateLimit.retryAfterSeconds,
        durationMs: durationMs(startedAt),
      });
      return jsonResponse(
        request,
        requestId,
        origin,
        429,
        errorBody(requestId, 'RATE_LIMITED', 'Too many requests. Please try again shortly.'),
        { 'retry-after': String(rateLimit.retryAfterSeconds) },
      );
    }

    const query = await readSingleFieldJson(request, 'query');
    const validation = validateSuggestionQuery(query);
    if (!validation.ok) {
      throw new ValidationError(validation.code, validation.message);
    }

    const suggestions = await runtime.addressSuggestions.suggest(validation.value);
    runtime.logger.info('address_suggestions_completed', {
      requestId,
      statusCode: 200,
      count: suggestions.length,
      durationMs: durationMs(startedAt),
    });

    const body: AddressSuggestionsResponse = { requestId, suggestions };
    return jsonResponse(request, requestId, origin, 200, body);
  } catch (error) {
    if (error instanceof AppError) {
      const fields = {
        requestId,
        statusCode: error.httpStatus,
        code: error.code,
        durationMs: durationMs(startedAt),
      };
      const upstream =
        error instanceof AddressSuggestionUnavailableError
          ? { upstreamStatus: error.upstreamStatus, upstreamCode: error.upstreamCode }
          : {};
      if (error.httpStatus >= 500) {
        runtime.logger.error('address_suggestions_failed', { ...fields, ...upstream });
      } else runtime.logger.warn('address_suggestions_rejected', fields);
      return jsonResponse(
        request,
        requestId,
        origin,
        error.httpStatus,
        errorBody(requestId, error.code, error.message),
      );
    }

    runtime.logger.error('address_suggestions_internal_error', {
      requestId,
      statusCode: 500,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      durationMs: durationMs(startedAt),
    });
    return jsonResponse(
      request,
      requestId,
      origin,
      500,
      errorBody(requestId, 'INTERNAL_ERROR', 'An unexpected error occurred.'),
    );
  }
}

export async function handleHealthRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Promise<Response> {
  const requestId = randomUUID();
  const startedAt = performance.now();

  const rejection = rejectsOrigin(request, runtime, requestId, startedAt);
  if (rejection) return rejection;
  const origin = decideOrigin(request, runtime.config.allowedOrigins).origin;

  if (request.method !== 'GET') {
    return jsonResponse(
      request,
      requestId,
      origin,
      405,
      errorBody(requestId, 'METHOD_NOT_ALLOWED', 'Use GET for this endpoint.'),
      { allow: 'GET, OPTIONS' },
    );
  }

  if (!runtime.dataset) {
    runtime.logger.error('health_dataset_unavailable', {
      requestId,
      errorName: runtime.datasetError?.name ?? 'UnknownError',
    });
    return jsonResponse(
      request,
      requestId,
      origin,
      503,
      errorBody(
        requestId,
        'SERVICE_UNAVAILABLE',
        'Reference data could not be loaded. Please try again shortly.',
      ),
    );
  }

  const body: HealthResponse = {
    status: 'ok',
    requestId,
    version: runtime.version,
    time: runtime.now().toISOString(),
    data: {
      zones: runtime.dataset.zones.length,
      repairers: runtime.dataset.repairers.length,
      issues: runtime.dataset.issues.length,
      issuesBySeverity: countIssuesBySeverity(runtime.dataset.issues),
      checksums: runtime.dataset.checksums,
    },
  };
  return jsonResponse(request, requestId, origin, 200, body);
}

export function handleLocateOptionsRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Response {
  return handleOptionsRequest(request, runtime, ALLOWED_LOCATE_METHODS);
}

export function handleHealthOptionsRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Response {
  return handleOptionsRequest(request, runtime, ALLOWED_HEALTH_METHODS);
}

export function handleAddressSuggestionsOptionsRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Response {
  return handleOptionsRequest(request, runtime, ALLOWED_SUGGESTION_METHODS);
}

function handleOptionsRequest(
  request: Request,
  runtime: ApiRuntime,
  allowedMethods: string,
): Response {
  const requestId = randomUUID();
  const startedAt = performance.now();
  const rejection = rejectsOrigin(request, runtime, requestId, startedAt);
  if (rejection) return rejection;

  const decision = decideOrigin(request, runtime.config.allowedOrigins);
  const headers = new Headers();
  headers.set('x-request-id', requestId);
  headers.set('allow', allowedMethods);
  for (const [key, value] of Object.entries(apiSecurityHeaders(request))) {
    headers.set(key, value);
  }
  for (const [key, value] of Object.entries(corsHeaders(decision.origin))) {
    headers.set(key, value);
  }
  return new Response(null, { status: 204, headers });
}

export function handleLocateMethodNotAllowedRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Response {
  return methodNotAllowedResponse(request, runtime, randomUUID(), ALLOWED_LOCATE_METHODS);
}

export function handleHealthMethodNotAllowedRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Response {
  return methodNotAllowedResponse(request, runtime, randomUUID(), ALLOWED_HEALTH_METHODS);
}

export function handleAddressSuggestionsMethodNotAllowedRequest(
  request: Request,
  runtime: ApiRuntime = getRuntime(),
): Response {
  return methodNotAllowedResponse(request, runtime, randomUUID(), ALLOWED_SUGGESTION_METHODS);
}
