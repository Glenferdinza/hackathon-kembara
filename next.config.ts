import type { NextConfig } from "next";

const extraDevOrigins = (process.env.ALLOWED_DEV_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  /* config options here */
  poweredByHeader: false,
  devIndicators: false,
  output: 'standalone',
  experimental: {
    agentUpgrade: 'security',
  },
  allowedDevOrigins: ['localhost', '127.0.0.1', ...extraDevOrigins],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    const isProd = process.env.NODE_ENV === 'production';
    // Broker MQTT-over-WebSocket untuk Stasiun RFID (/rfid). `wss:` diizinkan umum agar admin bisa
    // mengganti broker dari UI; broker `ws://` LAN tanpa TLS harus didaftarkan lewat NEXT_PUBLIC_RFID_MQTT_URL.
    const rfidMqttOrigins = ['wss:'];
    const rfidBrokerUrl = process.env.NEXT_PUBLIC_RFID_MQTT_URL?.trim();
    if (rfidBrokerUrl) {
      try {
        const parsed = new URL(rfidBrokerUrl);
        if (parsed.protocol === 'ws:') rfidMqttOrigins.push(`ws://${parsed.host}`);
      } catch {
        // URL tidak valid diabaikan; halaman /rfid akan menampilkan galat validasi
      }
    }
    const scriptSrc = isProd
      ? "script-src 'self' 'unsafe-inline'"
      : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";
    const securityHeaders = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
      {
        key: 'Content-Security-Policy',
        value: [
          "default-src 'self'",
          scriptSrc,
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          "font-src 'self' data:",
          `connect-src 'self' https: ws://localhost:* wss://localhost:* http://127.0.0.1:* ${rfidMqttOrigins.join(' ')}`,
          "frame-ancestors 'none'",
          "base-uri 'self'",
          "form-action 'self'",
        ].join('; '),
      },
    ];
    if (isProd) {
      securityHeaders.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=31536000; includeSubDomains',
      });
    }
    return [
      {
        source: '/(.*)',
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
