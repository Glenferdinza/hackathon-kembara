/**
 * Foto master Tool / Inventaris. Disimpan sebagai data URL JPEG terkompresi
 * di kolom `imageData`, dan dilayani lewat endpoint biner terpisah agar daftar
 * master tidak membawa payload gambar.
 */

export const ITEM_IMAGE_MAX_DATA_URL_LENGTH = 1_500_000; // ~1,1 MB biner
const DATA_URL_REGEX = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/;

export type ItemImageInput =
  | { kind: 'unchanged' }
  | { kind: 'remove' }
  | { kind: 'set'; dataUrl: string }
  | { kind: 'invalid'; error: string };

/** Body field `imageData`: undefined = tidak diubah, null/'' = hapus foto, string = foto baru. */
export function parseItemImageInput(value: unknown): ItemImageInput {
  if (value === undefined) return { kind: 'unchanged' };
  if (value === null || (typeof value === 'string' && value.trim() === '')) return { kind: 'remove' };
  if (typeof value !== 'string') return { kind: 'invalid', error: 'Format foto tidak valid.' };
  const clean = value.trim();
  if (clean.length > ITEM_IMAGE_MAX_DATA_URL_LENGTH) {
    return { kind: 'invalid', error: 'Ukuran foto terlalu besar (maksimal sekitar 1 MB setelah kompresi).' };
  }
  if (!DATA_URL_REGEX.test(clean)) {
    return { kind: 'invalid', error: 'Format foto tidak valid. Gunakan gambar PNG, JPG, atau WEBP.' };
  }
  return { kind: 'set', dataUrl: clean };
}

export function decodeItemImageDataUrl(dataUrl: string): { mime: string; bytes: Buffer } | null {
  const match = DATA_URL_REGEX.exec(dataUrl);
  if (!match) return null;
  const mime = match[1] === 'jpg' ? 'image/jpeg' : `image/${match[1]}`;
  return { mime, bytes: Buffer.from(match[2], 'base64') };
}

/** Kompresi di browser: sisi terpanjang maksimal `maxDim` px, JPEG kualitas 0,8. */
export function compressImageFileToDataUrl(file: File, maxDim = 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas tidak tersedia'));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      };
      img.onerror = () => reject(new Error('Gagal membaca gambar'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Gagal memuat berkas'));
    reader.readAsDataURL(file);
  });
}
