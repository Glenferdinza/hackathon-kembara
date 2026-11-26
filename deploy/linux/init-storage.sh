#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# PT YPTI Tool Room ERP - Idempotent Linux Host Persistent Storage Initializer
# Membuat struktur folder penyimpanan disk lokal yang aman (NON-ROOT & NON-RAM)
# Default: /opt/ypti-toolroom
# ==============================================================================

TARGET_DIR="${1:-${YPTI_DATA_DIR:-/opt/ypti-toolroom}}"

validate_storage_path() {
  local raw_path="$1"

  if [ -z "$raw_path" ]; then
    echo "[ERROR] Path direktori penyimpanan tidak boleh kosong." >&2
    exit 1
  fi

  case "$raw_path" in
    /*) ;;
    *)
      echo "[ERROR] Path harus berupa path absolut yang diawali '/' (diterima: '$raw_path')." >&2
      exit 1
      ;;
  esac

  case "$raw_path" in
    *".."*|*" "*|*$'\t'*)
      echo "[ERROR] Path tidak valid atau mengandung segmen '..' / spasi: '$raw_path'." >&2
      exit 1
      ;;
  esac

  # Normalisasi trailing slash (kecuali jika hanya '/')
  local clean_path="$raw_path"
  while [ "${#clean_path}" -gt 1 ] && [ "${clean_path%/}" != "$clean_path" ]; do
    clean_path="${clean_path%/}"
  done

  # Tolak root '/' dan seluruh direktori sistem utama secara langsung
  local forbidden_exact=(
    "/" "/bin" "/boot" "/dev" "/etc" "/home" "/lib" "/lib64"
    "/media" "/mnt" "/opt" "/proc" "/root" "/run" "/sbin"
    "/srv" "/sys" "/tmp" "/usr" "/var" "/var/tmp" "/var/run" "/lost+found"
  )
  for f in "${forbidden_exact[@]}"; do
    if [ "$clean_path" = "$f" ]; then
      echo "[ERROR] DILARANG memakai direktori root atau direktori sistem utama '$clean_path' untuk data aplikasi!" >&2
      echo "        Gunakan subdirektori khusus, contoh: /opt/ypti-toolroom" >&2
      exit 1
    fi
  done

  # Tolak penempatan di dalam pohon direktori OS kritis
  local forbidden_prefixes=(
    "/bin/" "/boot/" "/dev/" "/etc/" "/lib/" "/lib64/"
    "/proc/" "/root/" "/run/" "/sbin/" "/sys/" "/tmp/" "/usr/"
    "/var/tmp/" "/var/run/"
  )
  for p in "${forbidden_prefixes[@]}"; do
    case "$clean_path" in
      "$p"*)
        echo "[ERROR] DILARANG menempatkan penyimpanan database di dalam direktori sistem '$p' (path: '$clean_path')." >&2
        exit 1
        ;;
    esac
  done

  VALIDATED_DIR="$clean_path"
}

VALIDATED_DIR=""
validate_storage_path "$TARGET_DIR"

echo "[STORAGE] Menyiapkan direktori penyimpanan persisten di: $VALIDATED_DIR"

SUBDIRS=(
  "$VALIDATED_DIR"
  "$VALIDATED_DIR/postgres"
  "$VALIDATED_DIR/backups"
  "$VALIDATED_DIR/caddy-data"
  "$VALIDATED_DIR/caddy-config"
  "$VALIDATED_DIR/snapshot"
  "$VALIDATED_DIR/certs"
)

for dir in "${SUBDIRS[@]}"; do
  if [ ! -d "$dir" ]; then
    mkdir -p "$dir"
    echo "  + Dibuat: $dir"
  else
    echo "  = Sudah ada: $dir"
  fi
done

# Pastikan direktori berada di disk fisik persisten, bukan tmpfs/ramfs (RAM volatil)
if command -v df >/dev/null 2>&1; then
  FS_TYPE="$(df -PT "$VALIDATED_DIR" 2>/dev/null | awk 'NR==2 {print $2}' || true)"
  if [ "$FS_TYPE" = "tmpfs" ] || [ "$FS_TYPE" = "ramfs" ]; then
    echo "[ERROR] Direktori '$VALIDATED_DIR' berada pada filesystem RAM volatil ($FS_TYPE)!" >&2
    echo "        Database PostgreSQL wajib memakai disk lokal persisten agar data tidak hilang saat reboot." >&2
    exit 1
  fi
  if [ -n "$FS_TYPE" ]; then
    echo "[STORAGE] Filesystem terverifikasi: $FS_TYPE (disk lokal persisten)"
  fi
fi

chmod 755 "$VALIDATED_DIR" \
  "$VALIDATED_DIR/caddy-data" \
  "$VALIDATED_DIR/caddy-config" \
  "$VALIDATED_DIR/snapshot" \
  "$VALIDATED_DIR/certs"
chmod 700 "$VALIDATED_DIR/postgres"
chmod 750 "$VALIDATED_DIR/backups"

echo "[STORAGE] Struktur penyimpanan persisten siap digunakan."
