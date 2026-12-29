import type { NextConfig } from "next";

const SECURITY_HEADERS = [
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  },
];

const STATIC_ASSET_CACHE_HEADERS = [
  {
    key: "Cache-Control",
    value: "public, max-age=86400, stale-while-revalidate=604800",
  },
];

const nextConfig: NextConfig = {
  /* config options here */
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: SECURITY_HEADERS,
      },
      {
        source: "/api/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "no-store",
          },
        ],
      },
      {
        source: "/logo-bagita-pos.png",
        headers: STATIC_ASSET_CACHE_HEADERS,
      },
      {
        source: "/logo-bagita-pos-light.png",
        headers: STATIC_ASSET_CACHE_HEADERS,
      },
      {
        source: "/icon-bagita.png",
        headers: STATIC_ASSET_CACHE_HEADERS,
      },
    ];
  },
};

export default nextConfig;
