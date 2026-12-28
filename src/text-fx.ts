/**
 * Standalone, brand-agnostic Canvas 2D Kinetic Typography & Callout Pointer primitives.
 *
 * Designed with a narrow Canvas 2D context surface matching `src/micro-fx.ts`
 * (zero runtime or type coupling to `src/overlay.ts` internals).
 *
 * Exports:
 * - `renderHighlightSweepText` / `measureHighlightSweepBounds`
 * - `renderSplitCurtainText` / `measureSplitCurtainBounds`
 * - `renderOdometerCounter` / `measureOdometerBounds`
 * - `renderCalloutPointer` / `measureCalloutPointerBounds`
 * - Pure helpers: `parseTextFxRichSpans`, `computeRelativeLuminance`,
 *   `computeWcagContrast`, `chooseWcagContrastingRgb`
 */

export type TextFxRgbTuple = readonly [number, number, number];
export type TextFxAlign = "left" | "center" | "right";
export type TextFxOriginX = "left" | "center" | "right";
export type TextFxOriginY = "top" | "center" | "bottom";
export type SplitCurtainDirection = "center_h" | "center_v" | "baseline_up";
export type HighlightSweepDirection = "left_to_right" | "right_to_left";
export type CalloutLineStyle = "straight" | "elbow";
export type CalloutAccentStripeSide = "left" | "top" | "none";

export interface TextFxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextFxRichSpan {
  text: string;
  highlighted: boolean;
}

export interface TextFxCanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface TextFxTextMetricsLike {
  readonly width: number;
  readonly actualBoundingBoxAscent?: number;
  readonly actualBoundingBoxDescent?: number;
  readonly fontBoundingBoxAscent?: number;
  readonly fontBoundingBoxDescent?: number;
  readonly actualBoundingBoxLeft?: number;
  readonly actualBoundingBoxRight?: number;
}

/**
 * Narrow minimal Canvas 2D context surface compatible with `@napi-rs/canvas`
 * `SKRSContext2D` and standard HTML5 `CanvasRenderingContext2D` without runtime coupling.
 */
export interface TextFxCanvasContext2DLike {
  font: string;
  letterSpacing?: string;
  fillStyle: string | TextFxCanvasGradientLike | object;
  strokeStyle: string | TextFxCanvasGradientLike | object;
  lineWidth: number;
  lineCap?: "butt" | "round" | "square";
  lineJoin?: "bevel" | "miter" | "round";
  globalAlpha: number;
  textAlign: "left" | "center" | "right" | "start" | "end";
  textBaseline: "top" | "middle" | "alphabetic" | "bottom" | "hanging" | "ideographic";
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate?(angleRad: number): void;
  scale?(x: number, y: number): void;
  beginPath(): void;
  arc(x: number, y: number, r: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
  rect(x: number, y: number, w: number, h: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  closePath(): void;
  clip(): void;
  fill(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  stroke(): void;
  setLineDash?(segments: number[]): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): TextFxCanvasGradientLike;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): TextFxCanvasGradientLike;
  measureText(text: string): TextFxTextMetricsLike;
  fillText(text: string, x: number, y: number): void;
}

export interface HighlightSweepMeasureParams {
  text: string;
  x: number;
  y: number;
  progress?: number;
  direction?: HighlightSweepDirection;
  maxWidthPx?: number;
  fontSizePx?: number;
  fontFamily?: string;
  fontWeight?: number | string;
  lineHeight?: number;
  letterSpacingEm?: number;
  align?: TextFxAlign;
  originY?: TextFxOriginY;
  colorRgb?: TextFxRgbTuple;
  highlightRgb?: TextFxRgbTuple;
  highlightTextRgb?: TextFxRgbTuple;
  highlightOpacity?: number;
  highlightRadiusPx?: number;
  highlightPadXPx?: number;
  highlightPadYPx?: number;
  staggerRatio?: number;
  balanceLines?: boolean;
  uppercase?: boolean;
  opacity?: number;
  textShadow?: boolean;
}

export interface HighlightSweepTextParams extends HighlightSweepMeasureParams {
  progress: number;
}

export interface HighlightSweepSpanMeasurement {
  text: string;
  highlighted: boolean;
  lineIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  ribbonRect?: TextFxRect;
}

export interface HighlightSweepBounds extends TextFxRect {
  lines: string[];
  lineHeightPx: number;
  ascentPx: number;
  descentPx: number;
  padTopPx: number;
  padBottomPx: number;
  resolvedHighlightTextRgb: TextFxRgbTuple;
  spans: HighlightSweepSpanMeasurement[];
}

export interface SplitCurtainMeasureParams {
  text: string;
  x: number;
  y: number;
  progress?: number;
  direction?: SplitCurtainDirection;
  maxWidthPx?: number;
  fontSizePx?: number;
  fontFamily?: string;
  fontWeight?: number | string;
  lineHeight?: number;
  letterSpacingEm?: number;
  align?: TextFxAlign;
  originY?: TextFxOriginY;
  colorRgb?: TextFxRgbTuple;
  accentRgb?: TextFxRgbTuple;
  lineStaggerRatio?: number;
  slideDistancePx?: number;
  balanceLines?: boolean;
  uppercase?: boolean;
  opacity?: number;
  textShadow?: boolean;
}

export interface SplitCurtainTextParams extends SplitCurtainMeasureParams {
  progress: number;
}

export interface SplitCurtainBounds extends TextFxRect {
  lines: string[];
  lineHeightPx: number;
  ascentPx: number;
  descentPx: number;
  clipPadTopPx: number;
  clipPadBottomPx: number;
}

export interface OdometerMeasureParams {
  from: number;
  to: number;
  x: number;
  y: number;
  progress?: number;
  decimals?: number;
  locale?: string;
  prefix?: string;
  suffix?: string;
  unit?: string;
  caption?: string;
  fontSizePx?: number;
  fontFamily?: string;
  fontWeight?: number | string;
  prefixSizePx?: number;
  suffixSizePx?: number;
  unitSizePx?: number;
  captionSizePx?: number;
  unitStaggerStart?: number;
  captionStaggerStart?: number;
  digitHeightFactor?: number;
  staggerPerDigit?: number;
  align?: TextFxAlign;
  originY?: TextFxOriginY;
  colorRgb?: TextFxRgbTuple;
  unitColorRgb?: TextFxRgbTuple;
  captionColorRgb?: TextFxRgbTuple;
  extraRevolutions?: number;
  opacity?: number;
  textShadow?: boolean;
}

export interface OdometerCounterParams extends OdometerMeasureParams {
  progress: number;
}

export interface OdometerDigitSlotLayout {
  kind: "digit" | "static";
  text: string;
  x: number;
  width: number;
  startDigit?: number;
  endDigit?: number;
  travelSteps?: number;
  digitColumnIndex?: number;
  fontCss: string;
}

export interface OdometerBounds extends TextFxRect {
  formattedTarget: string;
  tabularDigitWidthPx: number;
  digitCount: number;
  drumTopY: number;
  drumHeightPx: number;
  baselineY: number;
}

export interface CalloutPointerMeasureParams {
  targetX: number;
  targetY: number;
  cardX: number;
  cardY: number;
  title: string;
  subtitle?: string;
  progress?: number;
  lineStyle?: CalloutLineStyle;
  cardOriginX?: TextFxOriginX;
  cardOriginY?: TextFxOriginY;
  maxCardWidthPx?: number;
  titleFontSizePx?: number;
  subtitleFontSizePx?: number;
  fontFamily?: string;
  titleFontWeight?: number | string;
  subtitleFontWeight?: number | string;
  lineHeight?: number;
  cardFillRgb?: TextFxRgbTuple;
  cardOpacity?: number;
  cardRadiusPx?: number;
  cardPadXPx?: number;
  cardPadYPx?: number;
  borderRgb?: TextFxRgbTuple;
  borderOpacity?: number;
  borderWidthPx?: number;
  accentRgb?: TextFxRgbTuple;
  accentStripeSide?: CalloutAccentStripeSide;
  accentStripeWidthPx?: number;
  titleColorRgb?: TextFxRgbTuple;
  subtitleColorRgb?: TextFxRgbTuple;
  lineColorRgb?: TextFxRgbTuple;
  lineWidthPx?: number;
  anchorColorRgb?: TextFxRgbTuple;
  anchorRadiusPx?: number;
  elevationShadow?: boolean;
  opacity?: number;
}

export interface CalloutPointerParams extends CalloutPointerMeasureParams {
  progress: number;
}

export interface CalloutPointerBounds extends TextFxRect {
  cardRect: TextFxRect;
  anchorRect: TextFxRect;
  targetPoint: readonly [number, number];
  attachPoint: readonly [number, number];
  linePoints: ReadonlyArray<readonly [number, number]>;
  titleLines: string[];
  subtitleLines: string[];
}

const WHITE_RGB: TextFxRgbTuple = [255, 255, 255];
const DARK_INK_RGB: TextFxRgbTuple = [12, 16, 24];
const PURE_BLACK_RGB: TextFxRgbTuple = [0, 0, 0];
const DEFAULT_HIGHLIGHT_RGB: TextFxRgbTuple = [253, 224, 71];
const DEFAULT_ACCENT_RGB: TextFxRgbTuple = [16, 185, 129];
const DEFAULT_CARD_FILL_RGB: TextFxRgbTuple = [255, 255, 255];
const DEFAULT_FONT_FAMILY = "Be Vietnam Pro";

const SERIF_PATTERN = /playfair|georgia|cambria|serif|garamond|merriweather|lora|baskerville/i;
const VIETNAMESE_DIACRITIC_RE = /[À-ỹĂăĐđĨĩŨũƠơƯưẠ-ỹ]/;
const VIETNAMESE_STACKED_DIACRITIC_RE =
  /[ẤẦẨẪẬẮẰẲẴẶẾỀỂỄỆỐỒỔỖỘỚỜỞỠỢỨỪỬỮỰấầẩẫậắằẳẵặếềểễệốồổỗộớờởỡợứừửữự]/;
const VIETNAMESE_PROBE_TEXT = "CHUYẾN ẤẾỐỨĐỆỘỰgjpqy";

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampRange(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function easeOutQuad(t: number): number {
  const u = clamp01(t);
  return 1 - (1 - u) * (1 - u);
}

function easeOutCubic(t: number): number {
  const u = clamp01(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

function easeInOutSine(t: number): number {
  const u = clamp01(t);
  return -(Math.cos(Math.PI * u) - 1) * 0.5;
}

function easeInOutCubic(t: number): number {
  const u = clamp01(t);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function easeOutBack(t: number): number {
  const u = clamp01(t);
  const c1 = 1.45;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
}

function lerpRgb(a: TextFxRgbTuple, b: TextFxRgbTuple, t: number): [number, number, number] {
  const u = clamp01(t);
  const inv = 1 - u;
  return [
    Math.round(a[0] * inv + b[0] * u),
    Math.round(a[1] * inv + b[1] * u),
    Math.round(a[2] * inv + b[2] * u),
  ];
}

function rgbaCss(rgb: TextFxRgbTuple, alpha: number): string {
  const r = Math.round(clampRange(rgb[0], 0, 255));
  const g = Math.round(clampRange(rgb[1], 0, 255));
  const b = Math.round(clampRange(rgb[2], 0, 255));
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha).toFixed(3)})`;
}

function assertFiniteNumber(value: number, field: string, label: string): void {
  if (!Number.isFinite(value)) {
    throw new Error(`${label} requires finite ${field}, got ${String(value)}`);
  }
}

function assertOptionalFinite(value: number | undefined, field: string, label: string): void {
  if (value !== undefined && !Number.isFinite(value)) {
    throw new Error(`${label} requires finite ${field}, got ${String(value)}`);
  }
}

function assertOptionalPositive(value: number | undefined, field: string, label: string): void {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
    throw new Error(`${label} requires positive finite ${field}, got ${String(value)}`);
  }
}

function assertRgbTuple(rgb: TextFxRgbTuple | undefined, field: string, label: string): void {
  if (rgb === undefined) return;
  if (
    rgb.length !== 3 ||
    !Number.isFinite(rgb[0]) ||
    !Number.isFinite(rgb[1]) ||
    !Number.isFinite(rgb[2])
  ) {
    throw new Error(`${label} requires finite 3-channel RGB tuple for ${field}`);
  }
}

function srgbChannelToLinear(channel8: number): number {
  const norm = clampRange(channel8, 0, 255) / 255;
  return norm <= 0.03928 ? norm / 12.92 : Math.pow((norm + 0.055) / 1.055, 2.4);
}

/**
 * Computes WCAG 2.1 relative luminance in `[0, 1]` for an sRGB color tuple.
 */
export function computeRelativeLuminance(rgb: TextFxRgbTuple): number {
  return (
    0.2126 * srgbChannelToLinear(rgb[0]) +
    0.7152 * srgbChannelToLinear(rgb[1]) +
    0.0722 * srgbChannelToLinear(rgb[2])
  );
}

/**
 * Computes WCAG 2.1 contrast ratio (`1.0` to `21.0`) between foreground and background RGB.
 */
export function computeWcagContrast(fg: TextFxRgbTuple, bg: TextFxRgbTuple): number {
  const lumA = computeRelativeLuminance(fg);
  const lumB = computeRelativeLuminance(bg);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Chooses a WCAG-AA-safe (`>= 4.5:1`) ink color against `backgroundRgb`.
 * Preserves `preferredRgb` when it already meets `minContrast`; otherwise picks the
 * higher-contrast crisp dark or white ink.
 */
export function chooseWcagContrastingRgb(
  backgroundRgb: TextFxRgbTuple,
  preferredRgb?: TextFxRgbTuple,
  minContrast = 4.5,
): TextFxRgbTuple {
  if (preferredRgb && computeWcagContrast(preferredRgb, backgroundRgb) >= minContrast) {
    return preferredRgb;
  }
  const darkRatio = computeWcagContrast(DARK_INK_RGB, backgroundRgb);
  const whiteRatio = computeWcagContrast(WHITE_RGB, backgroundRgb);
  if (darkRatio >= whiteRatio) {
    return darkRatio >= minContrast ? DARK_INK_RGB : PURE_BLACK_RGB;
  }
  return WHITE_RGB;
}

/**
 * Parses inline `*highlighted*` accent spans (supporting `\*` literal asterisk escapes)
 * into typed segments. Empty highlight spans (`**`) emit zero highlight segments.
 */
export function parseTextFxRichSpans(raw: string): TextFxRichSpan[] {
  const spans: TextFxRichSpan[] = [];
  let buf = "";
  let highlighted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "\\" && raw[i + 1] === "*") {
      buf += "*";
      i += 1;
      continue;
    }
    if (ch === "*") {
      if (buf.length > 0) {
        spans.push({ text: buf, highlighted });
      }
      buf = "";
      highlighted = !highlighted;
      continue;
    }
    buf += ch;
  }
  if (buf.length > 0) {
    spans.push({ text: buf, highlighted });
  }
  return spans;
}

function buildFontStack(fontFamily: string): string {
  const trimmed = fontFamily.trim() || DEFAULT_FONT_FAMILY;
  const fallback = SERIF_PATTERN.test(trimmed)
    ? `"Playfair Display", "Noto Serif", "Cambria", "Times New Roman", serif`
    : `"Be Vietnam Pro", "Inter", "Segoe UI Variable", "Segoe UI", "Noto Sans", "Roboto", "Helvetica Neue", Arial, sans-serif`;
  return `"${trimmed}", ${fallback}`;
}

function buildFontCss(fontFamily: string, fontWeight: number | string, fontSizePx: number): string {
  return `${fontWeight} ${fontSizePx}px ${buildFontStack(fontFamily)}`;
}

function setContextLetterSpacing(ctx: TextFxCanvasContext2DLike, letterSpacingPx: number): void {
  if (ctx.letterSpacing !== undefined) {
    ctx.letterSpacing = `${letterSpacingPx.toFixed(2)}px`;
  }
}

function drawRoundedRectPath(
  ctx: TextFxCanvasContext2DLike,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const safeW = Math.max(0, w);
  const safeH = Math.max(0, h);
  const r = clampRange(radius, 0, Math.min(safeW, safeH) * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + safeW - r, y);
  ctx.quadraticCurveTo(x + safeW, y, x + safeW, y + r);
  ctx.lineTo(x + safeW, y + safeH - r);
  ctx.quadraticCurveTo(x + safeW, y + safeH, x + safeW - r, y + safeH);
  ctx.lineTo(x + r, y + safeH);
  ctx.quadraticCurveTo(x, y + safeH, x, y + safeH - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function balanceTwoLineBreak(
  ctx: TextFxCanvasContext2DLike,
  words: string[],
  maxWidthPx: number,
): string[] | null {
  let bestPair: string[] | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let split = 1; split < words.length; split++) {
    const first = words.slice(0, split).join(" ");
    const second = words.slice(split).join(" ");
    const w1 = ctx.measureText(first).width;
    const w2 = ctx.measureText(second).width;
    if (w1 <= maxWidthPx && w2 <= maxWidthPx) {
      const diff = Math.abs(w1 - w2);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestPair = [first, second];
      }
    }
  }
  return bestPair;
}

function wrapPlainTextLines(
  ctx: TextFxCanvasContext2DLike,
  text: string,
  maxWidthPx: number | undefined,
  balance: boolean,
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const trimmed = paragraph.trim();
    if (trimmed.length === 0) continue;
    const words = trimmed.split(/\s+/).filter(Boolean);
    const full = words.join(" ");
    if (maxWidthPx === undefined || ctx.measureText(full).width <= maxWidthPx) {
      lines.push(full);
      continue;
    }
    if (balance && words.length >= 2) {
      const balanced = balanceTwoLineBreak(ctx, words, maxWidthPx);
      if (balanced) {
        lines.push(...balanced);
        continue;
      }
    }
    let current = words[0]!;
    for (let i = 1; i < words.length; i++) {
      const word = words[i]!;
      const candidate = `${current} ${word}`;
      if (ctx.measureText(candidate).width <= maxWidthPx) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    }
    lines.push(current);
  }
  return lines;
}

function consumeRichChar(
  flatChars: ReadonlyArray<{ ch: string; highlighted: boolean }>,
  state: { cursor: number },
  targetCh: string,
): boolean {
  if (targetCh === " ") {
    const hi = flatChars[state.cursor]?.highlighted ?? false;
    while (state.cursor < flatChars.length && /\s/.test(flatChars[state.cursor]!.ch)) {
      state.cursor += 1;
    }
    return hi;
  }
  while (state.cursor < flatChars.length && flatChars[state.cursor]!.ch === "\n") {
    state.cursor += 1;
  }
  const hi = flatChars[state.cursor]?.highlighted ?? false;
  if (state.cursor < flatChars.length) {
    state.cursor += 1;
  }
  return hi;
}

function mapRichSpansToLines(spans: readonly TextFxRichSpan[], plainLines: readonly string[]): TextFxRichSpan[][] {
  const flatChars: Array<{ ch: string; highlighted: boolean }> = [];
  for (const span of spans) {
    for (const ch of span.text) {
      flatChars.push({ ch, highlighted: span.highlighted });
    }
  }
  const state = { cursor: 0 };
  return plainLines.map((line) => {
    while (state.cursor < flatChars.length && /\s/.test(flatChars[state.cursor]!.ch)) {
      state.cursor += 1;
    }
    const lineSpans: TextFxRichSpan[] = [];
    let buf = "";
    let currHi = false;
    for (const ch of line) {
      const hi = consumeRichChar(flatChars, state, ch);
      if (buf.length > 0 && hi !== currHi) {
        lineSpans.push({ text: buf, highlighted: currHi });
        buf = "";
      }
      currHi = hi;
      buf += ch;
    }
    if (buf.length > 0) {
      lineSpans.push({ text: buf, highlighted: currHi });
    }
    return lineSpans;
  });
}

function measureKerningSafeSpanX(
  ctx: TextFxCanvasContext2DLike,
  lineStartX: number,
  prefix: string,
  spanText: string,
): number {
  if (prefix.length === 0) return lineStartX;
  return lineStartX + ctx.measureText(prefix + spanText).width - ctx.measureText(spanText).width;
}

interface VerticalTypographyMetrics {
  ascentPx: number;
  descentPx: number;
  hasVietnamese: boolean;
  hasStackedVietnamese: boolean;
}

/**
 * Measures exact alphabetic-baseline ascent & descent across all lines, incorporating
 * actual glyph bounding boxes plus safe headroom for stacked Vietnamese diacritics
 * (`Ấ/Ế/Ố/Ứ/Đ` and underdots `Ệ/Ộ/Ự`) so ribbons and clip rects never clip diacritics.
 */
function measureVerticalTypographyMetrics(
  ctx: TextFxCanvasContext2DLike,
  lines: readonly string[],
  fontSizePx: number,
): VerticalTypographyMetrics {
  const combined = lines.join("\n");
  const hasVietnamese = VIETNAMESE_DIACRITIC_RE.test(combined);
  const hasStackedVietnamese = VIETNAMESE_STACKED_DIACRITIC_RE.test(combined);

  let maxActualAsc = 0;
  let maxActualDesc = 0;
  let maxFontAsc = 0;
  let maxFontDesc = 0;

  ctx.textBaseline = "alphabetic";
  for (const line of lines) {
    const m = ctx.measureText(line);
    if (m.actualBoundingBoxAscent !== undefined && Number.isFinite(m.actualBoundingBoxAscent)) {
      maxActualAsc = Math.max(maxActualAsc, m.actualBoundingBoxAscent);
    }
    if (m.actualBoundingBoxDescent !== undefined && Number.isFinite(m.actualBoundingBoxDescent)) {
      maxActualDesc = Math.max(maxActualDesc, m.actualBoundingBoxDescent);
    }
    if (m.fontBoundingBoxAscent !== undefined && Number.isFinite(m.fontBoundingBoxAscent)) {
      maxFontAsc = Math.max(maxFontAsc, m.fontBoundingBoxAscent);
    }
    if (m.fontBoundingBoxDescent !== undefined && Number.isFinite(m.fontBoundingBoxDescent)) {
      maxFontDesc = Math.max(maxFontDesc, m.fontBoundingBoxDescent);
    }
  }

  if (hasStackedVietnamese) {
    const probe = ctx.measureText(VIETNAMESE_PROBE_TEXT);
    if (probe.actualBoundingBoxAscent !== undefined && Number.isFinite(probe.actualBoundingBoxAscent)) {
      maxActualAsc = Math.max(maxActualAsc, probe.actualBoundingBoxAscent);
    }
    if (probe.actualBoundingBoxDescent !== undefined && Number.isFinite(probe.actualBoundingBoxDescent)) {
      maxActualDesc = Math.max(maxActualDesc, probe.actualBoundingBoxDescent);
    }
    if (probe.fontBoundingBoxAscent !== undefined && Number.isFinite(probe.fontBoundingBoxAscent)) {
      maxFontAsc = Math.max(maxFontAsc, probe.fontBoundingBoxAscent);
    }
    if (probe.fontBoundingBoxDescent !== undefined && Number.isFinite(probe.fontBoundingBoxDescent)) {
      maxFontDesc = Math.max(maxFontDesc, probe.fontBoundingBoxDescent);
    }
  }

  const ascentFloor = fontSizePx * (hasStackedVietnamese ? 1.04 : hasVietnamese ? 0.94 : 0.84);
  const descentFloor = fontSizePx * (hasVietnamese ? 0.24 : 0.20);
  const ascentPx = Math.ceil(Math.max(maxActualAsc, maxFontAsc, ascentFloor));
  const descentPx = Math.ceil(Math.max(maxActualDesc, maxFontDesc, descentFloor));

  return { ascentPx, descentPx, hasVietnamese, hasStackedVietnamese };
}

function computeStaggerWindowProgress(
  globalProgress: number,
  index: number,
  totalCount: number,
  staggerRatio: number,
): number {
  const p = clamp01(globalProgress);
  if (totalCount <= 1) return p;
  const maxStaggerSpan = clampRange(staggerRatio, 0, 0.72);
  const itemDur = Math.max(0.18, 1 - maxStaggerSpan);
  const startP = (index / (totalCount - 1)) * (1 - itemDur);
  return clamp01((p - startP) / itemDur);
}

// ---------------------------------------------------------------------------
// 1. Highlight Sweep Text
// ---------------------------------------------------------------------------

interface InternalHighlightLineLayout {
  line: string;
  lineIndex: number;
  lineStartX: number;
  lineWidth: number;
  baselineY: number;
  ribbonTopY: number;
  ribbonHeight: number;
  spans: Array<{
    text: string;
    highlighted: boolean;
    activeHighlight: boolean;
    highlightOrderIndex: number;
    x: number;
    width: number;
    ribbonRect?: TextFxRect;
  }>;
}

interface ComputedHighlightLayout {
  direction: HighlightSweepDirection;
  fontCss: string;
  letterSpacingPx: number;
  fontSizePx: number;
  colorRgb: TextFxRgbTuple;
  highlightRgb: TextFxRgbTuple;
  resolvedHighlightTextRgb: TextFxRgbTuple;
  highlightOpacity: number;
  highlightRadiusPx: number;
  staggerRatio: number;
  opacity: number;
  textShadow: boolean;
  lines: InternalHighlightLineLayout[];
  highlightSpanCount: number;
  bounds: HighlightSweepBounds;
}

function isValidHighlightSweepDirection(value: unknown): value is HighlightSweepDirection {
  return value === "left_to_right" || value === "right_to_left";
}

function validateHighlightSweepParams(params: HighlightSweepMeasureParams, requireProgress: boolean): void {
  const label = requireProgress ? "renderHighlightSweepText" : "measureHighlightSweepBounds";
  assertFiniteNumber(params.x, "x", label);
  assertFiniteNumber(params.y, "y", label);
  if (requireProgress) {
    assertFiniteNumber(params.progress ?? Number.NaN, "progress", label);
  } else {
    assertOptionalFinite(params.progress, "progress", label);
  }
  if (params.direction !== undefined && !isValidHighlightSweepDirection(params.direction)) {
    throw new Error(`${label} received invalid direction "${String(params.direction)}"`);
  }
  assertOptionalPositive(params.maxWidthPx, "maxWidthPx", label);
  assertOptionalPositive(params.fontSizePx, "fontSizePx", label);
  assertOptionalPositive(params.lineHeight, "lineHeight", label);
  assertOptionalFinite(params.letterSpacingEm, "letterSpacingEm", label);
  assertOptionalFinite(params.highlightOpacity, "highlightOpacity", label);
  assertOptionalFinite(params.highlightRadiusPx, "highlightRadiusPx", label);
  assertOptionalFinite(params.highlightPadXPx, "highlightPadXPx", label);
  assertOptionalFinite(params.highlightPadYPx, "highlightPadYPx", label);
  assertOptionalFinite(params.staggerRatio, "staggerRatio", label);
  assertOptionalFinite(params.opacity, "opacity", label);
  assertRgbTuple(params.colorRgb, "colorRgb", label);
  assertRgbTuple(params.highlightRgb, "highlightRgb", label);
  assertRgbTuple(params.highlightTextRgb, "highlightTextRgb", label);
}

function computeHighlightSweepLayout(
  ctx: TextFxCanvasContext2DLike,
  params: HighlightSweepMeasureParams,
): ComputedHighlightLayout {
  const direction: HighlightSweepDirection = params.direction ?? "left_to_right";
  const fontSizePx = Math.max(8, Math.round(params.fontSizePx ?? 56));
  const fontFamily = params.fontFamily ?? DEFAULT_FONT_FAMILY;
  const fontWeight = params.fontWeight ?? 700;
  const fontCss = buildFontCss(fontFamily, fontWeight, fontSizePx);
  const letterSpacingPx = (params.letterSpacingEm ?? 0) * fontSizePx;
  const align: TextFxAlign = params.align ?? "left";
  const originY: TextFxOriginY = params.originY ?? "top";
  const colorRgb = params.colorRgb ?? WHITE_RGB;
  const highlightRgb = params.highlightRgb ?? DEFAULT_HIGHLIGHT_RGB;
  const resolvedHighlightTextRgb =
    params.highlightTextRgb ?? chooseWcagContrastingRgb(highlightRgb, colorRgb, 4.5);
  const highlightOpacity = clamp01(params.highlightOpacity ?? 1);
  const opacity = clamp01(params.opacity ?? 1);
  const staggerRatio = clampRange(params.staggerRatio ?? 0.32, 0, 0.72);
  const rawText = params.uppercase ? params.text.toUpperCase() : params.text;

  const parsedSpans = parseTextFxRichSpans(rawText);
  const plainText = parsedSpans.map((s) => s.text).join("");

  ctx.save();
  ctx.font = fontCss;
  setContextLetterSpacing(ctx, letterSpacingPx);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  const plainLines = wrapPlainTextLines(ctx, plainText, params.maxWidthPx, params.balanceLines ?? true);
  if (plainLines.length === 0) {
    ctx.restore();
    return {
      direction,
      fontCss,
      letterSpacingPx,
      fontSizePx,
      colorRgb,
      highlightRgb,
      resolvedHighlightTextRgb,
      highlightOpacity,
      highlightRadiusPx: Math.max(0, params.highlightRadiusPx ?? Math.round(fontSizePx * 0.18)),
      staggerRatio,
      opacity,
      textShadow: params.textShadow ?? false,
      lines: [],
      highlightSpanCount: 0,
      bounds: {
        x: Math.round(params.x),
        y: Math.round(params.y),
        width: 0,
        height: 0,
        lines: [],
        lineHeightPx: Math.round(fontSizePx * (params.lineHeight ?? 1.28)),
        ascentPx: Math.round(fontSizePx * 0.88),
        descentPx: Math.round(fontSizePx * 0.24),
        padTopPx: 0,
        padBottomPx: 0,
        resolvedHighlightTextRgb,
        spans: [],
      },
    };
  }

  const richLines = mapRichSpansToLines(parsedSpans, plainLines);
  const vert = measureVerticalTypographyMetrics(ctx, plainLines, fontSizePx);

  const defaultPadY = Math.max(6, Math.round(fontSizePx * (vert.hasVietnamese ? 0.16 : 0.11)));
  const padTopPx = Math.max(4, Math.round(params.highlightPadYPx ?? defaultPadY));
  const padBottomPx = Math.max(4, Math.round(params.highlightPadYPx ?? defaultPadY));
  const padXPx = Math.max(0, Math.round(params.highlightPadXPx ?? Math.max(6, fontSizePx * 0.15)));
  const highlightRadiusPx = Math.max(0, params.highlightRadiusPx ?? Math.max(6, Math.round(fontSizePx * 0.18)));

  const ribbonHeightPx = vert.ascentPx + vert.descentPx + padTopPx + padBottomPx;
  const hasAnyActiveHighlight = richLines.some((ls) =>
    ls.some((s) => s.highlighted && s.text.trim().length > 0),
  );
  const defaultLineHeightMult = vert.hasStackedVietnamese ? 1.52 : vert.hasVietnamese ? 1.42 : 1.28;
  const requestedLineHeightPx = Math.round(fontSizePx * (params.lineHeight ?? defaultLineHeightMult));
  const minSafeLineHeightPx = hasAnyActiveHighlight
    ? ribbonHeightPx + Math.max(4, Math.round(fontSizePx * 0.08))
    : vert.ascentPx + vert.descentPx + Math.max(4, Math.round(fontSizePx * 0.08));
  const lineHeightPx = Math.max(requestedLineHeightPx, minSafeLineHeightPx);

  const totalHeightPx =
    plainLines.length === 1
      ? ribbonHeightPx
      : (plainLines.length - 1) * lineHeightPx + ribbonHeightPx;

  const blockTopY =
    originY === "center"
      ? params.y - totalHeightPx * 0.5
      : originY === "bottom"
        ? params.y - totalHeightPx
        : params.y;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let highlightOrder = 0;

  const lineLayouts: InternalHighlightLineLayout[] = [];
  const flatMeasurements: HighlightSweepSpanMeasurement[] = [];

  for (let i = 0; i < plainLines.length; i++) {
    const line = plainLines[i]!;
    const spans = richLines[i]!;
    const lineWidth = ctx.measureText(line).width;
    const lineStartX =
      align === "center"
        ? params.x - lineWidth * 0.5
        : align === "right"
          ? params.x - lineWidth
          : params.x;

    const ribbonTopY = blockTopY + i * lineHeightPx;
    const baselineY = ribbonTopY + padTopPx + vert.ascentPx;

    minY = Math.min(minY, ribbonTopY);
    maxY = Math.max(maxY, ribbonTopY + ribbonHeightPx);

    let prefix = "";
    const internalSpans: InternalHighlightLineLayout["spans"] = [];

    for (const span of spans) {
      const spanX = measureKerningSafeSpanX(ctx, lineStartX, prefix, span.text);
      const spanW = ctx.measureText(span.text).width;
      const activeHighlight = span.highlighted && span.text.trim().length > 0 && spanW > 0.5;

      let ribbonRect: TextFxRect | undefined;
      let orderIdx = -1;
      if (activeHighlight) {
        // Trim leading/trailing space around the highlight marker ribbon so the ribbon hugs words cleanly.
        const leadSpaces = span.text.match(/^\s*/)?.[0] ?? "";
        const trailSpaces = span.text.match(/\s*$/)?.[0] ?? "";
        const coreStart = leadSpaces.length;
        const coreEnd = span.text.length - trailSpaces.length;
        const coreText = span.text.slice(coreStart, coreEnd);
        const corePrefix = prefix + leadSpaces;
        const coreX = measureKerningSafeSpanX(ctx, lineStartX, corePrefix, coreText);
        const coreW = ctx.measureText(coreText).width;

        ribbonRect = {
          x: coreX - padXPx,
          y: ribbonTopY,
          width: coreW + padXPx * 2,
          height: ribbonHeightPx,
        };
        orderIdx = highlightOrder++;
        minX = Math.min(minX, ribbonRect.x);
        maxX = Math.max(maxX, ribbonRect.x + ribbonRect.width);
      } else {
        minX = Math.min(minX, spanX);
        maxX = Math.max(maxX, spanX + spanW);
      }

      internalSpans.push({
        text: span.text,
        highlighted: span.highlighted,
        activeHighlight,
        highlightOrderIndex: orderIdx,
        x: spanX,
        width: spanW,
        ...(ribbonRect ? { ribbonRect } : {}),
      });

      flatMeasurements.push({
        text: span.text,
        highlighted: activeHighlight,
        lineIndex: i,
        x: spanX,
        y: ribbonTopY,
        width: spanW,
        height: ribbonHeightPx,
        ...(ribbonRect ? { ribbonRect } : {}),
      });

      prefix += span.text;
    }

    lineLayouts.push({
      line,
      lineIndex: i,
      lineStartX,
      lineWidth,
      baselineY,
      ribbonTopY,
      ribbonHeight: ribbonHeightPx,
      spans: internalSpans,
    });
  }

  ctx.restore();

  const finalX = Number.isFinite(minX) ? Math.floor(minX) : Math.round(params.x);
  const finalY = Number.isFinite(minY) ? Math.floor(minY) : Math.round(blockTopY);
  const finalW = Number.isFinite(minX) && Number.isFinite(maxX) ? Math.max(0, Math.ceil(maxX - finalX)) : 0;
  const finalH = Number.isFinite(minY) && Number.isFinite(maxY) ? Math.max(0, Math.ceil(maxY - finalY)) : 0;

  return {
    direction,
    fontCss,
    letterSpacingPx,
    fontSizePx,
    colorRgb,
    highlightRgb,
    resolvedHighlightTextRgb,
    highlightOpacity,
    highlightRadiusPx,
    staggerRatio,
    opacity,
    textShadow: params.textShadow ?? false,
    lines: lineLayouts,
    highlightSpanCount: highlightOrder,
    bounds: {
      x: finalX,
      y: finalY,
      width: finalW,
      height: finalH,
      lines: plainLines,
      lineHeightPx,
      ascentPx: vert.ascentPx,
      descentPx: vert.descentPx,
      padTopPx,
      padBottomPx,
      resolvedHighlightTextRgb,
      spans: flatMeasurements,
    },
  };
}

/**
 * Pure measurement helper for `renderHighlightSweepText`.
 * Computes exact full-extent pixel bounds `{ x, y, width, height }` including highlight
 * marker ribbons and Vietnamese diacritic headroom without drawing to the canvas.
 */
export function measureHighlightSweepBounds(
  ctx: TextFxCanvasContext2DLike,
  params: HighlightSweepMeasureParams,
): HighlightSweepBounds {
  validateHighlightSweepParams(params, false);
  return computeHighlightSweepLayout(ctx, params).bounds;
}

/**
 * Renders multi-line rich text (`*accent*` spans, `\*` escape) with an animated rounded
 * highlight marker ribbon sweeping left-to-right (default) or right-to-left behind
 * `*highlighted*` phrases, automatic WCAG-safe ink inversion across the sweep front,
 * and generous Vietnamese stacked-diacritic vertical padding.
 */
export function renderHighlightSweepText(
  ctx: TextFxCanvasContext2DLike,
  params: HighlightSweepTextParams,
): HighlightSweepBounds {
  validateHighlightSweepParams(params, true);
  const layout = computeHighlightSweepLayout(ctx, params);
  if (layout.lines.length === 0 || layout.opacity <= 0) {
    return layout.bounds;
  }

  const p = clamp01(params.progress);

  ctx.save();
  ctx.globalAlpha *= layout.opacity;
  ctx.font = layout.fontCss;
  setContextLetterSpacing(ctx, layout.letterSpacingPx);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  const applyShadow = (enabled: boolean): void => {
    if (enabled) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.28)";
      ctx.shadowBlur = Math.max(2, Math.round(layout.fontSizePx * 0.14));
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(1, Math.round(layout.fontSizePx * 0.04));
    } else {
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
  };

  for (const lineLayout of layout.lines) {
    for (const span of lineLayout.spans) {
      if (!span.activeHighlight || !span.ribbonRect || layout.highlightOpacity <= 0) {
        applyShadow(layout.textShadow);
        ctx.fillStyle = rgbaCss(layout.colorRgb, 1);
        ctx.fillText(span.text, span.x, lineLayout.baselineY);
        continue;
      }

      const rawSweep = computeStaggerWindowProgress(
        p,
        span.highlightOrderIndex,
        layout.highlightSpanCount,
        layout.staggerRatio,
      );
      const sweep = easeInOutSine(rawSweep);
      const ribbon = span.ribbonRect;
      const activeW = ribbon.width * sweep;
      const isRtl = layout.direction === "right_to_left";
      const ribbonRight = ribbon.x + ribbon.width;
      const sweepEdgeX = isRtl ? ribbonRight - activeW : ribbon.x + activeW;

      // 1. Draw unswept portion of highlighted span in base colorRgb outside the active sweep region.
      if (sweep < 0.999) {
        ctx.save();
        if (activeW > 0.25) {
          if (isRtl) {
            const leftClipX = ribbon.x - layout.fontSizePx * 0.5;
            const leftClipW = Math.max(0, sweepEdgeX - leftClipX);
            ctx.beginPath();
            ctx.rect(leftClipX, ribbon.y - 4, leftClipW, ribbon.height + 8);
            ctx.clip();
          } else {
            const rightClipW = Math.max(0, ribbonRight - sweepEdgeX + layout.fontSizePx * 0.5);
            ctx.beginPath();
            ctx.rect(sweepEdgeX, ribbon.y - 4, rightClipW, ribbon.height + 8);
            ctx.clip();
          }
        }
        applyShadow(layout.textShadow);
        ctx.fillStyle = rgbaCss(layout.colorRgb, 1);
        ctx.fillText(span.text, span.x, lineLayout.baselineY);
        ctx.restore();
      }

      // 2. Draw swept highlight marker ribbon + WCAG-safe inverted ink strictly inside swept extent.
      if (activeW > 0.5 && layout.highlightOpacity > 0) {
        ctx.save();
        const clipX = isRtl ? (sweep >= 0.999 ? ribbon.x - 1 : sweepEdgeX) : ribbon.x - 1;
        const clipW = isRtl && sweep >= 0.999 ? ribbon.width + 1 : activeW + 1;

        // Clip horizontally to the animated sweep extent while preserving the full rounded ribbon silhouette.
        ctx.beginPath();
        ctx.rect(clipX, ribbon.y - 1, clipW, ribbon.height + 2);
        ctx.clip();

        // Rounded marker ribbon with gentle leading-edge rounding during motion.
        applyShadow(false);
        const dynamicRadius = Math.min(layout.highlightRadiusPx, activeW * 0.5, ribbon.height * 0.5);
        const drawRibbonW = Math.max(activeW, dynamicRadius * 2);
        const drawRibbonX = isRtl ? ribbonRight - drawRibbonW : ribbon.x;
        drawRoundedRectPath(ctx, drawRibbonX, ribbon.y, drawRibbonW, ribbon.height, dynamicRadius);
        ctx.fillStyle = rgbaCss(layout.highlightRgb, layout.highlightOpacity);
        ctx.fill();

        // Clip text cleanly to the exact swept ribbon width & full diacritic-safe height.
        ctx.beginPath();
        ctx.rect(clipX, ribbon.y, clipW, ribbon.height);
        ctx.clip();
        ctx.fillStyle = rgbaCss(layout.resolvedHighlightTextRgb, 1);
        ctx.fillText(span.text, span.x, lineLayout.baselineY);
        ctx.restore();
      }
    }
  }

  ctx.restore();
  return layout.bounds;
}

// ---------------------------------------------------------------------------
// 2. Split Curtain Text
// ---------------------------------------------------------------------------

interface InternalCurtainLineLayout {
  line: string;
  spans: Array<{ text: string; highlighted: boolean; x: number }>;
  lineStartX: number;
  lineWidth: number;
  clipTopY: number;
  clipHeight: number;
  baselineY: number;
  baselineSlidePx: number;
}

interface ComputedSplitCurtainLayout {
  direction: SplitCurtainDirection;
  fontCss: string;
  letterSpacingPx: number;
  fontSizePx: number;
  colorRgb: TextFxRgbTuple;
  accentRgb: TextFxRgbTuple;
  lineStaggerRatio: number;
  slideDistancePx: number;
  clipPadXPx: number;
  opacity: number;
  textShadow: boolean;
  lines: InternalCurtainLineLayout[];
  bounds: SplitCurtainBounds;
}

function isValidSplitCurtainDirection(value: string): value is SplitCurtainDirection {
  return value === "center_h" || value === "center_v" || value === "baseline_up";
}

function validateSplitCurtainParams(params: SplitCurtainMeasureParams, requireProgress: boolean): void {
  const label = requireProgress ? "renderSplitCurtainText" : "measureSplitCurtainBounds";
  assertFiniteNumber(params.x, "x", label);
  assertFiniteNumber(params.y, "y", label);
  if (requireProgress) {
    assertFiniteNumber(params.progress ?? Number.NaN, "progress", label);
  } else {
    assertOptionalFinite(params.progress, "progress", label);
  }
  if (params.direction !== undefined && !isValidSplitCurtainDirection(params.direction)) {
    throw new Error(`${label} received invalid direction "${String(params.direction)}"`);
  }
  assertOptionalPositive(params.maxWidthPx, "maxWidthPx", label);
  assertOptionalPositive(params.fontSizePx, "fontSizePx", label);
  assertOptionalPositive(params.lineHeight, "lineHeight", label);
  assertOptionalFinite(params.letterSpacingEm, "letterSpacingEm", label);
  assertOptionalFinite(params.lineStaggerRatio, "lineStaggerRatio", label);
  assertOptionalFinite(params.slideDistancePx, "slideDistancePx", label);
  assertOptionalFinite(params.opacity, "opacity", label);
  assertRgbTuple(params.colorRgb, "colorRgb", label);
  assertRgbTuple(params.accentRgb, "accentRgb", label);
}

function computeSplitCurtainLayout(
  ctx: TextFxCanvasContext2DLike,
  params: SplitCurtainMeasureParams,
): ComputedSplitCurtainLayout {
  const direction: SplitCurtainDirection = params.direction ?? "center_h";
  const fontSizePx = Math.max(8, Math.round(params.fontSizePx ?? 60));
  const fontFamily = params.fontFamily ?? DEFAULT_FONT_FAMILY;
  const fontWeight = params.fontWeight ?? 700;
  const fontCss = buildFontCss(fontFamily, fontWeight, fontSizePx);
  const letterSpacingPx = (params.letterSpacingEm ?? 0) * fontSizePx;
  const align: TextFxAlign = params.align ?? "center";
  const originY: TextFxOriginY = params.originY ?? "top";
  const colorRgb = params.colorRgb ?? WHITE_RGB;
  const accentRgb = params.accentRgb ?? DEFAULT_ACCENT_RGB;
  const lineStaggerRatio = clampRange(params.lineStaggerRatio ?? 0.28, 0, 0.7);
  const slideDistancePx = Math.max(0, params.slideDistancePx ?? Math.round(fontSizePx * 0.22));
  const opacity = clamp01(params.opacity ?? 1);
  const rawText = params.uppercase ? params.text.toUpperCase() : params.text;

  const parsedSpans = parseTextFxRichSpans(rawText);
  const plainText = parsedSpans.map((s) => s.text).join("");

  ctx.save();
  ctx.font = fontCss;
  setContextLetterSpacing(ctx, letterSpacingPx);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  const plainLines = wrapPlainTextLines(ctx, plainText, params.maxWidthPx, params.balanceLines ?? true);
  if (plainLines.length === 0) {
    ctx.restore();
    return {
      direction,
      fontCss,
      letterSpacingPx,
      fontSizePx,
      colorRgb,
      accentRgb,
      lineStaggerRatio,
      slideDistancePx,
      clipPadXPx: Math.max(4, Math.ceil(fontSizePx * 0.12)),
      opacity,
      textShadow: params.textShadow ?? false,
      lines: [],
      bounds: {
        x: Math.round(params.x),
        y: Math.round(params.y),
        width: 0,
        height: 0,
        lines: [],
        lineHeightPx: Math.round(fontSizePx * (params.lineHeight ?? 1.28)),
        ascentPx: Math.round(fontSizePx * 0.88),
        descentPx: Math.round(fontSizePx * 0.24),
        clipPadTopPx: 0,
        clipPadBottomPx: 0,
      },
    };
  }

  const richLines = mapRichSpansToLines(parsedSpans, plainLines);
  const vert = measureVerticalTypographyMetrics(ctx, plainLines, fontSizePx);

  const clipPadTopPx = Math.max(6, Math.ceil(fontSizePx * (vert.hasVietnamese ? 0.14 : 0.08)));
  const clipPadBottomPx = Math.max(6, Math.ceil(fontSizePx * (vert.hasVietnamese ? 0.12 : 0.08)));
  const clipPadXPx = Math.max(6, Math.ceil(fontSizePx * 0.14));
  const clipHeightPx = vert.ascentPx + vert.descentPx + clipPadTopPx + clipPadBottomPx;

  const defaultLineHeightMult = vert.hasStackedVietnamese ? 1.44 : vert.hasVietnamese ? 1.36 : 1.24;
  const requestedLineHeightPx = Math.round(fontSizePx * (params.lineHeight ?? defaultLineHeightMult));
  const lineHeightPx = Math.max(
    requestedLineHeightPx,
    vert.ascentPx + vert.descentPx + Math.max(4, Math.round(fontSizePx * 0.08)),
  );

  const totalHeightPx =
    plainLines.length === 1
      ? clipHeightPx
      : (plainLines.length - 1) * lineHeightPx + clipHeightPx;

  const blockTopY =
    originY === "center"
      ? params.y - totalHeightPx * 0.5
      : originY === "bottom"
        ? params.y - totalHeightPx
        : params.y;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  const lines: InternalCurtainLineLayout[] = [];

  for (let i = 0; i < plainLines.length; i++) {
    const line = plainLines[i]!;
    const spans = richLines[i]!;
    const lineWidth = ctx.measureText(line).width;
    const lineStartX =
      align === "center"
        ? params.x - lineWidth * 0.5
        : align === "right"
          ? params.x - lineWidth
          : params.x;

    minX = Math.min(minX, lineStartX);
    maxX = Math.max(maxX, lineStartX + lineWidth);

    const clipTopY = blockTopY + i * lineHeightPx;
    const baselineY = clipTopY + clipPadTopPx + vert.ascentPx;

    let prefix = "";
    const positionedSpans = spans.map((sp) => {
      const spX = measureKerningSafeSpanX(ctx, lineStartX, prefix, sp.text);
      prefix += sp.text;
      return { text: sp.text, highlighted: sp.highlighted, x: spX };
    });

    lines.push({
      line,
      spans: positionedSpans,
      lineStartX,
      lineWidth,
      clipTopY,
      clipHeight: clipHeightPx,
      baselineY,
      baselineSlidePx: vert.ascentPx + vert.descentPx + clipPadBottomPx,
    });
  }

  ctx.restore();

  const finalX = Number.isFinite(minX) ? Math.floor(minX) : Math.round(params.x);
  const finalY = Math.floor(blockTopY);
  const finalW = Number.isFinite(minX) && Number.isFinite(maxX) ? Math.max(0, Math.ceil(maxX - finalX)) : 0;
  const finalH = Math.ceil(totalHeightPx);

  return {
    direction,
    fontCss,
    letterSpacingPx,
    fontSizePx,
    colorRgb,
    accentRgb,
    lineStaggerRatio,
    slideDistancePx,
    clipPadXPx,
    opacity,
    textShadow: params.textShadow ?? false,
    lines,
    bounds: {
      x: finalX,
      y: finalY,
      width: finalW,
      height: finalH,
      lines: plainLines,
      lineHeightPx,
      ascentPx: vert.ascentPx,
      descentPx: vert.descentPx,
      clipPadTopPx,
      clipPadBottomPx,
    },
  };
}

/**
 * Pure measurement helper for `renderSplitCurtainText`.
 */
export function measureSplitCurtainBounds(
  ctx: TextFxCanvasContext2DLike,
  params: SplitCurtainMeasureParams,
): SplitCurtainBounds {
  validateSplitCurtainParams(params, false);
  return computeSplitCurtainLayout(ctx, params).bounds;
}

function drawPositionedRichSpans(
  ctx: TextFxCanvasContext2DLike,
  spans: ReadonlyArray<{ text: string; highlighted: boolean; x: number }>,
  offsetX: number,
  baselineY: number,
  colorRgb: TextFxRgbTuple,
  accentRgb: TextFxRgbTuple,
): void {
  for (const sp of spans) {
    ctx.fillStyle = rgbaCss(sp.highlighted ? accentRgb : colorRgb, 1);
    ctx.fillText(sp.text, sp.x + offsetX, baselineY);
  }
}

/**
 * Renders multi-line rich text with a dual-direction masked curtain reveal
 * (`"center_h"`, `"center_v"`, or `"baseline_up"`), staggered per line via clip rects
 * with full Vietnamese diacritic vertical headroom so zero top/bottom accents clip.
 */
export function renderSplitCurtainText(
  ctx: TextFxCanvasContext2DLike,
  params: SplitCurtainTextParams,
): SplitCurtainBounds {
  validateSplitCurtainParams(params, true);
  const layout = computeSplitCurtainLayout(ctx, params);
  const p = clamp01(params.progress);
  if (layout.lines.length === 0 || layout.opacity <= 0 || p <= 0) {
    return layout.bounds;
  }

  ctx.save();
  ctx.globalAlpha *= layout.opacity;
  ctx.font = layout.fontCss;
  setContextLetterSpacing(ctx, layout.letterSpacingPx);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  if (layout.textShadow) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.30)";
    ctx.shadowBlur = Math.max(2, Math.round(layout.fontSizePx * 0.14));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, Math.round(layout.fontSizePx * 0.04));
  } else {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }

  const totalLines = layout.lines.length;
  for (let i = 0; i < totalLines; i++) {
    const lineLayout = layout.lines[i]!;
    const rawLineP = computeStaggerWindowProgress(p, i, totalLines, layout.lineStaggerRatio);
    if (rawLineP <= 0.001) continue;
    const eased = easeOutQuad(rawLineP);

    const fullClipX = lineLayout.lineStartX - layout.clipPadXPx;
    const fullClipW = lineLayout.lineWidth + layout.clipPadXPx * 2;
    const fullClipY = lineLayout.clipTopY;
    const fullClipH = lineLayout.clipHeight;

    // Unified clean pass when fully revealed (zero subpixel seam, zero diacritic clip).
    if (eased >= 0.999) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(fullClipX, fullClipY, fullClipW, fullClipH);
      ctx.clip();
      drawPositionedRichSpans(
        ctx,
        lineLayout.spans,
        0,
        lineLayout.baselineY,
        layout.colorRgb,
        layout.accentRgb,
      );
      ctx.restore();
      continue;
    }

    if (layout.direction === "baseline_up") {
      const yShift = (1 - eased) * lineLayout.baselineSlidePx;
      ctx.save();
      ctx.beginPath();
      ctx.rect(fullClipX, fullClipY, fullClipW, fullClipH);
      ctx.clip();
      drawPositionedRichSpans(
        ctx,
        lineLayout.spans,
        0,
        lineLayout.baselineY + yShift,
        layout.colorRgb,
        layout.accentRgb,
      );
      ctx.restore();
      continue;
    }

    if (layout.direction === "center_h") {
      const centerX = lineLayout.lineStartX + lineLayout.lineWidth * 0.5;
      const halfSpan = fullClipW * 0.5;
      const openHalfW = halfSpan * eased;
      const slidePx = (1 - eased) * layout.slideDistancePx;

      // Left half curtain parting outward to the left
      ctx.save();
      ctx.beginPath();
      ctx.rect(centerX - openHalfW, fullClipY, openHalfW + 0.5, fullClipH);
      ctx.clip();
      drawPositionedRichSpans(
        ctx,
        lineLayout.spans,
        slidePx,
        lineLayout.baselineY,
        layout.colorRgb,
        layout.accentRgb,
      );
      ctx.restore();

      // Right half curtain parting outward to the right
      ctx.save();
      ctx.beginPath();
      ctx.rect(centerX - 0.5, fullClipY, openHalfW + 0.5, fullClipH);
      ctx.clip();
      drawPositionedRichSpans(
        ctx,
        lineLayout.spans,
        -slidePx,
        lineLayout.baselineY,
        layout.colorRgb,
        layout.accentRgb,
      );
      ctx.restore();
      continue;
    }

    // direction === "center_v": dual-direction vertical curtain parting upward & downward from vertical center
    const midY = fullClipY + fullClipH * 0.5;
    const openHalfH = fullClipH * 0.5 * eased;
    const slideY = (1 - eased) * Math.min(layout.slideDistancePx, fullClipH * 0.25);

    // Top half curtain opening upward
    ctx.save();
    ctx.beginPath();
    ctx.rect(fullClipX, midY - openHalfH, fullClipW, openHalfH + 0.5);
    ctx.clip();
    drawPositionedRichSpans(
      ctx,
      lineLayout.spans,
      0,
      lineLayout.baselineY + slideY,
      layout.colorRgb,
      layout.accentRgb,
    );
    ctx.restore();

    // Bottom half curtain opening downward
    ctx.save();
    ctx.beginPath();
    ctx.rect(fullClipX, midY - 0.5, fullClipW, openHalfH + 0.5);
    ctx.clip();
    drawPositionedRichSpans(
      ctx,
      lineLayout.spans,
      0,
      lineLayout.baselineY - slideY,
      layout.colorRgb,
      layout.accentRgb,
    );
    ctx.restore();
  }

  ctx.restore();
  return layout.bounds;
}

// ---------------------------------------------------------------------------
// 3. Odometer Counter
// ---------------------------------------------------------------------------

interface ComputedOdometerLayout {
  fontCss: string;
  unitFontCss: string;
  captionFontCss: string;
  fontSizePx: number;
  unitSizePx: number;
  captionSizePx: number;
  unitStaggerStart: number;
  captionStaggerStart: number;
  colorRgb: TextFxRgbTuple;
  unitColorRgb: TextFxRgbTuple;
  captionColorRgb: TextFxRgbTuple;
  opacity: number;
  textShadow: boolean;
  slots: OdometerDigitSlotLayout[];
  digitCount: number;
  rowWidthPx: number;
  rowStartX: number;
  baselineY: number;
  drumTopY: number;
  drumHeightPx: number;
  cellStepH: number;
  unitText: string | undefined;
  unitBaselineY: number;
  captionText: string | undefined;
  captionBaselineY: number;
  signFadesIn: boolean;
  bounds: OdometerBounds;
}

function validateOdometerParams(params: OdometerMeasureParams, requireProgress: boolean): void {
  const label = requireProgress ? "renderOdometerCounter" : "measureOdometerBounds";
  assertFiniteNumber(params.from, "from", label);
  assertFiniteNumber(params.to, "to", label);
  assertFiniteNumber(params.x, "x", label);
  assertFiniteNumber(params.y, "y", label);
  if (requireProgress) {
    assertFiniteNumber(params.progress ?? Number.NaN, "progress", label);
  } else {
    assertOptionalFinite(params.progress, "progress", label);
  }
  if (params.decimals !== undefined) {
    if (!Number.isFinite(params.decimals) || params.decimals < 0 || params.decimals > 10) {
      throw new Error(`${label} requires decimals in [0, 10], got ${String(params.decimals)}`);
    }
  }
  assertOptionalPositive(params.fontSizePx, "fontSizePx", label);
  assertOptionalPositive(params.prefixSizePx, "prefixSizePx", label);
  assertOptionalPositive(params.suffixSizePx, "suffixSizePx", label);
  assertOptionalPositive(params.unitSizePx, "unitSizePx", label);
  assertOptionalPositive(params.captionSizePx, "captionSizePx", label);
  assertOptionalFinite(params.unitStaggerStart, "unitStaggerStart", label);
  assertOptionalFinite(params.captionStaggerStart, "captionStaggerStart", label);
  if (params.digitHeightFactor !== undefined) {
    if (
      !Number.isFinite(params.digitHeightFactor) ||
      params.digitHeightFactor < 0.8 ||
      params.digitHeightFactor > 2.0
    ) {
      throw new Error(
        `${label} requires digitHeightFactor in [0.8, 2.0], got ${String(params.digitHeightFactor)}`,
      );
    }
  }
  if (params.staggerPerDigit !== undefined) {
    if (
      !Number.isFinite(params.staggerPerDigit) ||
      params.staggerPerDigit < 0 ||
      params.staggerPerDigit > 0.5
    ) {
      throw new Error(
        `${label} requires staggerPerDigit in [0, 0.5], got ${String(params.staggerPerDigit)}`,
      );
    }
  }
  assertOptionalFinite(params.extraRevolutions, "extraRevolutions", label);
  assertOptionalFinite(params.opacity, "opacity", label);
  assertRgbTuple(params.colorRgb, "colorRgb", label);
  assertRgbTuple(params.unitColorRgb, "unitColorRgb", label);
  assertRgbTuple(params.captionColorRgb, "captionColorRgb", label);
}

function computeOdometerLayout(
  ctx: TextFxCanvasContext2DLike,
  params: OdometerMeasureParams,
): ComputedOdometerLayout {
  const decimals = Math.round(params.decimals ?? 0);
  const locale = params.locale ?? "en-US";
  const fontSizePx = Math.max(12, Math.round(params.fontSizePx ?? 120));
  const fontFamily = params.fontFamily ?? DEFAULT_FONT_FAMILY;
  const fontWeight = params.fontWeight ?? 800;
  const prefixSizePx = Math.max(10, Math.round(params.prefixSizePx ?? fontSizePx));
  const suffixSizePx = Math.max(10, Math.round(params.suffixSizePx ?? fontSizePx));
  const unitSizePx = Math.max(12, Math.round(params.unitSizePx ?? Math.max(16, fontSizePx * 0.34)));
  const captionSizePx = Math.max(10, Math.round(params.captionSizePx ?? Math.max(14, fontSizePx * 0.22)));

  const fontCss = buildFontCss(fontFamily, fontWeight, fontSizePx);
  const prefixFontCss = buildFontCss(fontFamily, fontWeight, prefixSizePx);
  const suffixFontCss = buildFontCss(fontFamily, fontWeight, suffixSizePx);
  const unitFontCss = buildFontCss(fontFamily, 600, unitSizePx);
  const captionFontCss = buildFontCss(fontFamily, 400, captionSizePx);

  const align: TextFxAlign = params.align ?? "center";
  const originY: TextFxOriginY = params.originY ?? "center";
  const colorRgb = params.colorRgb ?? WHITE_RGB;
  const unitColorRgb = params.unitColorRgb ?? colorRgb;
  const captionColorRgb = params.captionColorRgb ?? colorRgb;
  const extraRevolutions = Math.max(0, Math.min(4, Math.round(params.extraRevolutions ?? 0)));
  const opacity = clamp01(params.opacity ?? 1);
  const unitStaggerStart = clampRange(params.unitStaggerStart ?? 0.24, 0, 0.85);
  const captionStaggerStart = clampRange(params.captionStaggerStart ?? 0.42, 0, 0.9);

  const formatter = new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

  const prefixText = params.prefix ?? "";
  const suffixText = params.suffix ?? "";
  const rawFormattedTo = formatter.format(params.to);
  const formattedTarget = `${prefixText}${rawFormattedTo}${suffixText}`;

  // Use formatToParts on |to| so every digit and locale separator ('.' / ',') is cleanly separated.
  const absParts = formatter.formatToParts(Math.abs(params.to));
  const negParts = formatter.formatToParts(-1);
  const minusGlyph = negParts.find((pt) => pt.type === "minusSign")?.value ?? "-";
  const needsAutoMinus = params.to < 0 && !/[-−]\s*$/.test(prefixText);

  const rawSlots: Array<{ kind: "digit" | "static"; text: string; fontCss: string }> = [];
  if (prefixText.length > 0) {
    rawSlots.push({ kind: "static", text: prefixText, fontCss: prefixFontCss });
  }
  if (needsAutoMinus) {
    rawSlots.push({ kind: "static", text: minusGlyph, fontCss });
  }
  for (const part of absParts) {
    if (part.type === "integer" || part.type === "fraction") {
      for (const ch of part.value) {
        if (ch >= "0" && ch <= "9") {
          rawSlots.push({ kind: "digit", text: ch, fontCss });
        } else {
          rawSlots.push({ kind: "static", text: ch, fontCss });
        }
      }
    } else if (part.value.length > 0) {
      rawSlots.push({ kind: "static", text: part.value, fontCss });
    }
  }
  if (suffixText.length > 0) {
    rawSlots.push({ kind: "static", text: suffixText, fontCss: suffixFontCss });
  }

  ctx.save();
  ctx.font = fontCss;
  setContextLetterSpacing(ctx, 0);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  // Fixed tabular width across 0..9 guarantees zero horizontal jitter while rolling.
  let tabularDigitWidthPx = 0;
  let digitMaxAsc = 0;
  let digitMaxDesc = 0;
  for (let d = 0; d <= 9; d++) {
    const m = ctx.measureText(String(d));
    tabularDigitWidthPx = Math.max(tabularDigitWidthPx, m.width);
    if (m.actualBoundingBoxAscent !== undefined && Number.isFinite(m.actualBoundingBoxAscent)) {
      digitMaxAsc = Math.max(digitMaxAsc, m.actualBoundingBoxAscent);
    }
    if (m.actualBoundingBoxDescent !== undefined && Number.isFinite(m.actualBoundingBoxDescent)) {
      digitMaxDesc = Math.max(digitMaxDesc, m.actualBoundingBoxDescent);
    }
  }
  tabularDigitWidthPx = Math.ceil(tabularDigitWidthPx);

  const rowVert = measureVerticalTypographyMetrics(ctx, [formattedTarget], fontSizePx);
  const digitAscent = Math.ceil(Math.max(digitMaxAsc, fontSizePx * 0.78));
  const digitDescent = Math.ceil(Math.max(digitMaxDesc, fontSizePx * 0.14));
  const drumPadY = Math.max(4, Math.ceil(fontSizePx * 0.1));
  const baseDrumHeightPx = digitAscent + digitDescent + drumPadY * 2;
  const baseCellStepH = baseDrumHeightPx + Math.max(4, Math.ceil(fontSizePx * 0.1));
  const digitHeightFactor = params.digitHeightFactor;
  const drumHeightPx =
    digitHeightFactor !== undefined
      ? Math.max(1, Math.ceil(baseDrumHeightPx * digitHeightFactor))
      : baseDrumHeightPx;
  const cellStepH =
    digitHeightFactor !== undefined
      ? Math.max(drumHeightPx, Math.ceil(baseCellStepH * digitHeightFactor))
      : baseCellStepH;

  let drumPadTop = drumPadY;
  let drumPadBottom = drumPadY;
  if (digitHeightFactor !== undefined) {
    const drumExtraH = drumHeightPx - baseDrumHeightPx;
    const rawDrumPadTop = drumPadY + drumExtraH * 0.5;
    const minTopFromBaseline = digitMaxAsc > 0 ? Math.ceil(digitMaxAsc) + 1 : digitAscent;
    const minBotFromBaseline = digitMaxDesc > 0 ? Math.ceil(digitMaxDesc) + 1 : digitDescent;
    let drumTopFromBaseline = digitAscent + rawDrumPadTop;
    let drumBotFromBaseline = drumHeightPx - drumTopFromBaseline;
    if (drumHeightPx >= minTopFromBaseline + minBotFromBaseline) {
      if (drumTopFromBaseline < minTopFromBaseline) {
        drumTopFromBaseline = minTopFromBaseline;
        drumBotFromBaseline = drumHeightPx - drumTopFromBaseline;
      } else if (drumBotFromBaseline < minBotFromBaseline) {
        drumBotFromBaseline = minBotFromBaseline;
        drumTopFromBaseline = drumHeightPx - drumBotFromBaseline;
      }
    }
    drumPadTop = Math.round(drumTopFromBaseline) - digitAscent;
    drumPadBottom = drumHeightPx - digitAscent - digitDescent - drumPadTop;
  }

  // Measure each slot width cleanly.
  const measuredSlots: Array<{ kind: "digit" | "static"; text: string; width: number; fontCss: string }> = [];
  let rowWidthPx = 0;
  let digitCount = 0;
  for (const s of rawSlots) {
    if (s.kind === "digit") {
      measuredSlots.push({ kind: "digit", text: s.text, width: tabularDigitWidthPx, fontCss: s.fontCss });
      rowWidthPx += tabularDigitWidthPx;
      digitCount += 1;
    } else {
      ctx.font = s.fontCss;
      const w = ctx.measureText(s.text).width;
      measuredSlots.push({ kind: "static", text: s.text, width: w, fontCss: s.fontCss });
      rowWidthPx += w;
    }
  }

  // Measure optional unit and caption rows.
  const unitText = params.unit && params.unit.trim().length > 0 ? params.unit : undefined;
  const captionText = params.caption && params.caption.trim().length > 0 ? params.caption : undefined;
  let maxBlockW = rowWidthPx;

  const mainRowAscent = Math.max(rowVert.ascentPx, digitAscent + drumPadTop);
  const mainRowDescent = Math.max(rowVert.descentPx, digitDescent + drumPadBottom);
  const mainRowHeight = mainRowAscent + mainRowDescent;

  let totalBlockH = mainRowHeight;
  let unitVert: VerticalTypographyMetrics | null = null;
  let unitGap = 0;
  if (unitText) {
    ctx.font = unitFontCss;
    maxBlockW = Math.max(maxBlockW, ctx.measureText(unitText).width);
    unitVert = measureVerticalTypographyMetrics(ctx, [unitText], unitSizePx);
    unitGap = Math.max(6, Math.round(unitSizePx * 0.28));
    totalBlockH += unitGap + unitVert.ascentPx + unitVert.descentPx;
  }

  let captionVert: VerticalTypographyMetrics | null = null;
  let captionGap = 0;
  if (captionText) {
    ctx.font = captionFontCss;
    maxBlockW = Math.max(maxBlockW, ctx.measureText(captionText).width);
    captionVert = measureVerticalTypographyMetrics(ctx, [captionText], captionSizePx);
    captionGap = Math.max(6, Math.round(captionSizePx * 0.34));
    totalBlockH += captionGap + captionVert.ascentPx + captionVert.descentPx;
  }

  ctx.restore();

  const blockTopY =
    originY === "center"
      ? params.y - totalBlockH * 0.5
      : originY === "bottom"
        ? params.y - totalBlockH
        : params.y;
  const blockLeftX =
    align === "center"
      ? params.x - maxBlockW * 0.5
      : align === "right"
        ? params.x - maxBlockW
        : params.x;

  const rowStartX =
    align === "center"
      ? params.x - rowWidthPx * 0.5
      : align === "right"
        ? params.x - rowWidthPx
        : params.x;

  const baselineY = blockTopY + mainRowAscent;
  const drumTopY = baselineY - digitAscent - drumPadTop;

  let cursorY = blockTopY + mainRowHeight;
  let unitBaselineY = cursorY;
  if (unitText && unitVert) {
    cursorY += unitGap;
    unitBaselineY = cursorY + unitVert.ascentPx;
    cursorY += unitVert.ascentPx + unitVert.descentPx;
  }
  let captionBaselineY = cursorY;
  if (captionText && captionVert) {
    cursorY += captionGap;
    captionBaselineY = cursorY + captionVert.ascentPx;
  }

  // Assign per-digit mechanical place-value travel steps (preserving exact target digit mod 10).
  const scalePow = Math.pow(10, decimals);
  const absFromScaled = Math.round(Math.abs(params.from) * scalePow);
  const absToScaled = Math.round(Math.abs(params.to) * scalePow);

  const slots: OdometerDigitSlotLayout[] = [];
  let slotCursorX = rowStartX;
  let colIdx = 0;

  for (const ms of measuredSlots) {
    if (ms.kind === "digit") {
      const placeIdx = digitCount - 1 - colIdx;
      const placeDiv = Math.pow(10, placeIdx);
      const fromPlace = Math.floor(absFromScaled / placeDiv);
      const toPlace = Math.floor(absToScaled / placeDiv);
      const startDigit = fromPlace % 10;
      const endDigit = Number.parseInt(ms.text, 10);
      const exactSteps = toPlace - fromPlace;

      let travelSteps = 0;
      if (exactSteps !== 0) {
        const dir = exactSteps > 0 ? 1 : -1;
        const absSteps = Math.abs(exactSteps);
        const rem = absSteps % 10;
        const fullRevs = Math.floor(absSteps / 10);
        const maxRevsForCol = Math.min(3, Math.max(1, colIdx)) + extraRevolutions;
        const usedRevs = fullRevs > 0 ? Math.min(fullRevs, maxRevsForCol) : extraRevolutions;
        travelSteps = dir * (usedRevs * 10 + rem);
      } else if (extraRevolutions > 0) {
        travelSteps = extraRevolutions * 10;
      }

      slots.push({
        kind: "digit",
        text: ms.text,
        x: slotCursorX,
        width: ms.width,
        startDigit,
        endDigit,
        travelSteps,
        digitColumnIndex: colIdx,
        fontCss: ms.fontCss,
      });
      colIdx += 1;
    } else {
      slots.push({
        kind: "static",
        text: ms.text,
        x: slotCursorX,
        width: ms.width,
        fontCss: ms.fontCss,
      });
    }
    slotCursorX += ms.width;
  }

  return {
    fontCss,
    unitFontCss,
    captionFontCss,
    fontSizePx,
    unitSizePx,
    captionSizePx,
    unitStaggerStart,
    captionStaggerStart,
    colorRgb,
    unitColorRgb,
    captionColorRgb,
    opacity,
    textShadow: params.textShadow ?? false,
    slots,
    digitCount,
    rowWidthPx,
    rowStartX,
    baselineY,
    drumTopY,
    drumHeightPx,
    cellStepH,
    unitText,
    unitBaselineY,
    captionText,
    captionBaselineY,
    signFadesIn: needsAutoMinus && params.from >= 0 && params.to < 0,
    bounds: {
      x: Math.floor(blockLeftX),
      y: Math.floor(blockTopY),
      width: Math.ceil(maxBlockW),
      height: Math.ceil(totalBlockH),
      formattedTarget,
      tabularDigitWidthPx,
      digitCount,
      drumTopY,
      drumHeightPx,
      baselineY,
    },
  };
}

/**
 * Pure measurement helper for `renderOdometerCounter`.
 */
export function measureOdometerBounds(
  ctx: TextFxCanvasContext2DLike,
  params: OdometerMeasureParams,
): OdometerBounds {
  validateOdometerParams(params, false);
  return computeOdometerLayout(ctx, params).bounds;
}

/**
 * Renders a smooth vertical rolling digit-drum odometer counter (`0-9` clipped strip per
 * numeric digit) with tabular alignment, locale decimal/thousands formatting, inline
 * prefix/suffix, and staggered unit/caption rows.
 */
export function renderOdometerCounter(
  ctx: TextFxCanvasContext2DLike,
  params: OdometerCounterParams,
): OdometerBounds {
  validateOdometerParams(params, true);
  const layout = computeOdometerLayout(ctx, params);
  if (layout.opacity <= 0) return layout.bounds;

  const p = clamp01(params.progress);
  const staggerSpan =
    params.staggerPerDigit !== undefined
      ? layout.digitCount > 1
        ? Math.min(0.75, (layout.digitCount - 1) * params.staggerPerDigit)
        : 0
      : layout.digitCount > 1
        ? Math.min(0.16, (layout.digitCount - 1) * 0.05)
        : 0;

  ctx.save();
  ctx.globalAlpha *= layout.opacity;
  ctx.textBaseline = "alphabetic";
  setContextLetterSpacing(ctx, 0);

  if (layout.textShadow) {
    ctx.shadowColor = "rgba(0, 0, 0, 0.28)";
    ctx.shadowBlur = Math.max(2, Math.round(layout.fontSizePx * 0.1));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, Math.round(layout.fontSizePx * 0.03));
  } else {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }

  for (const slot of layout.slots) {
    if (slot.kind === "static") {
      ctx.save();
      ctx.font = slot.fontCss;
      ctx.textAlign = "left";
      const isAutoMinusSlot = layout.signFadesIn && (slot.text === "-" || slot.text === "−");
      const slotAlpha = isAutoMinusSlot ? 0.35 + 0.65 * easeOutCubic(clamp01(p / 0.28)) : 1;
      ctx.fillStyle = rgbaCss(layout.colorRgb, slotAlpha);
      ctx.fillText(slot.text, slot.x, layout.baselineY);
      ctx.restore();
      continue;
    }

    const colIdx = slot.digitColumnIndex ?? 0;
    const colStart = layout.digitCount > 1 ? (colIdx / (layout.digitCount - 1)) * staggerSpan : 0;
    const colDur = Math.max(0.2, 1 - staggerSpan);
    const localP = clamp01((p - colStart) / colDur);
    const eased = easeInOutCubic(localP);

    const startDigit = slot.startDigit ?? 0;
    const travel = slot.travelSteps ?? 0;
    const drumPos = startDigit + travel * eased;
    const baseIdx = Math.floor(drumPos);
    const frac = drumPos - baseIdx;

    const slotCenterX = slot.x + slot.width * 0.5;

    ctx.save();
    ctx.beginPath();
    ctx.rect(slot.x - 1, layout.drumTopY, slot.width + 2, layout.drumHeightPx);
    ctx.clip();

    ctx.font = slot.fontCss;
    ctx.textAlign = "center";
    ctx.fillStyle = rgbaCss(layout.colorRgb, 1);

    if (frac <= 1e-4) {
      const exactDigit = ((baseIdx % 10) + 10) % 10;
      ctx.fillText(String(exactDigit), slotCenterX, layout.baselineY);
    } else if (frac >= 1 - 1e-4) {
      const exactDigit = (((baseIdx + 1) % 10) + 10) % 10;
      ctx.fillText(String(exactDigit), slotCenterX, layout.baselineY);
    } else {
      const currDigit = ((baseIdx % 10) + 10) % 10;
      const nextDigit = (((baseIdx + 1) % 10) + 10) % 10;
      ctx.fillText(String(currDigit), slotCenterX, layout.baselineY - frac * layout.cellStepH);
      ctx.fillText(String(nextDigit), slotCenterX, layout.baselineY + (1 - frac) * layout.cellStepH);
    }

    ctx.restore();
  }

  // Optional staggered unit row
  if (layout.unitText) {
    const unitP = easeOutCubic(clamp01((p - layout.unitStaggerStart) / Math.max(0.15, 0.72 - layout.unitStaggerStart)));
    if (unitP > 0.005) {
      const textX =
        params.align === "left"
          ? layout.bounds.x
          : params.align === "right"
            ? layout.bounds.x + layout.bounds.width
            : layout.bounds.x + layout.bounds.width * 0.5;
      ctx.save();
      ctx.font = layout.unitFontCss;
      ctx.textAlign = params.align ?? "center";
      ctx.fillStyle = rgbaCss(layout.unitColorRgb, 0.94 * unitP);
      const yShift = (1 - unitP) * Math.round(layout.unitSizePx * 0.35);
      ctx.fillText(layout.unitText, textX, layout.unitBaselineY + yShift);
      ctx.restore();
    }
  }

  // Optional staggered caption row
  if (layout.captionText) {
    const capP = easeOutCubic(clamp01((p - layout.captionStaggerStart) / Math.max(0.15, 0.92 - layout.captionStaggerStart)));
    if (capP > 0.005) {
      const textX =
        params.align === "left"
          ? layout.bounds.x
          : params.align === "right"
            ? layout.bounds.x + layout.bounds.width
            : layout.bounds.x + layout.bounds.width * 0.5;
      ctx.save();
      ctx.font = layout.captionFontCss;
      ctx.textAlign = params.align ?? "center";
      ctx.fillStyle = rgbaCss(layout.captionColorRgb, 0.78 * capP);
      const yShift = (1 - capP) * Math.round(layout.captionSizePx * 0.35);
      ctx.fillText(layout.captionText, textX, layout.captionBaselineY + yShift);
      ctx.restore();
    }
  }

  ctx.restore();
  return layout.bounds;
}

// ---------------------------------------------------------------------------
// 4. Callout Pointer
// ---------------------------------------------------------------------------

interface ComputedCalloutLayout {
  lineStyle: CalloutLineStyle;
  titleFontCss: string;
  subtitleFontCss: string;
  titleFontSizePx: number;
  subtitleFontSizePx: number;
  titleLineHeightPx: number;
  subtitleLineHeightPx: number;
  titleAscentPx: number;
  titleDescentPx: number;
  subtitleAscentPx: number;
  titleSubtitleGapPx: number;
  cardFillRgb: TextFxRgbTuple;
  cardOpacity: number;
  cardRadiusPx: number;
  cardPadXPx: number;
  cardPadYPx: number;
  borderRgb: TextFxRgbTuple;
  borderOpacity: number;
  borderWidthPx: number;
  accentRgb: TextFxRgbTuple;
  accentStripeSide: CalloutAccentStripeSide;
  accentStripeWidthPx: number;
  titleColorRgb: TextFxRgbTuple;
  subtitleColorRgb: TextFxRgbTuple;
  lineColorRgb: TextFxRgbTuple;
  lineWidthPx: number;
  anchorColorRgb: TextFxRgbTuple;
  anchorRadiusPx: number;
  elevationShadow: boolean;
  opacity: number;
  bounds: CalloutPointerBounds;
}

function isValidCalloutLineStyle(value: string): value is CalloutLineStyle {
  return value === "straight" || value === "elbow";
}

function isValidAccentStripeSide(value: string): value is CalloutAccentStripeSide {
  return value === "left" || value === "top" || value === "none";
}

function validateCalloutPointerParams(params: CalloutPointerMeasureParams, requireProgress: boolean): void {
  const label = requireProgress ? "renderCalloutPointer" : "measureCalloutPointerBounds";
  assertFiniteNumber(params.targetX, "targetX", label);
  assertFiniteNumber(params.targetY, "targetY", label);
  assertFiniteNumber(params.cardX, "cardX", label);
  assertFiniteNumber(params.cardY, "cardY", label);
  if (requireProgress) {
    assertFiniteNumber(params.progress ?? Number.NaN, "progress", label);
  } else {
    assertOptionalFinite(params.progress, "progress", label);
  }
  if (params.lineStyle !== undefined && !isValidCalloutLineStyle(params.lineStyle)) {
    throw new Error(`${label} received invalid lineStyle "${String(params.lineStyle)}"`);
  }
  if (params.accentStripeSide !== undefined && !isValidAccentStripeSide(params.accentStripeSide)) {
    throw new Error(`${label} received invalid accentStripeSide "${String(params.accentStripeSide)}"`);
  }
  assertOptionalPositive(params.maxCardWidthPx, "maxCardWidthPx", label);
  assertOptionalPositive(params.titleFontSizePx, "titleFontSizePx", label);
  assertOptionalPositive(params.subtitleFontSizePx, "subtitleFontSizePx", label);
  assertOptionalPositive(params.lineHeight, "lineHeight", label);
  assertOptionalFinite(params.cardOpacity, "cardOpacity", label);
  assertOptionalFinite(params.cardRadiusPx, "cardRadiusPx", label);
  assertOptionalFinite(params.cardPadXPx, "cardPadXPx", label);
  assertOptionalFinite(params.cardPadYPx, "cardPadYPx", label);
  assertOptionalFinite(params.borderOpacity, "borderOpacity", label);
  assertOptionalFinite(params.borderWidthPx, "borderWidthPx", label);
  assertOptionalFinite(params.accentStripeWidthPx, "accentStripeWidthPx", label);
  assertOptionalFinite(params.lineWidthPx, "lineWidthPx", label);
  assertOptionalPositive(params.anchorRadiusPx, "anchorRadiusPx", label);
  assertOptionalFinite(params.opacity, "opacity", label);
  assertRgbTuple(params.cardFillRgb, "cardFillRgb", label);
  assertRgbTuple(params.borderRgb, "borderRgb", label);
  assertRgbTuple(params.accentRgb, "accentRgb", label);
  assertRgbTuple(params.titleColorRgb, "titleColorRgb", label);
  assertRgbTuple(params.subtitleColorRgb, "subtitleColorRgb", label);
  assertRgbTuple(params.lineColorRgb, "lineColorRgb", label);
  assertRgbTuple(params.anchorColorRgb, "anchorColorRgb", label);
}

function intersectRayWithRect(
  ox: number,
  oy: number,
  tx: number,
  ty: number,
  rect: TextFxRect,
): [number, number] {
  const dx = tx - ox;
  const dy = ty - oy;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-4) {
    return [rect.x + rect.width * 0.5, rect.y + rect.height * 0.5];
  }
  const minX = rect.x;
  const maxX = rect.x + rect.width;
  const minY = rect.y;
  const maxY = rect.y + rect.height;

  // Test intersection from target (ox, oy) toward card center (tx, ty) for smallest positive t in [0, 1].
  let bestT = 1;
  const tryX = (edgeX: number): void => {
    if (Math.abs(dx) < 1e-6) return;
    const t = (edgeX - ox) / dx;
    if (t < 0 || t > bestT) return;
    const yAt = oy + dy * t;
    if (yAt >= minY - 0.5 && yAt <= maxY + 0.5) bestT = t;
  };
  const tryY = (edgeY: number): void => {
    if (Math.abs(dy) < 1e-6) return;
    const t = (edgeY - oy) / dy;
    if (t < 0 || t > bestT) return;
    const xAt = ox + dx * t;
    if (xAt >= minX - 0.5 && xAt <= maxX + 0.5) bestT = t;
  };
  tryX(minX);
  tryX(maxX);
  tryY(minY);
  tryY(maxY);
  return [ox + dx * bestT, oy + dy * bestT];
}

function buildLeaderLinePoints(
  targetX: number,
  targetY: number,
  cardRect: TextFxRect,
  anchorRadiusPx: number,
  lineStyle: CalloutLineStyle,
): { attachPoint: readonly [number, number]; linePoints: ReadonlyArray<readonly [number, number]> } {
  const cardCx = cardRect.x + cardRect.width * 0.5;
  const cardCy = cardRect.y + cardRect.height * 0.5;
  const startGap = anchorRadiusPx + 2;

  if (lineStyle === "straight") {
    const attach = intersectRayWithRect(targetX, targetY, cardCx, cardCy, cardRect);
    const dx = attach[0] - targetX;
    const dy = attach[1] - targetY;
    const len = Math.hypot(dx, dy);
    if (len <= startGap + 1) {
      return { attachPoint: attach, linePoints: [attach] };
    }
    const startPt: readonly [number, number] = [
      targetX + (dx / len) * startGap,
      targetY + (dy / len) * startGap,
    ];
    return { attachPoint: attach, linePoints: [startPt, attach] };
  }

  // "elbow": sleek diagonal-to-horizontal (or vertical-knee) callout line outside target anchor ring.
  const dxCenter = cardCx - targetX;
  const dyCenter = cardCy - targetY;

  let attach: [number, number];
  let knee: [number, number] | null = null;

  const horizontalAttachClear = Math.abs(dxCenter) >= cardRect.width * 0.5 + startGap + 12;
  if (horizontalAttachClear) {
    const attachX = dxCenter >= 0 ? cardRect.x : cardRect.x + cardRect.width;
    const attachY = cardCy;
    attach = [attachX, attachY];
    const availX = Math.abs(attachX - targetX);
    const kneeDx = Math.min(availX * 0.52, Math.max(availX * 0.25, Math.abs(attachY - targetY) * 0.72));
    const dirX = attachX >= targetX ? 1 : -1;
    knee = [targetX + dirX * kneeDx, attachY];
  } else {
    const attachX = cardCx;
    const attachY = dyCenter >= 0 ? cardRect.y : cardRect.y + cardRect.height;
    attach = [attachX, attachY];
    if (Math.abs(dxCenter) > 8) {
      const availY = Math.abs(attachY - targetY);
      const dirY = attachY >= targetY ? 1 : -1;
      const kneeDy = Math.min(availY * 0.55, Math.max(availY * 0.25, Math.abs(dxCenter) * 0.75));
      knee = [attachX, targetY + dirY * kneeDy];
    }
  }

  const firstTarget = knee ?? attach;
  const segDx = firstTarget[0] - targetX;
  const segDy = firstTarget[1] - targetY;
  const segLen = Math.hypot(segDx, segDy);
  if (segLen <= startGap + 1) {
    return { attachPoint: attach, linePoints: [attach] };
  }
  const startPt: readonly [number, number] = [
    targetX + (segDx / segLen) * startGap,
    targetY + (segDy / segLen) * startGap,
  ];
  const pts: Array<readonly [number, number]> = knee ? [startPt, knee, attach] : [startPt, attach];
  return { attachPoint: attach, linePoints: pts };
}

function computeCalloutPointerLayout(
  ctx: TextFxCanvasContext2DLike,
  params: CalloutPointerMeasureParams,
): ComputedCalloutLayout {
  const lineStyle: CalloutLineStyle = params.lineStyle ?? "elbow";
  const fontFamily = params.fontFamily ?? DEFAULT_FONT_FAMILY;
  const titleFontSizePx = Math.max(12, Math.round(params.titleFontSizePx ?? 28));
  const subtitleFontSizePx = Math.max(10, Math.round(params.subtitleFontSizePx ?? Math.round(titleFontSizePx * 0.74)));
  const titleFontCss = buildFontCss(fontFamily, params.titleFontWeight ?? 700, titleFontSizePx);
  const subtitleFontCss = buildFontCss(fontFamily, params.subtitleFontWeight ?? 500, subtitleFontSizePx);

  const cardFillRgb = params.cardFillRgb ?? DEFAULT_CARD_FILL_RGB;
  const cardOpacity = clamp01(params.cardOpacity ?? 0.96);
  const cardRadiusPx = Math.max(0, Math.round(params.cardRadiusPx ?? 16));
  const cardPadXPx = Math.max(6, Math.round(params.cardPadXPx ?? 20));
  const cardPadYPx = Math.max(6, Math.round(params.cardPadYPx ?? 14));
  const accentRgb = params.accentRgb ?? DEFAULT_ACCENT_RGB;
  const accentStripeSide: CalloutAccentStripeSide = params.accentStripeSide ?? "left";
  const accentStripeWidthPx =
    accentStripeSide === "none" ? 0 : Math.max(2, Math.round(params.accentStripeWidthPx ?? 5));
  const borderRgb = params.borderRgb ?? lerpRgb(accentRgb, WHITE_RGB, 0.55);
  const borderOpacity = clamp01(params.borderOpacity ?? 0.35);
  const borderWidthPx = Math.max(0, params.borderWidthPx ?? 1.5);
  const titleColorRgb = params.titleColorRgb ?? chooseWcagContrastingRgb(cardFillRgb, undefined, 4.5);
  const subtitleColorRgb =
    params.subtitleColorRgb ??
    lerpRgb(titleColorRgb, cardFillRgb, 0.28);
  const lineColorRgb = params.lineColorRgb ?? accentRgb;
  const lineWidthPx = Math.max(1, params.lineWidthPx ?? 2.5);
  const anchorColorRgb = params.anchorColorRgb ?? accentRgb;
  const anchorRadiusPx = Math.max(3, params.anchorRadiusPx ?? 8);
  const elevationShadow = params.elevationShadow ?? true;
  const opacity = clamp01(params.opacity ?? 1);

  const extraStripeLeft = accentStripeSide === "left" ? accentStripeWidthPx + 4 : 0;
  const extraStripeTop = accentStripeSide === "top" ? accentStripeWidthPx + 2 : 0;
  const innerMaxW =
    params.maxCardWidthPx !== undefined
      ? Math.max(40, params.maxCardWidthPx - cardPadXPx * 2 - extraStripeLeft)
      : undefined;

  ctx.save();
  setContextLetterSpacing(ctx, 0);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";

  ctx.font = titleFontCss;
  const titleLines = wrapPlainTextLines(ctx, params.title, innerMaxW, false);
  const titleVert =
    titleLines.length > 0
      ? measureVerticalTypographyMetrics(ctx, titleLines, titleFontSizePx)
      : {
          ascentPx: Math.ceil(titleFontSizePx * 0.9),
          descentPx: Math.ceil(titleFontSizePx * 0.24),
          hasVietnamese: false,
          hasStackedVietnamese: false,
        };
  let maxTextW = 0;
  for (const l of titleLines) {
    maxTextW = Math.max(maxTextW, ctx.measureText(l).width);
  }
  const titleLineHeightPx = Math.max(
    Math.round(titleFontSizePx * (params.lineHeight ?? (titleVert.hasVietnamese ? 1.32 : 1.22))),
    titleVert.ascentPx + titleVert.descentPx + 2,
  );

  let subtitleLines: string[] = [];
  let subVert: VerticalTypographyMetrics = {
    ascentPx: Math.ceil(subtitleFontSizePx * 0.88),
    descentPx: Math.ceil(subtitleFontSizePx * 0.24),
    hasVietnamese: false,
    hasStackedVietnamese: false,
  };
  let subtitleLineHeightPx = Math.round(subtitleFontSizePx * 1.28);
  if (params.subtitle && params.subtitle.trim().length > 0) {
    ctx.font = subtitleFontCss;
    subtitleLines = wrapPlainTextLines(ctx, params.subtitle, innerMaxW, false);
    if (subtitleLines.length > 0) {
      subVert = measureVerticalTypographyMetrics(ctx, subtitleLines, subtitleFontSizePx);
      for (const sl of subtitleLines) {
        maxTextW = Math.max(maxTextW, ctx.measureText(sl).width);
      }
      subtitleLineHeightPx = Math.max(
        Math.round(subtitleFontSizePx * (subVert.hasVietnamese ? 1.32 : 1.24)),
        subVert.ascentPx + subVert.descentPx + 2,
      );
    }
  }
  ctx.restore();

  const titleBlockH =
    titleLines.length === 0
      ? 0
      : (titleLines.length - 1) * titleLineHeightPx + titleVert.ascentPx + titleVert.descentPx;
  const titleSubtitleGapPx = titleLines.length > 0 && subtitleLines.length > 0 ? Math.max(4, Math.round(subtitleFontSizePx * 0.28)) : 0;
  const subBlockH =
    subtitleLines.length === 0
      ? 0
      : (subtitleLines.length - 1) * subtitleLineHeightPx + subVert.ascentPx + subVert.descentPx;

  const cardW = Math.ceil(Math.max(48, maxTextW) + cardPadXPx * 2 + extraStripeLeft);
  const cardH = Math.ceil(Math.max(24, titleBlockH + titleSubtitleGapPx + subBlockH) + cardPadYPx * 2 + extraStripeTop);

  const originX: TextFxOriginX = params.cardOriginX ?? "center";
  const originY: TextFxOriginY = params.cardOriginY ?? "center";
  const cardLeft =
    originX === "left" ? params.cardX : originX === "right" ? params.cardX - cardW : params.cardX - cardW * 0.5;
  const cardTop =
    originY === "top" ? params.cardY : originY === "bottom" ? params.cardY - cardH : params.cardY - cardH * 0.5;

  const cardRect: TextFxRect = {
    x: Math.round(cardLeft),
    y: Math.round(cardTop),
    width: cardW,
    height: cardH,
  };

  const maxPulseR = Math.ceil(anchorRadiusPx * 2.5);
  const anchorRect: TextFxRect = {
    x: Math.floor(params.targetX - maxPulseR),
    y: Math.floor(params.targetY - maxPulseR),
    width: maxPulseR * 2,
    height: maxPulseR * 2,
  };

  const { attachPoint, linePoints } = buildLeaderLinePoints(
    params.targetX,
    params.targetY,
    cardRect,
    anchorRadiusPx,
    lineStyle,
  );

  let unionMinX = Math.min(cardRect.x, anchorRect.x);
  let unionMinY = Math.min(cardRect.y, anchorRect.y);
  let unionMaxX = Math.max(cardRect.x + cardRect.width, anchorRect.x + anchorRect.width);
  let unionMaxY = Math.max(cardRect.y + cardRect.height, anchorRect.y + anchorRect.height);
  for (const pt of linePoints) {
    unionMinX = Math.min(unionMinX, pt[0] - lineWidthPx);
    unionMinY = Math.min(unionMinY, pt[1] - lineWidthPx);
    unionMaxX = Math.max(unionMaxX, pt[0] + lineWidthPx);
    unionMaxY = Math.max(unionMaxY, pt[1] + lineWidthPx);
  }

  return {
    lineStyle,
    titleFontCss,
    subtitleFontCss,
    titleFontSizePx,
    subtitleFontSizePx,
    titleLineHeightPx,
    subtitleLineHeightPx,
    titleAscentPx: titleVert.ascentPx,
    titleDescentPx: titleVert.descentPx,
    subtitleAscentPx: subVert.ascentPx,
    titleSubtitleGapPx,
    cardFillRgb,
    cardOpacity,
    cardRadiusPx,
    cardPadXPx,
    cardPadYPx,
    borderRgb,
    borderOpacity,
    borderWidthPx,
    accentRgb,
    accentStripeSide,
    accentStripeWidthPx,
    titleColorRgb,
    subtitleColorRgb,
    lineColorRgb,
    lineWidthPx,
    anchorColorRgb,
    anchorRadiusPx,
    elevationShadow,
    opacity,
    bounds: {
      x: Math.floor(unionMinX),
      y: Math.floor(unionMinY),
      width: Math.max(0, Math.ceil(unionMaxX - Math.floor(unionMinX))),
      height: Math.max(0, Math.ceil(unionMaxY - Math.floor(unionMinY))),
      cardRect,
      anchorRect,
      targetPoint: [params.targetX, params.targetY],
      attachPoint,
      linePoints,
      titleLines,
      subtitleLines,
    },
  };
}

/**
 * Pure measurement helper for `renderCalloutPointer`.
 * Returns full union bounds `{ x, y, width, height }` alongside `cardRect` and `anchorRect`
 * so `critique.ts` can verify card safe-zone and focus-rect placement precisely.
 */
export function measureCalloutPointerBounds(
  ctx: TextFxCanvasContext2DLike,
  params: CalloutPointerMeasureParams,
): CalloutPointerBounds {
  validateCalloutPointerParams(params, false);
  return computeCalloutPointerLayout(ctx, params).bounds;
}

function tracePartialPolyline(
  ctx: TextFxCanvasContext2DLike,
  points: ReadonlyArray<readonly [number, number]>,
  fraction: number,
): readonly [number, number] | null {
  if (points.length < 2 || fraction <= 0) return null;
  const segLengths: number[] = [];
  let totalLen = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segLengths.push(segLen);
    totalLen += segLen;
  }
  if (totalLen < 1e-4) return null;

  let remaining = totalLen * clamp01(fraction);
  ctx.beginPath();
  ctx.moveTo(points[0]![0], points[0]![1]);
  let head: readonly [number, number] = points[0]!;

  for (let i = 0; i < segLengths.length; i++) {
    const segLen = segLengths[i]!;
    const a = points[i]!;
    const b = points[i + 1]!;
    if (remaining >= segLen - 1e-6) {
      ctx.lineTo(b[0], b[1]);
      head = b;
      remaining -= segLen;
    } else {
      const t = segLen > 1e-6 ? remaining / segLen : 0;
      const hx = a[0] + (b[0] - a[0]) * t;
      const hy = a[1] + (b[1] - a[1]) * t;
      ctx.lineTo(hx, hy);
      head = [hx, hy];
      break;
    }
  }
  return head;
}

/**
 * Renders an animated callout pointer: pulsing glowing anchor ring at `(targetX, targetY)`,
 * progressive `"straight"` or `"elbow"` leader-line drawing from target to card without
 * obscuring `(targetX, targetY)`, and a crisp pill/card badge at `(cardX, cardY)` with
 * title, optional subtitle, and rounded accent stripe.
 */
export function renderCalloutPointer(
  ctx: TextFxCanvasContext2DLike,
  params: CalloutPointerParams,
): CalloutPointerBounds {
  validateCalloutPointerParams(params, true);
  const layout = computeCalloutPointerLayout(ctx, params);
  const p = clamp01(params.progress);
  if (layout.opacity <= 0 || p <= 0) {
    return layout.bounds;
  }

  const anchorEnter = easeOutCubic(clamp01(p / 0.24));
  const lineP = easeInOutSine(clamp01((p - 0.08) / 0.48));
  const cardRawP = clamp01((p - 0.42) / 0.58);
  const cardAlpha = easeInOutSine(cardRawP);
  const cardScale = 0.88 + 0.12 * easeOutBack(cardRawP);

  ctx.save();
  ctx.globalAlpha *= layout.opacity;

  // 1. Pulsing glowing anchor ring at (targetX, targetY) — translucent core aura keeps UI visible.
  if (anchorEnter > 0.005) {
    const tx = params.targetX;
    const ty = params.targetY;
    const baseR = layout.anchorRadiusPx;

    // Soft translucent radial anchor glow centered on (targetX, targetY)
    const auraR = baseR * (1.7 + 0.35 * Math.sin(p * Math.PI * 2));
    const auraGrad = ctx.createRadialGradient(tx, ty, 0, tx, ty, auraR);
    auraGrad.addColorStop(0, rgbaCss(lerpRgb(layout.anchorColorRgb, WHITE_RGB, 0.35), 0.52 * anchorEnter));
    auraGrad.addColorStop(0.45, rgbaCss(layout.anchorColorRgb, 0.24 * anchorEnter));
    auraGrad.addColorStop(1, rgbaCss(layout.anchorColorRgb, 0));
    ctx.beginPath();
    ctx.arc(tx, ty, auraR, 0, Math.PI * 2);
    ctx.fillStyle = auraGrad;
    ctx.fill();

    // Expanding outer sonar pulse ring (continuously pulses across progress 0..1)
    const pulseCycle = (p * 1.45) % 1;
    const pulseR = baseR * (1.05 + 1.4 * easeOutCubic(pulseCycle));
    const pulseAlpha = Math.pow(1 - pulseCycle, 1.35) * 0.82 * anchorEnter;
    if (pulseAlpha > 0.01) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(tx, ty, pulseR, 0, Math.PI * 2);
      ctx.strokeStyle = rgbaCss(layout.anchorColorRgb, pulseAlpha);
      ctx.lineWidth = Math.max(1.2, layout.lineWidthPx * 0.72 * (1 - 0.35 * pulseCycle));
      ctx.stroke();
      ctx.restore();
    }

    // Crisp hollow anchor ring around target
    ctx.save();
    ctx.shadowColor = rgbaCss(layout.anchorColorRgb, 0.85 * anchorEnter);
    ctx.shadowBlur = Math.max(4, baseR * 1.15);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.beginPath();
    ctx.arc(tx, ty, baseR * (0.75 + 0.25 * anchorEnter), 0, Math.PI * 2);
    ctx.strokeStyle = rgbaCss(layout.anchorColorRgb, 0.95 * anchorEnter);
    ctx.lineWidth = Math.max(1.8, layout.lineWidthPx);
    ctx.stroke();

    // Delicate luminous inner pinpoint (radius <= 2px, semi-translucent so target stays unobstructed)
    ctx.beginPath();
    ctx.arc(tx, ty, Math.min(2, baseR * 0.26), 0, Math.PI * 2);
    ctx.fillStyle = rgbaCss(lerpRgb(layout.anchorColorRgb, WHITE_RGB, 0.55), 0.78 * anchorEnter);
    ctx.fill();
    ctx.restore();
  }

  // 2. Progressive leader-line extending cleanly from anchor rim to card attachment point.
  if (lineP > 0.005 && layout.bounds.linePoints.length >= 2) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = rgbaCss(layout.lineColorRgb, 0.45);
    ctx.shadowBlur = Math.max(2, layout.lineWidthPx * 2.2);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    const headPt = tracePartialPolyline(ctx, layout.bounds.linePoints, lineP);
    ctx.strokeStyle = rgbaCss(layout.lineColorRgb, 0.95);
    ctx.lineWidth = layout.lineWidthPx;
    ctx.stroke();

    // Crisp luminous moving tip dot along the drawing leader-line
    if (headPt) {
      ctx.shadowBlur = Math.max(3, layout.lineWidthPx * 2.5);
      ctx.beginPath();
      ctx.arc(headPt[0], headPt[1], Math.max(2, layout.lineWidthPx * 1.1), 0, Math.PI * 2);
      ctx.fillStyle = rgbaCss(lerpRgb(layout.lineColorRgb, WHITE_RGB, 0.4), 0.96);
      ctx.fill();
    }
    ctx.restore();
  }

  // 3. Crisp pill/card badge placed at (cardX, cardY) with accent stripe, title, and optional subtitle.
  if (cardAlpha > 0.005) {
    const card = layout.bounds.cardRect;
    const attach = layout.bounds.attachPoint;
    const cardCx = card.x + card.width * 0.5;
    const cardCy = card.y + card.height * 0.5;
    const slideFromAttachX = (attach[0] - cardCx) * 0.08 * (1 - cardAlpha);
    const slideFromAttachY = (attach[1] - cardCy) * 0.08 * (1 - cardAlpha);

    ctx.save();
    ctx.globalAlpha *= cardAlpha;
    if (Math.abs(cardScale - 1) > 1e-4 || Math.abs(slideFromAttachX) > 1e-3 || Math.abs(slideFromAttachY) > 1e-3) {
      ctx.translate(cardCx + slideFromAttachX, cardCy + slideFromAttachY);
      if (ctx.scale) ctx.scale(cardScale, cardScale);
      ctx.translate(-cardCx, -cardCy);
    }

    // Card fill + elevation shadow
    ctx.save();
    if (layout.elevationShadow) {
      ctx.shadowColor = "rgba(8, 15, 28, 0.22)";
      ctx.shadowBlur = 22;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 8;
    } else {
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    drawRoundedRectPath(ctx, card.x, card.y, card.width, card.height, layout.cardRadiusPx);
    ctx.fillStyle = rgbaCss(layout.cardFillRgb, layout.cardOpacity);
    ctx.fill();
    ctx.restore();

    // Clipped accent stripe inside card rounded corners
    if (layout.accentStripeSide !== "none" && layout.accentStripeWidthPx > 0) {
      ctx.save();
      drawRoundedRectPath(ctx, card.x, card.y, card.width, card.height, layout.cardRadiusPx);
      ctx.clip();
      ctx.fillStyle = rgbaCss(layout.accentRgb, 1);
      if (layout.accentStripeSide === "left") {
        ctx.fillRect(card.x, card.y, layout.accentStripeWidthPx, card.height);
      } else {
        ctx.fillRect(card.x, card.y, card.width, layout.accentStripeWidthPx);
      }
      ctx.restore();
    }

    // Crisp subtle border around card
    if (layout.borderWidthPx > 0 && layout.borderOpacity > 0) {
      drawRoundedRectPath(ctx, card.x, card.y, card.width, card.height, layout.cardRadiusPx);
      ctx.strokeStyle = rgbaCss(layout.borderRgb, layout.borderOpacity);
      ctx.lineWidth = layout.borderWidthPx;
      ctx.stroke();
    }

    // Card title + optional subtitle
    const extraStripeLeft = layout.accentStripeSide === "left" ? layout.accentStripeWidthPx + 4 : 0;
    const extraStripeTop = layout.accentStripeSide === "top" ? layout.accentStripeWidthPx + 2 : 0;
    const textX = card.x + layout.cardPadXPx + extraStripeLeft;
    let cursorBaselineY = card.y + layout.cardPadYPx + extraStripeTop + layout.titleAscentPx;

    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    setContextLetterSpacing(ctx, 0);

    ctx.font = layout.titleFontCss;
    ctx.fillStyle = rgbaCss(layout.titleColorRgb, 1);
    for (let i = 0; i < layout.bounds.titleLines.length; i++) {
      ctx.fillText(layout.bounds.titleLines[i]!, textX, cursorBaselineY);
      if (i < layout.bounds.titleLines.length - 1) {
        cursorBaselineY += layout.titleLineHeightPx;
      }
    }

    if (layout.bounds.subtitleLines.length > 0) {
      const subStartBaselineY =
        card.y +
        layout.cardPadYPx +
        extraStripeTop +
        (layout.bounds.titleLines.length > 0
          ? (layout.bounds.titleLines.length - 1) * layout.titleLineHeightPx +
            layout.titleAscentPx +
            layout.titleDescentPx +
            layout.titleSubtitleGapPx
          : 0) +
        layout.subtitleAscentPx;
      ctx.font = layout.subtitleFontCss;
      ctx.fillStyle = rgbaCss(layout.subtitleColorRgb, 1);
      for (let i = 0; i < layout.bounds.subtitleLines.length; i++) {
        ctx.fillText(layout.bounds.subtitleLines[i]!, textX, subStartBaselineY + i * layout.subtitleLineHeightPx);
      }
    }

    ctx.restore();
  }

  ctx.restore();
  return layout.bounds;
}
