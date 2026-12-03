import { encodeCode128 } from '@/lib/code128';

export type ThermalLabelSizeKey =
  | '25x15'
  | '30x15'
  | '33x15'
  | '30x20'
  | '40x20'
  | '40x25'
  | '40x30'
  | '50x30'
  | '50x40'
  | '60x40';

export interface ThermalLabelPreset {
  key: ThermalLabelSizeKey;
  label: string;
  widthMm: number;
  heightMm: number;
  gapMm: number;
  includeTitle: boolean;
  includeNotes: boolean;
  maxTitleChars: number;
  maxNotesChars: number;
  barcodeHeightDots: number;
  titleFont: '1' | '2';
}

export const THERMAL_LABEL_PRESETS: Record<ThermalLabelSizeKey, ThermalLabelPreset> = {
  '25x15': {
    key: '25x15',
    label: '25 x 15 mm (Super Mini - Barcode & Kode)',
    widthMm: 25,
    heightMm: 15,
    gapMm: 2,
    includeTitle: false,
    includeNotes: false,
    maxTitleChars: 0,
    maxNotesChars: 0,
    barcodeHeightDots: 64,
    titleFont: '1',
  },
  '30x15': {
    key: '30x15',
    label: '30 x 15 mm (Mini Ringkas - Barcode & Kode)',
    widthMm: 30,
    heightMm: 15,
    gapMm: 2,
    includeTitle: false,
    includeNotes: false,
    maxTitleChars: 0,
    maxNotesChars: 0,
    barcodeHeightDots: 66,
    titleFont: '1',
  },
  '33x15': {
    key: '33x15',
    label: '33 x 15 mm (Mini - Barcode & Kode Saja)',
    widthMm: 33,
    heightMm: 15,
    gapMm: 2,
    includeTitle: false,
    includeNotes: false,
    maxTitleChars: 0,
    maxNotesChars: 0,
    barcodeHeightDots: 66,
    titleFont: '1',
  },
  '30x20': {
    key: '30x20',
    label: '30 x 20 mm (Kecil + Nama Alat)',
    widthMm: 30,
    heightMm: 20,
    gapMm: 2,
    includeTitle: true,
    includeNotes: false,
    maxTitleChars: 18,
    maxNotesChars: 0,
    barcodeHeightDots: 70,
    titleFont: '1',
  },
  '40x20': {
    key: '40x20',
    label: '40 x 20 mm (Standar Pendek + Nama)',
    widthMm: 40,
    heightMm: 20,
    gapMm: 2,
    includeTitle: true,
    includeNotes: false,
    maxTitleChars: 24,
    maxNotesChars: 0,
    barcodeHeightDots: 72,
    titleFont: '1',
  },
  '40x25': {
    key: '40x25',
    label: '40 x 25 mm (Standar 1 Line - Default)',
    widthMm: 40,
    heightMm: 25,
    gapMm: 2,
    includeTitle: true,
    includeNotes: false,
    maxTitleChars: 24,
    maxNotesChars: 0,
    barcodeHeightDots: 86,
    titleFont: '2',
  },
  '40x30': {
    key: '40x30',
    label: '40 x 30 mm (Dengan Catatan Tipe)',
    widthMm: 40,
    heightMm: 30,
    gapMm: 2,
    includeTitle: true,
    includeNotes: true,
    maxTitleChars: 24,
    maxNotesChars: 28,
    barcodeHeightDots: 96,
    titleFont: '2',
  },
  '50x30': {
    key: '50x30',
    label: '50 x 30 mm (Lebar + Catatan Tipe)',
    widthMm: 50,
    heightMm: 30,
    gapMm: 2,
    includeTitle: true,
    includeNotes: true,
    maxTitleChars: 30,
    maxNotesChars: 36,
    barcodeHeightDots: 102,
    titleFont: '2',
  },
  '50x40': {
    key: '50x40',
    label: '50 x 40 mm (Ekstra Tinggi + Detail)',
    widthMm: 50,
    heightMm: 40,
    gapMm: 2,
    includeTitle: true,
    includeNotes: true,
    maxTitleChars: 30,
    maxNotesChars: 36,
    barcodeHeightDots: 132,
    titleFont: '2',
  },
  '60x40': {
    key: '60x40',
    label: '60 x 40 mm (Label Rak / Box Besar)',
    widthMm: 60,
    heightMm: 40,
    gapMm: 2,
    includeTitle: true,
    includeNotes: true,
    maxTitleChars: 36,
    maxNotesChars: 44,
    barcodeHeightDots: 136,
    titleFont: '2',
  },
};

export const THERMAL_DOTS_PER_MM = 8; // Standar Xprinter XP-D4601B = 203 DPI

export type ThermalInkProfile = 'NORMAL' | 'THIN' | 'EXTRA_THIN';

export interface ThermalInkProfileParams {
  barWidthReduction: number;
  density: number;
  speed: number;
}

export function resolveDefaultInkProfile(preset: ThermalLabelPreset): ThermalInkProfile {
  return preset.widthMm < 40 ? 'THIN' : 'NORMAL';
}

export function getInkProfileParams(profile: ThermalInkProfile): ThermalInkProfileParams {
  switch (profile) {
    case 'EXTRA_THIN':
      return { barWidthReduction: 0.36, density: 4, speed: 3 };
    case 'THIN':
      return { barWidthReduction: 0.25, density: 6, speed: 3 };
    case 'NORMAL':
    default:
      return { barWidthReduction: 0, density: 8, speed: 3 };
  }
}

export interface TsplPrintableUnit {
  unitCode: string;
  title?: string | null;
  notes?: string | null;
}

export interface TsplBarcodeGeometry {
  widthDots: number;
  heightDots: number;
  totalModules: number;
  narrow: 1 | 2;
  barTotalDots: number;
  xDots: number;
  barWidthMm: number;
  leftOffsetMm: number;
}

/**
 * Membersihkan teks agar aman dalam perintah TSPL:
 * - Hanya ASCII cetak (0x20..0x7E)
 * - Menghapus tanda kutip ganda (") dan backslash (\) yang dapat memutus argumen TSPL
 */
export function sanitizeTsplText(raw: string | null | undefined, maxLength = 32): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/["\\]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return maxLength > 0 ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Menghitung lebar modul Code 128 asli dan memilih lebar batang (`narrow` 1 atau 2 dots)
 * serta posisi X rata tengah agar barcode dan quiet zone tidak pernah terpotong.
 */
export function computeTsplBarcodeGeometry(
  unitCode: string,
  preset: ThermalLabelPreset
): TsplBarcodeGeometry {
  const widthDots = preset.widthMm * THERMAL_DOTS_PER_MM;
  const heightDots = preset.heightMm * THERMAL_DOTS_PER_MM;
  const encoded = encodeCode128(unitCode, 0);
  const totalModules = encoded ? encoded.totalModules : Math.max(80, (unitCode.length + 3) * 11 + 2);

  // Sisakan quiet zone minimal 10 modul per sisi (atau min 16 dots saat narrow=2)
  const minQuietEachSideForTwo = 20;
  const canUseNarrow2 = totalModules * 2 <= widthDots - minQuietEachSideForTwo * 2;
  const narrow: 1 | 2 = canUseNarrow2 ? 2 : 1;
  const barTotalDots = totalModules * narrow;
  const xDots = Math.max(8, Math.floor((widthDots - barTotalDots) / 2));

  return {
    widthDots,
    heightDots,
    totalModules,
    narrow,
    barTotalDots,
    xDots,
    barWidthMm: barTotalDots / THERMAL_DOTS_PER_MM,
    leftOffsetMm: xDots / THERMAL_DOTS_PER_MM,
  };
}

/**
 * Mengembalikan daftar `unitCode` yang lebar batangnya menyisakan kurang dari 1 mm (8 dots)
 * quiet zone di tiap sisi pada preset ukuran thermal tertentu.
 */
export function findOverflowingUnitCodes(
  units: readonly Pick<TsplPrintableUnit, 'unitCode'>[],
  preset: ThermalLabelPreset
): string[] {
  const minQuietDotsPerSide = THERMAL_DOTS_PER_MM; // min 1 mm (8 dots) per sisi
  const overflow: string[] = [];
  for (const u of units) {
    const clean = sanitizeTsplText(u.unitCode.trim().toUpperCase(), 36);
    if (!clean) continue;
    const geom = computeTsplBarcodeGeometry(clean, preset);
    if (geom.barTotalDots > geom.widthDots - minQuietDotsPerSide * 2) {
      overflow.push(clean);
    }
  }
  return overflow;
}

/**
 * Membangun array perintah TSPL siap kirim ke `qz.print(config, commands)`
 * untuk printer thermal label 203 DPI (Xprinter XP-D4601B).
 */
export function buildTsplCommandsForUnits(params: {
  units: TsplPrintableUnit[];
  toolName: string;
  presetKey: ThermalLabelSizeKey;
  inkProfile?: ThermalInkProfile;
}): string[] {
  const preset = THERMAL_LABEL_PRESETS[params.presetKey] || THERMAL_LABEL_PRESETS['40x25'];
  const effectiveProfile = params.inkProfile ?? resolveDefaultInkProfile(preset);
  const { density, speed } = getInkProfileParams(effectiveProfile);
  const commands: string[] = [];

  for (const unit of params.units) {
    const cleanCode = sanitizeTsplText(unit.unitCode.trim().toUpperCase(), 36);
    if (!cleanCode) continue;

    const geom = computeTsplBarcodeGeometry(cleanCode, preset);
    const cleanTitle = preset.includeTitle
      ? sanitizeTsplText(unit.title || params.toolName || 'TOOL', preset.maxTitleChars)
      : '';
    const cleanNotes =
      preset.includeNotes && unit.notes
        ? sanitizeTsplText(unit.notes, preset.maxNotesChars)
        : '';

    const marginX = preset.widthMm >= 50 ? 20 : preset.widthMm <= 28 ? 8 : 14;
    let barcodeY = preset.heightMm <= 16 ? 12 : 20;
    let barcodeH = preset.barcodeHeightDots;

    commands.push(
      `SIZE ${preset.widthMm} mm, ${preset.heightMm} mm\r\n`,
      `GAP ${preset.gapMm} mm, 0 mm\r\n`,
      `DIRECTION 1\r\n`,
      `SPEED ${speed}\r\n`,
      `DENSITY ${density}\r\n`,
      `CLS\r\n`
    );

    if (preset.includeTitle && cleanTitle) {
      const titleY = preset.heightMm <= 20 ? 8 : 12;
      commands.push(`TEXT ${marginX},${titleY},"${preset.titleFont}",0,1,1,"${cleanTitle}"\r\n`);
      if (cleanNotes) {
        commands.push(`TEXT ${marginX},38,"1",0,1,1,"${cleanNotes}"\r\n`);
        barcodeY = 60;
        barcodeH = Math.max(64, preset.barcodeHeightDots - 8);
      } else {
        barcodeY = preset.heightMm <= 20 ? 28 : 44;
      }
    }

    commands.push(
      `BARCODE ${geom.xDots},${barcodeY},"128",${barcodeH},1,0,${geom.narrow},${geom.narrow},"${cleanCode}"\r\n`,
      `PRINT 1,1\r\n`
    );
  }

  return commands;
}
