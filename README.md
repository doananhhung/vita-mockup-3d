# vita-mockup-3d

CPU-only 3-step 3D device mockup commercial video renderer built in Rust (WebAssembly SIMD `v128`) and TypeScript for GPU-free sandboxes such as Vita Dream (Linux ARM64, 2 vCPU).

## 2-Track Quickstart (`v2.6.0`)

[Browse 15 AI Director storyboards](./assets/director/gallery.jpg) | [Agent skill](./skills/vita-video-director/SKILL.md) | [Text index](./llms.txt) | [Playbook](./AGENT_GUIDE.md)

| Track | Best For | Workflow |
| :--- | :--- | :--- |
| **Track A: Multi-Act App Ad** | Screen recordings (`.mp4` / `.mov`), 10-25s storytelling commercials | `preflight` -> `analyze-app clip.mp4 --out app-map.png` -> `guide storytelling-and-copy` -> `compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out v1.json` -> `validate --critique` -> `contact-sheet` -> `render` |
| **Track B: AI Director Storyboard** | Static screenshots (`.png` / `.jpg`), fast 8s `--eco` promos | `preflight` -> `templates --query notes` -> `story --template notes --screen shot.png [--eco] --out v1.json` -> `validate --critique` -> `contact-sheet` -> `render` |

Try a quick Track B silent demo from a built checkout (replace `--demo` with one `--screen FILE` per input; `--eco` locks single-phone poses for fast composite reuse):

```sh
node dist/cli.js templates --query notes
node dist/cli.js story --template notes --demo --out notes-demo.json
node dist/cli.js validate notes-demo.json --critique
node dist/cli.js render --scene notes-demo.json --draft --out draft.mp4
```

## AI Agent Quickstart (Read First)

Do not grep `dist/schema.d.ts` or write manual `ffmpeg`/`PIL` frame-inspection scripts. Use the built-in CLI loop directly (read [AGENT_GUIDE.md](./AGENT_GUIDE.md) for full details):

| Step | Command | Purpose |
| :--- | :--- | :--- |
| 1. Setup & Schema | `npx vita-mockup-3d preflight` / `npx vita-mockup-3d schema` | Verify runtime and print the compact JSON schema (`< 80` lines) |
| 2. Dissect & Start | `npx vita-mockup-3d analyze-app clip.mp4 --out app-map.png` then `compose --theme midnight_dark --blueprint launch_multi_act --aspect 9:16 --out scene.v1.json` | Map UI segments/activity/palette from the app clip (or `analyze-ref` for a reference video) and scaffold a multi-act scene |
| 3. Check & Inspect | `npx vita-mockup-3d validate scene.v1.json --critique` & `probe --scene scene.v1.json --time 2.5 --out probe.png` | Catch overlaps/contrast (`0` errors) and inspect 1 Full HD frame with `0.1-0.9` coordinate grid (`< 1s`) |
| 4. Sheet & Render | `npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.png` then `render --scene scene.v1.json --out final.mp4` | `render` auto-runs `critique` before encoding (`--skip-critique` to override) |
| 5. Before/After QA | `npx vita-mockup-3d diff-scene v1.json v2.json` & `compare a.mp4 b.mp4 --out cmp.png --diff-mask` | Verify targeted edits side-by-side with SSIM and pixel diff heatmap |

## Core 3-Step Architecture (`v2.6.0`)

`vita-mockup-3d` separates rendering into three cache-aware steps so screen swaps, background tweaks, copy edits, transitions, and music changes never re-render 3D geometry unnecessarily:

1. **Step 1 (3D Body, Lighting & Projection, Cached):** Reuses prepared Rust `Scene` and baked shadow textures across frames inside `MockupSession`. Supports `schemaVersion: "2.0"` multi-shot storyboards (`shots[]` up to `32`, `kind: "device"` or zero-cost `kind: "graphic"`), multi-device layers (`shot.devices[]`, 1-4 devices sorted by `zIndex`), normalized `viewport` camera solving, `framing`, `focusRect`, `beatSync`, 6 calibrated studio lighting presets plus spherical custom lights, exact 4x RGSS MSAA screen masks, and 3x3 planar homographies stored per device in RAM/disk LRU cache.
2. **Step 2 (Linear Screen Composite, DOF & Backgrounds, Cached):** Trims and normalizes VFR/CFR screen clips in source time (`screenSegment`), filters UI pixels in linear light via clamped anisotropic filtering without ACES tone-mapping distortion, applies per-device optical premultiplied bokeh curves (`blurKeyframes`, `opacityKeyframes`), composites over `transparent`, `solid`, `linear_gradient`, `radial_gradient`, `mesh_gradient`, or `image` backgrounds layered with ambient `backgroundOrbs[]`, and commits a lightweight intermediate MP4 (`Step2Cache`) sharing the global disk LRU budget.
3. **Step 3 (Kinetic Typography, Data Graphics, Transitions & Audio):** Dynamically loads `@napi-rs/canvas` (reusing Sandbox `NODE_PATH` installations), renders anti-slop Vietnamese typography (`editorial_clean`, `minimal_keynote`, `editorial_serif`, `bold_campaign`), 2D keyframes (`OverlayKeyframe2D`), `char_blur_in` / `word_stagger` / `blur_in` / `spring_pop`, animated `donut_chart`, hero `counter` (`fontSizePx <= 420`, `staggerSec`), wide iOS `callout` cards (`minWidthRatio`, `metaRightText`), logos with `glow`, `edgeScrims`, and 7 `xfade` shot transitions in a single FFmpeg pass with zero temporary PNGs on disk, while mixing `clipAudio`, `bgm`, `voiceover` (with automatic `sidechaincompress` ducking), and up to `32` `sfx[]` cues.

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

Restricted sandboxes (`EALLOWREMOTE`):

```bash
curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v2.6.0/vita-mockup-3d-2.6.0.tgz
npm install --no-audit --no-fund ./vita-mockup-3d.tgz
rm -f ./vita-mockup-3d.tgz
```

## CLI Quick Start

```bash
# 1. Verify runtime, WASM SIMD, FFmpeg, Canvas fonts, and bundled assets
npx vita-mockup-3d preflight

# 2. List bundled devices, lighting/typography presets, recipes, and guide topics
npx vita-mockup-3d devices

# 3. Read concise domain theory by topic (8 topics: workflow | storytelling-and-copy | lighting | camera-and-shots | color-and-background | typography | audio-and-music | recipes)
npx vita-mockup-3d guide storytelling-and-copy

# 4. Inspect a screen recording (technical metadata + functional segments/activity/palette)
npx vita-mockup-3d inspect ./recording.mp4
npx vita-mockup-3d analyze-app ./recording.mp4 --out ./app-map.png

# 5. Validate schema AND run aesthetic critique with platform safe-zone checks
npx vita-mockup-3d validate ./scene.v2.json --critique --safe-zone tiktok
npx vita-mockup-3d critique ./scene.v2.json --safe-zone tiktok

# 6. Render a 3x3 3-step contact sheet with dashed TikTok/Reels/Shorts safe-zone guides
npx vita-mockup-3d contact-sheet --scene ./scene.v2.json --out ./sheet.png --safe-zone tiktok

# 7. Render fast draft MP4 or final 1080p H.264 MP4
npx vita-mockup-3d render --scene ./scene.v2.json --out ./draft.mp4 --draft
npx vita-mockup-3d render --scene ./scene.v2.json --out ./final.mp4

# 8. Visual Self-Correction & Reference Verification (v2.3.0)
npx vita-mockup-3d analyze-ref ./reference.mp4 --out ./ref-storyboard.png
npx vita-mockup-3d probe --scene ./scene.v2.json --time 10.6 --out ./probe.png
npx vita-mockup-3d diff-scene ./scene.v1.json ./scene.v2.json
npx vita-mockup-3d compare ./v1.mp4 ./v2.mp4 --out ./compare.png --diff-mask
npx vita-mockup-3d compose --theme midnight_dark --blueprint launch_multi_act --aspect 9:16 --out ./scene.v1.json

# 9. Run standardized benchmarks (v1 GS-1 or v2 3-shot commercial)
npx vita-mockup-3d bench --duration 5 --aniso-ab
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
if (!report.ok) console.log(report.issues);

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
