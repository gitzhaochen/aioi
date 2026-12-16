import type { NextConfig } from 'next';

const isDevelopment = process.env.NODE_ENV !== 'production';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=()',
  },
  ...(isDevelopment
    ? []
    : [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]),
];

const nextConfig: NextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  agentRules: false,
  // serverless-http returns buffered responses; keep them uncompressed so the
  // API Gateway proxy response body is never mistaken for binary content.
  compress: false,
  // The UI has no raster images and does not use next/image. Disabling the
  // optimizer avoids shipping a platform-specific sharp binary to Lambda.
  images: { unoptimized: true },
  experimental: { agentUpgrade: false },
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },
};

export default nextConfig;
