-- Migrasi manual v3: Pasangan tag RFID (ESP32 + MFRC522) ke unit fisik tool.
-- Aman dijalankan ulang (idempotent). Vercel build menjalankan `prisma db push` otomatis;
-- file ini untuk server on-premise / Supabase SQL Editor bila db push tidak dipakai.
ALTER TABLE "ToolUnit" ADD COLUMN IF NOT EXISTS "rfidUid" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "ToolUnit_rfidUid_key" ON "ToolUnit"("rfidUid");
