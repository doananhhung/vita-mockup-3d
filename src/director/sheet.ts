/** Draws labelled pictures side by side, for a person or an agent to look at. */
import { writeFile } from "node:fs/promises";
import { verifyOutput } from "../media/ffmpeg.js";
import { publishOutput } from "../media/publish.js";
import { loadCanvasModule } from "../render/overlay.js";
import { BUNDLED_FONT_FAMILY } from "../render/fonts.js";

export interface SheetCell {
  label: string;
  /** A second line. */
  note?: string;
  width: number;
  height: number;
  rgb: Uint8Array;
  /** A part to frame, in pixels of the cell. */
  mark?: { x: number; y: number; width: number; height: number } | undefined;
}

interface Context {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textBaseline: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  createImageData(w: number, h: number): { data: Uint8ClampedArray };
  putImageData(image: { data: Uint8ClampedArray }, x: number, y: number): void;
}
interface CanvasModule {
  createCanvas(w: number, h: number): { getContext(type: "2d"): Context; toBuffer(type: "image/png"): Buffer };
}

const PAD = 8;
const LABEL_HEIGHT = 26;

/** Writes `cells` in a grid, or `rows`, each with its own title. */
export async function drawSheet(sheet: {
  rows: Array<{ title: string; cells: SheetCell[] }>;
  cells?: SheetCell[];
  columns?: number;
  outputPath: string;
  overwrite?: boolean | undefined;
  inputs: string[];
}): Promise<{ width: number; height: number }> {
  const canvasModule = await loadCanvasModule();
  if (!canvasModule) throw new Error("Drawing a sheet needs @napi-rs/canvas. Install it or ensure NODE_PATH includes it.");
  const { createCanvas } = canvasModule as unknown as CanvasModule;
  const columns = Math.max(1, sheet.columns ?? 6);
  const loose = sheet.cells ?? [];
  const rows = [...sheet.rows, ...Array.from({ length: Math.ceil(loose.length / columns) }, (_, i) => ({ title: "", cells: loose.slice(i * columns, (i + 1) * columns) }))];
  const labelHeight = (row: (typeof rows)[number]) => (row.cells.some(({ note }) => note) ? 2 : 1) * LABEL_HEIGHT;
  const heightOf = (row: (typeof rows)[number]) => (row.title ? LABEL_HEIGHT : 0) + labelHeight(row) + Math.max(0, ...row.cells.map((cell) => cell.height)) + PAD;
  const width = PAD + Math.max(320, ...rows.map((row) => row.cells.reduce((sum, cell) => sum + cell.width + PAD, 0)));
  const height = PAD + rows.reduce((sum, row) => sum + heightOf(row), 0);
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#111827";
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = "middle";
  let y = PAD;
  for (const row of rows) {
    const bottom = y + heightOf(row);
    if (row.title) {
      ctx.fillStyle = "#5EEAD4";
      ctx.font = `700 15px "${BUNDLED_FONT_FAMILY}", sans-serif`;
      ctx.fillText(row.title, PAD, y + LABEL_HEIGHT / 2, width - 2 * PAD);
      y += LABEL_HEIGHT;
    }
    let x = PAD;
    for (const cell of row.cells) {
      ctx.fillStyle = "#F9FAFB";
      ctx.font = `600 12px "${BUNDLED_FONT_FAMILY}", sans-serif`;
      ctx.fillText(cell.label, x, y + LABEL_HEIGHT / 2, cell.width);
      if (cell.note) ctx.fillText(cell.note, x, y + LABEL_HEIGHT * 1.5, cell.width);
      const image = ctx.createImageData(cell.width, cell.height);
      for (let i = 0, o = 0; i < cell.rgb.length; i += 3, o += 4) {
        image.data[o] = cell.rgb[i]!;
        image.data[o + 1] = cell.rgb[i + 1]!;
        image.data[o + 2] = cell.rgb[i + 2]!;
        image.data[o + 3] = 255;
      }
      ctx.putImageData(image, x, y + labelHeight(row));
      if (cell.mark) {
        ctx.strokeStyle = "#F43F5E";
        ctx.lineWidth = 2;
        ctx.strokeRect(x + cell.mark.x, y + labelHeight(row) + cell.mark.y, cell.mark.width, cell.mark.height);
      }
      x += cell.width + PAD;
    }
    y = bottom;
  }
  await publishOutput(sheet.outputPath, sheet.overwrite, sheet.inputs, async (tempPath) => {
    await writeFile(tempPath, canvas.toBuffer("image/png"));
    await verifyOutput(tempPath, { width, height, frames: 1 });
  });
  return { width, height };
}
