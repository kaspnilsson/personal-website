import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  // Private page: keep it out of search results and shared caches.
  async headers() {
    return [
      {
        source: "/listen",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
  experimental: {
    serverActions: {
      allowedOrigins: ["*"],
    },
  },
};

export default nextConfig;
