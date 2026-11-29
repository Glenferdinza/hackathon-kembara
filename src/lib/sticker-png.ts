import { encodeCode128 } from '@/lib/code128';
import {
  THERMAL_LABEL_PRESETS,
  type ThermalLabelPreset,
  type ThermalLabelSizeKey,
  type TsplPrintableUnit,
} from '@/lib/tspl-label';

export const PNG_PIXELS_PER_MM = 12; // ~305 DPI untuk hasil PNG tajam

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
  const gapPx = 20;
  const paddingPx = 28;
  const rawLabelH = Math.round(preset.heightMm * PNG_PIXELS_PER_MM);
  const rawCanvasH = paddingPx * 2 + rows * rawLabelH + (rows - 1) * gapPx;

  // Jaga agar tinggi kanvas selalu aman di bawah batas 14.000 px browser
  const scaleFactor = rawCanvasH > 12000 ? 12000 / rawCanvasH : 1;
  const labelWidthPx = Math.max(180, Math.round(preset.widthMm * PNG_PIXELS_PER_MM * scaleFactor));
  const labelHeightPx = Math.max(90, Math.round(preset.heightMm * PNG_PIXELS_PER_MM * scaleFactor));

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
    drawBorder: boolean;
  }
) {
  const { x, y, w, h, unit, toolName, preset, drawBorder } = params;

  ctx.save();
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y, w, h);

  if (drawBorder) {
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }

  const padX = Math.max(10, Math.round(w * 0.045));
  const innerW = w - padX * 2;
  let cursorY = Math.round(h * 0.07);

  ctx.fillStyle = '#0F172A';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  if (preset.includeTitle && toolName.trim()) {
    const titlePx = Math.max(14, Math.round(h * 0.078));
    ctx.font = `700 ${titlePx}px "Segoe UI", system-ui, -apple-system, sans-serif`;
    const fittedTitle = fitTextTruncated(ctx, toolName, innerW);
    ctx.fillText(fittedTitle, x + w / 2, y + cursorY);
    cursorY += titlePx + 6;
  }

  if (preset.includeNotes && unit.notes?.trim()) {
    const notePx = Math.max(12, Math.round(h * 0.058));
    ctx.font = `500 ${notePx}px "Segoe UI", system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = '#334155';
    const fittedNote = fitTextTruncated(ctx, unit.notes, innerW);
    ctx.fillText(fittedNote, x + w / 2, y + cursorY);
    cursorY += notePx + 6;
  }

  const codeLabelPx =
    preset.heightMm <= 16
      ? preset.widthMm <= 28
        ? 15
        : 18
      : preset.heightMm <= 21
      ? 19
      : preset.widthMm >= 50
      ? 24
      : 22;
  const bottomMargin = Math.max(10, Math.round(h * 0.06));
  const barAreaTop = y + cursorY + (preset.heightMm <= 16 ? 2 : 4);
  const barHeight = Math.max(36, y + h - bottomMargin - codeLabelPx - 8 - barAreaTop);

  const encoded = encodeCode128(unit.unitCode.trim().toUpperCase(), 10);
  if (encoded) {
    const moduleWidth = Math.max(1, Math.floor(innerW / encoded.totalModules));
    const totalBarPx = encoded.totalModules * moduleWidth;
    const barStartX = Math.round(x + (w - totalBarPx) / 2);

    ctx.fillStyle = '#000000';
    for (const bar of encoded.bars) {
      ctx.fillRect(
        barStartX + bar.x * moduleWidth,
        barAreaTop,
        bar.width * moduleWidth,
        barHeight
      );
    }
  }

  ctx.fillStyle = '#0F172A';
  ctx.font = `700 ${codeLabelPx}px "Consolas", "Courier New", monospace`;
  ctx.fillText(
    unit.unitCode.trim().toUpperCase(),
    x + w / 2,
    barAreaTop + barHeight + 6
  );

  ctx.restore();
}

export async function renderStickersToPngBlob(params: {
  units: TsplPrintableUnit[];
  toolName: string;
  presetKey: ThermalLabelSizeKey;
}): Promise<Blob> {
  if (typeof document === 'undefined') {
    throw new Error('Pembuatan gambar PNG hanya tersedia di browser.');
  }
  const preset = THERMAL_LABEL_PRESETS[params.presetKey] || THERMAL_LABEL_PRESETS['40x25'];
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
