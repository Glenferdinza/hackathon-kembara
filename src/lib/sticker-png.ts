import { encodeCode128 } from '@/lib/code128';
import {
  getInkProfileParams,
  resolveDefaultInkProfile,
  THERMAL_LABEL_PRESETS,
  type ThermalInkProfile,
  type ThermalLabelPreset,
  type ThermalLabelSizeKey,
  type TsplPrintableUnit,
} from '@/lib/tspl-label';

export const PNG_PIXELS_PER_MM = 24; // ~609.6 DPI = kelipatan tepat 3x dari 203 DPI (8 dots/mm)

export interface StickerPngDimensions {
  labelWidthPx: number;
  labelHeightPx: number;
  canvasWidthPx: number;
  canvasHeightPx: number;
  cols: number;
  rows: number;
  gapPx: number;
  paddingPx: number;
}

export function computeStickerPngDimensions(params: {
  presetKey: ThermalLabelSizeKey;
  count: number;
}): StickerPngDimensions {
  const preset = THERMAL_LABEL_PRESETS[params.presetKey] || THERMAL_LABEL_PRESETS['40x25'];
  const safeCount = Math.max(1, params.count);

  if (safeCount === 1) {
    const labelWidthPx = Math.round(preset.widthMm * PNG_PIXELS_PER_MM);
    const labelHeightPx = Math.round(preset.heightMm * PNG_PIXELS_PER_MM);
    return {
      labelWidthPx,
      labelHeightPx,
      canvasWidthPx: labelWidthPx,
      canvasHeightPx: labelHeightPx,
      cols: 1,
      rows: 1,
      gapPx: 0,
      paddingPx: 0,
    };
  }

  const cols = safeCount > 100 ? 5 : safeCount > 30 ? 4 : Math.min(3, safeCount);
  const rows = Math.ceil(safeCount / cols);
  const gapPx = 32;
  const paddingPx = 44;
  const rawLabelW = Math.round(preset.widthMm * PNG_PIXELS_PER_MM);
  const rawLabelH = Math.round(preset.heightMm * PNG_PIXELS_PER_MM);
  const rawCanvasW = paddingPx * 2 + cols * rawLabelW + (cols - 1) * gapPx;
  const rawCanvasH = paddingPx * 2 + rows * rawLabelH + (rows - 1) * gapPx;

  // Jaga agar lebar & tinggi kanvas selalu aman di bawah batas 12.000 px browser
  const scaleFactor = Math.min(
    1,
    rawCanvasH > 12000 ? 12000 / rawCanvasH : 1,
    rawCanvasW > 12000 ? 12000 / rawCanvasW : 1
  );
  const labelWidthPx = Math.max(180, Math.round(rawLabelW * scaleFactor));
  const labelHeightPx = Math.max(90, Math.round(rawLabelH * scaleFactor));

  return {
    labelWidthPx,
    labelHeightPx,
    canvasWidthPx: paddingPx * 2 + cols * labelWidthPx + (cols - 1) * gapPx,
    canvasHeightPx: paddingPx * 2 + rows * labelHeightPx + (rows - 1) * gapPx,
    cols,
    rows,
    gapPx,
    paddingPx,
  };
}

function fitTextTruncated(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const clean = text.trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let end = clean.length;
  while (end > 1 && ctx.measureText(`${clean.slice(0, end)}...`).width > maxWidth) {
    end -= 1;
  }
  return `${clean.slice(0, end)}...`;
}

function drawSingleStickerOnCanvas(
  ctx: CanvasRenderingContext2D,
  params: {
    x: number;
    y: number;
    w: number;
    h: number;
    unit: TsplPrintableUnit;
    toolName: string;
    preset: ThermalLabelPreset;
    inkProfile: ThermalInkProfile;
    drawBorder: boolean;
  }
) {
  const { x, y, w, h, unit, toolName, preset, inkProfile, drawBorder } = params;
  const { barWidthReduction } = getInkProfileParams(inkProfile);

  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y, w, h);

  if (drawBorder) {
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }

  const isSmallLabel = preset.widthMm < 40;
  const padX = isSmallLabel
    ? Math.max(24, Math.round(w * 0.04))
    : Math.max(24, Math.round(w * 0.045));
  const innerW = w - padX * 2;
  let cursorY = Math.round(h * 0.06);

  ctx.fillStyle = '#0F172A';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  const effectiveTitle = (unit.title || toolName || '').trim();
  if (preset.includeTitle && effectiveTitle) {
    const titlePx = Math.max(24, Math.round(h * 0.085));
    ctx.font = `600 ${titlePx}px "Segoe UI", system-ui, -apple-system, sans-serif`;
    const fittedTitle = fitTextTruncated(ctx, effectiveTitle, innerW);
    ctx.fillText(fittedTitle, x + w / 2, y + cursorY);
    cursorY += titlePx + 10;
  }

  if (preset.includeNotes && unit.notes?.trim()) {
    const notePx = Math.max(20, Math.round(h * 0.062));
    ctx.font = `500 ${notePx}px "Segoe UI", system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = '#334155';
    const fittedNote = fitTextTruncated(ctx, unit.notes, innerW);
    ctx.fillText(fittedNote, x + w / 2, y + cursorY);
    cursorY += notePx + 10;
  }

  const codeLabelPx = Math.max(
    24,
    Math.round(h * (preset.heightMm <= 16 ? 0.115 : preset.heightMm <= 21 ? 0.1 : 0.09))
  );
  const bottomMargin = Math.max(16, Math.round(h * 0.055));
  const barAreaTop = y + cursorY + (preset.heightMm <= 16 ? 4 : 8);
  const barHeight = Math.max(72, y + h - bottomMargin - codeLabelPx - 12 - barAreaTop);

  // Gunakan quietZone=0 saat menghitung bar agar area putih di kiri/kanan stiker menjadi quiet zone alami
  // dan mengunci moduleWidth ke kelipatan integer pixel (pada 24 px/mm: 3 px = tepat 1 dot 203 DPI).
  const encoded = encodeCode128(unit.unitCode.trim().toUpperCase(), 0);
  if (encoded) {
    const rawModulePx = Math.max(1, Math.floor(innerW / encoded.totalModules));
    // Snap ke kelipatan 3 px (= 1 dot 203 DPI) saat muat agar anti-aliasing nol saat cetak driver thermal
    const moduleWidth =
      rawModulePx >= 6
        ? Math.floor(rawModulePx / 3) * 3
        : rawModulePx >= 3
        ? 3
        : rawModulePx;
    const totalBarPx = encoded.totalModules * moduleWidth;
    const barStartX = Math.round(x + (w - totalBarPx) / 2);

    const trimPx =
      barWidthReduction > 0 && moduleWidth >= 3
        ? Math.min(moduleWidth - 1, Math.max(1, Math.round(moduleWidth * barWidthReduction)))
        : 0;

    ctx.fillStyle = '#000000';
    for (const bar of encoded.bars) {
      const fullW = bar.width * moduleWidth;
      const drawW = trimPx > 0 ? Math.max(1, fullW - trimPx) : fullW;
      const drawX =
        trimPx > 0
          ? barStartX + bar.x * moduleWidth + Math.floor((fullW - drawW) / 2)
          : barStartX + bar.x * moduleWidth;
      ctx.fillRect(drawX, barAreaTop, drawW, barHeight);
    }
  }

  ctx.fillStyle = '#0F172A';
  ctx.font = `${isSmallLabel ? 500 : 600} ${codeLabelPx}px "Segoe UI", "Consolas", sans-serif`;
  ctx.fillText(
    unit.unitCode.trim().toUpperCase(),
    x + w / 2,
    barAreaTop + barHeight + 8
  );

  ctx.restore();
}

export async function renderStickersToPngBlob(params: {
  units: TsplPrintableUnit[];
  toolName: string;
  presetKey: ThermalLabelSizeKey;
  inkProfile?: ThermalInkProfile;
}): Promise<Blob> {
  if (typeof document === 'undefined') {
    throw new Error('Pembuatan gambar PNG hanya tersedia di browser.');
  }
  const preset = THERMAL_LABEL_PRESETS[params.presetKey] || THERMAL_LABEL_PRESETS['40x25'];
  const effectiveProfile = params.inkProfile ?? resolveDefaultInkProfile(preset);
  const dims = computeStickerPngDimensions({
    presetKey: preset.key,
    count: params.units.length,
  });

  const canvas = document.createElement('canvas');
  canvas.width = dims.canvasWidthPx;
  canvas.height = dims.canvasHeightPx;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context tidak tersedia di perangkat ini.');
  }

  ctx.fillStyle = '#F8FAFC';
  ctx.fillRect(0, 0, dims.canvasWidthPx, dims.canvasHeightPx);

  const isSheet = params.units.length > 1;
  params.units.forEach((unit, idx) => {
    const col = idx % dims.cols;
    const row = Math.floor(idx / dims.cols);
    const sx = dims.paddingPx + col * (dims.labelWidthPx + dims.gapPx);
    const sy = dims.paddingPx + row * (dims.labelHeightPx + dims.gapPx);
    drawSingleStickerOnCanvas(ctx, {
      x: sx,
      y: sy,
      w: dims.labelWidthPx,
      h: dims.labelHeightPx,
      unit,
      toolName: params.toolName,
      preset,
      inkProfile: effectiveProfile,
      drawBorder: isSheet,
    });
  });

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Gagal mengonversi kanvas ke berkas PNG.'));
    }, 'image/png');
  });
}

export async function downloadStickersAsPng(params: {
  units: TsplPrintableUnit[];
  toolCode: string;
  toolName: string;
  presetKey: ThermalLabelSizeKey;
  inkProfile?: ThermalInkProfile;
}): Promise<string> {
  const blob = await renderStickersToPngBlob(params);
  const preset = THERMAL_LABEL_PRESETS[params.presetKey] || THERMAL_LABEL_PRESETS['40x25'];
  const fileBase =
    params.units.length === 1
      ? params.units[0].unitCode.replace(/[^A-Z0-9_-]+/gi, '_')
      : `${params.toolCode.replace(/[^A-Z0-9_-]+/gi, '_')}_stiker_${params.units.length}pcs`;
  const fileName = `${fileBase}_${preset.widthMm}x${preset.heightMm}mm.png`;

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return fileName;
}
