import { NextResponse, type NextRequest } from 'next/server';
import { readConfig } from './lib/server/config';
import { getClientIp } from './lib/server/cors';
import { TokenBucketRateLimiter } from './lib/server/rate-limiter';

const rateLimitConfig = readConfig();
const mapsEnabled = Boolean(rateLimitConfig.googleMapsApiKey);
const pageRateLimiter = new TokenBucketRateLimiter({
  requestsPerMinute: rateLimitConfig.rateLimitRequestsPerMinute,
  burst: rateLimitConfig.rateLimitBurst,
});

/**
 * Per-request CSP nonce for document responses. Next.js reads the nonce from
 * the request CSP header and applies it to framework scripts and inline styles.
 * The root page is dynamically rendered, so each response gets a fresh nonce.
 */
export function proxy(_request: NextRequest) {
  const allowance = pageRateLimiter.consume(getClientIp(_request));
  if (!allowance.allowed) {
    return new NextResponse(
      JSON.stringify({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many page requests. Please try again shortly.',
        },
      }),
      {
        status: 429,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'private, no-store',
          'retry-after': String(allowance.retryAfterSeconds),
        },
      },
    );
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isDevelopment = process.env.NODE_ENV === 'development';
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${
      isDevelopment || mapsEnabled ? " 'unsafe-eval'" : ''
    }${mapsEnabled ? ' blob: https://maps.googleapis.com https://maps.gstatic.com' : ''}`,
    // React/Next development tooling and Google Maps use inline styles. With
    // the optional map enabled, production has to allow inline styles without
    // a nonce (Maps injects them from its own script).
    isDevelopment || mapsEnabled
      ? "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com"
      : `style-src 'self' 'nonce-${nonce}'`,
    `img-src 'self' data: blob:${
      mapsEnabled ? ' https://*.googleapis.com https://*.gstatic.com https://*.google.com' : ''
    }`,
    `font-src 'self'${mapsEnabled ? ' https://fonts.gstatic.com' : ''}`,
    `connect-src 'self'${
      mapsEnabled ? ' https://*.googleapis.com https://*.gstatic.com https://*.google.com' : ''
    }`,
    'frame-src https://www.google.com https://maps.google.com',
    ...(mapsEnabled ? ["worker-src 'self' blob:"] : []),
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isDevelopment ? [] : ['upgrade-insecure-requests']),
  ].join('; ');

  const requestHeaders = new Headers(_request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', policy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', policy);
  // The nonce is per request; never let a CDN cache a document with a stale
  // nonce. Hashed static assets are excluded from this matcher.
  response.headers.set('cache-control', 'private, no-store');
  return response;
}

export const config = {
  matcher: [
    {
      // API routes and hashed static assets do not render documents.
      source: '/((?!v1|_next/static|_next/image|favicon.ico|icon.svg).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
