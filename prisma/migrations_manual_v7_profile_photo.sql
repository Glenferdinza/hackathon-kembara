-- Migrasi manual v7: Tambah kolom foto profil (imageData & imageUpdatedAt) pada User dan Employee.
-- Aman dijalankan ulang (idempotent).

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "imageData" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "imageUpdatedAt" TIMESTAMP(3);

ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "imageData" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "imageUpdatedAt" TIMESTAMP(3);
