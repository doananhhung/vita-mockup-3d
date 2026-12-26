#!/usr/bin/env node
/**
 * Generates the 3 Motion-UI screen clips (540x1170, 25fps) and transparent
 * white stacked wordmark (`momo-logo.png`) using `@napi-rs/canvas` piped
 * directly to FFmpeg rawvideo stdin (ZERO temporary PNG files!).
 *
 * All UI geometry, colors, and timings are pixel-calibrated directly to REF keyframes.
 */

import { spawn } from "node:child_process";
import { access, constants, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { createCanvas, GlobalFonts } = require("@napi-rs/canvas");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const OUT_DIR = path.join(REPO_ROOT, "test", "out", "momo-repro");

export const SCREEN_W = 540;
export const SCREEN_H = 1170;
export const SCREEN_FPS = 25;

// Exact UV rects matching the pixel-calibrated UI layout for ui_popout & tap_ripple bindings.
export const ACT3_POPOUT_UV = [0.515, 0.376, 0.252, 0.138];
export const ACT4_ROW6_UV = [0.04, 0.594, 0.92, 0.056];
export const ACT5_ROW1_UV = [0.034, 0.320, 0.932, 0.056];
export const ACT5_ROW7_UV = [0.034, 0.688, 0.932, 0.056];

const FALLBACK_FONT_STACK = '"Segoe UI", "Arial", sans-serif';
let uiFontFamily = FALLBACK_FONT_STACK;

const PINK_PRIMARY = "#E83A93";
const PINK_DEEP = "#CC247B";
const INK_DARK = "#141821";
const INK_MUTED = "#5E6573";
const SKELETON_GRAY = "#D4D5D9";
const SKELETON_LIGHT = "#DEDFE3";

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutCubic(t) {
  const u = clamp01(t);
  return 1 - Math.pow(1 - u, 3);
}

function easeInOutCubic(t) {
  const u = clamp01(t);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

async function fileReadable(p) {
  if (!p) return false;
  try {
    await access(p, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function registerUiFonts(fontPaths = {}, outDir = OUT_DIR) {
  const fontsDir = path.join(path.resolve(outDir), "fonts");
  const candidates = [
    fontPaths.beVietnamRegular ?? path.join(fontsDir, "BeVietnamPro-Regular.ttf"),
    fontPaths.beVietnamMedium ?? path.join(fontsDir, "BeVietnamPro-Medium.ttf"),
    fontPaths.beVietnamSemiBold ?? path.join(fontsDir, "BeVietnamPro-SemiBold.ttf"),
    fontPaths.beVietnamBold ?? path.join(fontsDir, "BeVietnamPro-Bold.ttf"),
    fontPaths.beVietnamExtraBold ?? path.join(fontsDir, "BeVietnamPro-ExtraBold.ttf"),
  ];
  const loaded = [];
  for (const fp of candidates) {
    if (await fileReadable(fp)) {
      GlobalFonts.registerFromPath(fp, "Be Vietnam Pro");
      loaded.push(fp);
    }
  }
  uiFontFamily = loaded.length > 0 ? `"Be Vietnam Pro", ${FALLBACK_FONT_STACK}` : FALLBACK_FONT_STACK;
  return {
    uiFontFamily,
    loadedPaths: loaded,
  };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function fillRoundRect(ctx, x, y, w, h, r, fillStyle) {
  ctx.fillStyle = fillStyle;
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fill();
}

function strokeRoundRect(ctx, x, y, w, h, r, strokeStyle, lineWidth = 1.5) {
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  roundRectPath(ctx, x, y, w, h, r);
  ctx.stroke();
}

function drawChevronRight(ctx, cx, cy, size, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.28, cy - size * 0.52);
  ctx.lineTo(cx + size * 0.34, cy);
  ctx.lineTo(cx - size * 0.28, cy + size * 0.52);
  ctx.stroke();
  ctx.restore();
}

function drawSmallPadlock(ctx, cx, cy, size, closedRatio, color) {
  const s = size;
  const bodyW = s * 0.72;
  const bodyH = s * 0.52;
  const bodyX = cx - bodyW * 0.5;
  const bodyY = cy - bodyH * 0.14;

  ctx.save();
  const shackleR = bodyW * 0.30;
  const openLift = (1 - closedRatio) * s * 0.14;
  const openShift = (1 - closedRatio) * s * 0.16;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2.6, s * 0.11);
  ctx.lineCap = "round";
  ctx.beginPath();
  const shackleCx = cx + openShift;
  const shackleTopY = bodyY - s * 0.05 - openLift;
  ctx.arc(shackleCx, shackleTopY, shackleR, Math.PI, 0, false);
  ctx.lineTo(shackleCx + shackleR, bodyY + s * 0.04);
  if (closedRatio > 0.05) {
    ctx.moveTo(shackleCx - shackleR, shackleTopY);
    ctx.lineTo(shackleCx - shackleR, bodyY + s * 0.04 * closedRatio);
  }
  ctx.stroke();

  fillRoundRect(ctx, bodyX, bodyY, bodyW, bodyH, s * 0.14, color);
  ctx.restore();
}

function drawShieldCheckIcon(ctx, cx, cy, size, strokeColor, fillColor) {
  const s = size;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, cy - s * 0.5);
  ctx.bezierCurveTo(cx + s * 0.28, cy - s * 0.48, cx + s * 0.44, cy - s * 0.34, cx + s * 0.44, cy - s * 0.24);
  ctx.bezierCurveTo(cx + s * 0.44, cy + s * 0.12, cx + s * 0.26, cy + s * 0.38, cx, cy + s * 0.52);
  ctx.bezierCurveTo(cx - s * 0.26, cy + s * 0.38, cx - s * 0.44, cy + s * 0.12, cx - s * 0.44, cy - s * 0.24);
  ctx.bezierCurveTo(cx - s * 0.44, cy - s * 0.34, cx - s * 0.28, cy - s * 0.48, cx, cy - s * 0.5);
  ctx.closePath();
  if (fillColor) {
    ctx.fillStyle = fillColor;
    ctx.fill();
  }
  if (strokeColor) {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = Math.max(2, s * 0.085);
    ctx.stroke();
  }
  ctx.strokeStyle = fillColor ? "#FFFFFF" : strokeColor || PINK_PRIMARY;
  ctx.lineWidth = Math.max(2.0, s * 0.095);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.17, cy + s * 0.02);
  ctx.lineTo(cx - s * 0.03, cy + s * 0.16);
  ctx.lineTo(cx + s * 0.2, cy - s * 0.12);
  ctx.stroke();
  ctx.restore();
}

function drawTopPinkBackdrop(ctx, heightPx) {
  ctx.fillStyle = "#F4F4F6";
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  const grad = ctx.createLinearGradient(0, 0, 0, heightPx);
  grad.addColorStop(0, "#E2A3C3");
  grad.addColorStop(0.55, "#F6D4E6");
  grad.addColorStop(1, "#F4F4F6");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, SCREEN_W, heightPx);
}

/**
 * Pipes Canvas RGBA frames directly to FFmpeg H.264 MP4 without writing temp PNGs.
 */
async function encodeCanvasClip(outputPath, durationSec, renderFrameFn) {
  const totalFrames = Math.max(1, Math.round(durationSec * SCREEN_FPS));
  const canvas = createCanvas(SCREEN_W, SCREEN_H);
  const ctx = canvas.getContext("2d");

  const proc = spawn(
    "ffmpeg",
    [
      "-y",
      "-v", "error",
      "-f", "rawvideo",
      "-pix_fmt", "rgba",
      "-s", `${SCREEN_W}x${SCREEN_H}`,
      "-r", String(SCREEN_FPS),
      "-i", "pipe:0",
      "-an",
      "-c:v", "libx264",
      "-preset", "fast",
      "-crf", "16",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      outputPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );

  let stderr = "";
  proc.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  const exitPromise = new Promise((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg pipe failed for ${path.basename(outputPath)} (code ${code}): ${stderr}`));
      } else {
        resolve();
      }
    });
  });

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    const timeSec = frameIdx / SCREEN_FPS;
    renderFrameFn(ctx, timeSec, frameIdx, totalFrames);
    const imgData = ctx.getImageData(0, 0, SCREEN_W, SCREEN_H).data;
    const buf = Buffer.from(imgData.buffer, imgData.byteOffset, imgData.byteLength);
    if (!proc.stdin.write(buf)) {
      await new Promise((resolve) => proc.stdin.once("drain", resolve));
    }
  }

  proc.stdin.end();
  await exitPromise;
  return { outputPath, totalFrames, durationSec: totalFrames / SCREEN_FPS };
}

function drawSecurityIcon(ctx, idx, cx, cy) {
  ctx.save();
  ctx.strokeStyle = "#1E222B";
  ctx.lineWidth = 2.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (idx === 0) {
    // User silhouette inside circle + small badge ("Cài đặt tài khoản")
    ctx.beginPath();
    ctx.arc(cx, cy, 20, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy - 5, 6.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + 16, 12, Math.PI * 1.18, Math.PI * 1.82);
    ctx.stroke();
    fillRoundRect(ctx, cx + 6, cy + 4, 15, 16, 5, "#FFFFFF");
    strokeRoundRect(ctx, cx + 6, cy + 4, 15, 16, 5, "#1E222B", 2.2);
  } else if (idx === 1) {
    // Card + gear badge ("Thanh toán và liên kết")
    strokeRoundRect(ctx, cx - 21, cy - 15, 38, 27, 5, "#1E222B", 2.8);
    ctx.beginPath();
    ctx.moveTo(cx - 21, cy - 5);
    ctx.lineTo(cx + 17, cy - 5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 13, cy + 10, 7, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();
    ctx.stroke();
  } else if (idx === 2) {
    // Personal data ID card ("Quản lý dữ liệu cá nhân")
    strokeRoundRect(ctx, cx - 22, cy - 15, 44, 30, 5, "#141821", 3.0);
    ctx.beginPath();
    ctx.arc(cx - 10, cy - 4, 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 16, cy + 9);
    ctx.quadraticCurveTo(cx - 10, cy + 3, cx - 4, cy + 9);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx + 2, cy - 6);
    ctx.lineTo(cx + 15, cy - 6);
    ctx.moveTo(cx + 2, cy + 1);
    ctx.lineTo(cx + 15, cy + 1);
    ctx.moveTo(cx + 2, cy + 8);
    ctx.lineTo(cx + 12, cy + 8);
    ctx.stroke();
  } else {
    // Detective / anti-scam icon ("Chống lừa đảo")
    ctx.beginPath();
    ctx.moveTo(cx - 20, cy - 5);
    ctx.lineTo(cx + 20, cy - 5);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy - 5, 14, Math.PI, 0, false);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx - 7, cy + 5, 5.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx + 7, cy + 5, 5.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + 12, 13, Math.PI * 0.15, Math.PI * 0.85);
    ctx.stroke();
  }
  ctx.restore();
}

function renderAct3SecurityHubFrame(ctx, _timeSec) {
  drawTopPinkBackdrop(ctx, 250);

  // Clean white profile skeleton card (shifted up to align with REF 11.40 / 12.50 / 14.20)
  fillRoundRect(ctx, 20, 148, 500, 146, 22, "#FFFFFF");
  fillRoundRect(ctx, 36, 172, 100, 102, 8, SKELETON_GRAY);
  fillRoundRect(ctx, 150, 172, 238, 30, 6, SKELETON_GRAY);
  fillRoundRect(ctx, 150, 212, 198, 60, 6, SKELETON_LIGHT);

  // White main security hub card
  fillRoundRect(ctx, 20, 308, 500, 560, 24, "#FFFFFF");

  // Subtle green curved wash in top-right of hub card + "An toàn" pill
  ctx.save();
  roundRectPath(ctx, 20, 308, 500, 130, 24);
  ctx.clip();
  const safeGrad = ctx.createLinearGradient(340, 308, 520, 438);
  safeGrad.addColorStop(0, "rgba(230, 249, 238, 0)");
  safeGrad.addColorStop(0.45, "rgba(222, 247, 232, 0.72)");
  safeGrad.addColorStop(1, "rgba(210, 244, 224, 0.92)");
  ctx.fillStyle = safeGrad;
  ctx.fillRect(320, 308, 200, 130);
  ctx.restore();

  // Section header: "Bảo mật tài khoản >"
  ctx.fillStyle = INK_DARK;
  ctx.font = `700 25px ${uiFontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Bảo mật tài khoản", 40, 358);
  drawChevronRight(ctx, 278, 359, 13, "#374151");

  // Green "An toàn" badge on right
  fillRoundRect(ctx, 384, 339, 118, 38, 19, "#E5F8EC");
  drawShieldCheckIcon(ctx, 405, 358, 20, "#15994E", null);
  ctx.fillStyle = "#15994E";
  ctx.font = `600 18px ${uiFontFamily}`;
  ctx.textAlign = "left";
  ctx.fillText("An toàn", 422, 359);

  // Subtitle
  ctx.fillStyle = INK_MUTED;
  ctx.font = `400 17px ${uiFontFamily}`;
  ctx.fillText("Bạn được MoMo bảo vệ khi sử dụng", 40, 396);

  // 4-column feature icons row (Col 3 exact ACT3_POPOUT_UV = [0.515, 0.376, 0.252, 0.138])
  const tileY = Math.round(SCREEN_H * ACT3_POPOUT_UV[1]); // 440
  const tileH = Math.round(SCREEN_H * ACT3_POPOUT_UV[3]); // 161
  const col3X = Math.round(SCREEN_W * ACT3_POPOUT_UV[0]); // 278
  const col3W = Math.round(SCREEN_W * ACT3_POPOUT_UV[2]); // 136

  const labels = [
    ["Cài đặt", "tài khoản"],
    ["Thanh toán", "và liên kết"],
    ["Quản lý dữ", "liệu cá nhân"],
    ["Chống lừa", "đảo"],
  ];
  const colStarts = [30, 152, col3X, 418];
  const colWidths = [114, 118, col3W, 102];

  for (let i = 0; i < 4; i++) {
    const x = colStarts[i];
    const w = colWidths[i];
    const cx = x + w * 0.5;
    if (i === 2) {
      fillRoundRect(ctx, x, tileY, w, tileH, 20, "#FFFFFF");
    }
    drawSecurityIcon(ctx, i, cx, tileY + 48);

    ctx.fillStyle = INK_DARK;
    ctx.font = `${i === 2 ? 600 : 500} 17px ${uiFontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(labels[i][0], cx, tileY + 88);
    ctx.fillText(labels[i][1], cx, tileY + 112);
  }

  // Info banner card: "An toàn khi dùng MoMo" (matching REF blue outline + pink "Tìm hiểu")
  const bannerY = 626;
  fillRoundRect(ctx, 36, bannerY, 468, 178, 18, "#EEF4FC");
  strokeRoundRect(ctx, 36, bannerY, 468, 178, 18, "#4B7ED8", 1.8);

  // Small upward pointer notch above Col 4 matching REF card pointer
  ctx.fillStyle = "#EEF4FC";
  ctx.beginPath();
  ctx.moveTo(438, bannerY);
  ctx.lineTo(448, bannerY - 12);
  ctx.lineTo(458, bannerY);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = "#4B7ED8";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(438, bannerY);
  ctx.lineTo(448, bannerY - 12);
  ctx.lineTo(458, bannerY);
  ctx.stroke();

  ctx.fillStyle = INK_DARK;
  ctx.font = `700 20px ${uiFontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("An toàn khi dùng MoMo", 56, bannerY + 24);

  ctx.fillStyle = "#4A5260";
  ctx.font = `400 17px ${uiFontFamily}`;
  ctx.fillText("MoMo với nhiều công cụ bảo mật đang nỗ lực để bảo", 56, bannerY + 58);
  ctx.fillText("vệ bạn.", 56, bannerY + 86);

  ctx.fillStyle = PINK_DEEP;
  ctx.font = `700 19px ${uiFontFamily}`;
  ctx.textAlign = "right";
  ctx.fillText("Tìm hiểu", 482, bannerY + 124);

  // Bottom skeleton strip
  fillRoundRect(ctx, 20, 886, 500, 120, 20, "#FFFFFF");
  fillRoundRect(ctx, 42, 916, 210, 20, 6, SKELETON_GRAY);
  fillRoundRect(ctx, 42, 950, 320, 18, 6, SKELETON_LIGHT);
}

function renderAct4DataCenterFrame(ctx, timeSec) {
  drawTopPinkBackdrop(ctx, 210);

  // Navigation bar at calibrated sy = 146
  ctx.save();
  ctx.strokeStyle = INK_DARK;
  ctx.lineWidth = 2.8;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(52, 146);
  ctx.lineTo(36, 146);
  ctx.moveTo(43, 138);
  ctx.lineTo(35, 146);
  ctx.lineTo(43, 154);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = INK_DARK;
  ctx.font = `700 22px ${uiFontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Trung tâm dữ liệu cá nhân", 72, 146);

  // White main container card enclosing commitment banner + 6 list rows
  const rowX = Math.round(SCREEN_W * ACT4_ROW6_UV[0]); // 22
  const rowW = Math.round(SCREEN_W * ACT4_ROW6_UV[2]); // 497
  const row6Y = Math.round(SCREEN_H * ACT4_ROW6_UV[1]); // 682
  const row6H = Math.round(SCREEN_H * ACT4_ROW6_UV[3]); // 75
  const itemH = 60;
  const firstRowY = row6Y - itemH * 5; // 382

  fillRoundRect(ctx, rowX, 194, rowW, (row6Y + row6H) - 194 + 6, 20, "#FFFFFF");

  // Commitment pink-tinted inner card: "MoMo cam kết" (sy = 210..374)
  const commitGrad = ctx.createLinearGradient(rowX + 14, 210, rowX + rowW - 14, 374);
  commitGrad.addColorStop(0, "#FCEBF4");
  commitGrad.addColorStop(1, "#F7ECF9");
  fillRoundRect(ctx, rowX + 14, 210, rowW - 28, 162, 16, commitGrad);

  drawShieldCheckIcon(ctx, rowX + 46, 246, 30, "#E04E9A", "#5B6CFF");
  ctx.fillStyle = INK_DARK;
  ctx.font = `700 20px ${uiFontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("MoMo cam kết", rowX + 74, 246);

  const drawBulletCheck = (bx, by) => {
    ctx.save();
    ctx.strokeStyle = "#3B4252";
    ctx.lineWidth = 2.0;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(bx - 5, by + 1);
    ctx.lineTo(bx - 1, by + 5);
    ctx.lineTo(bx + 6, by - 4);
    ctx.stroke();
    ctx.restore();
  };

  ctx.fillStyle = "#2E3440";
  ctx.font = `400 16px ${uiFontFamily}`;
  ctx.textBaseline = "top";
  drawBulletCheck(rowX + 40, 290);
  ctx.fillText("Bảo vệ dữ liệu cá nhân của bạn theo quy định của", rowX + 60, 280);
  ctx.fillText("pháp luật", rowX + 60, 303);

  drawBulletCheck(rowX + 40, 344);
  ctx.fillText("Bạn luôn có quyền kiểm soát dữ liệu của mình", rowX + 60, 334);

  // 6 list items matching calibrated REF text bands (sy = 415, 476, 536, 596, 657, 717)
  const rows = [
    "Chính sách quyền riêng tư",
    "Cam kết của MoMo",
    "Dữ liệu bạn cung cấp cho MoMo",
    "Mục đích MoMo sử dụng dữ liệu",
    "Các bên được MoMo chia sẻ dữ liệu",
    "Quyền của bạn với dữ liệu cá nhân",
  ];

  const pressShade = timeSec > 3.15 ? 0.04 : 0;
  for (let i = 0; i < rows.length; i++) {
    const ry = i < 5 ? firstRowY + i * itemH : row6Y;
    const rh = i < 5 ? itemH : row6H;
    if (i === 5) {
      fillRoundRect(ctx, rowX, ry, rowW, rh, 16, pressShade > 0 ? "#F8FAFC" : "#FFFFFF");
    }
    if (i > 0) {
      ctx.fillStyle = "#EDEEF2";
      ctx.fillRect(rowX + 18, ry, rowW - 36, 1.2);
    }
    ctx.fillStyle = INK_DARK;
    ctx.font = `${i === 5 ? 500 : 500} 21px ${uiFontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(rows[i], rowX + 20, ry + rh * 0.5);
    drawChevronRight(ctx, rowX + rowW - 24, ry + rh * 0.5, 11, "#525A68");
  }

  // Bottom grey skeleton card matching REF below Row 6
  const skelCardY = row6Y + row6H + 20;
  fillRoundRect(ctx, rowX, skelCardY, rowW, 240, 20, "#FFFFFF");
  fillRoundRect(ctx, rowX + 20, skelCardY + 24, 210, 28, 6, SKELETON_GRAY);
  fillRoundRect(ctx, rowX + 20, skelCardY + 72, 210, 28, 6, SKELETON_GRAY);
  fillRoundRect(ctx, rowX + 20, skelCardY + 132, 224, 28, 6, SKELETON_GRAY);
  fillRoundRect(ctx, rowX + 20, skelCardY + 182, 224, 28, 6, SKELETON_GRAY);
}

const PRIVACY_RIGHTS = [
  "1. Rút lại sự đồng ý",
  "2. Hạn chế xử lý dữ liệu",
  "3. Xem và chỉnh sửa dữ liệu",
  "4. Xóa dữ liệu",
  "5. Phản đối xử lý dữ liệu",
  "6. Yêu cầu cung cấp dữ liệu",
  "7. Yêu cầu bảo vệ dữ liệu",
];

const REDACTED_STARS = [
  "****************",
  "****************",
  "*******************",
  "**********",
  "****************",
  "*******************",
  "****************",
];

function renderAct5PrivacyRightsFrame(ctx, timeSec) {
  // Full soft pink gradient screen backdrop (matching REF 19.20, 20.50, 22.50, 24.20)
  const bgGrad = ctx.createLinearGradient(0, 0, 0, SCREEN_H);
  bgGrad.addColorStop(0, "#F8BBD9");
  bgGrad.addColorStop(0.28, "#FCE2F0");
  bgGrad.addColorStop(0.70, "#F9CBE2");
  bgGrad.addColorStop(1, "#F6AED2");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);

  // Accordion expands from 1 item -> 7 items across t_rel = 0.68s..1.48s (~19.60-20.40s global)
  const expandT = easeInOutCubic((timeSec - 0.68) / 0.80);
  const visibleRowsFloat = 1 + expandT * 6;

  // Smoothly transition card layout from tilted showcase (t <= 2.40s -> aligned to REF 20.50s)
  // into frontal popout alignment (t >= 3.20s -> aligned to REF 24.20s & ACT5_ROW1_UV/ROW7_UV).
  const settleT = easeInOutCubic((timeSec - 2.40) / 0.80);
  const lerp = (a, b) => a + (b - a) * settleT;

  const cardX = Math.round(SCREEN_W * ACT5_ROW1_UV[0]); // 18
  const cardW = Math.round(SCREEN_W * ACT5_ROW1_UV[2]); // 504
  const finalRow1Y = Math.round(SCREEN_H * ACT5_ROW1_UV[1]); // 374
  const finalRowH = Math.round(SCREEN_H * 0.0615); // 72px spacing (row 1..7 matches REF 24.20s)

  const headerY = Math.round(lerp(148, 198));
  const headerH = Math.round(lerp(140, 176));
  const row1Y = Math.round(lerp(288, finalRow1Y));
  const rowH = lerp(74, finalRowH);

  const listH = Math.round(visibleRowsFloat * rowH);
  const totalCardH = (row1Y - headerY) + listH;

  // Unified rounded white card
  fillRoundRect(ctx, cardX, headerY, cardW, totalCardH + 10, 24, "#FFFFFF");

  // Pink gradient header banner
  const hGrad = ctx.createLinearGradient(cardX, headerY, cardX + cardW, headerY + headerH);
  hGrad.addColorStop(0, "#F258A4");
  hGrad.addColorStop(1, PINK_PRIMARY);
  fillRoundRect(ctx, cardX, headerY, cardW, headerH, 24, hGrad);
  ctx.fillStyle = hGrad;
  ctx.fillRect(cardX, headerY + headerH - 22, cardW, 22);

  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 29px ${uiFontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("Quyền của bạn", cardX + 26, headerY + Math.round(headerH * 0.22));
  ctx.fillText("với dữ liệu cá nhân", cardX + 26, headerY + Math.round(headerH * 0.22) + 38);

  // Header white padlock (closed throughout, matching REF 19.20, 20.50, 24.20)
  drawSmallPadlock(ctx, cardX + cardW - 56, headerY + Math.round(headerH * 0.52), 54, 1.0, "#FFFFFF");

  // Clipped accordion rows region
  ctx.save();
  roundRectPath(ctx, cardX, row1Y, cardW, listH + 4, 0);
  ctx.clip();

  for (let i = 0; i < 7; i++) {
    const ry = row1Y + i * rowH;
    if (ry > row1Y + listH + 2) break;

    const rowReveal = i === 0 ? 1 : clamp01(visibleRowsFloat - i);
    const cascadeStart = 3.22 + i * 0.032;
    const isRedactedBase = timeSec >= cascadeStart + 0.02;

    const activePopout1 = i === 0 && timeSec >= 3.30;
    const activePopout7 = i === 6 && timeSec >= 4.86;
    const showStars = isRedactedBase && !activePopout1 && !activePopout7;
    const lockClosed = (activePopout1 || activePopout7)
      ? 0.0
      : easeOutCubic((timeSec - cascadeStart) / 0.14);

    ctx.save();
    ctx.globalAlpha = rowReveal;
    fillRoundRect(ctx, cardX + 2, ry + 1, cardW - 4, rowH - 2, 14, "#FFFFFF");
    if (i > 0) {
      ctx.fillStyle = "#EFE9ED";
      ctx.fillRect(cardX + 20, ry, cardW - 40, 1.2);
    }

    ctx.fillStyle = INK_DARK;
    ctx.font = `${showStars ? 700 : 600} 21px ${uiFontFamily}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const displayText = showStars ? REDACTED_STARS[i] : PRIVACY_RIGHTS[i];
    ctx.fillText(displayText, cardX + 24, ry + rowH * 0.5);

    drawSmallPadlock(
      ctx,
      cardX + cardW - 40,
      ry + rowH * 0.5,
      34,
      lockClosed,
      lockClosed > 0.5 ? PINK_DEEP : PINK_PRIMARY,
    );
    ctx.restore();
  }
  ctx.restore();

  // Pink CTA button smoothly tracks below the accordion (lands at REF y=1244 at 20.50s and y=1240 at 24.20s)
  const ctaGap = Math.round(lerp(24, 34));
  const ctaY = Math.min(922, headerY + totalCardH + ctaGap);
  const ctaGrad = ctx.createLinearGradient(cardX, ctaY, cardX + cardW, ctaY);
  ctaGrad.addColorStop(0, "#EE479A");
  ctaGrad.addColorStop(1, PINK_PRIMARY);
  fillRoundRect(ctx, cardX, ctaY, cardW, 72, 16, ctaGrad);

  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 23px ${uiFontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("Gửi yêu cầu ngay", cardX + cardW * 0.5, ctaY + 36);
}

/**
 * Generates clean procedural vertical studio backdrop JPEG (720x1280) matching the
 * exact measured luminance curve of REF Acts 3-6 (pure white top -> soft gray lower half).
 */
async function generateStudioBackdropJpg(outPath) {
  const w = 720;
  const h = 1280;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, "#FFFFFF");
  grad.addColorStop(0.295, "#FFFFFF");
  grad.addColorStop(0.328, "#FCFCFC");
  grad.addColorStop(0.406, "#F4F4F4");
  grad.addColorStop(0.500, "#EBEBEB");
  grad.addColorStop(0.625, "#DDDDDD");
  grad.addColorStop(0.765, "#D8D8D8");
  grad.addColorStop(1.0, "#D8D8D8");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  await writeFile(outPath, canvas.toBuffer("image/jpeg", 98));
  return outPath;
}

/**
 * Generates tightly cropped thick-geometric white stacked `mo` / `mo` wordmark on transparent
 * background, pixel-matched to REF `29.20s` proportions (aspect 137:129, ultra-bold
 * rounded filled `m` + thick circular donut `o`).
 */
async function generateWordmarkPng(outPath) {
  const w = 411;
  const h = 387;
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, w, h);

  const drawFatMoRow = (originY) => {
    ctx.save();
    ctx.fillStyle = "#FFFFFF";

    const stemW = 48;
    const gap = 25;
    const x0 = 4;
    const topY = originY + 2;
    const hGlyph = 176;
    const botY = topY + hGlyph;
    const legR = 14;

    const mMid1 = x0 + stemW * 0.5;
    const mMid2 = mMid1 + stemW + gap;
    const mMid3 = mMid2 + stemW + gap;
    const archRadius = (stemW + gap) * 0.5;
    const archCenterY = topY + archRadius + stemW * 0.5;

    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = stemW;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    ctx.beginPath();
    ctx.moveTo(mMid1, botY - stemW * 0.5);
    ctx.lineTo(mMid1, archCenterY);
    ctx.arc((mMid1 + mMid2) * 0.5, archCenterY, archRadius, Math.PI, 0, false);
    ctx.lineTo(mMid2, botY - stemW * 0.5);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(mMid2, archCenterY);
    ctx.arc((mMid2 + mMid3) * 0.5, archCenterY, archRadius, Math.PI, 0, false);
    ctx.lineTo(mMid3, botY - stemW * 0.5);
    ctx.stroke();

    fillRoundRect(ctx, mMid1 - stemW * 0.5, botY - stemW * 0.68, stemW, stemW * 0.68, legR, "#FFFFFF");
    fillRoundRect(ctx, mMid2 - stemW * 0.5, botY - stemW * 0.68, stemW, stemW * 0.68, legR, "#FFFFFF");
    fillRoundRect(ctx, mMid3 - stemW * 0.5, botY - stemW * 0.68, stemW, stemW * 0.68, legR, "#FFFFFF");

    // Fat circular donut "o" aligned vertically with "m"
    const oOuterR = 86;
    const oInnerR = 31;
    const oCx = w - oOuterR - 4;
    const oCy = topY + hGlyph * 0.5 + 1;
    ctx.beginPath();
    ctx.arc(oCx, oCy, oOuterR, 0, Math.PI * 2, false);
    ctx.arc(oCx, oCy, oInnerR, 0, Math.PI * 2, true);
    ctx.fill("evenodd");
    ctx.restore();
  };

  drawFatMoRow(2);
  drawFatMoRow(206);

  await writeFile(outPath, canvas.toBuffer("image/png"));
  return outPath;
}

export async function generateUiScreens(options = {}) {
  const outDir = path.resolve(options.outDir ?? OUT_DIR);
  await mkdir(outDir, { recursive: true });

  const fontInfo = await registerUiFonts(options.fontPaths, outDir);

  const act3Path = path.join(outDir, "act3-security-hub.mp4");
  const act4Path = path.join(outDir, "act4-data-center.mp4");
  const act5Path = path.join(outDir, "act5-privacy-rights.mp4");
  const logoPath = path.join(outDir, "momo-logo.png");
  const studioBackdropPath = path.join(outDir, "studio-backdrop.jpg");

  const [act3, act4, act5] = await Promise.all([
    encodeCanvasClip(act3Path, 4.32, renderAct3SecurityHubFrame),
    encodeCanvasClip(act4Path, 3.60, renderAct4DataCenterFrame),
    encodeCanvasClip(act5Path, 6.36, renderAct5PrivacyRightsFrame),
  ]);
  await Promise.all([
    generateWordmarkPng(logoPath),
    generateStudioBackdropJpg(studioBackdropPath),
  ]);

  return {
    outDir,
    act3Path: act3.outputPath,
    act4Path: act4.outputPath,
    act5Path: act5.outputPath,
    logoPath,
    studioBackdropPath,
    uiFontFamily: fontInfo.uiFontFamily,
    loadedUiFonts: fontInfo.loadedPaths,
    frames: {
      act3: act3.totalFrames,
      act4: act4.totalFrames,
      act5: act5.totalFrames,
    },
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  generateUiScreens()
    .then((res) => {
      console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
