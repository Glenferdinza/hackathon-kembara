-- Migrasi v11: Kartu RFID Operator terhubung ke Employee (NIK Operator), sementara Barcode khusus untuk ToolUnit.
-- Menambahkan kolom rfidUid pada tabel Employee beserta unique index.

ALTER TABLE "Employee"
ADD COLUMN IF NOT EXISTS "rfidUid" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "Employee_rfidUid_key"
ON "Employee"("rfidUid");
