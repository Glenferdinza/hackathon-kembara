-- Migrasi v10: Pemulihan Stasiun RFID ESP32 (MFRC522 + Lolin32 Lite)
-- Menambahkan kolom rfidUid pada ToolUnit serta tabel RfidDevice dan RfidMessage.

ALTER TABLE "ToolUnit"
ADD COLUMN IF NOT EXISTS "rfidUid" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "ToolUnit_rfidUid_key"
ON "ToolUnit"("rfidUid");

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
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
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
  CONSTRAINT "RfidMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RfidMessage_deviceId_direction_id_idx"
ON "RfidMessage"("deviceId", "direction", "id");

CREATE INDEX IF NOT EXISTS "RfidMessage_createdAt_idx"
ON "RfidMessage"("createdAt");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.table_constraints
    WHERE constraint_name = 'RfidMessage_deviceId_fkey'
  ) THEN
    ALTER TABLE "RfidMessage"
      ADD CONSTRAINT "RfidMessage_deviceId_fkey"
      FOREIGN KEY ("deviceId") REFERENCES "RfidDevice"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
