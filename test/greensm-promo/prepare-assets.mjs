/**
 * Stage B Asset Preparation for the Flagship Green SM Commercial Promo (1080x1920 @ 30fps, 30.00s).
 *
 * Responsibilities:
 * 1. Reconstruct a studio-grade 1200x420 RGBA transparent PNG logo (`greensm-logo-hd.png`)
 *    faithfully matching `greensm-logo-ref.png` (2x supersampled 2400x840 -> 1200x420 vector Bezier
 *    turquoise V-wing `#27C4CB` + yellow inner swoosh `#FFC400` + bold geometric `GREEN` `#27C4CB`
 *    & `SM` `#FFC400` with zero white box or halo), plus a dark-teal (`#031E29`) QC composite.
 * 2. Prepare constant-30fps CFR H.264 UI segment clips from `ui-recording.mp4` using frame-exact
 *    PTS `trim` + `setpts` + `fps=30` filtergraphs (eliminating VFR jitter and Control Center bleed):
 *    - `act2-options.mp4`: `15.2s–21.2s` (6.00s, 180f)
 *    - `act3-care.mp4`: `22.0s–25.8s` (3.80s, 114f)
 *    - `act4-modes-stitched.mp4`: `27.8s–29.4s` + `32.2s–37.6s` (7.00s, 210f)
 *    - `act5-green-co2.mp4`: `37.9s–41.4s` (3.50s, 105f, strictly < 41.5s, zero Control Center)
 * 3. Download/cache SIL OFL Vietnamese `.ttf` fonts (`Be Vietnam Pro` / `Plus Jakarta Sans`)
 *    into `tempDir/fonts` with verified `@napi-rs/canvas` registration and clean local fallback.
 */

import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE_ROOT = path.resolve(__dirname, "..", "..");

export const BRAND_TURQUOISE_HEX = "#27C4CB";
export const BRAND_YELLOW_HEX = "#FFC400";
export const DARK_TEAL_PREVIEW_HEX = "#031E29";

const GOOGLE_FONTS_SOURCES = [
  {
    family: "Plus Jakarta Sans",
    fileName: "PlusJakartaSans-ExtraBold.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/plusjakartasans/PlusJakartaSans%5Bwght%5D.ttf",
  },
  {
    family: "Be Vietnam Pro",
    fileName: "BeVietnamPro-Bold.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/bevietnampro/BeVietnamPro-Bold.ttf",
  },
  {
    family: "Be Vietnam Pro Medium",
    fileName: "BeVietnamPro-SemiBold.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/bevietnampro/BeVietnamPro-SemiBold.ttf",
  },
];

const WINDOWS_FALLBACK_FONTS = [
  {
    family: "Segoe UI Bold",
    path: "C:\\Windows\\Fonts\\segoeuib.ttf",
  },
  {
    family: "Segoe UI Semibold",
    path: "C:\\Windows\\Fonts\\seguisb.ttf",
  },
];

async function fileExistsNonEmpty(filePath) {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

/**
 * Draws the exact Green SM vector emblem & geometric wordmark in the `[0..232] x [0..81]`
 * reference coordinate space, scaled and centered into the target canvas.
 */
function drawGreenSmVectorMark(ctx, canvasW, canvasH) {
  // Reference ink bbox in 232x81 is x=[25.5..190.5] (w=165.0), y=[21.0..61.5] (h=40.5)
  const refCenterX = 108.0;
  const refCenterY = 41.25;
  const scale = Math.min((canvasW * 0.88) / 165.0, (canvasH * 0.66) / 40.5);

  ctx.save();
  ctx.translate(canvasW * 0.5, canvasH * 0.5);
  ctx.scale(scale, scale);
  ctx.translate(-refCenterX, -refCenterY);

  // 1. Turquoise V-Wing (#27C4CB)
  ctx.fillStyle = BRAND_TURQUOISE_HEX;
  ctx.beginPath();
  // Upper-left sharp wingtip -> flat top -> curved inner left wall into V-notch
  ctx.moveTo(25.5, 31.3);
  ctx.lineTo(35.2, 31.3);
  ctx.bezierCurveTo(41.6, 31.4, 46.2, 36.2, 49.4, 46.4);
  ctx.lineTo(50.3, 48.0);
  // Inner right V-wall climbing beneath the yellow swoosh up to top crest
  ctx.bezierCurveTo(54.8, 41.5, 59.8, 31.2, 65.4, 24.8);
  ctx.bezierCurveTo(68.0, 22.0, 70.4, 21.0, 72.6, 21.0);
  // Top-right flat crest to sharp right wingtip
  ctx.lineTo(90.8, 21.0);
  // Outer right sweeping wing contour down to rounded V-vertex
  ctx.bezierCurveTo(83.4, 22.8, 77.6, 27.0, 73.0, 33.8);
  ctx.bezierCurveTo(68.4, 40.8, 64.2, 48.8, 59.5, 55.2);
  ctx.bezierCurveTo(55.6, 60.4, 52.6, 61.4, 49.0, 61.4);
  ctx.bezierCurveTo(45.1, 61.4, 41.6, 59.2, 37.3, 52.3);
  // Step around the yellow swoosh notch back onto the left wing's outer curve
  ctx.lineTo(40.1, 49.6);
  ctx.bezierCurveTo(37.4, 42.6, 33.5, 35.0, 25.5, 31.3);
  ctx.closePath();
  ctx.fill();

  // 2. Yellow Inner Swoosh (#FFC400)
  ctx.fillStyle = BRAND_YELLOW_HEX;
  ctx.beginPath();
  ctx.moveTo(33.3, 48.8);
  // Upper concave valley -> horizontal-tangent taper into top crest of right wing
  ctx.bezierCurveTo(39.4, 49.6, 45.2, 49.4, 49.3, 46.8);
  ctx.bezierCurveTo(54.2, 42.0, 59.0, 31.3, 64.6, 25.0);
  ctx.bezierCurveTo(67.6, 21.7, 70.3, 21.0, 73.2, 21.0);
  // Lower parallel swoosh edge sweeping back down and out to sharp left tail
  ctx.bezierCurveTo(70.1, 22.1, 67.2, 24.8, 63.9, 29.3);
  ctx.bezierCurveTo(59.7, 35.3, 56.1, 43.3, 51.7, 48.7);
  ctx.bezierCurveTo(47.3, 53.0, 39.2, 53.2, 33.3, 48.8);
  ctx.closePath();
  ctx.fill();

  // 3. Bold Geometric Wordmark: "GREEN" (#27C4CB) + "SM" (#FFC400)
  // Cap band: yTop = 44.8, yBot = 61.3 (capH = 16.5), stem = 4.2, bar = 3.45
  const yTop = 44.8;
  const yBot = 61.3;
  const capH = yBot - yTop; // 16.5
  const yMid = (yTop + yBot) * 0.5; // 53.05
  const stem = 4.2;
  const bar = 3.45;

  ctx.fillStyle = BRAND_TURQUOISE_HEX;

  // --- 'G' (x in [72.6..89.4], single seamless closed geometric G contour) ---
  {
    const cx = 81.15;
    const cy = yMid;
    const rxOut = 8.45;
    const ryOut = 8.52;
    const rxIn = 4.25;
    const ryIn = 4.85;
    const openTopRad = -0.62;
    const chinOuterRad = 0.22;
    const spurRightX = cx + rxOut * Math.cos(chinOuterRad);
    const barTopY = 52.15;
    const barBotY = 55.45;

    ctx.beginPath();
    ctx.moveTo(81.1, barTopY);
    ctx.lineTo(spurRightX, barTopY);
    ctx.lineTo(spurRightX, cy + ryOut * Math.sin(chinOuterRad));
    ctx.ellipse(cx, cy, rxOut, ryOut, 0, chinOuterRad, Math.PI * 2 + openTopRad, false);
    ctx.lineTo(cx + rxIn * Math.cos(openTopRad), cy + ryIn * Math.sin(openTopRad));
    ctx.ellipse(cx, cy, rxIn, ryIn, 0, openTopRad, 0.52, true);
    ctx.lineTo(cx + rxIn * Math.cos(0.52), barBotY);
    ctx.lineTo(81.1, barBotY);
    ctx.closePath();
    ctx.fill();
  }

  // --- 'R' (x in [91.2..105.4]) ---
  {
    const x0 = 91.2;
    const bowlH = 10.6;
    const bowlR = bowlH * 0.5;
    const bowlCenterX = 99.5;
    const bowlCy = yTop + bowlR;

    ctx.beginPath();
    ctx.moveTo(x0, yTop);
    ctx.lineTo(bowlCenterX, yTop);
    ctx.arc(bowlCenterX, bowlCy, bowlR, -Math.PI / 2, Math.PI / 2, false);
    ctx.lineTo(99.25, yTop + bowlH);
    ctx.lineTo(105.45, yBot);
    ctx.lineTo(100.5, yBot);
    ctx.lineTo(95.25, yTop + bowlH);
    ctx.lineTo(x0 + stem, yTop + bowlH);
    ctx.lineTo(x0 + stem, yBot);
    ctx.lineTo(x0, yBot);
    ctx.closePath();

    const inTop = yTop + bar;
    const inBot = yTop + bowlH - bar;
    const inR = (inBot - inTop) * 0.5;
    const inCy = (inTop + inBot) * 0.5;
    const inCx = 99.1;
    ctx.moveTo(x0 + stem, inTop);
    ctx.lineTo(x0 + stem, inBot);
    ctx.lineTo(inCx, inBot);
    ctx.arc(inCx, inCy, inR, Math.PI / 2, -Math.PI / 2, true);
    ctx.closePath();
    ctx.fill("evenodd");
  }

  const drawLetterE = (x0, w) => {
    ctx.fillRect(x0, yTop, stem, capH);
    ctx.fillRect(x0, yTop, w, bar);
    ctx.fillRect(x0, yMid - bar * 0.5, w * 0.88, bar);
    ctx.fillRect(x0, yBot - bar, w, bar);
  };

  // --- 'E' #1 (x in [107.2..119.6]) & 'E' #2 (x in [121.8..134.2]) ---
  drawLetterE(107.2, 12.4);
  drawLetterE(121.8, 12.4);

  // --- 'N' (x in [136.5..152.1]) ---
  {
    const x0 = 136.5;
    const x1 = 152.1;
    ctx.beginPath();
    ctx.moveTo(x0, yBot);
    ctx.lineTo(x0, yTop);
    ctx.lineTo(x0 + 4.05, yTop);
    ctx.lineTo(x1 - stem, yBot - 6.3);
    ctx.lineTo(x1 - stem, yTop);
    ctx.lineTo(x1, yTop);
    ctx.lineTo(x1, yBot);
    ctx.lineTo(x1 - 4.05, yBot);
    ctx.lineTo(x0 + stem, yTop + 6.3);
    ctx.lineTo(x0 + stem, yBot);
    ctx.closePath();
    ctx.fill();
  }

  // 4. "SM" in Brand Yellow (#FFC400) — matched heavy geometric weight to "GREEN"
  ctx.fillStyle = BRAND_YELLOW_HEX;

  // --- 'S' (x in [156.2..171.0]) ---
  {
    ctx.beginPath();
    ctx.moveTo(170.55, 47.45);
    ctx.bezierCurveTo(168.55, 45.25, 165.85, 44.42, 162.85, 44.42);
    ctx.bezierCurveTo(158.35, 44.42, 156.25, 46.75, 156.25, 49.65);
    ctx.bezierCurveTo(156.25, 53.0, 158.95, 54.2, 162.85, 54.92);
    ctx.bezierCurveTo(165.45, 55.4, 166.45, 55.92, 166.45, 56.82);
    ctx.bezierCurveTo(166.45, 57.78, 165.3, 58.25, 163.35, 58.25);
    ctx.bezierCurveTo(160.95, 58.25, 158.95, 57.42, 157.55, 56.18);
    ctx.lineTo(155.55, 59.35);
    ctx.bezierCurveTo(157.6, 61.0, 160.45, 61.72, 163.55, 61.72);
    ctx.bezierCurveTo(168.45, 61.72, 171.15, 59.42, 171.15, 56.28);
    ctx.bezierCurveTo(171.15, 52.88, 168.45, 51.6, 164.2, 50.85);
    ctx.bezierCurveTo(161.65, 50.4, 160.85, 49.92, 160.85, 49.08);
    ctx.bezierCurveTo(160.85, 48.22, 161.85, 47.74, 163.55, 47.74);
    ctx.bezierCurveTo(165.55, 47.74, 167.25, 48.35, 168.6, 49.45);
    ctx.closePath();
    ctx.fill();
  }

  // --- 'M' (x in [172.8..190.5]) ---
  {
    const x0 = 172.8;
    const x1 = 190.5;
    const xm = (x0 + x1) * 0.5;
    ctx.beginPath();
    ctx.moveTo(x0, yBot);
    ctx.lineTo(x0, yTop);
    ctx.lineTo(x0 + 4.55, yTop);
    ctx.lineTo(xm, 52.95);
    ctx.lineTo(x1 - 4.55, yTop);
    ctx.lineTo(x1, yTop);
    ctx.lineTo(x1, yBot);
    ctx.lineTo(x1 - 4.2, yBot);
    ctx.lineTo(x1 - 4.2, yTop + 6.6);
    ctx.lineTo(xm + 1.65, 58.05);
    ctx.lineTo(xm - 1.65, 58.05);
    ctx.lineTo(x0 + 4.2, yTop + 6.6);
    ctx.lineTo(x0 + 4.2, yBot);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Reconstructs `greensm-logo-hd.png` (`1200x420`, RGBA, 2x supersampled from `2400x840`)
 * and verifies alpha purity (zero white background box or halo) plus dark-teal preview.
 */
export async function reconstructGreenSmLogoHd({
  refLogoPath,
  outputPath,
  darkPreviewPath,
  comparisonPreviewPath,
}) {
  await access(refLogoPath);
  const targetW = 1200;
  const targetH = 420;
  const superW = targetW * 2;
  const superH = targetH * 2;

  const superCanvas = createCanvas(superW, superH);
  const superCtx = superCanvas.getContext("2d");
  superCtx.clearRect(0, 0, superW, superH);
  drawGreenSmVectorMark(superCtx, superW, superH);

  const hdCanvas = createCanvas(targetW, targetH);
  const hdCtx = hdCanvas.getContext("2d");
  hdCtx.clearRect(0, 0, targetW, targetH);
  hdCtx.imageSmoothingEnabled = true;
  hdCtx.imageSmoothingQuality = "high";
  hdCtx.drawImage(superCanvas, 0, 0, targetW, targetH);

  // Verify corner transparency and zero white halo pixels on semi-transparent boundary
  const imgData = hdCtx.getImageData(0, 0, targetW, targetH).data;
  assert.equal(imgData[3], 0, "Top-left corner of greensm-logo-hd.png must be 100% transparent");
  let whiteHaloCount = 0;
  let opaqueTurquoiseCount = 0;
  let opaqueYellowCount = 0;
  for (let i = 0; i < imgData.length; i += 4) {
    const r = imgData[i];
    const g = imgData[i + 1];
    const b = imgData[i + 2];
    const a = imgData[i + 3];
    if (a > 0 && r > 235 && g > 235 && b > 235) {
      whiteHaloCount += 1;
    }
    if (a >= 240 && r < 80 && g > 175 && b > 180) {
      opaqueTurquoiseCount += 1;
    }
    if (a >= 240 && r > 230 && g > 175 && b < 40) {
      opaqueYellowCount += 1;
    }
  }
  assert.equal(whiteHaloCount, 0, `Expected 0 white halo pixels in greensm-logo-hd.png, got ${whiteHaloCount}`);
  assert.ok(opaqueTurquoiseCount > 25000, `Expected rich turquoise coverage, got ${opaqueTurquoiseCount}`);
  assert.ok(opaqueYellowCount > 9000, `Expected rich yellow coverage, got ${opaqueYellowCount}`);

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, hdCanvas.toBuffer("image/png"));

  if (darkPreviewPath) {
    const darkCanvas = createCanvas(targetW, targetH);
    const darkCtx = darkCanvas.getContext("2d");
    darkCtx.fillStyle = DARK_TEAL_PREVIEW_HEX;
    darkCtx.fillRect(0, 0, targetW, targetH);
    darkCtx.drawImage(hdCanvas, 0, 0);
    await mkdir(path.dirname(darkPreviewPath), { recursive: true });
    await writeFile(darkPreviewPath, darkCanvas.toBuffer("image/png"));
  }

  if (comparisonPreviewPath) {
    const refImg = await loadImage(refLogoPath);
    const cmpCanvas = createCanvas(targetW, targetH * 2);
    const cmpCtx = cmpCanvas.getContext("2d");
    // Top half: reference scaled on white
    cmpCtx.fillStyle = "#FFFFFF";
    cmpCtx.fillRect(0, 0, targetW, targetH);
    cmpCtx.drawImage(refImg, 0, 0, targetW, targetH);
    // Bottom half: reconstructed HD logo on white for direct geometry comparison
    cmpCtx.fillStyle = "#FFFFFF";
    cmpCtx.fillRect(0, targetH, targetW, targetH);
    cmpCtx.drawImage(hdCanvas, 0, targetH);
    await mkdir(path.dirname(comparisonPreviewPath), { recursive: true });
    await writeFile(comparisonPreviewPath, cmpCanvas.toBuffer("image/png"));
  }

  return {
    outputPath,
    width: targetW,
    height: targetH,
    whiteHaloCount,
    opaqueTurquoiseCount,
    opaqueYellowCount,
  };
}

async function probeVideoClip(mp4Path) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    mp4Path,
  ]);
  const parsed = JSON.parse(stdout);
  const vStream = parsed.streams.find((s) => s.codec_type === "video");
  assert.ok(vStream, `Expected video stream in ${mp4Path}`);
  return {
    width: Number(vStream.width),
    height: Number(vStream.height),
    rFrameRate: String(vStream.r_frame_rate),
    avgFrameRate: String(vStream.avg_frame_rate),
    nbFrames: Number(vStream.nb_frames),
    durationSec: Number(parsed.format.duration ?? vStream.duration),
    pixFmt: String(vStream.pix_fmt),
    codec: String(vStream.codec_name),
  };
}

/**
 * Prepares constant-30fps CFR H.264 UI segments inside `segmentsDir` using exact PTS filtergraphs.
 */
export async function prepareUiSegments({ uiRecordingPath, segmentsDir }) {
  await access(uiRecordingPath);
  await mkdir(segmentsDir, { recursive: true });

  const specs = [
    {
      key: "act2Options",
      fileName: "act2-options.mp4",
      expectedDurationSec: 6.0,
      filterComplex: "[0:v]trim=start=15.2:end=21.2,setpts=PTS-STARTPTS,fps=30[v]",
    },
    {
      key: "act3Care",
      fileName: "act3-care.mp4",
      expectedDurationSec: 3.8,
      filterComplex: "[0:v]trim=start=22.0:end=25.8,setpts=PTS-STARTPTS,fps=30[v]",
    },
    {
      key: "act4ModesStitched",
      fileName: "act4-modes-stitched.mp4",
      expectedDurationSec: 7.0,
      filterComplex:
        "[0:v]trim=start=27.8:end=29.4,setpts=PTS-STARTPTS,fps=30[v0];" +
        "[0:v]trim=start=32.2:end=37.6,setpts=PTS-STARTPTS,fps=30[v1];" +
        "[v0][v1]concat=n=2:v=1:a=0[v]",
    },
    {
      key: "act5GreenCo2",
      fileName: "act5-green-co2.mp4",
      expectedDurationSec: 3.5,
      filterComplex: "[0:v]trim=start=37.9:end=41.4,setpts=PTS-STARTPTS,fps=30[v]",
    },
  ];

  const outPaths = {};
  const probes = {};

  for (const spec of specs) {
    const outMp4 = path.join(segmentsDir, spec.fileName);
    await execFileAsync(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        uiRecordingPath,
        "-filter_complex",
        spec.filterComplex,
        "-map",
        "[v]",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "14",
        "-pix_fmt",
        "yuv420p",
        "-an",
        "-movflags",
        "+faststart",
        outMp4,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    const info = await probeVideoClip(outMp4);
    assert.equal(info.width, 720, `${spec.fileName} width must stay 720`);
    assert.equal(info.height, 1556, `${spec.fileName} height must stay 1556`);
    assert.equal(info.rFrameRate, "30/1", `${spec.fileName} r_frame_rate must be 30/1 CFR`);
    assert.equal(info.avgFrameRate, "30/1", `${spec.fileName} avg_frame_rate must be 30/1 CFR`);
    assert.equal(info.pixFmt, "yuv420p", `${spec.fileName} pix_fmt must be yuv420p`);
    assert.ok(
      Math.abs(info.durationSec - spec.expectedDurationSec) <= 0.08,
      `${spec.fileName} duration expected ~${spec.expectedDurationSec}s, got ${info.durationSec}s`,
    );
    outPaths[spec.key] = outMp4;
    probes[spec.key] = info;
  }

  return { paths: outPaths, probes };
}

/**
 * Downloads/caches SIL OFL Vietnamese `.ttf` fonts into `fontsDir` and verifies
 * registration in `@napi-rs/canvas`, falling back cleanly to Windows `Segoe UI` `.ttf` if offline.
 */
export async function ensureVietnameseFonts({ fontsDir }) {
  await mkdir(fontsDir, { recursive: true });
  const resolved = [];

  for (const src of GOOGLE_FONTS_SOURCES) {
    const destPath = path.join(fontsDir, src.fileName);
    let ready = await fileExistsNonEmpty(destPath);
    if (!ready) {
      try {
        const res = await fetch(src.url, { signal: AbortSignal.timeout(12000) });
        if (res.ok) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.byteLength > 10000) {
            await writeFile(destPath, bytes);
            ready = true;
          }
        }
      } catch {
        ready = false;
      }
    }
    if (ready) {
      const reg = GlobalFonts.registerFromPath(destPath, src.family);
      if (reg !== null && reg !== undefined) {
        resolved.push({ family: src.family, path: destPath, source: "google_fonts_ofl" });
      }
    }
  }

  if (resolved.length === 0) {
    for (const fb of WINDOWS_FALLBACK_FONTS) {
      if (await fileExistsNonEmpty(fb.path)) {
        const reg = GlobalFonts.registerFromPath(fb.path, fb.family);
        if (reg !== null && reg !== undefined) {
          resolved.push({ family: fb.family, path: fb.path, source: "windows_system_fallback" });
        }
      }
    }
  }

  assert.ok(resolved.length > 0, "At least one Vietnamese-capable TTF font must be registered");
  const displayFont =
    resolved.find((f) => f.family === "Plus Jakarta Sans") ??
    resolved.find((f) => f.family === "Be Vietnam Pro") ??
    resolved[0];
  const bodyFont =
    resolved.find((f) => f.family === "Be Vietnam Pro") ??
    resolved.find((f) => f.family === "Be Vietnam Pro Medium") ??
    displayFont;

  return {
    displayFont,
    bodyFont,
    allRegistered: resolved,
  };
}

/**
 * Full Stage B asset preparation entrypoint.
 */
export async function prepareGreenSmAssets({
  assetsDir = path.resolve(WORKTREE_ROOT, "..", "..", "..", "greensm-assets"),
  tempDir = path.join(WORKTREE_ROOT, ".tmp-T6"),
  durableAssetsDir,
  logoOutputPath,
} = {}) {
  const refLogoPath = path.join(assetsDir, "greensm-logo-ref.png");
  const uiRecordingPath = path.join(assetsDir, "ui-recording.mp4");
  const diffusionHookPath = path.join(assetsDir, "diffusion-hook.mp4");
  const voiceoverPath = path.join(assetsDir, "voiceover.mp3");
  const bgmPath = path.join(assetsDir, "bgm.mp3");

  await Promise.all([
    access(refLogoPath),
    access(uiRecordingPath),
    access(diffusionHookPath),
    access(voiceoverPath),
    access(bgmPath),
  ]);

  const finalLogoPath = logoOutputPath ?? path.join(tempDir, "logo", "greensm-logo-hd.png");
  const darkPreviewPath = path.join(tempDir, "logo", "greensm-logo-dark-preview.png");
  const comparisonPreviewPath = path.join(tempDir, "logo", "greensm-logo-vs-ref.png");
  const segmentsDir = durableAssetsDir
    ? path.join(durableAssetsDir, "segments")
    : path.join(tempDir, "segments");
  const fontsDir = durableAssetsDir
    ? path.join(durableAssetsDir, "fonts")
    : path.join(tempDir, "fonts");

  const [logoReport, segmentsReport, fontsReport] = await Promise.all([
    reconstructGreenSmLogoHd({
      refLogoPath,
      outputPath: finalLogoPath,
      darkPreviewPath,
      comparisonPreviewPath,
    }),
    prepareUiSegments({
      uiRecordingPath,
      segmentsDir,
    }),
    ensureVietnameseFonts({
      fontsDir,
    }),
  ]);

  return {
    assetsDir,
    tempDir,
    logoPath: finalLogoPath,
    darkPreviewPath,
    comparisonPreviewPath,
    logoReport,
    segments: segmentsReport.paths,
    segmentProbes: segmentsReport.probes,
    fonts: fontsReport,
    rawAssets: {
      diffusionHookPath,
      voiceoverPath,
      bgmPath,
      uiRecordingPath,
      refLogoPath,
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  prepareGreenSmAssets()
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exitCode = 1;
    });
}
