#!/usr/bin/env node
/**
 * Generates the 3 Motion-UI screen clips (540x1170, 25fps) and transparent
 * white stacked wordmark (`momo-logo.png`) using `@napi-rs/canvas` piped
 * directly to FFmpeg rawvideo stdin (ZERO temporary PNG files!).
 */

import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const OUT_DIR = path.join(REPO_ROOT, "test", "out", "momo-repro");

export const SCREEN_W = 540;
export const SCREEN_H = 1170;
export const SCREEN_FPS = 25;

// Exact UV rects matching the drawn layout for ui_popout & tap_ripple bindings.
export const ACT3_POPOUT_UV = [0.49, 0.455, 0.255, 0.145];
export const ACT4_ROW6_UV = [0.04, 0.676, 0.92, 0.068];
export const ACT5_ROW1_UV = [0.05, 0.252, 0.90, 0.080];
export const ACT5_ROW7_UV = [0.05, 0.734, 0.90, 0.080];

const FONT_FAMILY = '"Segoe UI", "Arial", sans-serif';
const PINK_PRIMARY = "#F5388A";
const PINK_DEEP = "#D82475";
const INK_DARK = "#1C212D";
const INK_MUTED = "#687082";
const SKELETON_GRAY = "#DCDDE2";
const SKELETON_LIGHT = "#EAEBF0";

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
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - size * 0.3, cy - size * 0.55);
  ctx.lineTo(cx + size * 0.35, cy);
  ctx.lineTo(cx - size * 0.3, cy + size * 0.55);
  ctx.stroke();
  ctx.restore();
}

function drawSmallPadlock(ctx, cx, cy, size, closedRatio, color) {
  const s = size;
  const bodyW = s * 0.72;
  const bodyH = s * 0.54;
  const bodyX = cx - bodyW * 0.5;
  const bodyY = cy - bodyH * 0.16;

  ctx.save();
  // Shackle
  const shackleR = bodyW * 0.31;
  const openLift = (1 - closedRatio) * s * 0.16;
  const openShift = (1 - closedRatio) * s * 0.14;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2.6, s * 0.11);
  ctx.lineCap = "round";
  ctx.beginPath();
  const shackleCx = cx + openShift;
  const shackleTopY = bodyY - s * 0.04 - openLift;
  ctx.arc(shackleCx, shackleTopY, shackleR, Math.PI, 0, false);
  ctx.lineTo(shackleCx + shackleR, bodyY + s * 0.05);
  if (closedRatio > 0.05) {
    ctx.moveTo(shackleCx - shackleR, shackleTopY);
    ctx.lineTo(shackleCx - shackleR, bodyY + s * 0.05 * closedRatio);
  }
  ctx.stroke();

  // Body
  fillRoundRect(ctx, bodyX, bodyY, bodyW, bodyH, s * 0.14, color);

  // Keyhole notch
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.arc(cx, bodyY + bodyH * 0.44, s * 0.075, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(cx - s * 0.032, bodyY + bodyH * 0.46, s * 0.064, bodyH * 0.26);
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
    ctx.lineWidth = Math.max(2, s * 0.08);
    ctx.stroke();
  }
  ctx.strokeStyle = fillColor ? "#FFFFFF" : strokeColor || PINK_PRIMARY;
  ctx.lineWidth = Math.max(2.2, s * 0.1);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(cx - s * 0.18, cy + s * 0.02);
  ctx.lineTo(cx - s * 0.03, cy + s * 0.17);
  ctx.lineTo(cx + s * 0.2, cy - s * 0.13);
  ctx.stroke();
  ctx.restore();
}

function drawTopPinkBackdrop(ctx, heightPx) {
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, SCREEN_W, SCREEN_H);
  const grad = ctx.createLinearGradient(0, 0, 0, heightPx);
  grad.addColorStop(0, "#FFC2DD");
  grad.addColorStop(0.58, "#FFE6F2");
  grad.addColorStop(1, "#FFFFFF");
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
  ctx.strokeStyle = "#2A3040";
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (idx === 0) {
    // User + gear badge ("Cài đặt tài khoản")
    ctx.beginPath();
    ctx.arc(cx, cy - 8, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + 16, 15, Math.PI * 1.12, Math.PI * 1.88);
    ctx.stroke();
    ctx.strokeStyle = PINK_PRIMARY;
    ctx.beginPath();
    ctx.arc(cx + 14, cy + 10, 5.5, 0, Math.PI * 2);
    ctx.stroke();
  } else if (idx === 1) {
    // Card / wallet ("Thanh toán và liên kết")
    strokeRoundRect(ctx, cx - 19, cy - 13, 38, 26, 6, "#2A3040", 2.6);
    ctx.beginPath();
    ctx.moveTo(cx - 19, cy - 3);
    ctx.lineTo(cx + 19, cy - 3);
    ctx.stroke();
    fillRoundRect(ctx, cx + 4, cy + 3, 10, 5, 2, PINK_PRIMARY);
  } else if (idx === 2) {
    // Personal data ID card ("Quản lý dữ liệu cá nhân")
    strokeRoundRect(ctx, cx - 20, cy - 14, 40, 28, 6, "#1C212D", 2.8);
    ctx.beginPath();
    ctx.arc(cx - 8, cy - 3, 5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 14, cy + 8);
    ctx.quadraticCurveTo(cx - 8, cy + 3, cx - 2, cy + 8);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx + 3, cy - 5);
    ctx.lineTo(cx + 14, cy - 5);
    ctx.moveTo(cx + 3, cy + 2);
    ctx.lineTo(cx + 14, cy + 2);
    ctx.moveTo(cx + 3, cy + 8);
    ctx.lineTo(cx + 11, cy + 8);
    ctx.stroke();
  } else {
    // Anti-scam shield ("Chống lừa đảo")
    drawShieldCheckIcon(ctx, cx, cy, 34, "#2A3040", null);
  }
  ctx.restore();
}

function renderAct3SecurityHubFrame(ctx, timeSec) {
  drawTopPinkBackdrop(ctx, 290);

  // Clean grey skeleton profile header card (matching frames 00:11-00:14)
  fillRoundRect(ctx, 28, 210, 484, 152, 22, "#F6F6F8");
  fillRoundRect(ctx, 44, 228, 106, 114, 14, SKELETON_GRAY);
  fillRoundRect(ctx, 168, 236, 250, 24, 8, SKELETON_GRAY);
  fillRoundRect(ctx, 168, 276, 198, 20, 8, SKELETON_LIGHT);
  fillRoundRect(ctx, 168, 310, 146, 20, 8, SKELETON_LIGHT);

  // Section header: "Bảo mật tài khoản >" + "An toàn" green pill
  ctx.fillStyle = INK_DARK;
  ctx.font = `700 28px ${FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Bảo mật tài khoản", 28, 422);
  drawChevronRight(ctx, 282, 423, 14, "#4B5563");

  // Green "An toàn" pill badge
  fillRoundRect(ctx, 376, 402, 136, 40, 20, "#E7F9EE");
  drawShieldCheckIcon(ctx, 402, 422, 22, null, "#18A957");
  ctx.fillStyle = "#128A47";
  ctx.font = `700 18px ${FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.fillText("An toàn", 420, 423);

  // Subtitle
  ctx.fillStyle = INK_MUTED;
  ctx.font = `400 19px ${FONT_FAMILY}`;
  ctx.fillText("Bạn được MoMo bảo vệ khi sử dụng", 28, 464);

  // 4-column feature icons row (Col 3 is exactly ACT3_POPOUT_UV = [0.49, 0.455, 0.255, 0.145], ~138x170 compact squircle)
  const tileY = Math.round(SCREEN_H * ACT3_POPOUT_UV[1]); // 532
  const tileH = Math.round(SCREEN_H * ACT3_POPOUT_UV[3]); // 170
  const labels = [
    ["Cài đặt", "tài khoản"],
    ["Thanh toán", "và liên kết"],
    ["Quản lý dữ", "liệu cá nhân"],
    ["Chống lừa", "đảo"],
  ];
  const colStarts = [18, 142, Math.round(SCREEN_W * ACT3_POPOUT_UV[0]), 404];
  const colWidths = [118, 118, Math.round(SCREEN_W * ACT3_POPOUT_UV[2]), 118];

  const highlightPulse = 0.04 * Math.sin(timeSec * 3.0);
  for (let i = 0; i < 4; i++) {
    const x = colStarts[i];
    const w = colWidths[i];
    const cx = x + w * 0.5;
    if (i === 2) {
      // Crisp white compact squircle card backing on Col 3 so perspective_match popout extracts cleanly
      fillRoundRect(ctx, x, tileY, w, tileH, 22, "#FFFFFF");
      strokeRoundRect(ctx, x + 1, tileY + 1, w - 2, tileH - 2, 21, "#ECEEF3", 1.5);
    }
    fillRoundRect(ctx, cx - 30, tileY + 20, 60, 60, 18, i === 2 ? `rgba(255, 240, 247, ${(0.88 + highlightPulse).toFixed(2)})` : "#F5F6FA");
    drawSecurityIcon(ctx, i, cx, tileY + 50);

    ctx.fillStyle = INK_DARK;
    ctx.font = `${i === 2 ? 600 : 500} 17px ${FONT_FAMILY}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(labels[i][0], cx, tileY + 96);
    ctx.fillText(labels[i][1], cx, tileY + 120);
  }

  // Info banner card: "An toàn khi dùng MoMo" (sits cleanly below compact tileY + tileH = 702)
  fillRoundRect(ctx, 26, 748, 488, 198, 22, "#EEF4FF");
  strokeRoundRect(ctx, 26, 748, 488, 198, 22, "#DCE7FC", 1.5);
  ctx.fillStyle = INK_DARK;
  ctx.font = `700 22px ${FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("An toàn khi dùng MoMo", 50, 776);

  ctx.fillStyle = "#4B5563";
  ctx.font = `400 18px ${FONT_FAMILY}`;
  ctx.fillText("MoMo với nhiều công cụ bảo mật đang nỗ lực để bảo", 50, 816);
  ctx.fillText("vệ bạn.", 50, 846);

  ctx.fillStyle = "#2563EB";
  ctx.font = `700 20px ${FONT_FAMILY}`;
  ctx.textAlign = "right";
  ctx.fillText("Tìm hiểu", 490, 894);

  // Subtle bottom skeleton hint
  fillRoundRect(ctx, 28, 976, 484, 82, 18, "#F5F6FA");
  fillRoundRect(ctx, 48, 998, 220, 16, 6, SKELETON_GRAY);
  fillRoundRect(ctx, 48, 1024, 340, 14, 6, SKELETON_LIGHT);
}

function renderAct4DataCenterFrame(ctx, timeSec) {
  drawTopPinkBackdrop(ctx, 220);

  // Navigation bar
  ctx.save();
  ctx.strokeStyle = INK_DARK;
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(46, 134);
  ctx.lineTo(30, 134);
  ctx.moveTo(38, 125);
  ctx.lineTo(29, 134);
  ctx.lineTo(38, 143);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = INK_DARK;
  ctx.font = `700 25px ${FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("Trung tâm dữ liệu cá nhân", 66, 134);

  // Commitment card: "MoMo cam kết"
  fillRoundRect(ctx, 26, 192, 488, 228, 20, "#FFFFFF");
  strokeRoundRect(ctx, 26, 192, 488, 228, 20, "#EBDCEB", 2);
  // Subtle top accent band inside card
  const cardGrad = ctx.createLinearGradient(26, 192, 514, 192);
  cardGrad.addColorStop(0, "#FFF1F7");
  cardGrad.addColorStop(1, "#F3EEFF");
  fillRoundRect(ctx, 28, 194, 484, 64, 18, cardGrad);

  drawShieldCheckIcon(ctx, 64, 226, 30, null, "#6D4AFF");
  ctx.fillStyle = INK_DARK;
  ctx.font = `700 22px ${FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText("MoMo cam kết", 92, 226);

  const drawBulletCheck = (bx, by) => {
    ctx.save();
    ctx.strokeStyle = "#6D4AFF";
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(bx - 6, by + 1);
    ctx.lineTo(bx - 1, by + 6);
    ctx.lineTo(bx + 7, by - 5);
    ctx.stroke();
    ctx.restore();
  };

  ctx.fillStyle = "#3B4252";
  ctx.font = `400 18px ${FONT_FAMILY}`;
  ctx.textBaseline = "top";
  drawBulletCheck(56, 286);
  ctx.fillText("Bảo vệ dữ liệu cá nhân của bạn theo quy định của", 78, 276);
  ctx.fillText("pháp luật", 78, 302);

  drawBulletCheck(56, 354);
  ctx.fillText("Bạn luôn có quyền kiểm soát dữ liệu của mình", 78, 344);

  // List card with 6 items (Row 6 matches ACT4_ROW6_UV = [0.04, 0.676, 0.92, 0.068])
  const rows = [
    "Chính sách quyền riêng tư",
    "Cam kết của MoMo",
    "Dữ liệu bạn cung cấp cho MoMo",
    "Mục đích MoMo sử dụng dữ liệu",
    "Các bên được MoMo chia sẻ dữ liệu",
    "Quyền của bạn với dữ liệu cá nhân",
  ];
  const rowX = Math.round(SCREEN_W * ACT4_ROW6_UV[0]); // 22
  const rowW = Math.round(SCREEN_W * ACT4_ROW6_UV[2]); // 497
  const rowH = Math.round(SCREEN_H * ACT4_ROW6_UV[3]); // 80
  const row6Y = Math.round(SCREEN_H * ACT4_ROW6_UV[1]); // 791
  const listTopY = row6Y - rowH * 5; // 391 -> shift slightly below commitment card:
  // Ensure list sits cleanly right under commitment card (rowH=74 -> listTopY=421, row6Y=791)
  const itemH = 74;
  const firstY = row6Y - itemH * 5; // 421 -> right below commitment card (y=420)!

  fillRoundRect(ctx, rowX, firstY, rowW, itemH * 5 + rowH, 20, "#FFFFFF");
  strokeRoundRect(ctx, rowX, firstY, rowW, itemH * 5 + rowH, 20, "#ECEEF3", 1.5);

  const pressShade = timeSec > 2.95 ? 0.05 : 0;
  for (let i = 0; i < rows.length; i++) {
    const ry = i < 5 ? firstY + i * itemH : row6Y;
    const rh = i < 5 ? itemH : rowH;
    if (i === 5) {
      fillRoundRect(ctx, rowX, ry, rowW, rh, 18, pressShade > 0 ? "#F8FAFC" : "#FFFFFF");
    }
    if (i > 0) {
      ctx.fillStyle = "#F0F2F6";
      ctx.fillRect(rowX + 20, ry, rowW - 40, 1.5);
    }
    ctx.fillStyle = INK_DARK;
    ctx.font = `${i === 5 ? 600 : 500} 20px ${FONT_FAMILY}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(rows[i], rowX + 22, ry + rh * 0.5);
    drawChevronRight(ctx, rowX + rowW - 26, ry + rh * 0.5, 13, "#64748B");
  }

  // Bottom grey skeleton placeholder rows
  const skelStartY = row6Y + rowH + 22;
  for (let k = 0; k < 3; k++) {
    const sy = skelStartY + k * 76;
    fillRoundRect(ctx, 26, sy, 488, 60, 14, "#F5F6FA");
    fillRoundRect(ctx, 48, sy + 20, 260 - k * 34, 18, 6, SKELETON_GRAY);
  }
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

function renderAct5PrivacyRightsFrame(ctx, timeSec) {
  drawTopPinkBackdrop(ctx, 260);

  // Accordion expands from 1 item -> 7 items over t_rel = 0.83s..1.83s (~19.75-20.75s global)
  const expandT = easeInOutCubic((timeSec - 0.83) / 1.0);
  const visibleRowsFloat = 1 + expandT * 6;

  // Row geometry synced directly to ACT5_ROW1_UV and ACT5_ROW7_UV
  const cardX = Math.round(SCREEN_W * ACT5_ROW1_UV[0]); // 27
  const cardW = Math.round(SCREEN_W * ACT5_ROW1_UV[2]); // 486
  const row1Y = Math.round(SCREEN_H * ACT5_ROW1_UV[1]); // 295
  const rowH = Math.round(SCREEN_H * ACT5_ROW1_UV[3]); // 94
  const headerH = 148;
  const headerY = row1Y - headerH; // 147

  const listH = Math.round(visibleRowsFloat * rowH);
  const totalCardH = headerH + listH;

  // Soft white card body
  fillRoundRect(ctx, cardX, headerY, cardW, totalCardH + 14, 26, "#FFFFFF");
  strokeRoundRect(ctx, cardX, headerY, cardW, totalCardH + 14, 26, "#F3DCE8", 2);

  // Pink gradient header banner
  const hGrad = ctx.createLinearGradient(cardX, headerY, cardX + cardW, headerY + headerH);
  hGrad.addColorStop(0, "#FF69AE");
  hGrad.addColorStop(1, PINK_PRIMARY);
  fillRoundRect(ctx, cardX, headerY, cardW, headerH, 24, hGrad);
  // Square off bottom corners of header banner seamlessly
  ctx.fillStyle = hGrad;
  ctx.fillRect(cardX, headerY + headerH - 22, cardW, 22);

  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 28px ${FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText("Quyền của bạn", cardX + 26, headerY + 34);
  ctx.fillText("với dữ liệu cá nhân", cardX + 26, headerY + 72);

  // Header white padlock icon snapping closed right when items lock (~3.10s)
  const headerLockClosed = easeOutCubic((timeSec - 3.08) / 0.2);
  drawSmallPadlock(ctx, cardX + cardW - 56, headerY + 76, 56, headerLockClosed, "#FFFFFF");

  // Clipped accordion rows region
  ctx.save();
  roundRectPath(ctx, cardX, row1Y, cardW, listH + 4, 0);
  ctx.clip();

  for (let i = 0; i < 7; i++) {
    const ry = row1Y + i * rowH;
    if (ry > row1Y + listH + 2) break;

    const rowReveal = i === 0 ? 1 : clamp01(visibleRowsFloat - i);
    // Cascade redaction + padlock snap closed across t_rel = 3.08s..3.33s (~22.00-22.25s global)
    const cascadeStart = 3.08 + i * 0.036;
    const lockClosed = easeOutCubic((timeSec - cascadeStart) / 0.14);
    const isRedactedBase = timeSec >= cascadeStart + 0.02;

    // Popout-sync reveal: Row 1 reveals readable text cleanly once Popout 1 lifts (3.31s),
    // Row 7 reveals readable text cleanly once Popout 7 lifts (4.48s), while all 7 locks stay shut
    // and rows 2-6 stay redacted as "****************".
    const revealForPopout1 = i === 0 && timeSec >= 3.31;
    const revealForPopout7 = i === 6 && timeSec >= 4.48;
    const showStars = isRedactedBase && !revealForPopout1 && !revealForPopout7;

    ctx.save();
    ctx.globalAlpha = rowReveal;
    fillRoundRect(ctx, cardX + 2, ry + 2, cardW - 4, rowH - 4, 16, "#FFFFFF");
    if (i > 0) {
      ctx.fillStyle = "#F1E8EE";
      ctx.fillRect(cardX + 22, ry, cardW - 44, 1.5);
    }

    ctx.fillStyle = INK_DARK;
    ctx.font = `${showStars ? 700 : 600} 21px ${FONT_FAMILY}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const displayText = showStars ? "****************" : PRIVACY_RIGHTS[i];
    ctx.fillText(displayText, cardX + 26, ry + rowH * 0.5);

    drawSmallPadlock(
      ctx,
      cardX + cardW - 42,
      ry + rowH * 0.5,
      36,
      lockClosed,
      lockClosed > 0.5 ? PINK_DEEP : PINK_PRIMARY,
    );
    ctx.restore();
  }
  ctx.restore();

  // Pink CTA button slides down smoothly below the accordion
  const ctaY = Math.min(1060, headerY + totalCardH + 34);
  const ctaGrad = ctx.createLinearGradient(cardX, ctaY, cardX + cardW, ctaY);
  ctaGrad.addColorStop(0, "#FF4E9D");
  ctaGrad.addColorStop(1, PINK_PRIMARY);
  fillRoundRect(ctx, cardX, ctaY, cardW, 74, 20, ctaGrad);

  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 24px ${FONT_FAMILY}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("Gửi yêu cầu ngay", cardX + cardW * 0.5, ctaY + 37);
}

/**
 * Generates clean white stacked geometric `mo` / `mo` wordmark on transparent background.
 */
async function generateWordmarkPng(outPath) {
  const size = 360;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, size, size);

  const drawMoRow = (originY) => {
    ctx.save();
    ctx.strokeStyle = "#FFFFFF";
    ctx.fillStyle = "#FFFFFF";
    ctx.lineWidth = 28;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Geometric lowercase rounded "m"
    const mLeft = 48;
    const archR = 30;
    const topY = originY + 36;
    const botY = originY + 108;

    ctx.beginPath();
    ctx.moveTo(mLeft, botY);
    ctx.lineTo(mLeft, topY);
    ctx.arc(mLeft + archR, topY, archR, Math.PI, 0, false);
    ctx.lineTo(mLeft + archR * 2, botY);
    ctx.moveTo(mLeft + archR * 2, topY);
    ctx.arc(mLeft + archR * 3, topY, archR, Math.PI, 0, false);
    ctx.lineTo(mLeft + archR * 4, botY);
    ctx.stroke();

    // Geometric circular "o"
    const oCx = 258;
    const oCy = originY + 66;
    const oR = 42;
    ctx.beginPath();
    ctx.arc(oCx, oCy, oR, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  };

  drawMoRow(40);
  drawMoRow(188);

  await writeFile(outPath, canvas.toBuffer("image/png"));
  return outPath;
}

export async function generateUiScreens(options = {}) {
  const outDir = path.resolve(options.outDir ?? OUT_DIR);
  await mkdir(outDir, { recursive: true });

  const act3Path = path.join(outDir, "act3-security-hub.mp4");
  const act4Path = path.join(outDir, "act4-data-center.mp4");
  const act5Path = path.join(outDir, "act5-privacy-rights.mp4");
  const logoPath = path.join(outDir, "momo-logo.png");

  const [act3, act4, act5] = await Promise.all([
    encodeCanvasClip(act3Path, 4.32, renderAct3SecurityHubFrame),
    encodeCanvasClip(act4Path, 3.60, renderAct4DataCenterFrame),
    encodeCanvasClip(act5Path, 6.36, renderAct5PrivacyRightsFrame),
  ]);
  await generateWordmarkPng(logoPath);

  return {
    outDir,
    act3Path: act3.outputPath,
    act4Path: act4.outputPath,
    act5Path: act5.outputPath,
    logoPath,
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
