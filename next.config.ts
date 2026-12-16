import type { NextConfig } from 'next';
import packageJson from './package.json';

const isDevelopment = process.env.NODE_ENV !== 'production';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(self)',
  },
  ...(isDevelopment
    ? []
    : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  agentRules: false,
  // The UI has no raster images and does not use next/image. Disabling the
  // optimizer avoids provisioning an unused image-optimization path.
  images: { unoptimized: true },
  experimental: { agentUpgrade: false },
  // Amplify Hosting exposes console variables to the build environment, but
  // Next.js server components do not receive them at runtime by default. These
  // are inlined at build time and need a rebuild/redeploy to change. The browser
  // map key is intentionally browser-visible; GOOGLE_PLACES_API_KEY is used only
  // by the server route and must never be passed to a client component.
  env: {
    APP_VERSION: process.env.APP_VERSION ?? packageJson.version,
    GOOGLE_MAPS_JS_API_KEY: process.env.GOOGLE_MAPS_JS_API_KEY ?? '',
    GOOGLE_MAPS_EMBED_API_KEY: process.env.GOOGLE_MAPS_EMBED_API_KEY ?? '',
    GOOGLE_PLACES_API_KEY: process.env.GOOGLE_PLACES_API_KEY ?? '',
    ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS ?? '',
    ZONE_TIE_BREAK: process.env.ZONE_TIE_BREAK ?? 'area',
    RATE_LIMIT_REQUESTS_PER_MINUTE: process.env.RATE_LIMIT_REQUESTS_PER_MINUTE ?? '30',
    RATE_LIMIT_BURST: process.env.RATE_LIMIT_BURST ?? '10',
    SUGGESTION_RATE_LIMIT_REQUESTS_PER_MINUTE:
      process.env.SUGGESTION_RATE_LIMIT_REQUESTS_PER_MINUTE ?? '60',
    SUGGESTION_RATE_LIMIT_BURST: process.env.SUGGESTION_RATE_LIMIT_BURST ?? '20',
    LINZ_ADDRESS_QUERY_URL: process.env.LINZ_ADDRESS_QUERY_URL ?? '',
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
  },
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },
};

export default nextConfig;
