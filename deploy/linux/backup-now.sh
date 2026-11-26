#!/usr/bin/env bash
set -euo pipefail

# Backup manual instan database PostgreSQL ke direktori backups persisten
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$PROJECT_ROOT"

ENV_FILE="$PROJECT_ROOT/.env.server"
if [ ! -f "$ENV_FILE" ]; then
  echo "[ERROR] File .env.server tidak ditemukan. Jalankan ./deploy/linux/auto-build.sh terlebih dahulu." >&2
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
BACKUPS_DIR="$(read_env_val "YPTI_BACKUPS_DIR" "$PROJECT_ROOT/backups")"

mkdir -p "$BACKUPS_DIR"
TS="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="$BACKUPS_DIR/ypti-manual-${TS}.sql.gz"

echo "[BACKUP] Membuat cadangan database '$PG_DB_VAL' ke $OUT_FILE ..."
docker compose --env-file "$ENV_FILE" exec -T db pg_dump -U "$PG_USER_VAL" -d "$PG_DB_VAL" --clean --if-exists --no-owner --no-privileges | gzip -c > "$OUT_FILE"
echo "[BACKUP] Selesai: $OUT_FILE"
