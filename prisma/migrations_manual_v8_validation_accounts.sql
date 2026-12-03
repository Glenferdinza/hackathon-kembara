-- Migrasi manual v8: Akun khusus validasi (Admin Validasi & Operator Validasi).
-- Aman dijalankan ulang (idempotent). Password: validasi123

INSERT INTO "User" (
  "id",
  "email",
  "name",
  "passwordHash",
  "role",
  "department",
  "status",
  "mustChangePassword",
  "createdAt",
  "updatedAt"
)
VALUES (
  gen_random_uuid()::text,
  '90001',
  'Admin Validasi',
  '$2b$10$GJQ5T8.gOPWoMq3s4cO5Zu6DdL5amxsiy0T.UBkb1c8GR.EiO11Ji',
  'ADMIN',
  'QA & Validasi Sistem',
  'AKTIF',
  false,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("email") DO UPDATE SET
  "name" = EXCLUDED."name",
  "passwordHash" = EXCLUDED."passwordHash",
  "role" = EXCLUDED."role",
  "department" = EXCLUDED."department",
  "status" = 'AKTIF',
  "mustChangePassword" = false,
  "updatedAt" = CURRENT_TIMESTAMP;

INSERT INTO "Employee" (
  "id",
  "nik",
  "employeeCode",
  "userBarcode",
  "name",
  "role",
  "department",
  "shift",
  "phone",
  "email",
  "status",
  "cardVersion",
  "createdAt",
  "updatedAt"
)
VALUES (
  gen_random_uuid()::text,
  '2609901',
  'EMP-VAL01',
  'USR-2609901',
  'Operator Validasi',
  'Operator CNC',
  'Machining CNC',
  'Shift 1 (Pagi)',
  '6281200009901',
  'operator.validasi@ypti.co.id',
  'AKTIF',
  1,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("nik") DO UPDATE SET
  "employeeCode" = EXCLUDED."employeeCode",
  "userBarcode" = EXCLUDED."userBarcode",
  "name" = EXCLUDED."name",
  "role" = EXCLUDED."role",
  "department" = EXCLUDED."department",
  "shift" = EXCLUDED."shift",
  "phone" = EXCLUDED."phone",
  "email" = EXCLUDED."email",
  "status" = 'AKTIF',
  "updatedAt" = CURRENT_TIMESTAMP;

INSERT INTO "User" (
  "id",
  "email",
  "name",
  "passwordHash",
  "role",
  "department",
  "status",
  "mustChangePassword",
  "employeeId",
  "createdAt",
  "updatedAt"
)
SELECT
  gen_random_uuid()::text,
  '2609901',
  e."name",
  '$2b$10$GJQ5T8.gOPWoMq3s4cO5Zu6DdL5amxsiy0T.UBkb1c8GR.EiO11Ji',
  'OPERATOR',
  e."department",
  'AKTIF',
  false,
  e."id",
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Employee" e
WHERE e."nik" = '2609901'
ON CONFLICT ("email") DO UPDATE SET
  "name" = EXCLUDED."name",
  "passwordHash" = EXCLUDED."passwordHash",
  "role" = 'OPERATOR',
  "department" = EXCLUDED."department",
  "status" = 'AKTIF',
  "mustChangePassword" = false,
  "employeeId" = EXCLUDED."employeeId",
  "updatedAt" = CURRENT_TIMESTAMP;
