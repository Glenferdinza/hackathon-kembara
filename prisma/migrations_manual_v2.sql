-- AlterTable
ALTER TABLE "User" ADD COLUMN     "employeeId" TEXT;

-- AlterTable
ALTER TABLE "Tool" ADD COLUMN     "lifeAlertPercent" INTEGER NOT NULL DEFAULT 15,
ADD COLUMN     "maxLifeMinutes" INTEGER NOT NULL DEFAULT 1200,
ADD COLUMN     "price" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "LoanItem" ADD COLUMN     "currentHolderId" TEXT,
ADD COLUMN     "toolUnitId" TEXT;

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "employeeId" TEXT,
ADD COLUMN     "targetRole" TEXT;

-- CreateTable
CREATE TABLE "ToolUnit" (
    "id" TEXT NOT NULL,
    "toolId" TEXT NOT NULL,
    "unitCode" TEXT NOT NULL,
    "supplierCode" TEXT,
    "maxLifeMinutes" INTEGER NOT NULL DEFAULT 1200,
    "usedLifeMinutes" INTEGER NOT NULL DEFAULT 0,
    "remainingLifeMinutes" INTEGER NOT NULL DEFAULT 1200,
    "resharpenCount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'TERSEDIA',
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ToolUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ToolUsageLog" (
    "id" TEXT NOT NULL,
    "toolUnitId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "loanTransactionId" TEXT,
    "handoverId" TEXT,
    "usedMinutes" INTEGER NOT NULL,
    "remainingAfter" INTEGER NOT NULL,
    "actionType" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolUsageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoanRequest" (
    "id" TEXT NOT NULL,
    "requestNumber" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "adminId" TEXT,
    "purpose" TEXT,
    "expectedReturnDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'MENUNGGU_ADMIN',
    "rejectionReason" TEXT,
    "loanTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoanRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LoanRequestItem" (
    "id" TEXT NOT NULL,
    "loanRequestId" TEXT NOT NULL,
    "itemType" TEXT NOT NULL,
    "toolId" TEXT,
    "inventoryId" TEXT,
    "requestedQty" INTEGER NOT NULL DEFAULT 1,
    "assignedUnitIds" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoanRequestItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShiftHandover" (
    "id" TEXT NOT NULL,
    "handoverNumber" TEXT NOT NULL,
    "loanTransactionId" TEXT NOT NULL,
    "loanItemId" TEXT NOT NULL,
    "toolUnitId" TEXT,
    "fromEmployeeId" TEXT NOT NULL,
    "toEmployeeId" TEXT NOT NULL,
    "usedMinutes" INTEGER NOT NULL DEFAULT 0,
    "proofImageData" TEXT,
    "conditionNotes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShiftHandover_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ToolUnit_unitCode_key" ON "ToolUnit"("unitCode");

-- CreateIndex
CREATE INDEX "ToolUnit_toolId_status_idx" ON "ToolUnit"("toolId", "status");

-- CreateIndex
CREATE INDEX "ToolUsageLog_toolUnitId_idx" ON "ToolUsageLog"("toolUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "LoanRequest_requestNumber_key" ON "LoanRequest"("requestNumber");

-- CreateIndex
CREATE INDEX "LoanRequest_employeeId_status_idx" ON "LoanRequest"("employeeId", "status");

-- CreateIndex
CREATE INDEX "LoanRequest_status_idx" ON "LoanRequest"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ShiftHandover_handoverNumber_key" ON "ShiftHandover"("handoverNumber");

-- CreateIndex
CREATE INDEX "ShiftHandover_toEmployeeId_status_idx" ON "ShiftHandover"("toEmployeeId", "status");

-- CreateIndex
CREATE INDEX "ShiftHandover_fromEmployeeId_status_idx" ON "ShiftHandover"("fromEmployeeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "User_employeeId_key" ON "User"("employeeId");

-- CreateIndex
CREATE INDEX "LoanItem_currentHolderId_status_idx" ON "LoanItem"("currentHolderId", "status");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolUnit" ADD CONSTRAINT "ToolUnit_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "Tool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolUsageLog" ADD CONSTRAINT "ToolUsageLog_toolUnitId_fkey" FOREIGN KEY ("toolUnitId") REFERENCES "ToolUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ToolUsageLog" ADD CONSTRAINT "ToolUsageLog_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanRequest" ADD CONSTRAINT "LoanRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanRequest" ADD CONSTRAINT "LoanRequest_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanRequestItem" ADD CONSTRAINT "LoanRequestItem_loanRequestId_fkey" FOREIGN KEY ("loanRequestId") REFERENCES "LoanRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanRequestItem" ADD CONSTRAINT "LoanRequestItem_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "Tool"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanRequestItem" ADD CONSTRAINT "LoanRequestItem_inventoryId_fkey" FOREIGN KEY ("inventoryId") REFERENCES "Inventory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanItem" ADD CONSTRAINT "LoanItem_toolUnitId_fkey" FOREIGN KEY ("toolUnitId") REFERENCES "ToolUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoanItem" ADD CONSTRAINT "LoanItem_currentHolderId_fkey" FOREIGN KEY ("currentHolderId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftHandover" ADD CONSTRAINT "ShiftHandover_loanTransactionId_fkey" FOREIGN KEY ("loanTransactionId") REFERENCES "LoanTransaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftHandover" ADD CONSTRAINT "ShiftHandover_loanItemId_fkey" FOREIGN KEY ("loanItemId") REFERENCES "LoanItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftHandover" ADD CONSTRAINT "ShiftHandover_toolUnitId_fkey" FOREIGN KEY ("toolUnitId") REFERENCES "ToolUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftHandover" ADD CONSTRAINT "ShiftHandover_fromEmployeeId_fkey" FOREIGN KEY ("fromEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShiftHandover" ADD CONSTRAINT "ShiftHandover_toEmployeeId_fkey" FOREIGN KEY ("toEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================
-- V3 EXTENSION: Forced Operator Password Change, ReturnRequest, Live Usage Window & Dashcam Readiness
-- =============================================================
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ToolUsageLog" ALTER COLUMN "employeeId" DROP NOT NULL;
ALTER TABLE "ToolUsageLog" ADD COLUMN IF NOT EXISTS "loanItemId" TEXT;
ALTER TABLE "ToolUsageLog" ADD COLUMN IF NOT EXISTS "returnTransactionId" TEXT;
ALTER TABLE "ToolUsageLog" ADD COLUMN IF NOT EXISTS "usageStartAt" TIMESTAMP(3);
ALTER TABLE "ToolUsageLog" ADD COLUMN IF NOT EXISTS "usageEndAt" TIMESTAMP(3);
ALTER TABLE "ToolUsageLog" ADD COLUMN IF NOT EXISTS "isUnused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ToolUsageLog" ADD COLUMN IF NOT EXISTS "trackingSource" TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "ToolUsageLog" ADD COLUMN IF NOT EXISTS "externalEventId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "ToolUsageLog_externalEventId_key" ON "ToolUsageLog"("externalEventId");
CREATE INDEX IF NOT EXISTS "ToolUsageLog_loanTransactionId_idx" ON "ToolUsageLog"("loanTransactionId");
CREATE INDEX IF NOT EXISTS "ToolUsageLog_handoverId_idx" ON "ToolUsageLog"("handoverId");
CREATE INDEX IF NOT EXISTS "ToolUsageLog_returnTransactionId_idx" ON "ToolUsageLog"("returnTransactionId");

ALTER TABLE "ShiftHandover" ADD COLUMN IF NOT EXISTS "usageStartAt" TIMESTAMP(3);
ALTER TABLE "ShiftHandover" ADD COLUMN IF NOT EXISTS "usageEndAt" TIMESTAMP(3);
ALTER TABLE "ShiftHandover" ADD COLUMN IF NOT EXISTS "isUnused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ShiftHandover" ADD COLUMN IF NOT EXISTS "trackingSource" TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "ShiftHandover" ADD COLUMN IF NOT EXISTS "externalEventId" TEXT;
ALTER TABLE "ShiftHandover" ADD COLUMN IF NOT EXISTS "editedByAdminId" TEXT;
ALTER TABLE "ShiftHandover" ADD COLUMN IF NOT EXISTS "editedAt" TIMESTAMP(3);
ALTER TABLE "ShiftHandover" ADD COLUMN IF NOT EXISTS "editReason" TEXT;

ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "usedMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "usageStartAt" TIMESTAMP(3);
ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "usageEndAt" TIMESTAMP(3);
ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "isUnused" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "trackingSource" TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "externalEventId" TEXT;
ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "editedByAdminId" TEXT;
ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "editedAt" TIMESTAMP(3);
ALTER TABLE "ReturnTransaction" ADD COLUMN IF NOT EXISTS "editReason" TEXT;

CREATE TABLE IF NOT EXISTS "ReturnRequest" (
    "id" TEXT NOT NULL,
    "requestNumber" TEXT NOT NULL,
    "loanTransactionId" TEXT NOT NULL,
    "loanItemId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "toolUnitId" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "condition" TEXT NOT NULL DEFAULT 'BAIK',
    "usedMinutes" INTEGER NOT NULL DEFAULT 0,
    "usageStartAt" TIMESTAMP(3),
    "usageEndAt" TIMESTAMP(3),
    "isUnused" BOOLEAN NOT NULL DEFAULT false,
    "trackingSource" TEXT NOT NULL DEFAULT 'MANUAL',
    "externalEventId" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'MENUNGGU_VERIFIKASI_ADMIN',
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "returnTransactionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReturnRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ReturnRequest_requestNumber_key" ON "ReturnRequest"("requestNumber");
CREATE INDEX IF NOT EXISTS "ReturnRequest_status_idx" ON "ReturnRequest"("status");
CREATE INDEX IF NOT EXISTS "ReturnRequest_employeeId_status_idx" ON "ReturnRequest"("employeeId", "status");
CREATE INDEX IF NOT EXISTS "ReturnRequest_loanItemId_status_idx" ON "ReturnRequest"("loanItemId", "status");

DO $$ BEGIN
  ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_loanTransactionId_fkey" FOREIGN KEY ("loanTransactionId") REFERENCES "LoanTransaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_loanItemId_fkey" FOREIGN KEY ("loanItemId") REFERENCES "LoanItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_toolUnitId_fkey" FOREIGN KEY ("toolUnitId") REFERENCES "ToolUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ReturnRequest" ADD CONSTRAINT "ReturnRequest_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ToolUsageLog" ADD CONSTRAINT "ToolUsageLog_loanTransactionId_fkey" FOREIGN KEY ("loanTransactionId") REFERENCES "LoanTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ToolUsageLog" ADD CONSTRAINT "ToolUsageLog_loanItemId_fkey" FOREIGN KEY ("loanItemId") REFERENCES "LoanItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ToolUsageLog" ADD CONSTRAINT "ToolUsageLog_handoverId_fkey" FOREIGN KEY ("handoverId") REFERENCES "ShiftHandover"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ToolUsageLog" ADD CONSTRAINT "ToolUsageLog_returnTransactionId_fkey" FOREIGN KEY ("returnTransactionId") REFERENCES "ReturnTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "ToolUsageLog_trackingSource_createdAt_idx" ON "ToolUsageLog"("trackingSource", "createdAt");
CREATE INDEX IF NOT EXISTS "ToolUsageLog_usageStartAt_usageEndAt_idx" ON "ToolUsageLog"("usageStartAt", "usageEndAt");

ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "employeeCode" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Employee_employeeCode_key" ON "Employee"("employeeCode");

CREATE TABLE IF NOT EXISTS "PushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "employeeId" TEXT,
    "role" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "userAgent" TEXT,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");
CREATE INDEX IF NOT EXISTS "PushSubscription_userId_idx" ON "PushSubscription"("userId");
CREATE INDEX IF NOT EXISTS "PushSubscription_employeeId_idx" ON "PushSubscription"("employeeId");
CREATE INDEX IF NOT EXISTS "PushSubscription_role_idx" ON "PushSubscription"("role");

DO $$ BEGIN
  ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "PushSubscription" ADD CONSTRAINT "PushSubscription_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;


CREATE INDEX IF NOT EXISTS "Tool_status_code_idx" ON "Tool"("status", "code");
CREATE INDEX IF NOT EXISTS "Inventory_status_code_idx" ON "Inventory"("status", "code");
CREATE INDEX IF NOT EXISTS "ToolUnit_status_idx" ON "ToolUnit"("status");
CREATE INDEX IF NOT EXISTS "ToolUnit_supplierCode_idx" ON "ToolUnit"("supplierCode");
CREATE INDEX IF NOT EXISTS "LoanTransaction_status_expectedReturnDate_idx" ON "LoanTransaction"("status", "expectedReturnDate");
CREATE INDEX IF NOT EXISTS "Notification_targetRole_createdAt_idx" ON "Notification"("targetRole", "createdAt");
CREATE INDEX IF NOT EXISTS "Notification_employeeId_targetRole_createdAt_idx" ON "Notification"("employeeId", "targetRole", "createdAt");
