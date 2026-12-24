import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FONTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "fonts");

/** The default text font. It ships with the package, so text looks the same on every machine. */
export const BUNDLED_FONT_FAMILY = "Be Vietnam Pro";

export const BUNDLED_FONT_FILES = [
  { weight: "400", path: path.join(FONTS_DIR, "BeVietnamPro-Regular.ttf") },
  { weight: "600", path: path.join(FONTS_DIR, "BeVietnamPro-SemiBold.ttf") },
  { weight: "700", path: path.join(FONTS_DIR, "BeVietnamPro-Bold.ttf") },
  { weight: "800", path: path.join(FONTS_DIR, "BeVietnamPro-ExtraBold.ttf") },
] as const;

/**
 * Reads which characters a TTF, OTF or TTC file can draw, from its `cmap` table.
 * Returns null for other formats (WOFF) and unusual tables: then nothing is known.
 */
export function readFontCharacters(filePath: string): Set<number> | null {
  const file = readFileSync(filePath);
  const signature = file.toString("latin1", 0, 4);
  if (signature === "wOFF" || signature === "wOF2") return null;
  try {
    const start = signature === "ttcf" ? file.readUInt32BE(12) : 0;
    const tableCount = file.readUInt16BE(start + 4);
    for (let i = 0; i < tableCount; i++) {
      const record = start + 12 + i * 16;
      if (file.toString("latin1", record, record + 4) === "cmap") return readCmap(file, file.readUInt32BE(record + 8));
    }
    return null;
  } catch (err) {
    if (err instanceof RangeError) return null; // An offset points outside the file.
    throw err;
  }
}

function readCmap(file: Buffer, cmap: number): Set<number> | null {
  const characters = new Set<number>();
  let understood = false;
  const count = file.readUInt16BE(cmap + 2);
  for (let i = 0; i < count; i++) {
    const record = cmap + 4 + i * 8;
    const platform = file.readUInt16BE(record);
    const encoding = file.readUInt16BE(record + 2);
    if (platform !== 0 && !(platform === 3 && (encoding === 1 || encoding === 10))) continue; // Not Unicode.
    const table = cmap + file.readUInt32BE(record + 4);
    const format = file.readUInt16BE(table);
    if (format === 4) readSegments(file, table, characters);
    else if (format === 12) readGroups(file, table, characters);
    else continue;
    understood = true;
  }
  return understood ? characters : null;
}

/** Format 4: ranges of 16-bit characters. Glyph 0 means "missing". */
function readSegments(file: Buffer, table: number, characters: Set<number>): void {
  const size = file.readUInt16BE(table + 6); // Twice the number of segments.
  const ends = table + 14;
  const starts = ends + size + 2;
  for (let offset = 0; offset < size; offset += 2) {
    const last = Math.min(file.readUInt16BE(ends + offset), 0xfffe);
    const first = file.readUInt16BE(starts + offset);
    const delta = file.readUInt16BE(starts + size + offset);
    const rangePosition = starts + size * 2 + offset;
    const range = file.readUInt16BE(rangePosition);
    for (let code = first; code <= last; code++) {
      const listed = range === 0 ? code : file.readUInt16BE(rangePosition + range + (code - first) * 2);
      if (range !== 0 && listed === 0) continue;
      if (((listed + delta) & 0xffff) !== 0) characters.add(code);
    }
  }
}

/** Format 12: ranges of characters of any size. */
function readGroups(file: Buffer, table: number, characters: Set<number>): void {
  const groups = file.readUInt32BE(table + 12);
  for (let i = 0; i < groups; i++) {
    const group = table + 16 + i * 12;
    const last = Math.min(file.readUInt32BE(group + 4), 0x10ffff);
    const firstGlyph = file.readUInt32BE(group + 8);
    const first = file.readUInt32BE(group);
    for (let code = first; code <= last; code++) if (firstGlyph + code - first !== 0) characters.add(code);
  }
}
