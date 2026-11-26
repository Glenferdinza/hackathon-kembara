#!/usr/bin/env bash
set -euo pipefail

# Restore database PostgreSQL dari berkas .sql.gz
if [ $# -lt 1 ]; then
  echo "Penggunaan: $0 <path-file-backup.sql.gz>" >&2
  exit 1
fi

BACKUP_FILE="$1"
if [ ! -f "$BACKUP_FILE" ]; then
  echo "[ERROR] File backup tidak ditemukan: $BACKUP_FILE" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$PROJECT_ROOT"

ENV_FILE="$PROJECT_ROOT/.env.server"
if [ ! -f "$ENV_FILE" ]; then
  echo "[ERROR] File .env.server tidak ditemukan." >&2
  exit 1
fi

read_env_val() {
  local key="$1"
  local default_val="$2"
  local raw
  raw="$(grep -E "^${key}=" "$ENV_FILE" | tail -n1 | cut -d'=' -f2- || true)"
  raw="${raw%$'\r'}"
  echo "${raw:-$default_val}"
}

PG_USER_VAL="$(read_env_val "POSTGRES_USER" "ypti_erp")"
PG_DB_VAL="$(read_env_val "POSTGRES_DB" "ypti_toolroom")"

echo "[RESTORE] Memulihkan database '$PG_DB_VAL' dari $BACKUP_FILE ..."
gzip -dc "$BACKUP_FILE" | docker compose --env-file "$ENV_FILE" exec -T db psql -U "$PG_USER_VAL" -d "$PG_DB_VAL"
echo "[RESTORE] Pemulihan selesai. Menjalankan sinkronisasi skema Prisma..."
docker compose --env-file "$ENV_FILE" exec -T app node scripts/bootstrap-db.mjs
echo "[RESTORE] Database pulih dan siap digunakan."
