const path = require('path');

// Read .env files now, so settings such as DEV_ALLOWED_ORIGINS below see them.
require('@next/env').loadEnvConfig(__dirname);

const withBundleAnalyzer = require('@next/bundle-analyzer')({
  enabled: process.env.ANALYZE === 'true',
});

const isAppBuild = process.env.SOOCIFY_APP_BUILD === '1';

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Pin the Turbopack/workspace root to this project directory.
  // Without this, Next 16 infers a parent folder (one holding another lockfile) as the
  // root and CSS `@import "tailwindcss"` fails to resolve from there.
  turbopack: {
    root: __dirname,
  },

  // Allow LAN origins during dev only when explicitly configured via env.
  ...(process.env.DEV_ALLOWED_ORIGINS
    ? { allowedDevOrigins: process.env.DEV_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) }
    : {}),

  // Hide X-Powered-By: Next.js
  poweredByHeader: false,

  // Enable React strict mode for better error checking
  reactStrictMode: true,

  // Security headers (defense-in-depth alongside Caddy edge headers).
  // Omitted in static Tauri app exports (`SOOCIFY_APP_BUILD=1`), where Tauri enforces CSP.
  ...(!isAppBuild
    ? {
        async headers() {
          const isProd = process.env.NODE_ENV === 'production';
          const baseHeaders = [
            { key: 'X-Frame-Options', value: 'DENY' },
            { key: 'X-Content-Type-Options', value: 'nosniff' },
            { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
            { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
            {
              key: 'Content-Security-Policy',
              value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
            },
            ...(isProd
              ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' }]
              : []),
          ];
          return [
            {
              source: '/:path*',
              headers: baseHeaders,
            },
            {
              source: '/(reset-password|verify-email|invitations|oauth)/:path*',
              headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
            },
          ];
        },
      }
    : {}),

  // Optimize images (unoptimized in static app export)
  images: isAppBuild
    ? { unoptimized: true }
    : {
        remotePatterns: [
          ...(process.env.NODE_ENV !== 'production' ? [{ protocol: 'http', hostname: 'localhost' }] : []),
          { protocol: 'https', hostname: 'socify.s3.amazonaws.com' },
          { protocol: 'https', hostname: 'dev.soocify.com' },
        ],
        formats: ['image/avif', 'image/webp'],
        minimumCacheTTL: 60,
        deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],
      },

  // Compress output
  compress: true,

  // Static export for Tauri desktop/mobile app; standalone Node server for web
  output: isAppBuild ? 'export' : 'standalone',

  // Optimize builds
  compiler: {
    // Remove console.log in production
    removeConsole: process.env.NODE_ENV === 'production' ? {
      exclude: ['error', 'warn'],
    } : false,
  },

  // Webpack optimization - only in production for faster dev hot reload
  webpack: (config, { isServer, dev }) => {
    // Only apply chunk optimization in production
    if (!isServer && !dev) {
      config.optimization.splitChunks = {
        chunks: 'all',
        cacheGroups: {
          default: false,
          vendors: false,
          vendor: {
            name: 'vendor',
            chunks: 'all',
            test: /node_modules/,
            priority: 20,
          },
          mui: {
            name: 'mui',
            test: /[\\/]node_modules[\\/]@mui[\\/]/,
            chunks: 'all',
            priority: 30,
          },
          reactQuery: {
            name: 'react-query',
            test: /[\\/]node_modules[\\/]@tanstack[\\/]react-query[\\/]/,
            chunks: 'all',
            priority: 25,
          },
          common: {
            name: 'common',
            minChunks: 2,
            chunks: 'all',
            priority: 10,
            reuseExistingChunk: true,
            enforce: true,
          },
        },
      };
    }

    return config;
  },

  // Environment variables available to browser
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api/v1',
    NEXT_PUBLIC_SOCKET_URL: process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3001',
  },
}

module.exports = withBundleAnalyzer(nextConfig)