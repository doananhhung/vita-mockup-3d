# AGENT_GUIDE.md: Operating `vita-mockup-3d` v4.0.0 in Vita Dream Sandbox

Follow this playbook when building 3D device mockup commercials in a CPU-only sandbox (Node 20+, FFmpeg 5.1+, optional `@napi-rs/canvas` via `NODE_PATH`, no GPU). Never patch files inside `node_modules/vita-mockup-3d`.

## 0. Fast Command Cheat Sheet (Zero Trial-and-Error)

1. **Install locally (Sandbox `EALLOWREMOTE` rule):**
   Always download the release tarball with `curl` first, then install the local `.tgz`. Never run bare `npm install https://...` in restricted sandboxes.
   ```bash
   curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v4.0.0/vita-mockup-3d-4.0.0.tgz
   npm install --no-audit --no-fund ./vita-mockup-3d.tgz
   rm -f ./vita-mockup-3d.tgz
   ```
2. **Choose the right pure-primitive track (3-Track Routing Rule):**
   - **Track D (Default for raw app screen recordings `.mp4` / `.mov`):** Run `preflight` -> `grammars` -> `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` -> `compose-from-app <clip.mp4> --style <style> --camera-pack <camera> --text-pack <text> --fx-pack <fx> --aspect 9:16 --out scene.v1.json` (omit the 4 axis flags to let `resolveAdaptiveStoryAxes` choose axes automatically from palette, luminance, and motion density) -> adapt copy -> `critique scene.v1.json --strict` -> `contact-sheet` -> `render`. Automatically trims OS Control Center artifacts (`endSec <= cleanEndSec`), patches status-bar recording pills via `screenPatchRects` (`mode: "edge_sample"`), and binds `focusRect` / micro-FX / pointers to measured `hotspotUvRect` coordinates.
   - **Track A (Manual multi-act app commercial):** Run `preflight` -> `inspect` -> `analyze-app <clip.mp4> --out app-map.png` -> read `guide storytelling-and-copy` -> scaffold via `compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out scene.v1.json` -> pull colors from `recommendedPalette` -> `validate --critique --strict` -> `contact-sheet` -> `render`.
   - **Track C (Hybrid footage + 3D feature demo mastering):** Run `inspect` on every input -> `analyze-app <clip.mp4> --deep` -> generate 1 cohesive VO + `analyze-voice` / `align-voice --audio` -> generate 1 focused Diffusion hook/closing + 1 BGM -> author `kind: "footage"` match-cut + 3D `kind: "device"` demo shots -> map UI coordinates with `probe --image screen.png --uv-grid --out uv.png` -> layer Pass-2 screen FX + kinetic overlays + `sfx[].preset` -> `validate --critique --strict` -> `contact-sheet` -> `render`.
3. **Never grep `dist/schema.d.ts`:** Run `npx vita-mockup-3d schema` (or `schema overlay` / `schema shot` / `schema audio`) for the compact JSON field reference.
4. **Never write ad-hoc `ffmpeg`/`PIL` frame-check or alpha-check scripts:** Use `inspect` (reports image alpha/border hygiene), `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png`, `analyze-voice <vo.wav>`, `align-voice --audio`, `probe --scene scene.v1.json --time 2.5 --uv-grid --out probe.png`, `probe --image screen.png --uv-grid --out uv.png`, `contact-sheet`, `analyze-ref <ref.mp4>`, `diff-scene`, and `compare <a.mp4> <b.mp4> --out cmp.png --diff-mask`.
5. **Auto-Critique & Choreography Guard:** `npx vita-mockup-3d render` runs `critiqueScene` first and aborts on `errorCount > 0` (`--skip-critique` to override). Always run `--strict` and resolve both `error` findings and anti-monotony `warning` findings (`MONOTONOUS_SHOT_LAYOUT`, `REPETITIVE_MOTION_PRESET`, `MISSING_VISUAL_VARIETY`, `TEXT_ON_EVERY_SHOT`, `REPETITIVE_OVERLAY_ANIMATION`) plus the v4.0.0 timing/contrast/audio/logo checks before final render.
6. **Independent App Branding:** When advertising an independent app whose UI has its own palette, match backdrop and accent colors to `recommendedPalette` rather than mixing workspace brand colors.

Caches default to `<cwd>/.cache/vita-mockup-3d` (override with `VITA_CACHE_DIR`) under a single shared LRU cap (`VITA_MAX_CACHE_DISK_BYTES`), keeping `node_modules/vita-mockup-3d` small. `@napi-rs/canvas` is an optional peer dependency loaded dynamically from `NODE_PATH` in Sandbox.

## 1. Unified UI-First Hybrid Director Protocol (Zero-Hint Intent Routing)

When the user supplies `[UI screen recording + real product/context photos + logo]` in a short natural prompt, automatically infer the hybrid commercial workflow even if the prompt never says "Diffusion" or "voiceover":

1. **Install cleanly:** Download via `curl` and install `./vita-mockup-3d.tgz` locally (never bare `npm install https://...`).
2. **Inspect every input first:** Run `npx vita-mockup-3d inspect <file>` on every video and still image. On still images, read `isImage`, `hasAlphaChannel`, `hasTransparentPixels`, `opaqueCornerUniformity`, `cornerRgb`, `likelyOpaqueCard`, and `recommendedLogoAction` (`"ready"` vs `"strip_solid_bg_or_match_bg"`). Never write ad-hoc PIL scripts to check transparency or background color.
3. **Dissect the UI recording:** Run `npx vita-mockup-3d analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` to extract `cleanEndSec`, `detectedStatusBarArtifacts`, `hotspotUvRect`, `safeTextRegions`, and `recommendedPalette`.
4. **Generate budget-conscious fresh media:**
   - **1 cohesive voiceover:** Run `analyze-voice <vo.wav>` and `align-voice --audio` (because Vita Dream Sandbox `transcribe_audio` omits word-level `words[]`, the `silencedetect` fallback aligns spoken phrases and plain Vietnamese/English text monotonically).
   - **1 focused Diffusion hook or closing shot:** Design a clean match-cut handoff into or out of the 3D device demo.
   - **1 instrumental BGM:** Match BPM to `beatSync` and mix with automatic `ducking` plus `normalizeLoudness: true`.
5. **Author purely from UI hotspots and primitives:** Use `compose-from-app` (letting `resolveAdaptiveStoryAxes` select orthogonal axes automatically or passing `<style> <camera> <text> <fx>`) and refine scenes purely with composable v4.0.0 primitives.

## 2. Reference Asset Fidelity Hard Principle

> [!IMPORTANT]
> Never silently censor, obscure, erase, or distort authentic brand or partner logos, or real product and vehicle details, in user-provided reference photos.

- **Real example:** Green SM vehicles are VinFast cars, so preserving authentic VinFast emblems and steering wheel details in reference photos is required.
- **What to auto-clean:** Auto-clean ONLY OS screen-capture noise on phone screen recordings (`screenPatchRects` for red recording pills/badges and trimming `endSec <= cleanEndSec` to drop OS Control Center pull-downs).
- **Optional cosmetic elements:** For non-brand cosmetic details in reference photos (such as foreign license plates or corner editorial watermarks), preserve the authentic photo in the rendered video and include a concise **post-delivery optional suggestion** asking if the user wants that specific shot revised.

## 3. Two Interaction Modes With Creators

1. **Clarify 1 round (default):** Ask at most 3 to 4 focused questions (video goal, visual mood, aspect ratio `9:16` / `4:5` / `1:1` / `16:9`, text/music/voiceover needs), then propose a storyboard and contact sheet before final render.
2. **Direct build mode:** When the user asks to build directly, run `inspect` on every input, `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png`, `compose-from-app` (via `resolveAdaptiveStoryAxes` or explicit `<style> <camera> <text> <fx>`), refine copy and voice alignment, verify `critique scene.v1.json --strict`, inspect `contact-sheet`, and render the MP4.

## 4. Standard 3-Step Workflow & Cache Reuse

1. **Preflight & dissection:** Run `preflight`, `inspect` on all inputs, and `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png`.
2. **Consult grammars & guides on demand:** Run `grammars` to inspect available orthogonal axes, and read targeted guides (`guide <topic>`) for `workflow`, `storytelling-and-copy`, `lighting`, `camera-and-shots`, `color-and-background`, `typography`, `audio-and-music`, or `recipes`.
3. **Versioned scenes:** Save edits as `scene.v1.json`, `scene.v2.json`, etc. Never overwrite an approved config.
4. **Validate strictly & inspect:**
   ```bash
   npx vita-mockup-3d validate scene.v1.json --critique --strict
   npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png
   ```
5. **Optional fast draft, then final MP4:**
   ```bash
   npx vita-mockup-3d render --scene scene.v1.json --draft --out draft.mp4
   npx vita-mockup-3d render --scene scene.v1.json --out final.mp4
   ```

| Step | Scope | When Re-executed |
| :--- | :--- | :--- |
| Step 1 (3D & Lighting) | Device geometry, `shots[]` / `devices[]`, `viewport`, `framing`, `lighting`, `shadow`, resolution, `transitionTimingMode` | Only re-renders changed devices/shots (`kind: "graphic"` and `kind: "footage"` skip Step 1 in `0ms`). |
| Step 2 (Screen & Background) | `screenSegment`, `footage`, `glassReflectionIntensity`, `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`, `screenPatchRects`, `background`, `backgroundOrbs`, `blurKeyframes`, `opacityKeyframes` | Reuses Step 1 cache (including `screenPatchRects` edits); writes intermediate MP4 to `<cacheDir>/step2/`. |
| Step 3 (Typography & Audio) | `overlays` (`localStartSec`/`localEndSec`, `highlightSweep.direction`, `odometer.digitHeightFactor`/`staggerPerDigit`, kinetic FX), `typographyPreset`, scene & per-shot `edgeScrims`, `transitionIn`, `audio` (3 tracks, `sfx[]` up to `32`, `ducking`, 48 kHz `normalizeLoudness`) | Reuses Step 1 and Step 2 caches (`step2CacheHit: true`); finishes in seconds. |

## 5. Exact `v4.0.0` Timing, Contrast, Audio & Critique Ergonomics

### Timing & Overlay Windows

- **`transitionTimingMode` (`"overlap"` vs `"preserve_total"`):** Default is `"overlap"`, where each transition shortens total output duration by `overlapFrames`. Set `"preserve_total"` when locking to a voiceover or exact runtime budget: Step 2 pads `shot[i].frameCount` by `nextShot.transitionIn.overlapFrames` so `outputDurationSec === sum(baseFrameCounts)/fps` identically across FFmpeg `xfade` and inline Step 3 compositing.
- **`timelineSummary`:** Both `validate` and `critique` return `timelineSummary` containing `transitionTimingMode`, `outputDurationSec`, `outputTotalFrames`, and per-shot `outputStartSec`, `outputEndSec`, `durationSec`, `transitionInType`, and `transitionOverlapSec`.
- **Shot-relative overlay windows:** Prefer `localStartSec` / `localEndSec` (relative to the anchored `shotId`) instead of absolute `startSec` / `endSec` (`hasExplicitAbsoluteWindow`). Local windows stay locked automatically when earlier shots resize or `transitionTimingMode` changes.

### Per-Shot Contrast & Kinetic Text FX

- **Per-shot `shot.edgeScrims`:** Override scene scrims per shot (`step3_only` cache impact). On `kind: "footage"` shots, use frameless typography with `textShadow: true` or a covering `edgeScrim` (never place a dark center `backdrop` box over footage). On bright 3D `kind: "device"` shots, pass `edgeScrims: []` explicitly to disable scene-level scrims.
- **`highlightSweep.direction`:** `"left_to_right"` (default) or `"right_to_left"` with matched clip boundaries for WCAG-inverted ink inside the swept ribbon and base text outside.
- **`odometer` tuning:** `digitHeightFactor` (valid range `[0.8, 2.0]`) scales drum/cell height monotonically; `staggerPerDigit` (valid range `[0, 0.5]`) staggers rolling columns while landing cleanly on exact target digits at `progress = 1.0`.

### Audio Mastering & Voice Alignment

- **48 kHz stereo `normalizeLoudness: true`:** Appends `,aformat=sample_rates=48000:channel_layouts=stereo` immediately after `loudnorm=I=-14:TP=-1.5:LRA=11` so mastered audio always outputs `48000` Hz stereo (including FFmpeg 9+ builds).
- **`analyze-voice` & `align-voice --audio`:** Runs FFmpeg `silencedetect` (defaults: `noiseDb = -32`, `minSilenceSec = 0.25`, `paddingSec = 0.04`) to extract speech segments and distributes plain Vietnamese/English text monotonically across detected beats while preserving 100% of words and stacked diacritics.

### New `v4.0.0` Critique Codes

| Code | Severity | Trigger | Fix |
| :--- | :--- | :--- | :--- |
| `OVERLAY_OUTSIDE_SHOT_WINDOW` | `error` | Explicit absolute `startSec`/`endSec` falls outside anchored `shotId` bounds (`+/- 0.05s`) | Switch to `localStartSec`/`localEndSec` or align absolute times to `timelineSummary.shots` |
| `FOOTAGE_TEXT_NO_CONTRAST_GUARD` | `warning` | `eyebrow`/`headline`/`subheadline` on `kind: "footage"` lacks covering `edgeScrim` (`>= 0.25`), `backdrop` (`>= 0.35`), and `textShadow: true` | Enable `textShadow: true` for frameless typography or add a covering `shot.edgeScrims` entry (opacity `>= 0.55`) |
| `AUDIO_EXCEEDS_VIDEO_DURATION` | `warning` | `voiceover.startSec + voDurationSec > outputDurationSec + 0.5` | Trim voiceover, shift `startSec` earlier, or extend shot durations (or use `preserve_total`) |
| `OPAQUE_LOGO_ON_COLORED_BG` | `warning` | `inspect` flags `likelyOpaqueCard: true` over footage or over a background with Euclidean RGB distance `> 35` from `cornerRgb` | Provide a transparent PNG/WebP logo (`recommendedLogoAction: "ready"`) or match shot background to `cornerRgb` |

## 6. Composable Primitives & Track D / Track C Playbooks

### Track D: 4-Axis Adaptive Story Grammar

Use `compose-from-app` to generate a strict-critique-ready scene from measured UI hotspots (supports up to `32` shots, `64` overlays, and `32` `sfx[]` cues):

```bash
npx vita-mockup-3d compose-from-app <clip.mp4> \
  --style <style> \
  --camera-pack <camera> \
  --text-pack <text> \
  --fx-pack <fx> \
  --aspect 9:16 \
  --brand "Brand Name" \
  --cta "Kham pha ngay" \
  --out scene.v1.json
```

Omit any of the four axis flags to let `resolveAdaptiveStoryAxes` select matching axes automatically from the recording's palette, luminance, and motion density. Optional media flags: `--diffusion-hook <mp4>`, `--voiceover <audio>`, `--bgm <audio>`, `--logo <png>`, `--safe-zone tiktok|reels|shorts`.

| Axis | Valid Values | Controls |
| :--- | :--- | :--- |
| `--style` | `kinetic_mobility` \| `minimal_swiss` \| `dark_neon_pulse` \| `tactile_loupe` \| `editorial_warm` | Palette harmonized with `recommendedPalette`, background, lighting preset, typography preset, CTA shape, WCAG AA guard. |
| `--camera-pack` | `dynamic_whip` \| `precision_dolly` \| `isometric_editorial` \| `cinema_macro` | 4 distinct 3D motion choreographies per scene, viewport geometry, optical DOF curves, multi-device stacking. |
| `--text-pack` | `highlight_editorial` \| `split_bold` \| `pointer_annotated` \| `minimal_kinetic` | Overlay hierarchy, headline animations (`highlight_sweep`, `split_curtain`, `odometer_roll`, `callout_pointer`). |
| `--fx-pack` | `diagonal_loupe` \| `curtain_beacon` \| `light_trace` \| `whip_clean` | Shot transitions (`diagonal_wipe`, `split_curtain_h`, `split_curtain_v`, `light_sweep`, `parallax_push`), hotspot micro-FX (`lens_magnifier`, `route_trace`, `pulse_beacon`, `ui_popout`, `tap_ripple`, `shockwave_ring`, `motion_asset`), and synced SFX. |

### Track C: Hybrid Diffusion Footage + 3D Feature Demo

1. **Voice-first timing:** Run `generate_speech`, then `analyze-voice <vo.wav>` and `align-voice --audio` if `transcribe_audio` omits `words[]`. Set `transitionTimingMode: "preserve_total"` when locking shots directly to voiceover beats:
   ```bash
   npx vita-mockup-3d analyze-voice ./vo.wav
   npx vita-mockup-3d align-voice ./transcript.json --audio ./vo.wav --scene ./scene.v1.json --out ./scene.v1.aligned.json
   ```
2. **Match-cut hook handoff:** Place the focused Diffusion clip as `kind: "footage"` (`fit: "cover"`, optional `keepAudio`) cutting into the opening 3D `kind: "device"` shot via `cut`, `whip_pan`, `whip_zoom`, or `diagonal_wipe` with `sfx[].preset` (`shutter_close` / `whoosh_short`).
3. **One-shot UV coordinate lookup:**
   ```bash
   npx vita-mockup-3d probe --image ./screen.png --uv-grid --out ./screen-uv.png
   npx vita-mockup-3d probe --scene ./scene.v1.aligned.json --time 3.4 --uv-grid --out ./frame-uv.png
   ```
4. **Verify and render:** Run `validate scene.v1.aligned.json --critique --strict`, inspect `contact-sheet`, and render final MP4.

## 7. Visual Self-Correction & Benchmarks

1. **Dissect inputs:** `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` or `analyze-ref <ref.mp4> --out ref-storyboard.png`.
2. **Inspect one exact frame:** `probe --scene ./scene.v1.json --time 4.2 --uv-grid --out ./probe.png` (`< 1s` Full HD frame with `0.1-0.9` grid, boxes, and UV overlay).
3. **Plan targeted edits:** `diff-scene ./scene.v1.json ./scene.v2.json` classifies `step1`, `step2`, or `step3_only` invalidation (per-shot `edgeScrims` is `step3_only`; `transitionTimingMode` is `step1`).
4. **Verify side-by-side:** `compare ./reference.mp4 ./out.mp4 --out ./compare.png --diff-mask` outputs SSIM and pixel diff heatmap.
5. **Benchmarks:** See [BENCHMARK_ARM64.md](./BENCHMARK_ARM64.md); run `npx vita-mockup-3d bench --duration 5 --aniso-ab` or `npx vita-mockup-3d bench --v2 --duration 8`.
