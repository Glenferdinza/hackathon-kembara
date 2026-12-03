-- Migrasi manual v6: Penghapusan total sistem RFID & penambahan kolom userBarcode unik untuk Karyawan/User.
-- Aman dijalankan ulang (idempotent).

ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "userBarcode" TEXT;

UPDATE "Employee"
SET "userBarcode" = CASE
  WHEN COALESCE("cardVersion", 1) <= 1 THEN 'USR-' || "nik"
  ELSE 'USR-' || "nik" || '-V' || "cardVersion"::text
END
WHERE "userBarcode" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "Employee_userBarcode_key" ON "Employee"("userBarcode");

DROP TABLE IF EXISTS "RfidMessage";
DROP TABLE IF EXISTS "RfidDevice";
ALTER TABLE "ToolUnit" DROP COLUMN IF EXISTS "rfidUid";
