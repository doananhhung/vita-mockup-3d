# vita-mockup-3d (`v5.2.0`)

Cinema-first hybrid commercial video engine combining multiple AI Video Diffusion clips (`generate_video`), 2-step `9:16` reference recomposition (`generate_image`), and a CPU-only 3-step 3D device mockup renderer (Rust WASM SIMD `v128` + TypeScript) for GPU-free sandboxes such as Vita Dream (Linux ARM64, 2 vCPU).

## Quick Links

> **Vita Dream Sandbox tip:** Bash stdout caps around `4 KB`, so copy `node_modules/vita-mockup-3d/AGENT_GUIDE.md` to `/workspace/guide.md` and read it via your file-read tool instead of `cat`.

[Compact Agent Guide](./AGENT_GUIDE.md) | [Director Skill](./skills/vita-video-director/SKILL.md) | [Text Index](./llms.txt)

## Cinema-First Hybrid Architecture (`v5.2.0`)

| Track | Best For | Workflow |
| :--- | :--- | :--- |
| **Track C (Cinema-First Default)** | App screen recordings + real product/context photos + logo | `inspect` + `clean-logo` -> `analyze-app --deep` -> 2 to 4+ `generate_video` clips (`generate_image` 9:16 first for landscape/low-res refs) + `generate_speech` + `generate_music` -> `analyze-voice` / `align-voice --text --audio` -> author custom shots (or optional `compose-from-app` scaffold) -> `validate --critique --strict` -> `render` -> `audit-render` |
| **Track D (Pure App Adaptive Grammar)** | Raw app screen recordings (`.mp4` / `.mov`) | `preflight` -> `grammars` -> `analyze-app --deep --heatmap` -> `compose-from-app` (`resolveAdaptiveStoryAxes`) -> `validate --critique --strict` -> `render` -> `audit-render` |
| **Track A (Manual Multi-Act Ad)** | Custom multi-act app commercials | `preflight` -> `inspect` -> `analyze-app` -> `compose --theme <recommendedTheme> --blueprint launch_multi_act` -> `validate --critique --strict` -> `render` |

- **No Credit Caps, No `zoompan` Shortcuts:** Generate 2 to 4+ real Diffusion clips freely via `generate_video`. `critique --strict` inspects every `kind: "footage"` clip via `inspectFootageMotion` and warns on `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, and `FOOTAGE_SUSPECTED_STATIC_PAN`.
- **Reference Asset Fidelity (Reconciled With Diffusion):** Preserve authentic brand/partner logos and real product details by conditioning `generate_image`/`generate_video` with `firstFrame` + `subject to preserve` and regenerating flawed takes. Auto-clean only OS screen-capture noise (`screenPatchRects` + `cleanEndSec`). For optional cosmetic elements, keep them intact and offer a concise post-delivery optional suggestion.
- **Built-in Hygiene & Broadcast Audit:** `clean-logo` strips uniform opaque logo cards via 4-corner BFS flood-fill (zero PIL dependency); `audit-render` checks `48 kHz` stereo, `-14 +/- 2.0 LUFS`, true peak `<= -1.0 dBTP`, duration drift, black/freeze spans, and exports a sampled storyboard grid.

## Installation

Restricted sandboxes (`EALLOWREMOTE` requires `curl` -> local `.tgz`; never run bare `npm install https://...`):

```bash
curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v5.2.0/vita-mockup-3d-5.2.0.tgz
npm install --no-audit --no-fund ./vita-mockup-3d.tgz
rm -f ./vita-mockup-3d.tgz
```

## CLI Quick Start

```bash
# 1. Check runtime, inspect every input (cinemaRecommendation + logo hygiene), clean opaque logo
npx vita-mockup-3d preflight
npx vita-mockup-3d inspect ./product.jpg
npx vita-mockup-3d inspect ./logo.png
npx vita-mockup-3d clean-logo ./logo.png --out ./logo_rgba.png --min-width 1024

# 2. Dissect UI recording & explore primitive catalog
npx vita-mockup-3d analyze-app ./recording.mp4 --deep --heatmap ./ui-heatmap.png
npx vita-mockup-3d grammars
npx vita-mockup-3d schema

# 3. Optional multi-clip hybrid scaffold (customize shots, framing & micro-FX afterward)
npx vita-mockup-3d compose-from-app ./recording.mp4 \
  --footage-hook ./hook.mp4 \
  --footage-cutaway ./cutaway.mp4 \
  --footage-closing ./closing.mp4 \
  --narrative-arc auto \
  --logo ./logo_rgba.png \
  --voiceover ./vo.mp3 \
  --bgm ./bgm.mp3 \
  --aspect 9:16 \
  --out ./scene.v1.json

# 4. Direct Vietnamese voice beat alignment (no transcript.json required)
npx vita-mockup-3d analyze-voice ./vo.mp3
npx vita-mockup-3d align-voice --text "Câu thoại..." --audio ./vo.mp3 --out ./vo-aligned.json

# 5. Strict critique (prints timelineSummary), render, and broadcast audit
npx vita-mockup-3d validate ./scene.v1.aligned.json --critique --strict
npx vita-mockup-3d contact-sheet --scene ./scene.v1.aligned.json --out ./sheet.png
npx vita-mockup-3d render --scene ./scene.v1.aligned.json --out ./final.mp4
npx vita-mockup-3d audit-render ./final.mp4 --scene ./scene.v1.aligned.json --out-grid ./audit-grid.png --interval 1.0
```

## Core 3-Step Architecture

1. **Step 1 (3D Body, Lighting & Projection, Cached):** `shots[]` up to `32` (`device`, `graphic`, `footage`), multi-device layers (`devices[]`), `transitionTimingMode: "overlap"` vs `"preserve_total"`, `viewport`, `framing`, `focusRect`, `beatSync`, 6 lighting presets, 4x RGSS MSAA masks.
2. **Step 2 (Linear Screen Composite, Pass-2 FX & Graded Footage, Cached):** `screenSegment`, `screenPatchRects`, `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`, `footage` (`sourceKind`, `grade: { contrast, saturation, brightness, warmth }`), `backgroundOrbs[]`, optical bokeh.
3. **Step 3 (Kinetic Typography, Spatial Micro-FX, Per-Shot Scrims, Transitions & 48 kHz Audio):** Shot-relative `localStartSec`/`localEndSec`, per-shot `shot.edgeScrims`, `highlightSweep.direction` (`left_to_right` | `right_to_left`), `odometer.digitHeightFactor`/`staggerPerDigit`, 17 `transitionIn` types, micro-FX (`lens_magnifier`, `donut_chart`, `counter`, `callout_pointer`, `route_trace`, `pulse_beacon`, `ui_popout` with `tactile_card`/`neon_frame`, `tap_ripple` with optional `followPopoutId`, `shockwave_ring`, `motion_asset`), up to `32` `sfx[]` cues, `ducking`, and `normalizeLoudness: true` forcing `-14 LUFS` at `48 kHz` stereo.

## Critique Codes (`v5.2.0`)

`OVERLAY_OUTSIDE_SHOT_WINDOW` (`error`), `FOOTAGE_TEXT_NO_CONTRAST_GUARD` (`warning`), `FOOTAGE_PILLARBOX_OR_BLUR_PAD` (`warning`), `FOOTAGE_LOW_RESOLUTION` (`warning`), `FOOTAGE_SUSPECTED_STATIC_PAN` (`warning`), `AUDIO_EXCEEDS_VIDEO_DURATION` (`warning`), `OPAQUE_LOGO_ON_COLORED_BG` (`warning`), plus the 5 anti-monotony checks.

## Requirements & Env Vars

- Node.js `>= 20.0.0` (WASM SIMD), `ffmpeg` / `ffprobe` 5.1+, optional `@napi-rs/canvas` via `NODE_PATH`.
- `VITA_MSAA_SAMPLES`, `VITA_ANISO_MAX_TAPS`, `VITA_TILE_SIZE`, `VITA_WORKER_COUNT`, `VITA_GLASS_REFLECTION`, `VITA_CACHE_DIR`, `VITA_MAX_CACHE_RAM_BYTES`, `VITA_MAX_CACHE_DISK_BYTES`, `VITA_STEP2_CACHE`, `VITA_STEP2_CACHE_CRF`, `VITA_DRAFT_SCALE`, `VITA_MIN_SCREEN_PX`, `VITA_VIDEO_CRF`, `VITA_VIDEO_PRESET`.

## Licenses

Package code (`src/`, `bindings/`, `core/`): MIT ([LICENSE](./LICENSE)). Bundled 3D model (`assets/models/iphone-15-pro-max.glb`): CC BY 4.0 ([CREDITS.md](./CREDITS.md)). Linux ARM64 benchmark: [BENCHMARK_ARM64.md](./BENCHMARK_ARM64.md).
