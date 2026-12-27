# vita-mockup-3d (`v4.0.0`)

CPU-only 3-step 3D device mockup commercial video renderer built in Rust (WebAssembly SIMD `v128`) and TypeScript for GPU-free sandboxes such as Vita Dream (Linux ARM64, 2 vCPU).

## 3-Track Pure-Primitive Quickstart (`v4.0.0`)

[Agent skill](./skills/vita-video-director/SKILL.md) | [Text index](./llms.txt) | [Playbook](./AGENT_GUIDE.md)

| Track | Best For | Workflow |
| :--- | :--- | :--- |
| **Track D: Adaptive Story Grammar** | Raw screen recordings (`.mp4` / `.mov`), hotspot-bound commercials | `preflight` -> `grammars` -> `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` -> `compose-from-app <clip.mp4> --style <style> --camera-pack <camera> --text-pack <text> --fx-pack <fx> --aspect 9:16 --out scene.v1.json` (or omit axes for `resolveAdaptiveStoryAxes`) -> `critique --strict` -> `contact-sheet` -> `render` |
| **Track A: Manual Multi-Act Ad** | Custom multi-act app commercials, 10-25s storytelling | `preflight` -> `analyze-app <clip.mp4> --out app-map.png` -> `guide storytelling-and-copy` -> `compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out v1.json` -> `validate --critique --strict` -> `contact-sheet` -> `render` |
| **Track C: Hybrid Footage + 3D Demo** | Real photos/Diffusion hook + 3D app feature demos + voiceover | `inspect` every input -> `analyze-app --deep` -> `analyze-voice` / `align-voice --audio` -> `kind: "footage"` + `kind: "device"` with `probe --uv-grid` -> `validate --critique --strict` -> `contact-sheet` -> `render` |

**Zero-Hint Intent Routing:** When given `[UI screen recording + real product/context photos + logo]` in a short prompt (even without naming "Diffusion" or "voiceover"), agents automatically install via `curl` -> local `.tgz`, run `inspect` on every input (`likelyOpaqueCard` / `hasTransparentPixels` / `recommendedLogoAction`), run `analyze-app --deep`, generate 1 cohesive VO + `analyze-voice`/`align-voice --audio` (since Vita Dream Sandbox `transcribe_audio` omits `words[]`), 1 focused Diffusion hook/closing, and 1 BGM, and compose purely from UI hotspots and primitives.

**Reference Asset Fidelity:** Never silently censor, erase, or distort authentic brand or partner logos or real product/vehicle details in reference photos (for example, Green SM vehicles are VinFast cars, so preserve authentic VinFast emblems and steering wheel details). Auto-clean only OS screen-capture noise on phone recordings (`screenPatchRects` + `cleanEndSec`). For optional cosmetic elements (such as foreign license plates or corner editorial watermarks), keep them intact and provide a concise post-delivery optional suggestion.

## AI Agent Quickstart (Read First)

Do not grep `dist/schema.d.ts` or write manual `ffmpeg`/`PIL` frame-check or alpha-check scripts. Use the built-in CLI loop directly (read [AGENT_GUIDE.md](./AGENT_GUIDE.md) for full details):

| Step | Command | Purpose |
| :--- | :--- | :--- |
| 1. Setup & Hygiene | `npx vita-mockup-3d preflight` / `inspect <file>` / `schema` | Verify runtime, check still-image logo hygiene (`recommendedLogoAction`), print compact JSON schema |
| 2. Dissect & Compose | `npx vita-mockup-3d analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` then `compose-from-app <clip.mp4> --out scene.v1.json` | Detect hotspots, `cleanEndSec`, and status-bar pills; auto-adapt 4 axes via `resolveAdaptiveStoryAxes` |
| 3. Voice & Timing | `npx vita-mockup-3d analyze-voice vo.wav` & `align-voice transcript.json --audio vo.wav --scene scene.v1.json --out scene.v1.aligned.json` | `silencedetect` beat alignment when `transcribe_audio` omits `words[]` |
| 4. Check & Inspect | `npx vita-mockup-3d validate scene.v1.json --critique --strict` & `probe --scene scene.v1.json --time 2.5 --uv-grid --out probe.png` | Print `timelineSummary`, catch timing/contrast/audio/logo/monotony issues, inspect 1 Full HD frame (`< 1s`) |
| 5. Sheet, Render & Diff | `contact-sheet` -> `render` / `diff-scene v1.json v2.json` / `compare a.mp4 b.mp4 --out cmp.png --diff-mask` | `render` auto-runs `critique` before encoding (`--skip-critique` to override) |

## Core 3-Step Architecture (`v4.0.0`)

`vita-mockup-3d` separates rendering into three cache-aware steps so screen swaps, background tweaks, copy edits, per-shot scrims, transitions, and music changes never re-render 3D geometry unnecessarily:

1. **Step 1 (3D Body, Lighting & Projection, Cached):** Reuses prepared Rust `Scene` and baked shadow textures inside `MockupSession`. Supports `schemaVersion: "2.0"` multi-shot storyboards (`shots[]` up to `32`, `kind: "device"`, zero-cost `kind: "graphic"`, and `kind: "footage"`), multi-device layers (`shot.devices[]`, 1-4 devices sorted by `zIndex`), `transitionTimingMode: "overlap"` (default) vs `"preserve_total"` (pads `shot[i].frameCount` by `nextShot.transitionIn.overlapFrames` so `outputDurationSec === sum(baseFrameCounts)/fps`), normalized `viewport` camera solving, `framing`, `focusRect`, `beatSync`, 6 lighting presets plus spherical lights, 4x RGSS MSAA screen masks, and 3x3 planar homographies in RAM/disk LRU cache.
2. **Step 2 (Linear Screen Composite, Pass-2 FX & Backgrounds, Cached):** Trims and normalizes VFR/CFR screen clips (`screenSegment`), applies Pass-2 `screenPatchRects` (`mode: "edge_sample"` / `"solid"`), `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`, linear-light clamped anisotropic filtering, per-device optical bokeh (`blurKeyframes`, `opacityKeyframes`), backgrounds with `backgroundOrbs[]`, and commits an intermediate MP4 (`Step2Cache`) sharing the global disk LRU budget.
3. **Step 3 (Kinetic Typography, Per-Shot Scrims, Transitions & 48 kHz Audio):** Dynamically loads `@napi-rs/canvas`, renders Vietnamese typography presets (`editorial_clean`, `minimal_keynote`, `editorial_serif`, `bold_campaign`), shot-relative `localStartSec`/`localEndSec` overlay windows, per-shot `shot.edgeScrims` (frameless typography with `textShadow: true` on footage, explicit `[]` on bright 3D shots), `highlightSweep.direction` (`"left_to_right"` \| `"right_to_left"`), `odometer.digitHeightFactor` (`[0.8, 2.0]`) and `odometer.staggerPerDigit` (`[0, 0.5]`), `callout_pointer`, `lens_magnifier`, `route_trace`, `pulse_beacon`, `ui_popout`, `donut_chart`, `counter`, `motion_asset`, transitions, and FFmpeg audio mixing (`clipAudio`, `bgm`, `voiceover` with `ducking`, up to `32` `sfx[]` cues, and `normalizeLoudness: true` forcing `-14 LUFS` at `48 kHz` stereo).

`critiqueScene` returns `timelineSummary` alongside v4.0.0 checks: `OVERLAY_OUTSIDE_SHOT_WINDOW` (`error`), `FOOTAGE_TEXT_NO_CONTRAST_GUARD` (`warning`), `AUDIO_EXCEEDS_VIDEO_DURATION` (`warning`), and `OPAQUE_LOGO_ON_COLORED_BG` (`warning`).

Full backwards compatibility is preserved for `schemaVersion: "1.0"` scenes and v1 APIs.

## Requirements

- Node.js `>= 20.0.0` with WebAssembly SIMD support.
- `ffmpeg` and `ffprobe` available in `PATH` (FFmpeg 5.1+ with `-fps_mode cfr`).
- Optional `@napi-rs/canvas` `>= 1.0.0` (peer dependency, preinstalled in Vita Dream Sandbox via `NODE_PATH`) for Step 3 overlays and safe-zone guides.
- No GPU, Chromium, or C/C++/Rust toolchain required at runtime.

## Installation

Standard install:

```bash
npm install vita-mockup-3d
```

Restricted sandboxes (`EALLOWREMOTE` requires `curl` -> local `.tgz`; never run bare `npm install https://...`):

```bash
curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v4.0.0/vita-mockup-3d-4.0.0.tgz
npm install --no-audit --no-fund ./vita-mockup-3d.tgz
rm -f ./vita-mockup-3d.tgz
```

## CLI Quick Start

```bash
# 1. Verify runtime, WASM SIMD, FFmpeg, Canvas fonts, and bundled assets
npx vita-mockup-3d preflight

# 2. List bundled devices, lighting/typography presets, recipes, grammars, and guides
npx vita-mockup-3d devices
npx vita-mockup-3d grammars
npx vita-mockup-3d guide storytelling-and-copy

# 3. Inspect every input (video metadata + still-image logo hygiene) and deep-analyze recordings
npx vita-mockup-3d inspect ./logo.png
npx vita-mockup-3d analyze-app ./recording.mp4 --deep --heatmap ./ui-heatmap.png

# 4. Compose adaptively from measured UI hotspots (resolveAdaptiveStoryAxes when flags omitted)
npx vita-mockup-3d compose-from-app ./recording.mp4 --style <style> --camera-pack <camera> --text-pack <text> --fx-pack <fx> --aspect 9:16 --out ./scene.v1.json

# 5. Align voiceover when transcribe_audio omits word timestamps
npx vita-mockup-3d analyze-voice ./vo.wav
npx vita-mockup-3d align-voice ./transcript.json --audio ./vo.wav --scene ./scene.v1.json --out ./scene.v1.aligned.json

# 6. Validate strictly (prints timelineSummary), render contact sheet, and encode MP4
npx vita-mockup-3d validate ./scene.v1.aligned.json --critique --strict --safe-zone tiktok
npx vita-mockup-3d contact-sheet --scene ./scene.v1.aligned.json --out ./sheet.png --safe-zone tiktok
npx vita-mockup-3d render --scene ./scene.v1.aligned.json --out ./draft.mp4 --draft
npx vita-mockup-3d render --scene ./scene.v1.aligned.json --out ./final.mp4

# 7. Visual Self-Correction & Benchmarks
npx vita-mockup-3d analyze-ref ./reference.mp4 --out ./ref-storyboard.png
npx vita-mockup-3d probe --scene ./scene.v1.aligned.json --time 3.2 --uv-grid --out ./probe.png
npx vita-mockup-3d diff-scene ./scene.v1.json ./scene.v2.json
npx vita-mockup-3d compare ./v1.mp4 ./v2.mp4 --out ./compare.png --diff-mask
npx vita-mockup-3d bench --v2 --duration 8
```

## Programmatic API

```ts
import {
  critiqueScene,
  getRecipeTemplate,
  preflight,
  readGuideTopic,
  renderContactSheet,
  renderVideo,
} from "vita-mockup-3d";

const check = await preflight();
if (!check.ok) throw new Error(check.errors.join("; "));

const lightingGuide = await readGuideTopic("lighting");
const scene = getRecipeTemplate("fintech_trust");
scene.screenClip = { path: "./recording.mp4", keepAudio: false };

const report = await critiqueScene({ scene, safeZone: "tiktok" });
if (!report.ok) console.log(report.issues, report.timelineSummary);

await renderContactSheet({ scene, outputPath: "./out/sheet.png", safeZone: "tiktok" });
const video = await renderVideo({ scene, outputPath: "./out/final.mp4" });
```

## Runtime Configuration (`VITA_*` Env Vars)

| Env Variable | Default | Purpose |
| :--- | :--- | :--- |
| `VITA_MSAA_SAMPLES` | `4` | Step 1 MSAA samples (`4` for 4x RGSS MSAA, `1` for fast draft). |
| `VITA_ANISO_MAX_TAPS` | `8` | Maximum anisotropic taps in Step 2 (`1` disables anisotropy for A/B tests). |
| `VITA_TILE_SIZE` | `32` | Rasterizer tile size in pixels (`8` to `128`). |
| `VITA_WORKER_COUNT` | `min(cpus, 8)` | Worker threads used for parallel Step 1 rendering. |
| `VITA_GLASS_REFLECTION` | `0.04` | Default optical clear-glass reflection intensity over the screen. |
| `VITA_CACHE_DIR` | `<cwd>/.cache/vita-mockup-3d` | Shared root directory for Step 1 and Step 2 caches (outside `node_modules`). |
| `VITA_MAX_CACHE_RAM_BYTES` | `536870912` | Max bytes kept in Step 1 RAM LRU cache (`512 MiB`). |
| `VITA_MAX_CACHE_DISK_BYTES` | `402653184` | Shared max disk bytes across Step 1 and Step 2 caches (`384 MiB`). |
| `VITA_STEP2_CACHE` | `true` | Enables lightweight Step 2 intermediate MP4 cache for fast Step 3 edits. |
| `VITA_STEP2_CACHE_CRF` | `15` | H.264 CRF used for Step 2 intermediate cache MP4 (`10` to `23`). |
| `VITA_DRAFT_SCALE` | `0.5` | Resolution scale factor used when `--draft` is enabled (`0.25` to `1.0`). |
| `VITA_MIN_SCREEN_PX` | `320` | Projected screen width threshold for readability warnings. |
| `VITA_VIDEO_CRF` | `20` | Final H.264 x264 CRF quality factor. |
| `VITA_VIDEO_PRESET` | `veryfast` | H.264 x264 encoding preset. |

## Bundled Assets, Benchmarks & Licenses

- Default device: `iphone-15-pro-max` in calibrated **Black Titanium (realistic finish)**.
- Linux ARM64 2-vCPU benchmark report: [BENCHMARK_ARM64.md](./BENCHMARK_ARM64.md).
- AI Agent operational playbook: [AGENT_GUIDE.md](./AGENT_GUIDE.md).
- Package code (`src/`, `bindings/`, `core/`): MIT License ([LICENSE](./LICENSE)).
- Bundled 3D device model (`assets/models/iphone-15-pro-max.glb`): CC BY 4.0 ([CREDITS.md](./CREDITS.md)).
