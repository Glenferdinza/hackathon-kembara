-- Migrasi manual v5: Informasi rak, foto item, buku besar stok, dan persetujuan Super Admin.
-- Aman dijalankan ulang (idempotent). Vercel build menjalankan `prisma db push` otomatis;
-- file ini untuk server on-premise / Supabase SQL Editor bila db push tidak dipakai.
ALTER TABLE "Tool" ADD COLUMN IF NOT EXISTS "rack" TEXT;
ALTER TABLE "Tool" ADD COLUMN IF NOT EXISTS "imageData" TEXT;
ALTER TABLE "Tool" ADD COLUMN IF NOT EXISTS "imageUpdatedAt" TIMESTAMP(3);
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "rack" TEXT;
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "imageData" TEXT;
ALTER TABLE "Inventory" ADD COLUMN IF NOT EXISTS "imageUpdatedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "StockMovement" (
  "id" TEXT NOT NULL,
  "itemType" TEXT NOT NULL,
  "toolId" TEXT,
  "inventoryId" TEXT,
  "itemCode" TEXT NOT NULL,
  "itemName" TEXT NOT NULL,
  "movementType" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "stockBefore" INTEGER NOT NULL,
  "stockAfter" INTEGER NOT NULL,
  "notes" TEXT,
  "actorId" TEXT,
  "actorName" TEXT NOT NULL,
  "actorRole" TEXT NOT NULL,
  "approvalId" TEXT,
  "approvedByName" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StockMovement_createdAt_idx" ON "StockMovement"("createdAt");
CREATE INDEX IF NOT EXISTS "StockMovement_itemType_movementType_createdAt_idx" ON "StockMovement"("itemType", "movementType", "createdAt");
CREATE INDEX IF NOT EXISTS "StockMovement_toolId_idx" ON "StockMovement"("toolId");
CREATE INDEX IF NOT EXISTS "StockMovement_inventoryId_idx" ON "StockMovement"("inventoryId");

CREATE TABLE IF NOT EXISTS "StockApproval" (
  "id" TEXT NOT NULL,
  "requestNumber" TEXT NOT NULL,
  "itemType" TEXT NOT NULL,
  "toolId" TEXT,
  "inventoryId" TEXT,
  "itemCode" TEXT NOT NULL,
  "itemName" TEXT NOT NULL,
  "requestType" TEXT NOT NULL,
  "currentStock" INTEGER NOT NULL,
  "targetStock" INTEGER,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'MENUNGGU_SUPER_ADMIN',
  "requestedById" TEXT NOT NULL,
  "requestedByName" TEXT NOT NULL,
  "reviewedById" TEXT,
  "reviewedByName" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "reviewNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "StockApproval_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "StockApproval_requestNumber_key" ON "StockApproval"("requestNumber");
CREATE INDEX IF NOT EXISTS "StockApproval_status_createdAt_idx" ON "StockApproval"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "StockApproval_toolId_status_idx" ON "StockApproval"("toolId", "status");
CREATE INDEX IF NOT EXISTS "StockApproval_inventoryId_status_idx" ON "StockApproval"("inventoryId", "status");
