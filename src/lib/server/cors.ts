export interface OriginDecision {
  allowed: boolean;
  origin: string | null;
}

function normalizeHost(host: string | null | undefined): string {
  return (host ?? '').trim().toLowerCase();
}

function requestHost(request: Request): string {
  const forwardedHost = request.headers.get('x-forwarded-host');
  if (forwardedHost) return normalizeHost(forwardedHost.split(',')[0]);
  const host = request.headers.get('host');
  if (host) return normalizeHost(host);
  try {
    return normalizeHost(new URL(request.url).host);
  } catch {
    return '';
  }
}

export function decideOrigin(request: Request, allowedOrigins: string[]): OriginDecision {
  const origin = request.headers.get('origin');
  if (origin === null) return { allowed: true, origin: null };

  const normalizedOrigin = origin.trim().toLowerCase();
  if (normalizedOrigin === 'null' || normalizedOrigin.length === 0) {
    return { allowed: false, origin: null };
  }

  if (allowedOrigins.includes(normalizedOrigin)) {
    return { allowed: true, origin: normalizedOrigin };
  }

  try {
    const parsed = new URL(normalizedOrigin);
    if (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.host === requestHost(request)
    ) {
      return { allowed: true, origin: normalizedOrigin };
    }
  } catch {
    // Fall through to denied.
  }
  return { allowed: false, origin: null };
}

export function corsHeaders(origin: string | null): Record<string, string> {
  if (origin === null) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'Content-Type',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
}

export function apiSecurityHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  };
  if (request.headers.get('x-forwarded-proto') === 'https') {
    headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

export function getClientIp(request: Request): string {
  // This header is injected/overwritten by the Lambda bridge from
  // event.requestContext.http.sourceIp. Do not trust a client-supplied copy.
  const trusted = request.headers.get('x-claim-client-ip');
  if (trusted && trusted.trim().length > 0) return trusted.trim();

  // Local development / non-Lambda fallback. Production always uses the
  // Lambda bridge header above.
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}
