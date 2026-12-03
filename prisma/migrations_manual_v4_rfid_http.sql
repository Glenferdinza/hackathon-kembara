-- Migrasi manual v4: Stasiun RFID ESP32 via HTTP langsung (menggantikan broker MQTT).
-- Aman dijalankan ulang (idempotent). Vercel build menjalankan `prisma db push` otomatis;
-- file ini untuk server on-premise / Supabase SQL Editor bila db push tidak dipakai.
CREATE TABLE IF NOT EXISTS "RfidDevice" (
  "id" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "tokenHint" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'checkout',
  "ip" TEXT,
  "firmware" TEXT,
  "lastSeenAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RfidDevice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RfidDevice_deviceId_key" ON "RfidDevice"("deviceId");
CREATE UNIQUE INDEX IF NOT EXISTS "RfidDevice_tokenHash_key" ON "RfidDevice"("tokenHash");

CREATE TABLE IF NOT EXISTS "RfidMessage" (
  "id" SERIAL NOT NULL,
  "deviceId" TEXT NOT NULL,
  "direction" TEXT NOT NULL,
  "payload" TEXT NOT NULL,
  "deliveredAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RfidMessage_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "RfidMessage_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "RfidDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "RfidMessage_deviceId_direction_id_idx" ON "RfidMessage"("deviceId", "direction", "id");
CREATE INDEX IF NOT EXISTS "RfidMessage_createdAt_idx" ON "RfidMessage"("createdAt");
