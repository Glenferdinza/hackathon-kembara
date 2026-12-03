-- Migrasi manual v9: Notulensi Evaluasi Sistem Tool Room PT YPTI
-- Aman dijalankan ulang (idempotent).

-- 1. Single active session per user (1 akun hanya aktif di 1 perangkat pada satu waktu)
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "activeSessionId" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "activeSessionAt" TIMESTAMP(3);

-- 2. Pemisahan Brand, Ukuran (Size), Material Number, Consumable, & default lifetime 0 pada Tool
ALTER TABLE "Tool" ADD COLUMN IF NOT EXISTS "brand" TEXT;
ALTER TABLE "Tool" ADD COLUMN IF NOT EXISTS "size" TEXT;
ALTER TABLE "Tool" ADD COLUMN IF NOT EXISTS "materialNumber" TEXT;
ALTER TABLE "Tool" ADD COLUMN IF NOT EXISTS "isConsumable" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Tool" ALTER COLUMN "maxLifeMinutes" SET DEFAULT 0;

CREATE INDEX IF NOT EXISTS "Tool_brand_idx" ON "Tool"("brand");
CREATE INDEX IF NOT EXISTS "Tool_materialNumber_idx" ON "Tool"("materialNumber");

-- 3. Hierarki Lokasi Penyimpanan (Ruang -> Lokasi Induk/Lemari -> Rak/Laci)
CREATE TABLE IF NOT EXISTS "StorageSlot" (
  "id" TEXT NOT NULL,
  "room" TEXT NOT NULL,
  "cabinet" TEXT NOT NULL,
  "rack" TEXT NOT NULL,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StorageSlot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "StorageSlot_room_cabinet_rack_key" ON "StorageSlot"("room", "cabinet", "rack");
CREATE INDEX IF NOT EXISTS "StorageSlot_room_cabinet_idx" ON "StorageSlot"("room", "cabinet");

ALTER TABLE "Tool" ADD COLUMN IF NOT EXISTS "storageSlotId" TEXT;
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "storageSlotId" TEXT;

CREATE INDEX IF NOT EXISTS "Tool_storageSlotId_idx" ON "Tool"("storageSlotId");
CREATE INDEX IF NOT EXISTS "Inventory_storageSlotId_idx" ON "Inventory"("storageSlotId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Tool_storageSlotId_fkey'
  ) THEN
    ALTER TABLE "Tool"
      ADD CONSTRAINT "Tool_storageSlotId_fkey"
      FOREIGN KEY ("storageSlotId") REFERENCES "StorageSlot"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'Inventory_storageSlotId_fkey'
  ) THEN
    ALTER TABLE "Inventory"
      ADD CONSTRAINT "Inventory_storageSlotId_fkey"
      FOREIGN KEY ("storageSlotId") REFERENCES "StorageSlot"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
