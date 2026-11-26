#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# PT YPTI Tool Room ERP - Linux All-in-One Auto-Build & Server Deployment
# Membangun & menjalankan Frontend + Backend (Next.js) + PostgreSQL + Caddy + Auto-Backup
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$PROJECT_ROOT"

STORAGE_ROOT="${1:-${YPTI_DATA_DIR:-/opt/ypti-toolroom}}"

echo "==========================================================================="
echo "  PT YOGYAKARTA PRECISION TOOLING INDUSTRIES (PT YPTI)"
echo "  Linux On-Premise 24/7 Auto-Build & Full-Stack Deployment (BE + FE + DB)"
echo "==========================================================================="
echo ""

# 1. Validasi Docker & Docker Compose
if ! command -v docker >/dev/null 2>&1; then
  echo "[ERROR] Docker belum terpasang di server Linux ini." >&2
  echo "        Pasang Docker Engine + Docker Compose plugin lalu jalankan ulang." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "[ERROR] Docker daemon belum berjalan atau user saat ini belum memiliki izin Docker." >&2
  echo "        Jalankan dengan sudo atau tambahkan user ke grup docker: sudo usermod -aG docker \$USER" >&2
  exit 1
fi

if docker compose version >/dev/null 2>&1; then
  COMPOSE_CMD=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE_CMD=(docker-compose)
else
  echo "[ERROR] Docker Compose plugin tidak ditemukan." >&2
  exit 1
fi

echo "[1/6] Docker & Docker Compose aktif."

# 2. Buat & validasi folder penyimpanan host persisten (non-root, non-RAM)
echo "[2/6] Menyiapkan direktori penyimpanan persisten ($STORAGE_ROOT)..."
bash "$SCRIPT_DIR/init-storage.sh" "$STORAGE_ROOT"

# Salin snapshot DB bila ada di folder repo dan belum ada di host storage
if [ -f "$PROJECT_ROOT/deploy/snapshot/ypti-db-snapshot.json" ] && [ ! -f "$STORAGE_ROOT/snapshot/ypti-db-snapshot.json" ]; then
  cp "$PROJECT_ROOT/deploy/snapshot/ypti-db-snapshot.json" "$STORAGE_ROOT/snapshot/ypti-db-snapshot.json"
  echo "      Snapshot migrasi disalin ke $STORAGE_ROOT/snapshot/ypti-db-snapshot.json"
fi

# 3. Buat / perbarui .env.server secara aman
ENV_FILE="$PROJECT_ROOT/.env.server"

gen_hex() {
  local byte_len="$1"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$byte_len"
  else
    head -c "$byte_len" /dev/urandom | od -An -tx1 | tr -d ' \n'
  fi
}

upsert_env() {
  local key="$1"
  local val="$2"
  local file="$3"
  if grep -qE "^${key}=" "$file"; then
    sed -i.bak "s|^${key}=.*|${key}=${val}|" "$file" && rm -f "${file}.bak"
  else
    printf "\n%s=%s\n" "$key" "$val" >> "$file"
  fi
}

if [ ! -f "$ENV_FILE" ]; then
  echo "[3/6] Membuat .env.server dengan kunci kriptografi acak..."
  PG_PASS="$(gen_hex 16)"
  AUTH_SECRET="$(gen_hex 32)"
  cp "$PROJECT_ROOT/deploy/.env.example" "$ENV_FILE"
  sed -i.bak "s|GANTI_DENGAN_SANDI_KUAT_MIN_24_KARAKTER|${PG_PASS}|g" "$ENV_FILE" && rm -f "${ENV_FILE}.bak"
  sed -i.bak "s|GANTI_DENGAN_RANDOM_HEX_64_KARAKTER|${AUTH_SECRET}|g" "$ENV_FILE" && rm -f "${ENV_FILE}.bak"
  chmod 600 "$ENV_FILE"
else
  echo "[3/6] Menggunakan .env.server yang sudah ada (kredensial tetap terjaga)."
fi

upsert_env "YPTI_DATA_DIR" "$STORAGE_ROOT" "$ENV_FILE"
upsert_env "YPTI_PG_DATA_DIR" "$STORAGE_ROOT/postgres" "$ENV_FILE"
upsert_env "YPTI_BACKUPS_DIR" "$STORAGE_ROOT/backups" "$ENV_FILE"
upsert_env "YPTI_CADDY_DATA_DIR" "$STORAGE_ROOT/caddy-data" "$ENV_FILE"
upsert_env "YPTI_CADDY_CONFIG_DIR" "$STORAGE_ROOT/caddy-config" "$ENV_FILE"
upsert_env "YPTI_SNAPSHOT_DIR" "$STORAGE_ROOT/snapshot" "$ENV_FILE"

# Baca konfigurasi PG & Cloudflare Tunnel dari .env.server
read_env_val() {
  local key="$1"
  local default_val="$2"
  local raw
  raw="$(grep -E "^${key}=" "$ENV_FILE" | tail -n1 | cut -d'=' -f2- || true)"
  raw="${raw%$'\r'}"
  if [ -n "$raw" ]; then
    echo "$raw"
  else
    echo "$default_val"
  fi
}

PG_USER_VAL="$(read_env_val "POSTGRES_USER" "ypti_erp")"
PG_DB_VAL="$(read_env_val "POSTGRES_DB" "ypti_toolroom")"
TUNNEL_TOKEN="$(read_env_val "CLOUDFLARE_TUNNEL_TOKEN" "")"

COMPOSE_ARGS=(--env-file "$ENV_FILE")
if [ -n "$TUNNEL_TOKEN" ]; then
  COMPOSE_ARGS+=(--profile tunnel)
fi

# 4. Build & jalankan seluruh stack Docker (db + app BE/FE + caddy + db-backup)
echo "[4/6] Membangun image & menyalakan seluruh container (BE + FE + DB + Caddy + Backup)..."
"${COMPOSE_CMD[@]}" "${COMPOSE_ARGS[@]}" up -d --build

# 5. Tunggu PostgreSQL siap lalu jalankan migrasi skema + snapshot/seed + backfill
echo "[5/6] Menunggu PostgreSQL ($PG_DB_VAL) siap menerima koneksi..."
DB_READY=0
for _ in $(seq 1 45); do
  if "${COMPOSE_CMD[@]}" --env-file "$ENV_FILE" exec -T db pg_isready -U "$PG_USER_VAL" -d "$PG_DB_VAL" >/dev/null 2>&1; then
    DB_READY=1
    break
  fi
  sleep 2
done

if [ "$DB_READY" -ne 1 ]; then
  echo "[ERROR] Database PostgreSQL belum siap setelah 90 detik." >&2
  exit 1
fi

HAS_EXISTING_USER_TABLE="$("${COMPOSE_CMD[@]}" --env-file "$ENV_FILE" exec -T db psql -U "$PG_USER_VAL" -d "$PG_DB_VAL" -tAc "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name='User';" 2>/dev/null | tr -d '[:space:]' || true)"
if [ "$HAS_EXISTING_USER_TABLE" = "1" ]; then
  PRE_UPGRADE_FILE="$STORAGE_ROOT/backups/ypti-pre-upgrade-$(date +%Y%m%d-%H%M%S).sql.gz"
  echo "      Membuat cadangan pra-upgrade otomatis ke $PRE_UPGRADE_FILE..."
  if "${COMPOSE_CMD[@]}" --env-file "$ENV_FILE" exec -T db pg_dump -U "$PG_USER_VAL" -d "$PG_DB_VAL" --clean --if-exists --no-owner --no-privileges | gzip -c > "$PRE_UPGRADE_FILE"; then
    echo "      Backup pra-upgrade tersimpan."
  else
    rm -f "$PRE_UPGRADE_FILE"
    echo "[WARN] Backup pra-upgrade gagal; melanjutkan bootstrap."
  fi
fi

echo "      Menjalankan Prisma DB Push + Snapshot/Seed + Backfill v2..."
"${COMPOSE_CMD[@]}" --env-file "$ENV_FILE" exec -T app node scripts/bootstrap-db.mjs

# Ekspor sertifikat CA internal Caddy untuk kamera QR HP/tablet di LAN
sleep 2
mkdir -p "$PROJECT_ROOT/deploy/certs"
if docker cp ypti-toolroom-proxy:/data/caddy/pki/authorities/local/root.crt "$STORAGE_ROOT/certs/ypti-local-ca.crt" >/dev/null 2>&1; then
  cp "$STORAGE_ROOT/certs/ypti-local-ca.crt" "$PROJECT_ROOT/deploy/certs/ypti-local-ca.crt"
fi

# 6. Verifikasi healthcheck endpoint
echo "[6/6] Memverifikasi endpoint /api/health..."
HEALTH_OK=0
for _ in $(seq 1 15); do
  if command -v curl >/dev/null 2>&1; then
    if HEALTH_JSON="$(curl -fsS --max-time 5 http://127.0.0.1:3000/api/health 2>/dev/null)"; then
      echo "      Healthcheck: $HEALTH_JSON"
      HEALTH_OK=1
      break
    fi
  elif command -v wget >/dev/null 2>&1; then
    if HEALTH_JSON="$(wget -qO- --timeout=5 http://127.0.0.1:3000/api/health 2>/dev/null)"; then
      echo "      Healthcheck: $HEALTH_JSON"
      HEALTH_OK=1
      break
    fi
  fi
  sleep 2
done

if [ "$HEALTH_OK" -ne 1 ]; then
  echo "[WARN] Healthcheck belum merespons cepat; cek log container: docker logs -f ypti-toolroom-app"
fi

LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || echo 'IP-SERVER-LINUX')"

echo ""
echo "==========================================================================="
echo " [SUKSES] SERVER LINUX 24/7 PT YPTI TOOL ROOM ERP SUDAH AKTIF!"
echo "==========================================================================="
echo " Direktori Data Disk   : $STORAGE_ROOT"
echo "   - PostgreSQL Data   : $STORAGE_ROOT/postgres"
echo "   - Backup Harian     : $STORAGE_ROOT/backups (retensi 14 hari)"
echo "   - Sertifikat CA     : $STORAGE_ROOT/certs/ypti-local-ca.crt"
echo ""
echo " Akses Lokal           : http://localhost:3000"
echo " Akses LAN HTTP        : http://${LAN_IP}"
echo " Akses LAN HTTPS (QR)  : https://${LAN_IP}"
echo ""
echo " Akun Default (jika fresh seed):"
echo "   Super Admin : 10001 / admin123"
echo "   Admin       : 10002 / admin123"
echo "   Operator    : NIK Karyawan (contoh EMP-0101) / operator123 (wajib ganti saat login)"
echo "==========================================================================="
