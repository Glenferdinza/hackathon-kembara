import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  devIndicators: false,
  output: 'standalone',
  experimental: {
    agentUpgrade: 'security',
  },
  allowedDevOrigins: [
    'localhost',
    '127.0.0.1',
    '10.133.239.171',
    '192.168.137.1',
    '192.168.56.1',
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
