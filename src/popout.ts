/**
 * Brand-agnostic projective UI pop-out primitives for Canvas 2D compositing.
 *
 * Provides exact row-major 3x3 homography math matching `core/src/pass1.rs`
 * (`homography_px_to_uv`), plus two composable pop-out render modes:
 * - `"perspective_match"`: projects UV region corners into screen space, scales
 *   outward around the projected centroid, solves an exact destination->local
 *   homography, and rasterizes the rounded card with bilinear sampling and
 *   analytical SDF corner anti-aliasing.
 * - `"flatten_overflow"`: renders an un-warped extracted card anchored to the
 *   projected UV center (or explicit pixel anchor) so it can overflow bezels cleanly.
 */

export type RgbTuple = readonly [number, number, number];
export type UvRect = readonly [number, number, number, number];
export type Point2D = readonly [number, number];
export type Quad2D = readonly [Point2D, Point2D, Point2D, Point2D];

export type UiPopoutMode = "perspective_match" | "flatten_overflow";
export type UiPopoutStyle = "tactile_card" | "neon_frame";

/**
 * Shared screen projection context produced per frame by Pass 1 / renderer
 * and consumed by overlay compositing (`src/overlay.ts`, `src/renderer.ts`).
 */
export interface OverlayScreenContext {
  deviceId: string;
  homographyPxToUv: readonly number[];
  visible: boolean;
  screenRgb?: Uint8Array;
  screenWidth: number;
  screenHeight: number;
}

export interface PopoutBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PopoutCanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface PopoutImageDataLike {
  readonly data: Uint8ClampedArray;
}

export interface PopoutPutImageDataLike {
  readonly data: ArrayBufferView;
}

export interface PopoutDrawableLike {
  readonly width: number;
  readonly height: number;
}

export interface OffscreenCanvasContext2DLike {
  createImageData(w: number, h: number): PopoutImageDataLike;
  putImageData(imgData: PopoutPutImageDataLike, dx: number, dy: number): void;
}

export interface OffscreenCanvasLike extends PopoutDrawableLike {
  getContext(kind: "2d"): OffscreenCanvasContext2DLike;
}

/**
 * Narrow minimal Canvas 2D context surface compatible with `@napi-rs/canvas`
 * `SKRSContext2D`, DOM `CanvasRenderingContext2D`, and `src/overlay.ts`.
 */
export interface PopoutCanvasContext2DLike {
  fillStyle: string | PopoutCanvasGradientLike | object;
  strokeStyle: string | PopoutCanvasGradientLike | object;
  lineWidth: number;
  globalAlpha: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  closePath(): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): PopoutCanvasGradientLike;
  drawImage(image: PopoutDrawableLike, dx: number, dy: number, dw: number, dh: number): void;
  getImageData?(sx: number, sy: number, sw: number, sh: number): PopoutImageDataLike;
  putImageData?(imgData: PopoutPutImageDataLike, dx: number, dy: number): void;
}

export interface UiPopoutConfig {
  sourceUvRect: UvRect;
  mode?: UiPopoutMode;
  style?: UiPopoutStyle;
  popScale?: number;
  liftXPx?: number;
  liftYPx?: number;
  widthRatio?: number;
  radiusPx?: number;
  borderRgb?: RgbTuple;
  borderWidthPx?: number;
  borderOpacity?: number;
  glowRgb?: RgbTuple;
  glowOpacity?: number;
  glowBlurPx?: number;
  elevationShadow?: boolean;
  shadowStrength?: number;
  shadowOffsetXPx?: number;
  shadowOffsetYPx?: number;
  shadowBlurPx?: number;
  opacity?: number;
  anchorPx?: Point2D;
}

export interface UiPopoutMeasureParams extends UiPopoutConfig {
  screenContext: OverlayScreenContext;
  frameWidth: number;
  frameHeight: number;
  progress?: number;
}

export interface UiPopoutRenderParams extends UiPopoutMeasureParams {
  createOffscreenCanvas?: (width: number, height: number) => OffscreenCanvasLike;
}

const DEFAULT_POP_SCALE = 1.07;
const DEFAULT_RADIUS_PX = 16;
const DEFAULT_BORDER_WIDTH_PX = 2;
const DEFAULT_BORDER_OPACITY = 0.9;
const DEFAULT_GLOW_OPACITY = 0.35;
const DEFAULT_GLOW_BLUR_PX = 28;
const DEFAULT_SHADOW_STRENGTH = 1.0;
const DEFAULT_SHADOW_OFFSET_X_PX = 12;
const DEFAULT_SHADOW_OFFSET_Y_PX = 28;
const DEFAULT_SHADOW_BLUR_PX = 52;
const SINGULAR_EPSILON = 1e-12;
const LOCAL_UNIT_QUAD: Quad2D = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampRange(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function easeOutCubic(t: number): number {
  const u = clamp01(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

function rgbaCss(rgb: RgbTuple, alpha: number): string {
  const r = Math.round(clampRange(rgb[0], 0, 255));
  const g = Math.round(clampRange(rgb[1], 0, 255));
  const b = Math.round(clampRange(rgb[2], 0, 255));
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha).toFixed(3)})`;
}

function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function isFiniteMat3(m: readonly number[]): boolean {
  if (m.length !== 9) return false;
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(m[i]!)) return false;
  }
  return true;
}

function detMat3RowMajor(m: readonly number[]): number {
  const a00 = m[0]!;
  const a01 = m[1]!;
  const a02 = m[2]!;
  const a10 = m[3]!;
  const a11 = m[4]!;
  const a12 = m[5]!;
  const a20 = m[6]!;
  const a21 = m[7]!;
  const a22 = m[8]!;
  return (
    a00 * (a11 * a22 - a12 * a21) -
    a01 * (a10 * a22 - a12 * a20) +
    a02 * (a10 * a21 - a11 * a20)
  );
}

function mulMat3RowMajor(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(9);
  for (let row = 0; row < 3; row++) {
    const r0 = a[row * 3]!;
    const r1 = a[row * 3 + 1]!;
    const r2 = a[row * 3 + 2]!;
    for (let col = 0; col < 3; col++) {
      out[row * 3 + col] = r0 * b[col]! + r1 * b[3 + col]! + r2 * b[6 + col]!;
    }
  }
  return out;
}

/**
 * Inverts a row-major 3x3 matrix `[h00, h01, h02, h10, h11, h12, h20, h21, h22]`.
 * Returns `null` if length !== 9, any element is non-finite, or `|det| < 1e-12`.
 */
export function invertMat3RowMajor(m: readonly number[]): number[] | null {
  if (!isFiniteMat3(m)) return null;
  const a = m[0]!;
  const b = m[1]!;
  const c = m[2]!;
  const d = m[3]!;
  const e = m[4]!;
  const f = m[5]!;
  const g = m[6]!;
  const h = m[7]!;
  const i = m[8]!;

  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;
  const det = a * c00 + b * c01 + c * c02;
  if (!Number.isFinite(det) || Math.abs(det) < SINGULAR_EPSILON) return null;

  const invDet = 1 / det;
  const inv = [
    c00 * invDet,
    (c * h - b * i) * invDet,
    (b * f - c * e) * invDet,
    c01 * invDet,
    (a * i - c * g) * invDet,
    (c * d - a * f) * invDet,
    c02 * invDet,
    (b * g - a * h) * invDet,
    (a * e - b * d) * invDet,
  ];
  return isFiniteMat3(inv) ? inv : null;
}

function projectPoint2D(mat: readonly number[], x: number, y: number): [number, number] | null {
  if (!isFiniteMat3(mat) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const qw = mat[6]! * x + mat[7]! * y + mat[8]!;
  if (!Number.isFinite(qw) || Math.abs(qw) < SINGULAR_EPSILON) return null;
  const invW = 1 / qw;
  const px = (mat[0]! * x + mat[1]! * y + mat[2]!) * invW;
  const py = (mat[3]! * x + mat[4]! * y + mat[5]!) * invW;
  if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
  return [px, py];
}

/**
 * Projects a frame pixel coordinate `(x, y)` through row-major `homographyPxToUv`
 * into normalized screen UV `(u, v)`.
 */
export function projectPxToUv(h: readonly number[], x: number, y: number): [number, number] | null {
  return projectPoint2D(h, x, y);
}

/**
 * Projects a screen UV coordinate `(u, v)` through inverted homography `invH`
 * into frame pixel coordinates `(x, y)`.
 */
export function projectUvToPx(invH: readonly number[], u: number, v: number): [number, number] | null {
  return projectPoint2D(invH, u, v);
}

interface NormalizedQuad {
  points: Quad2D;
  tMat: number[];
  invTMat: number[];
  meanDist: number;
}

function normalizeQuadForDlt(quad: Quad2D): NormalizedQuad | null {
  let mx = 0;
  let my = 0;
  for (let i = 0; i < 4; i++) {
    const pt = quad[i]!;
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return null;
    mx += pt[0];
    my += pt[1];
  }
  mx *= 0.25;
  my *= 0.25;

  let distSum = 0;
  for (let i = 0; i < 4; i++) {
    const pt = quad[i]!;
    distSum += Math.hypot(pt[0] - mx, pt[1] - my);
  }
  const meanDist = distSum * 0.25;
  if (!Number.isFinite(meanDist) || meanDist < SINGULAR_EPSILON) return null;

  const scale = Math.SQRT2 / meanDist;
  const invScale = meanDist / Math.SQRT2;
  const n0: Point2D = [(quad[0][0] - mx) * scale, (quad[0][1] - my) * scale];
  const n1: Point2D = [(quad[1][0] - mx) * scale, (quad[1][1] - my) * scale];
  const n2: Point2D = [(quad[2][0] - mx) * scale, (quad[2][1] - my) * scale];
  const n3: Point2D = [(quad[3][0] - mx) * scale, (quad[3][1] - my) * scale];
  return {
    points: [n0, n1, n2, n3],
    tMat: [scale, 0, -scale * mx, 0, scale, -scale * my, 0, 0, 1],
    invTMat: [invScale, 0, mx, 0, invScale, my, 0, 0, 1],
    meanDist,
  };
}

function solveLinear8x8PartialPivot(aug: number[][]): number[] | null {
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(aug[col]![col]!);
    for (let row = col + 1; row < n; row++) {
      const candidate = Math.abs(aug[row]![col]!);
      if (candidate > pivotAbs) {
        pivotAbs = candidate;
        pivotRow = row;
      }
    }
    if (!Number.isFinite(pivotAbs) || pivotAbs < SINGULAR_EPSILON) return null;
    if (pivotRow !== col) {
      const tmp = aug[col]!;
      aug[col] = aug[pivotRow]!;
      aug[pivotRow] = tmp;
    }
    const pivotRowArr = aug[col]!;
    const pivotVal = pivotRowArr[col]!;
    for (let row = col + 1; row < n; row++) {
      const rowArr = aug[row]!;
      const factor = rowArr[col]! / pivotVal;
      if (factor === 0) continue;
      rowArr[col] = 0;
      for (let k = col + 1; k <= n; k++) {
        rowArr[k] = rowArr[k]! - factor * pivotRowArr[k]!;
      }
    }
  }

  const sol = new Array<number>(n);
  for (let row = n - 1; row >= 0; row--) {
    const rowArr = aug[row]!;
    let rhs = rowArr[n]!;
    for (let k = row + 1; k < n; k++) {
      rhs -= rowArr[k]! * sol[k]!;
    }
    const diag = rowArr[row]!;
    if (!Number.isFinite(diag) || Math.abs(diag) < SINGULAR_EPSILON) return null;
    const val = rhs / diag;
    if (!Number.isFinite(val)) return null;
    sol[row] = val;
  }
  return sol;
}

/**
 * Solves the exact 4-corner planar homography mapping `srcQuad[k]` -> `dstQuad[k]`
 * using Hartley isotropic normalization and 8x8 Gaussian elimination with partial pivoting.
 * Returns a row-major 3x3 matrix or `null` if either quad is degenerate/collinear.
 */
export function computeRectHomography(srcQuad: Quad2D, dstQuad: Quad2D): number[] | null {
  const normSrc = normalizeQuadForDlt(srcQuad);
  const normDst = normalizeQuadForDlt(dstQuad);
  if (!normSrc || !normDst) return null;

  const aug: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const [sx, sy] = normSrc.points[i]!;
    const [dx, dy] = normDst.points[i]!;
    aug.push([sx, sy, 1, 0, 0, 0, -sx * dx, -sy * dx, dx]);
    aug.push([0, 0, 0, sx, sy, 1, -sx * dy, -sy * dy, dy]);
  }

  const sol = solveLinear8x8PartialPivot(aug);
  if (!sol) return null;

  const hNorm = [sol[0]!, sol[1]!, sol[2]!, sol[3]!, sol[4]!, sol[5]!, sol[6]!, sol[7]!, 1];
  if (Math.abs(detMat3RowMajor(hNorm)) < 1e-10) return null;

  const combined = mulMat3RowMajor(mulMat3RowMajor(normDst.invTMat, hNorm), normSrc.tMat);
  if (!isFiniteMat3(combined)) return null;

  const h22 = combined[8]!;
  let scaleDiv = h22;
  if (Math.abs(scaleDiv) < SINGULAR_EPSILON) {
    let maxAbs = 0;
    for (let i = 0; i < 9; i++) maxAbs = Math.max(maxAbs, Math.abs(combined[i]!));
    if (maxAbs < SINGULAR_EPSILON) return null;
    scaleDiv = maxAbs;
  }
  const normalized = combined.map((v) => v / scaleDiv);
  if (!isFiniteMat3(normalized)) return null;

  // Verify corner fidelity to reject subtly folded / singular projective solutions.
  const tol = Math.max(1, normDst.meanDist) * 1e-4;
  for (let i = 0; i < 4; i++) {
    const mapped = projectPoint2D(normalized, srcQuad[i]![0], srcQuad[i]![1]);
    if (!mapped) return null;
    if (Math.hypot(mapped[0] - dstQuad[i]![0], mapped[1] - dstQuad[i]![1]) > tol) {
      return null;
    }
  }
  return normalized;
}

interface ValidatedUvRect {
  u0: number;
  v0: number;
  uw: number;
  vh: number;
}

function validateSourceUvRect(rect: UvRect): ValidatedUvRect {
  const [u0, v0, uw, vh] = rect;
  if (!Number.isFinite(u0) || !Number.isFinite(v0) || !Number.isFinite(uw) || !Number.isFinite(vh)) {
    throw new Error(`Invalid sourceUvRect: all coordinates must be finite numbers, got [${String(u0)}, ${String(v0)}, ${String(uw)}, ${String(vh)}]`);
  }
  if (u0 < -1e-6 || v0 < -1e-6 || uw <= 0 || vh <= 0 || u0 + uw > 1 + 1e-6 || v0 + vh > 1 + 1e-6) {
    throw new Error(
      `Invalid sourceUvRect [${u0}, ${v0}, ${uw}, ${vh}]: must lie within [0, 1] with positive width and height`,
    );
  }
  const cu = clamp01(u0);
  const cv = clamp01(v0);
  return {
    u0: cu,
    v0: cv,
    uw: Math.min(1 - cu, uw),
    vh: Math.min(1 - cv, vh),
  };
}

function validatePopoutInputs(params: UiPopoutMeasureParams): {
  uv: ValidatedUvRect;
  mode: UiPopoutMode;
  popScale: number;
  liftXPx: number;
  liftYPx: number;
  radiusPx: number;
  opacity: number;
  progress: number;
} {
  const uv = validateSourceUvRect(params.sourceUvRect);
  if (!Number.isFinite(params.frameWidth) || params.frameWidth <= 0 || !Number.isFinite(params.frameHeight) || params.frameHeight <= 0) {
    throw new Error(`Invalid frame dimensions (${String(params.frameWidth)}x${String(params.frameHeight)})`);
  }
  const popScale = params.popScale ?? DEFAULT_POP_SCALE;
  if (!Number.isFinite(popScale) || popScale <= 0) {
    throw new Error(`Invalid popScale (${String(popScale)}): must be a positive finite number`);
  }
  const liftXPx = params.liftXPx ?? 0;
  const liftYPx = params.liftYPx ?? 0;
  if (!Number.isFinite(liftXPx) || !Number.isFinite(liftYPx)) {
    throw new Error(`Invalid lift offset (${String(liftXPx)}, ${String(liftYPx)})`);
  }
  const radiusPx = params.radiusPx ?? DEFAULT_RADIUS_PX;
  if (!Number.isFinite(radiusPx) || radiusPx < 0) {
    throw new Error(`Invalid radiusPx (${String(radiusPx)}): must be >= 0`);
  }
  const opacity = params.opacity ?? 1;
  if (!Number.isFinite(opacity)) {
    throw new Error(`Invalid opacity (${String(opacity)})`);
  }
  const progress = params.progress ?? 1;
  if (!Number.isFinite(progress)) {
    throw new Error(`Invalid progress (${String(progress)})`);
  }
  if (params.widthRatio !== undefined && (!Number.isFinite(params.widthRatio) || params.widthRatio <= 0)) {
    throw new Error(`Invalid widthRatio (${String(params.widthRatio)}): must be > 0`);
  }
  if (
    params.anchorPx !== undefined &&
    (!Number.isFinite(params.anchorPx[0]) || !Number.isFinite(params.anchorPx[1]))
  ) {
    throw new Error(`Invalid anchorPx (${String(params.anchorPx[0])}, ${String(params.anchorPx[1])})`);
  }
  if (params.borderWidthPx !== undefined && (!Number.isFinite(params.borderWidthPx) || params.borderWidthPx < 0)) {
    throw new Error(`Invalid borderWidthPx (${String(params.borderWidthPx)}): must be >= 0`);
  }
  if (params.borderOpacity !== undefined && !Number.isFinite(params.borderOpacity)) {
    throw new Error(`Invalid borderOpacity (${String(params.borderOpacity)})`);
  }
  if (params.glowOpacity !== undefined && !Number.isFinite(params.glowOpacity)) {
    throw new Error(`Invalid glowOpacity (${String(params.glowOpacity)})`);
  }
  if (params.glowBlurPx !== undefined && (!Number.isFinite(params.glowBlurPx) || params.glowBlurPx < 0)) {
    throw new Error(`Invalid glowBlurPx (${String(params.glowBlurPx)}): must be >= 0`);
  }
  if (params.shadowStrength !== undefined && (!Number.isFinite(params.shadowStrength) || params.shadowStrength < 0)) {
    throw new Error(`Invalid shadowStrength (${String(params.shadowStrength)}): must be >= 0`);
  }
  if (params.shadowOffsetXPx !== undefined && !Number.isFinite(params.shadowOffsetXPx)) {
    throw new Error(`Invalid shadowOffsetXPx (${String(params.shadowOffsetXPx)}): must be finite`);
  }
  if (params.shadowOffsetYPx !== undefined && !Number.isFinite(params.shadowOffsetYPx)) {
    throw new Error(`Invalid shadowOffsetYPx (${String(params.shadowOffsetYPx)}): must be finite`);
  }
  if (params.shadowBlurPx !== undefined && (!Number.isFinite(params.shadowBlurPx) || params.shadowBlurPx < 0)) {
    throw new Error(`Invalid shadowBlurPx (${String(params.shadowBlurPx)}): must be >= 0`);
  }
  return {
    uv,
    mode: params.mode ?? "perspective_match",
    popScale,
    liftXPx,
    liftYPx,
    radiusPx,
    opacity: clamp01(opacity),
    progress: clamp01(progress),
  };
}

interface PerspectiveGeometry {
  kind: "perspective_match";
  dstQuad: Quad2D;
  cardWidthPx: number;
  cardHeightPx: number;
  bounds: PopoutBounds;
  center: Point2D;
}

interface FlattenGeometry {
  kind: "flatten_overflow";
  x: number;
  y: number;
  width: number;
  height: number;
  bounds: PopoutBounds;
  center: Point2D;
}

type ResolvedPopoutGeometry = PerspectiveGeometry | FlattenGeometry;

function projectSourceCorners(invH: readonly number[], uv: ValidatedUvRect): Quad2D | null {
  const c0 = projectUvToPx(invH, uv.u0, uv.v0);
  const c1 = projectUvToPx(invH, uv.u0 + uv.uw, uv.v0);
  const c2 = projectUvToPx(invH, uv.u0 + uv.uw, uv.v0 + uv.vh);
  const c3 = projectUvToPx(invH, uv.u0, uv.v0 + uv.vh);
  if (!c0 || !c1 || !c2 || !c3) return null;
  return [c0, c1, c2, c3];
}

function resolvePopoutGeometry(params: UiPopoutMeasureParams): ResolvedPopoutGeometry | null {
  const validated = validatePopoutInputs(params);
  const { screenContext } = params;
  if (!screenContext.visible) return null;

  const eased = easeOutCubic(validated.progress);
  const effectiveScale = 1 + (validated.popScale - 1) * eased;
  const effectiveLiftX = validated.liftXPx * eased;
  const effectiveLiftY = validated.liftYPx * eased;
  const invH = invertMat3RowMajor(screenContext.homographyPxToUv);

  if (validated.mode === "perspective_match") {
    if (!invH) return null;
    const projQuad = projectSourceCorners(invH, validated.uv);
    if (!projQuad) return null;

    const projCx = (projQuad[0][0] + projQuad[1][0] + projQuad[2][0] + projQuad[3][0]) * 0.25;
    const projCy = (projQuad[0][1] + projQuad[1][1] + projQuad[2][1] + projQuad[3][1]) * 0.25;
    const anchorCx = params.anchorPx ? params.anchorPx[0] : projCx;
    const anchorCy = params.anchorPx ? params.anchorPx[1] : projCy;
    const targetCx = anchorCx + effectiveLiftX;
    const targetCy = anchorCy + effectiveLiftY;

    const scaleCorner = (pt: Point2D): Point2D => [
      targetCx + (pt[0] - projCx) * effectiveScale,
      targetCy + (pt[1] - projCy) * effectiveScale,
    ];
    const dstQuad: Quad2D = [
      scaleCorner(projQuad[0]),
      scaleCorner(projQuad[1]),
      scaleCorner(projQuad[2]),
      scaleCorner(projQuad[3]),
    ];

    const cardWidthPx = 0.5 * (dist2D(dstQuad[0], dstQuad[1]) + dist2D(dstQuad[3], dstQuad[2]));
    const cardHeightPx = 0.5 * (dist2D(dstQuad[0], dstQuad[3]) + dist2D(dstQuad[1], dstQuad[2]));
    if (cardWidthPx < 1 || cardHeightPx < 1) return null;

    const minX = Math.min(dstQuad[0][0], dstQuad[1][0], dstQuad[2][0], dstQuad[3][0]);
    const minY = Math.min(dstQuad[0][1], dstQuad[1][1], dstQuad[2][1], dstQuad[3][1]);
    const maxX = Math.max(dstQuad[0][0], dstQuad[1][0], dstQuad[2][0], dstQuad[3][0]);
    const maxY = Math.max(dstQuad[0][1], dstQuad[1][1], dstQuad[2][1], dstQuad[3][1]);

    return {
      kind: "perspective_match",
      dstQuad,
      cardWidthPx,
      cardHeightPx,
      bounds: {
        x: Math.round(minX),
        y: Math.round(minY),
        width: Math.max(0, Math.round(maxX - minX)),
        height: Math.max(0, Math.round(maxY - minY)),
      },
      center: [targetCx, targetCy],
    };
  }

  // mode === "flatten_overflow"
  const projQuad = invH ? projectSourceCorners(invH, validated.uv) : null;
  const projCenter = invH
    ? projectUvToPx(invH, validated.uv.u0 + validated.uv.uw * 0.5, validated.uv.v0 + validated.uv.vh * 0.5)
    : null;

  const baseCenter: Point2D | null = params.anchorPx
    ? [params.anchorPx[0], params.anchorPx[1]]
    : projCenter;
  if (!baseCenter) return null;

  const srcPxW =
    screenContext.screenWidth > 0 ? validated.uv.uw * screenContext.screenWidth : validated.uv.uw * params.frameWidth;
  const srcPxH =
    screenContext.screenHeight > 0 ? validated.uv.vh * screenContext.screenHeight : validated.uv.vh * params.frameHeight;
  const aspect = srcPxW / Math.max(1e-6, srcPxH);
  const projW = projQuad ? 0.5 * (dist2D(projQuad[0], projQuad[1]) + dist2D(projQuad[3], projQuad[2])) : null;

  let width: number;
  if (params.widthRatio !== undefined) {
    const targetW = params.widthRatio * params.frameWidth;
    const startW = projW !== null && projW > 0 ? projW : targetW / Math.max(0.1, validated.popScale);
    width = startW + (targetW - startW) * eased;
  } else {
    const baseW = projW !== null && projW > 0 ? projW : srcPxW;
    width = baseW * effectiveScale;
  }
  const height = width / Math.max(1e-6, aspect);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;

  const cx = baseCenter[0] + effectiveLiftX;
  const cy = baseCenter[1] + effectiveLiftY;
  const x = cx - width * 0.5;
  const y = cy - height * 0.5;

  return {
    kind: "flatten_overflow",
    x,
    y,
    width,
    height,
    bounds: {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.max(0, Math.round(width)),
      height: Math.max(0, Math.round(height)),
    },
    center: [cx, cy],
  };
}

/**
 * Computes the tight pixel bounding box `{ x, y, width, height }` of a UI pop-out
 * for critique, collision, and probe overlays. Returns `null` when invisible or degenerate.
 */
export function measurePopoutBounds(params: UiPopoutMeasureParams): PopoutBounds | null {
  const geom = resolvePopoutGeometry(params);
  return geom ? geom.bounds : null;
}

/**
 * Projects a normalized screen UV coordinate `[u, v]` onto the lifted/scaled pop-out card
 * plane in frame pixel coordinates so companion overlays (e.g. `tap_ripple`) stay locked
 * to buttons/checkboxes on the floating card throughout its lift animation.
 */
export function projectUvThroughPopout(
  params: UiPopoutMeasureParams,
  uv: readonly [number, number],
): Point2D | null {
  const validated = validatePopoutInputs(params);
  const geom = resolvePopoutGeometry(params);
  if (!geom) return null;
  const lu = (uv[0] - validated.uv.u0) / validated.uv.uw;
  const lv = (uv[1] - validated.uv.v0) / validated.uv.vh;
  if (!Number.isFinite(lu) || !Number.isFinite(lv)) return null;
  if (geom.kind === "perspective_match") {
    const localToDst = computeRectHomography(LOCAL_UNIT_QUAD, geom.dstQuad);
    if (!localToDst) return null;
    return projectPoint2D(localToDst, lu, lv);
  }
  return [geom.x + lu * geom.width, geom.y + lv * geom.height];
}

function roundedBoxSdf(lx: number, ly: number, hx: number, hy: number, r: number): number {
  const dx = Math.abs(lx) - (hx - r);
  const dy = Math.abs(ly) - (hy - r);
  const outDist = Math.hypot(dx > 0 ? dx : 0, dy > 0 ? dy : 0);
  const inDist = Math.min(dx > dy ? dx : dy, 0);
  return outDist + inDist - r;
}

function sampleScreenBilinearRgb(
  screenRgb: Uint8Array,
  screenW: number,
  screenH: number,
  su: number,
  sv: number,
): [number, number, number] {
  const tx = clampRange(su * screenW - 0.5, 0, screenW - 1);
  const ty = clampRange(sv * screenH - 0.5, 0, screenH - 1);
  const x0 = Math.floor(tx);
  const y0 = Math.floor(ty);
  const x1 = x0 + 1 < screenW ? x0 + 1 : screenW - 1;
  const y1 = y0 + 1 < screenH ? y0 + 1 : screenH - 1;
  const fx = tx - x0;
  const fy = ty - y0;
  const invFx = 1 - fx;
  const invFy = 1 - fy;

  const w00 = invFx * invFy;
  const w10 = fx * invFy;
  const w01 = invFx * fy;
  const w11 = fx * fy;

  const i00 = (y0 * screenW + x0) * 3;
  const i10 = (y0 * screenW + x1) * 3;
  const i01 = (y1 * screenW + x0) * 3;
  const i11 = (y1 * screenW + x1) * 3;

  const r =
    screenRgb[i00]! * w00 +
    screenRgb[i10]! * w10 +
    screenRgb[i01]! * w01 +
    screenRgb[i11]! * w11;
  const g =
    screenRgb[i00 + 1]! * w00 +
    screenRgb[i10 + 1]! * w10 +
    screenRgb[i01 + 1]! * w01 +
    screenRgb[i11 + 1]! * w11;
  const b =
    screenRgb[i00 + 2]! * w00 +
    screenRgb[i10 + 2]! * w10 +
    screenRgb[i01 + 2]! * w01 +
    screenRgb[i11 + 2]! * w11;
  return [r, g, b];
}

function drawRoundedRectPath(
  ctx: PopoutCanvasContext2DLike,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = clampRange(radius, 0, Math.min(w, h) * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function traceRoundedQuadPath(
  ctx: PopoutCanvasContext2DLike,
  quad: Quad2D,
  radiusPx: number,
): void {
  const [p0, p1, p2, p3] = quad;
  const pts: readonly Point2D[] = [p0, p1, p2, p3];
  const starts: Point2D[] = [];
  const ends: Point2D[] = [];
  for (let i = 0; i < 4; i++) {
    const prev = pts[(i + 3) % 4]!;
    const curr = pts[i]!;
    const next = pts[(i + 1) % 4]!;
    const dPrev = Math.max(1e-6, dist2D(curr, prev));
    const dNext = Math.max(1e-6, dist2D(curr, next));
    const rPrev = Math.min(radiusPx, dPrev * 0.45);
    const rNext = Math.min(radiusPx, dNext * 0.45);
    starts.push([
      curr[0] + ((prev[0] - curr[0]) / dPrev) * rPrev,
      curr[1] + ((prev[1] - curr[1]) / dPrev) * rPrev,
    ]);
    ends.push([
      curr[0] + ((next[0] - curr[0]) / dNext) * rNext,
      curr[1] + ((next[1] - curr[1]) / dNext) * rNext,
    ]);
  }
  ctx.beginPath();
  ctx.moveTo(starts[0]![0], starts[0]![1]);
  for (let i = 0; i < 4; i++) {
    const corner = pts[i]!;
    const end = ends[i]!;
    const nextStart = starts[(i + 1) % 4]!;
    ctx.quadraticCurveTo(corner[0], corner[1], end[0], end[1]);
    ctx.lineTo(nextStart[0], nextStart[1]);
  }
  ctx.closePath();
}

function drawOptionalOuterGlow(
  ctx: PopoutCanvasContext2DLike,
  geom: ResolvedPopoutGeometry,
  radiusPx: number,
  opacity: number,
  glowRgb: RgbTuple | undefined,
  glowOpacity: number | undefined,
  glowBlurPx: number | undefined,
): void {
  if (!glowRgb) return;
  const effGlowOpacity = clamp01(glowOpacity ?? DEFAULT_GLOW_OPACITY);
  const effGlowBlur = Math.max(0, glowBlurPx ?? DEFAULT_GLOW_BLUR_PX);
  if (effGlowOpacity <= 0 || effGlowBlur <= 0) return;

  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.shadowColor = rgbaCss(glowRgb, effGlowOpacity);
  ctx.shadowBlur = effGlowBlur;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  ctx.fillStyle = rgbaCss(glowRgb, effGlowOpacity * 0.22);
  if (geom.kind === "perspective_match") {
    traceRoundedQuadPath(ctx, geom.dstQuad, radiusPx);
  } else {
    drawRoundedRectPath(ctx, geom.x, geom.y, geom.width, geom.height, radiusPx);
  }
  ctx.fill();
  ctx.restore();
}

interface ElevationShadowSpec {
  strength: number;
  offsetXPx: number;
  offsetYPx: number;
  blurPx: number;
  eased: number;
}

function traceScaledPopoutPath(
  ctx: PopoutCanvasContext2DLike,
  geom: ResolvedPopoutGeometry,
  radiusPx: number,
  expandFactor: number,
): void {
  if (geom.kind === "perspective_match") {
    const [cx, cy] = geom.center;
    const expanded: Quad2D = [
      [cx + (geom.dstQuad[0][0] - cx) * expandFactor, cy + (geom.dstQuad[0][1] - cy) * expandFactor],
      [cx + (geom.dstQuad[1][0] - cx) * expandFactor, cy + (geom.dstQuad[1][1] - cy) * expandFactor],
      [cx + (geom.dstQuad[2][0] - cx) * expandFactor, cy + (geom.dstQuad[2][1] - cy) * expandFactor],
      [cx + (geom.dstQuad[3][0] - cx) * expandFactor, cy + (geom.dstQuad[3][1] - cy) * expandFactor],
    ];
    traceRoundedQuadPath(ctx, expanded, radiusPx * expandFactor);
  } else {
    const [cx, cy] = geom.center;
    const w = geom.width * expandFactor;
    const h = geom.height * expandFactor;
    drawRoundedRectPath(ctx, cx - w * 0.5, cy - h * 0.5, w, h, radiusPx * expandFactor);
  }
}

function drawAmbientCastShadow(
  ctx: PopoutCanvasContext2DLike,
  geom: ResolvedPopoutGeometry,
  radiusPx: number,
  opacity: number,
  refScale: number,
  shadow: ElevationShadowSpec,
): void {
  const strength = clampRange(shadow.strength, 0, 2);
  const eased = clamp01(shadow.eased);
  if (strength <= 0 || eased <= 0) return;

  const ambientAlpha = clamp01(0.42 * strength * eased);
  const fillAlpha = clamp01(0.24 * strength * eased);
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.shadowColor = `rgba(6, 12, 24, ${ambientAlpha.toFixed(3)})`;
  ctx.shadowBlur = Math.max(8, shadow.blurPx * refScale * (0.45 + 0.55 * eased));
  ctx.shadowOffsetX = shadow.offsetXPx * refScale * eased;
  ctx.shadowOffsetY = shadow.offsetYPx * refScale * eased;
  ctx.fillStyle = `rgba(6, 12, 24, ${fillAlpha.toFixed(3)})`;
  traceScaledPopoutPath(ctx, geom, radiusPx, 1.02);
  ctx.fill();
  ctx.restore();
}

function compositeRgbaBufferToContext(params: {
  ctx: PopoutCanvasContext2DLike;
  rgba: Uint8ClampedArray;
  bufW: number;
  bufH: number;
  dstX: number;
  dstY: number;
  dstW: number;
  dstH: number;
  frameWidth: number;
  frameHeight: number;
  opacity: number;
  elevationShadow: boolean;
  shadowSpec: ElevationShadowSpec;
  refScale: number;
  geom: ResolvedPopoutGeometry;
  radiusPx: number;
  createOffscreenCanvas?: (width: number, height: number) => OffscreenCanvasLike;
}): void {
  const { ctx, rgba, bufW, bufH, dstX, dstY, dstW, dstH, opacity, elevationShadow, shadowSpec, refScale } = params;
  if (elevationShadow) {
    drawAmbientCastShadow(ctx, params.geom, params.radiusPx, opacity, refScale, shadowSpec);
  }
  if (params.createOffscreenCanvas) {
    const off = params.createOffscreenCanvas(bufW, bufH);
    const offCtx = off.getContext("2d");
    const imgData = offCtx.createImageData(bufW, bufH);
    imgData.data.set(rgba);
    offCtx.putImageData(imgData, 0, 0);

    ctx.save();
    ctx.globalAlpha *= opacity;
    if (elevationShadow && shadowSpec.strength > 0 && shadowSpec.eased > 0) {
      const contactAlpha = clamp01(0.24 * shadowSpec.strength * shadowSpec.eased);
      ctx.shadowColor = `rgba(6, 12, 24, ${contactAlpha.toFixed(3)})`;
      ctx.shadowBlur = Math.max(4, Math.round(14 * refScale));
      ctx.shadowOffsetX = 3 * refScale * shadowSpec.eased;
      ctx.shadowOffsetY = 8 * refScale * shadowSpec.eased;
    } else {
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    ctx.drawImage(off, dstX, dstY, dstW, dstH);
    ctx.restore();
    return;
  }

  if (!ctx.getImageData || !ctx.putImageData) {
    throw new Error(
      "renderUiPopout requires either params.createOffscreenCanvas or a Canvas 2D context supporting getImageData/putImageData",
    );
  }

  if (elevationShadow && shadowSpec.strength > 0 && shadowSpec.eased > 0) {
    const contactAlpha = clamp01(0.24 * shadowSpec.strength * shadowSpec.eased);
    ctx.save();
    ctx.globalAlpha *= opacity;
    ctx.shadowColor = `rgba(6, 12, 24, ${contactAlpha.toFixed(3)})`;
    ctx.shadowBlur = Math.max(4, Math.round(14 * refScale));
    ctx.shadowOffsetX = 3 * refScale * shadowSpec.eased;
    ctx.shadowOffsetY = 8 * refScale * shadowSpec.eased;
    ctx.fillStyle = `rgba(6, 12, 24, ${(contactAlpha * 0.85).toFixed(3)})`;
    traceScaledPopoutPath(ctx, params.geom, params.radiusPx, 1.0);
    ctx.fill();
    ctx.restore();
  }

  const ix0 = Math.max(0, Math.floor(dstX));
  const iy0 = Math.max(0, Math.floor(dstY));
  const ix1 = Math.min(params.frameWidth, Math.ceil(dstX + bufW));
  const iy1 = Math.min(params.frameHeight, Math.ceil(dstY + bufH));
  const cw = ix1 - ix0;
  const ch = iy1 - iy0;
  if (cw <= 0 || ch <= 0) return;

  const target = ctx.getImageData(ix0, iy0, cw, ch);
  const dst = target.data;
  const srcOffsetX = ix0 - Math.floor(dstX);
  const srcOffsetY = iy0 - Math.floor(dstY);

  for (let y = 0; y < ch; y++) {
    const sy = y + srcOffsetY;
    if (sy < 0 || sy >= bufH) continue;
    for (let x = 0; x < cw; x++) {
      const sx = x + srcOffsetX;
      if (sx < 0 || sx >= bufW) continue;
      const sOff = (sy * bufW + sx) * 4;
      const srcA = (rgba[sOff + 3]! / 255) * opacity;
      if (srcA <= 0) continue;
      const dOff = (y * cw + x) * 4;
      const dstA = dst[dOff + 3]! / 255;
      const outA = srcA + dstA * (1 - srcA);
      if (outA <= 1e-6) continue;
      const invOutA = 1 / outA;
      dst[dOff] = Math.round((rgba[sOff]! * srcA + dst[dOff]! * dstA * (1 - srcA)) * invOutA);
      dst[dOff + 1] = Math.round((rgba[sOff + 1]! * srcA + dst[dOff + 1]! * dstA * (1 - srcA)) * invOutA);
      dst[dOff + 2] = Math.round((rgba[sOff + 2]! * srcA + dst[dOff + 2]! * dstA * (1 - srcA)) * invOutA);
      dst[dOff + 3] = Math.round(clamp01(outA) * 255);
    }
  }
  ctx.putImageData(target, ix0, iy0);
}

function rasterizePerspectiveCard(params: {
  screenRgb: Uint8Array;
  screenW: number;
  screenH: number;
  uv: ValidatedUvRect;
  geom: PerspectiveGeometry;
  frameWidth: number;
  frameHeight: number;
  radiusPx: number;
  borderRgb: RgbTuple | undefined;
  borderWidthPx: number;
  borderOpacity: number;
}): { rgba: Uint8ClampedArray; x: number; y: number; width: number; height: number } | null {
  const dstToLocal = computeRectHomography(params.geom.dstQuad, LOCAL_UNIT_QUAD);
  if (!dstToLocal) return null;

  const q = params.geom.dstQuad;
  const minX = Math.max(0, Math.floor(Math.min(q[0][0], q[1][0], q[2][0], q[3][0])) - 1);
  const minY = Math.max(0, Math.floor(Math.min(q[0][1], q[1][1], q[2][1], q[3][1])) - 1);
  const maxX = Math.min(params.frameWidth, Math.ceil(Math.max(q[0][0], q[1][0], q[2][0], q[3][0])) + 1);
  const maxY = Math.min(params.frameHeight, Math.ceil(Math.max(q[0][1], q[1][1], q[2][1], q[3][1])) + 1);
  const bw = maxX - minX;
  const bh = maxY - minY;
  if (bw <= 0 || bh <= 0) return null;

  const rgba = new Uint8ClampedArray(bw * bh * 4);
  const cardW = params.geom.cardWidthPx;
  const cardH = params.geom.cardHeightPx;
  const hx = cardW * 0.5;
  const hy = cardH * 0.5;
  const r = clampRange(params.radiusPx, 0, Math.min(hx, hy));
  const hasBorder = Boolean(params.borderRgb && params.borderWidthPx > 0 && params.borderOpacity > 0);
  const br = params.borderRgb ? params.borderRgb[0] : 0;
  const bg = params.borderRgb ? params.borderRgb[1] : 0;
  const bb = params.borderRgb ? params.borderRgb[2] : 0;
  const borderW = params.borderWidthPx;
  const borderOp = params.borderOpacity;

  const h0 = dstToLocal[0]!;
  const h1 = dstToLocal[1]!;
  const h2 = dstToLocal[2]!;
  const h3 = dstToLocal[3]!;
  const h4 = dstToLocal[4]!;
  const h5 = dstToLocal[5]!;
  const h6 = dstToLocal[6]!;
  const h7 = dstToLocal[7]!;
  const h8 = dstToLocal[8]!;

  for (let ly = 0; ly < bh; ly++) {
    const fy = minY + ly + 0.5;
    const rowOff = ly * bw;
    for (let lx = 0; lx < bw; lx++) {
      const fx = minX + lx + 0.5;
      const qw = h6 * fx + h7 * fy + h8;
      if (Math.abs(qw) < SINGULAR_EPSILON) continue;
      const invW = 1 / qw;
      const lu = (h0 * fx + h1 * fy + h2) * invW;
      const lv = (h3 * fx + h4 * fy + h5) * invW;
      if (lu < -0.05 || lu > 1.05 || lv < -0.05 || lv > 1.05) continue;

      const cardX = (lu - 0.5) * cardW;
      const cardY = (lv - 0.5) * cardH;
      const sdf = roundedBoxSdf(cardX, cardY, hx, hy, r);

      // Perspective-aware pixel footprint for crisp 1px edge anti-aliasing.
      const duDx = (h0 - lu * h6) * invW;
      const duDy = (h1 - lu * h7) * invW;
      const dvDx = (h3 - lv * h6) * invW;
      const dvDy = (h4 - lv * h7) * invW;
      const stepX = Math.hypot(duDx * cardW, dvDx * cardH);
      const stepY = Math.hypot(duDy * cardW, dvDy * cardH);
      const aaWidth = Math.max(0.75, 0.5 * (stepX + stepY));

      const coverage = clamp01(0.5 - sdf / aaWidth);
      if (coverage <= 0) continue;

      const su = clamp01(params.uv.u0 + clamp01(lu) * params.uv.uw);
      const sv = clamp01(params.uv.v0 + clamp01(lv) * params.uv.vh);
      let [sr, sg, sb] = sampleScreenBilinearRgb(params.screenRgb, params.screenW, params.screenH, su, sv);

      if (hasBorder) {
        const borderMask = clamp01((sdf + borderW) / aaWidth + 0.5) * borderOp;
        if (borderMask > 0) {
          const invB = 1 - borderMask;
          sr = sr * invB + br * borderMask;
          sg = sg * invB + bg * borderMask;
          sb = sb * invB + bb * borderMask;
        }
      }

      const outIdx = (rowOff + lx) * 4;
      rgba[outIdx] = Math.round(clampRange(sr, 0, 255));
      rgba[outIdx + 1] = Math.round(clampRange(sg, 0, 255));
      rgba[outIdx + 2] = Math.round(clampRange(sb, 0, 255));
      rgba[outIdx + 3] = Math.round(coverage * 255);
    }
  }

  return { rgba, x: minX, y: minY, width: bw, height: bh };
}

function rasterizeFlattenCard(params: {
  screenRgb: Uint8Array;
  screenW: number;
  screenH: number;
  uv: ValidatedUvRect;
  geom: FlattenGeometry;
  radiusPx: number;
  borderRgb: RgbTuple | undefined;
  borderWidthPx: number;
  borderOpacity: number;
}): { rgba: Uint8ClampedArray; width: number; height: number } | null {
  const bw = Math.max(1, Math.round(params.geom.width));
  const bh = Math.max(1, Math.round(params.geom.height));
  const rgba = new Uint8ClampedArray(bw * bh * 4);
  const hx = bw * 0.5;
  const hy = bh * 0.5;
  const r = clampRange(params.radiusPx, 0, Math.min(hx, hy));
  const hasBorder = Boolean(params.borderRgb && params.borderWidthPx > 0 && params.borderOpacity > 0);
  const br = params.borderRgb ? params.borderRgb[0] : 0;
  const bg = params.borderRgb ? params.borderRgb[1] : 0;
  const bb = params.borderRgb ? params.borderRgb[2] : 0;
  const borderW = params.borderWidthPx;
  const borderOp = params.borderOpacity;
  const aaWidth = 1.0;

  for (let py = 0; py < bh; py++) {
    const lv = (py + 0.5) / bh;
    const cardY = py + 0.5 - hy;
    const sv = clamp01(params.uv.v0 + lv * params.uv.vh);
    const rowOff = py * bw;
    for (let px = 0; px < bw; px++) {
      const cardX = px + 0.5 - hx;
      const sdf = roundedBoxSdf(cardX, cardY, hx, hy, r);
      const coverage = clamp01(0.5 - sdf / aaWidth);
      if (coverage <= 0) continue;

      const lu = (px + 0.5) / bw;
      const su = clamp01(params.uv.u0 + lu * params.uv.uw);
      let [sr, sg, sb] = sampleScreenBilinearRgb(params.screenRgb, params.screenW, params.screenH, su, sv);

      if (hasBorder) {
        const borderMask = clamp01((sdf + borderW) / aaWidth + 0.5) * borderOp;
        if (borderMask > 0) {
          const invB = 1 - borderMask;
          sr = sr * invB + br * borderMask;
          sg = sg * invB + bg * borderMask;
          sb = sb * invB + bb * borderMask;
        }
      }

      const outIdx = (rowOff + px) * 4;
      rgba[outIdx] = Math.round(clampRange(sr, 0, 255));
      rgba[outIdx + 1] = Math.round(clampRange(sg, 0, 255));
      rgba[outIdx + 2] = Math.round(clampRange(sb, 0, 255));
      rgba[outIdx + 3] = Math.round(coverage * 255);
    }
  }

  return { rgba, width: bw, height: bh };
}

/**
 * Renders an extracted screen UI region as an elevated pop-out card onto `ctx`
 * in either `"perspective_match"` or `"flatten_overflow"` mode.
 * Returns the rendered bounding box or `null` if the screen is not visible / has no pixel buffer.
 */
export function renderUiPopout(
  ctx: PopoutCanvasContext2DLike,
  params: UiPopoutRenderParams,
): PopoutBounds | null {
  const validated = validatePopoutInputs(params);
  if (validated.opacity <= 0) return null;

  const { screenContext } = params;
  if (!screenContext.visible || !screenContext.screenRgb) return null;

  const { screenWidth, screenHeight, screenRgb } = screenContext;
  if (screenWidth <= 0 || screenHeight <= 0) {
    throw new Error(`Invalid screen dimensions (${screenWidth}x${screenHeight}) for device "${screenContext.deviceId}"`);
  }
  const expectedBytes = screenWidth * screenHeight * 3;
  if (screenRgb.byteLength !== expectedBytes) {
    throw new Error(
      `screenRgb byteLength mismatch for device "${screenContext.deviceId}": got ${screenRgb.byteLength}, expected ${expectedBytes} (${screenWidth}x${screenHeight}x3)`,
    );
  }

  const geom = resolvePopoutGeometry(params);
  if (!geom) return null;

  const borderWidthPx =
    params.borderRgb !== undefined ? Math.max(0, params.borderWidthPx ?? DEFAULT_BORDER_WIDTH_PX) : 0;
  const borderOpacity =
    params.borderRgb !== undefined ? clamp01(params.borderOpacity ?? DEFAULT_BORDER_OPACITY) : 0;
  const elevationShadow = params.elevationShadow ?? true;
  const eased = easeOutCubic(validated.progress);
  const shadowSpec: ElevationShadowSpec = {
    strength: params.shadowStrength ?? DEFAULT_SHADOW_STRENGTH,
    offsetXPx: params.shadowOffsetXPx ?? DEFAULT_SHADOW_OFFSET_X_PX,
    offsetYPx: params.shadowOffsetYPx ?? DEFAULT_SHADOW_OFFSET_Y_PX,
    blurPx: params.shadowBlurPx ?? DEFAULT_SHADOW_BLUR_PX,
    eased,
  };
  const refScale = Math.min(params.frameWidth, params.frameHeight) / 1080;

  drawOptionalOuterGlow(
    ctx,
    geom,
    validated.radiusPx,
    validated.opacity,
    params.glowRgb,
    params.glowOpacity,
    params.glowBlurPx,
  );

  if (geom.kind === "perspective_match") {
    const raster = rasterizePerspectiveCard({
      screenRgb,
      screenW: screenWidth,
      screenH: screenHeight,
      uv: validated.uv,
      geom,
      frameWidth: params.frameWidth,
      frameHeight: params.frameHeight,
      radiusPx: validated.radiusPx,
      borderRgb: params.borderRgb,
      borderWidthPx,
      borderOpacity,
    });
    if (!raster) return null;

    compositeRgbaBufferToContext({
      ctx,
      rgba: raster.rgba,
      bufW: raster.width,
      bufH: raster.height,
      dstX: raster.x,
      dstY: raster.y,
      dstW: raster.width,
      dstH: raster.height,
      frameWidth: params.frameWidth,
      frameHeight: params.frameHeight,
      opacity: validated.opacity,
      elevationShadow,
      shadowSpec,
      refScale,
      geom,
      radiusPx: validated.radiusPx,
      ...(params.createOffscreenCanvas ? { createOffscreenCanvas: params.createOffscreenCanvas } : {}),
    });
    return geom.bounds;
  }

  const flatRaster = rasterizeFlattenCard({
    screenRgb,
    screenW: screenWidth,
    screenH: screenHeight,
    uv: validated.uv,
    geom,
    radiusPx: validated.radiusPx,
    borderRgb: params.borderRgb,
    borderWidthPx,
    borderOpacity,
  });
  if (!flatRaster) return null;

  compositeRgbaBufferToContext({
    ctx,
    rgba: flatRaster.rgba,
    bufW: flatRaster.width,
    bufH: flatRaster.height,
    dstX: geom.x,
    dstY: geom.y,
    dstW: geom.width,
    dstH: geom.height,
    frameWidth: params.frameWidth,
    frameHeight: params.frameHeight,
    opacity: validated.opacity,
    elevationShadow,
    shadowSpec,
    refScale,
    geom,
    radiusPx: validated.radiusPx,
    ...(params.createOffscreenCanvas ? { createOffscreenCanvas: params.createOffscreenCanvas } : {}),
  });
  return geom.bounds;
}
