# AGENT_GUIDE.md: Operating `vita-mockup-3d` v2.6.0 in Vita Dream Sandbox

Follow this playbook when building 3D device mockup commercials in a CPU-only sandbox (Node 20+, FFmpeg 5.1+, preinstalled `@napi-rs/canvas` via `NODE_PATH`, no GPU). Never patch files inside `node_modules/vita-mockup-3d`.

## 0. Fast Command Cheat Sheet (Zero Trial-and-Error)

1. **Install locally (`EALLOWREMOTE` safe):**
   ```bash
   curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v2.6.0/vita-mockup-3d-2.6.0.tgz
   npm install --no-audit --no-fund ./vita-mockup-3d.tgz
   rm -f ./vita-mockup-3d.tgz
   ```
2. **Choose the right track (3-Track Routing Rule):**
   - **Track A (App screen recording `.mp4` / `.mov`, multi-screen 10-25s commercial):** Run `preflight` -> `inspect` -> `analyze-app <clip.mp4> --out app-map.png` -> read `guide storytelling-and-copy` -> scaffold via `compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out scene.v1.json` (or `feature_macro_dof`) -> pull colors from `recommendedPalette` -> `validate --critique` (fix ALL errors AND anti-monotony warnings) -> `contact-sheet` -> `render`.
   - **Track B (Static screenshots `.png` / `.jpg` or fast 8s `--eco` promo):** Run `preflight` -> `templates --query "<topic>"` (inspect `assets/director/gallery.jpg` or preview `.jpg`) -> `story --template <id> --screen shot.png [--eco] --out scene.v1.json` -> adapt copy/CTA -> `validate --critique` -> `contact-sheet` -> `render`.
   - **Track C (Hybrid Diffusion footage + 3D feature demo mastering):** Generate voiceover first (`generate_speech` -> `transcribe_audio`) -> author `kind: "footage"` match-cut hook + 3D `kind: "device"` demo shots -> map UI coordinates with `probe --image screen.png --uv-grid --out uv.png` -> layer Pass-2 screen FX + `ui_popout` + `tap_ripple`/`shockwave_ring`/`motion_asset` + custom transitions + `sfx[].preset` -> sync copy with `align-voice transcript.json --scene scene.v1.json --out scene.v1.aligned.json` -> `validate --critique` -> `contact-sheet` -> `render`.
3. **Never grep `dist/schema.d.ts`:** Run `npx vita-mockup-3d schema` (or `schema overlay` / `schema shot`) for the complete compact JSON field reference (`< 85` lines).
4. **Never write ad-hoc `ffmpeg`/`PIL` frame-check scripts:** Use `npx vita-mockup-3d analyze-app <clip.mp4> --out app-map.png` to dissect app recordings, `probe --scene scene.v1.json --time 2.5 --uv-grid --out probe.png` (1 Full HD frame with `0.1-0.9` grid, `overlayId`/`screen` boxes, and per-screen UV grid in `< 1s`), `probe --image screen.png --uv-grid --out uv.png` (standalone screenshot UV ruler), `align-voice transcript.json --scene scene.v1.json --out scene.aligned.json`, `contact-sheet`, `analyze-ref <ref.mp4>`, `diff-scene`, and `compare <a.mp4> <b.mp4> --out cmp.png --diff-mask`.
5. **Auto-Critique & Choreography Guard:** `npx vita-mockup-3d render` automatically runs `critiqueScene` first and aborts on `errorCount > 0` (`--skip-critique` to override). Always fix BOTH `error` issues AND anti-monotony `warning` issues (`MONOTONOUS_SHOT_LAYOUT`, `REPETITIVE_MOTION_PRESET`, `MISSING_VISUAL_VARIETY`, `TEXT_ON_EVERY_SHOT`, `REPETITIVE_OVERLAY_ANIMATION`) before final render. Uppercase multi-line Vietnamese headlines auto-default to `lineHeight >= 1.24` (`1.28` with stacked diacritics such as `Ế`, `Ố`, `Ấ`, `Ứ`), and opaque `backdrop` boxes over sharp `diagonal_macro_glide` / `low_angle_pitch_reveal` screens trigger `MACRO_BACKDROP_OVER_SCREEN`.
6. **Independent App Branding:** When the user asks to omit workspace branding (or advertises an independent app whose UI has its own palette), match backdrop and accent colors to the app UI rather than mixing workspace brand colors.

Caches default to `<cwd>/.cache/vita-mockup-3d` (override with `VITA_CACHE_DIR`) under a single shared LRU cap (`VITA_MAX_CACHE_DISK_BYTES`), keeping `node_modules/vita-mockup-3d` small. `@napi-rs/canvas` is declared as an optional peer dependency and loaded dynamically from `NODE_PATH` in Sandbox.

## 1. Two Interaction Modes With Creators

1. **Clarify 1 round (default):** Use `Ask to clarify` with at most 3-4 focused questions (video goal, visual mood, aspect ratio `9:16` / `4:5` / `1:1` / `16:9`, text/music/voiceover needs), then propose a v2 storyboard and contact sheet before final render.
2. **Direct build mode:** When the user asks to build directly without questions, run `analyze-app <clip.mp4> --out app-map.png`, read `guide storytelling-and-copy`, scaffold with `compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out scene.v1.json` (or `feature_macro_dof` for shorter ads), adapt copy and app accents, run `validate --critique` (fixing all errors AND choreography warnings), inspect `contact-sheet`, and render the MP4.

## 2. Standard 3-Step Workflow

1. **Preflight & app dissection:** Run `npx vita-mockup-3d preflight`, `npx vita-mockup-3d inspect <clip.mp4>`, and `npx vita-mockup-3d analyze-app <clip.mp4> --out app-map.png` once per session to verify runtime, map functional segments, detect the highest-activity Hero Moment, and extract `recommendedPalette` (`dominantRgb`, `accentPalette`, `recommendedTheme`).
2. **Consult storytelling & focused theory on demand:** Read `npx vita-mockup-3d guide storytelling-and-copy` before scripting, plus targeted guides only for what you tune (`workflow`, `lighting`, `camera-and-shots`, `color-and-background`, `typography`, `audio-and-music`, `recipes`).
3. **Scaffold multi-act choreography (`compose`):** Start from `npx vita-mockup-3d compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out scene.v1.json` (or `feature_macro_dof`) instead of repeating identical upright `bottom_peek` slides.
4. **Author versioned scenes (`scene.v1.json`, `scene.v2.json`):** Never overwrite an approved scene config. Keep `safeZone: "none"` by default (only pass `--safe-zone tiktok` when the user explicitly targets TikTok chrome). For vertical `9:16` shots with top headlines, use `viewport: { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 }` so top and bottom margins stay balanced (`~11%` bottom clearance). Validate schema, aesthetics, and choreography together:
   ```bash
   npx vita-mockup-3d validate scene.v1.json --critique
   ```
   Fix every `error` AND anti-monotony `warning` (`MONOTONOUS_SHOT_LAYOUT`, `REPETITIVE_MOTION_PRESET`, `MISSING_VISUAL_VARIETY`, `TEXT_ON_EVERY_SHOT`, `REPETITIVE_OVERLAY_ANIMATION`) using its `suggestedFix` before rendering.
5. **Visual QA on 3x3 contact sheet:** Render all 3 steps (phone + screen/bg + typography):
   ```bash
   npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png
   ```
6. **Optional fast draft, then final MP4:** Pass `--draft` for quick motion review (`0.5x` resolution, `1x MSAA`, isolated from full-res cache), then render full resolution:
   ```bash
   npx vita-mockup-3d render --scene scene.v1.json --out final.mp4
   ```

## 3. 3-Step Cache Reuse Rules

| Step | Scope | When Re-executed |
| :--- | :--- | :--- |
| Step 1 (3D & Lighting) | Device geometry, `shots[]` / `devices[]` camera, `viewport`, `framing`, `lighting`, `shadow`, resolution | Only re-renders changed devices/shots (`kind: "graphic"` and `kind: "footage"` skip Step 1 in `0ms`). |
| Step 2 (Screen & Background) | `screenSegment` trim/speed, `footage`, `glassReflectionIntensity`, `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`, `background`, `backgroundOrbs`, `blurKeyframes`, `opacityKeyframes` | Reuses Step 1 cache; writes lightweight intermediate MP4 to `<cacheDir>/step2/`. |
| Step 3 (Typography & Audio) | `overlays` (including `ui_popout`, `tap_ripple`, `shockwave_ring`, `motion_asset`, `wordTimingsSec`), `typographyPreset`, `edgeScrims`, `transitionIn` (including custom transitions), `audio` (3 tracks + `sfx[].preset` + ducking) | Reuses Step 1 and Step 2 caches (`step2CacheHit: true`); finishes in seconds. |

## 4. Composable First-Principles Primitives (`v2.2.0`)

Instead of relying on rigid scene templates, combine these orthogonal primitives to match any app vertical or commercial style (supports up to `32` shots, `64` overlays, and `32` SFX cues):

| Primitive | Field / Kind | When to Use |
| :--- | :--- | :--- |
| Cinematic 3D shots | `hero_three_quarter`, `low_angle_pitch_reveal`, `diagonal_macro_glide` | True 3-axis 3D studio angles with dynamic FOV (`36-44 deg`). Use hard `cut` between 3D angles (never ghosting `crossfade`), keep body lights low-key (`key: 1.5-1.9`, `envIntensity: 0.42-0.50`) and raise Pass-2 `glassReflectionIntensity` (`0.45-1.55`) for softbox glass sheen. Use 2-keyframe single arcs or `easing: "smooth_spline"` to avoid mid-shot velocity stalls. |
| Graphic-only shot | `shot.kind: "graphic"` | Kinetic text hooks, color-flip stat cards, and brand endcards (`0ms` Step 1 cost). |
| Viewport framing | `viewport: { centerX, centerY, heightRatio }` | Aspect-ratio-exact 3D placement without manual meter math (e.g. `heightRatio: 0.72-0.80`). |
| Multi-device layers | `shot.devices[]` (1-4 devices) | 3-iPhone fan-out trios (Light + Dark mode), before/after comparisons, depth layering via `zIndex`. |
| Ambient studio orbs | `backgroundOrbs[]` (scene or shot) | Soft Apple-style pastel depth on light solids; override with `[]` on full-color stat flips. |
| Optical DOF curve | `blurKeyframes[]` | Premultiplied bokeh blur ramps for swoop-in (`14 -> 0`), chart rack-focus (`0 -> 16`), and outro blur. |
| 2D motion & polish | `keyframes[]`, `rotationDeg`, `glow`, `zIndex` | Spin-pop icons, rack-focus callout pills, tilted display headlines, layered compositing. |
| Kinetic animations | `blur_in`, `word_stagger`, `char_blur_in`, `spring_pop` | Match editorial pacing without raw cuts; reserve `char_blur_in` for brand titles and endcards. |
| Vector data & cards | `donut_chart`, `counter`, `callout` | Animated radial charts, hero counters (`fontSizePx` up to `420` + `staggerSec`), full-width iOS notifications (`minWidthRatio: 0.86-0.90`, `metaRightText: "now"`). |
| Footage & Pass-2 screen FX | `shot.kind: "footage"`, `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects` | Mix Diffusion/live B-roll clips (`0ms` Step 1) and dim, blur, or skeleton-redact private screen regions in Pass 2 without invalidating Step 1 cache. |
| Interactive pop-out & micro-FX | `ui_popout`, `tap_ripple`, `shockwave_ring`, `motion_asset` | Extract live UI cards (`perspective_match` or `flatten_overflow`), attach `screenUv` touch ripples/shockwaves, and layer procedural (`padlock`, `shield_check`) or external PNG-sequence assets. |
| Voice-synced text & transitions | `wordTimingsSec`, `line_stagger`, `scale_implode`, `shape_portal`, `circle_iris_out`, `circle_iris_in`, `whip_zoom`, `whip_pan`, `sfx[].preset` | Reveal captions at exact narration timestamps (`align-voice`), cut via shaped/iris/whip transitions, and trigger built-in audio cues (`tap_soft`, `lock_click`, `whoosh_short`, `pop_elevate`, `shutter_close`, `brand_chime`). |

## 4b. Track C Playbook: Hybrid Diffusion Footage + 3D Feature Demo Mastering

Use this sequence whenever combining generated or filmed footage (`kind: "footage"`) with precision 3D app feature demos:

1. **Voice-first timing contract:** Run `generate_speech` first, then `transcribe_audio` to obtain word-level JSON (`{ words: [{ word, startSec, endSec }] }` or Whisper `{ segments: [{ words: [{ word, start, end }] }] }`). Lock every shot's `durationSec` to spoken beats before layout, then bind caption timing in one command:
   ```bash
   npx vita-mockup-3d align-voice ./transcript.json --scene ./scene.v1.json --out ./scene.v1.aligned.json
   ```
2. **Match-cut hook handoff:** Generate the opening Diffusion clip with an explicit `first/last frame` practical wipe (closing door, drawn curtain, sliding cover, or full-frame pass-by) so the final occluded frame cuts directly into the first 3D `kind: "device"` shot via a crisp `cut`, `whip_pan`, or `whip_zoom` plus `sfx[].preset` (`shutter_close` / `whoosh_short`).
3. **One-shot UV coordinate lookup:** Inspect any app screenshot or rendered 3D frame with `--uv-grid` to read exact `sourceUvRect: [u, v, w, h]`, `screenRedactRects`, and `screenUv` positions before authoring pop-outs:
   ```bash
   npx vita-mockup-3d probe --image ./screen.png --uv-grid --out ./screen-uv.png
   npx vita-mockup-3d probe --scene ./scene.v1.aligned.json --time 3.4 --uv-grid --out ./frame-uv.png
   ```
4. **Composable separation & Motion-UI screens:** Dim/blur the inactive screen surface via `screenDimKeyframes` / `screenBlurKeyframes`, lift the focal control with `ui_popout` (`perspective_match` on angled phones, `flatten_overflow` for hero callout zoom), punctuate touches with `tap_ripple` / `shockwave_ring` and `motion_asset` (`padlock`, `shield_check`, or `external` PNG frames), and transition into closing proof cards via `shape_portal` or `circle_iris_out`. When clean app capture is unavailable, render crisp Sandbox Canvas Motion-UI `.mp4` screen loops first and feed them to `screenSegment.path`.

## 5. Creative Presets & Production QA Rules

- **Lighting (`lighting.preset`):** `studio_dark`, `studio_bright`, `dramatic_rim`, `soft_editorial`, `warm_golden`, `dual_color_accent` (plus spherical `lighting.lights[]`, inheritable `scene -> shot -> device`).
- **Framing (`shot.framing` or `viewport`):** Use `viewport` for exact ratios, or `bottom_peek` / `top_heavy` / `center` (vertical `9:16`) and `left_third` / `right_third` (`16:9`, `1:1`, `4:5`).
- **Typography (`typographyPreset`):** `editorial_clean`, `minimal_keynote`, `editorial_serif`, `bold_campaign`. Keep `1080x1920` display hooks bold (`140-196px`, tracking `-0.04em`, leading `0.98-1.04`), keep accent colors dark enough for WCAG AA (`>= 4.5:1`) on pastel orbs, and place a matching bottom `edgeScrim` (`opacity: 0.80-0.85`) under macro captions.
- **Recipes:** `apple_minimal`, `tech_dark`, `warm_lifestyle`, `genz_dynamic`, `fintech_trust`.

## 6. Visual Self-Correction & Reference Verification Loop (`v2.3.0`)

Never evaluate a render by staring at a single isolated contact sheet when matching a reference video or fixing user feedback. Use the built-in diagnostic loop:

1. **Dissect any reference video first (`analyze-ref`):** Extract real cut timestamps, per-scene mood/palette, and a labeled storyboard before authoring `scene.v1.json`:
   ```bash
   npx vita-mockup-3d analyze-ref ./reference.mp4 --out ./ref-storyboard.png
   ```
2. **Inspect one exact frame with coordinates (`probe`):** When the user points out a flaw at a specific second or shot, render 1 Full HD frame (`< 1s`) overlaid with a `0.1-0.9` coordinate grid and exact overlay/screen bounding boxes:
   ```bash
   npx vita-mockup-3d probe --scene ./scene.v1.json --time 10.6 --out ./probe.png
   ```
3. **Plan targeted edits (`diff-scene`):** Compare `scene.v1.json` against `scene.v2.json` to see which pipeline step (`step1`, `step2`, `step3_only`) invalidates and which exact timestamps need visual verification:
   ```bash
   npx vita-mockup-3d diff-scene ./scene.v1.json ./scene.v2.json
   ```
4. **Verify side-by-side (`compare`):** Put reference vs output (or before vs after) side-by-side with SSIM, color delta, and optional `--diff-mask` before delivering to the user:
   ```bash
   npx vita-mockup-3d compare ./reference.mp4 ./out.mp4 --out ./compare.png --diff-mask
   ```
5. **Compose across orthogonal axes (`compose`):** Generate clean starting scenes from any `Theme x Blueprint x AspectRatio` (`9:16`, `4:5`, `1:1`, `16:9`), where UI scales automatically by short edge `min(w, h) / 1080`:
   ```bash
   npx vita-mockup-3d compose --theme midnight_dark --blueprint launch_multi_act --aspect 16:9 --out ./scene.v1.json
   ```

## 7. Built-In Regression Benchmarks

Compare v1 GS-1 and v2 3-step commercial performance against [BENCHMARK_ARM64.md](./BENCHMARK_ARM64.md):

```bash
# GS-1 compatibility benchmark (v1.0.1 baseline comparison)
npx vita-mockup-3d bench --duration 5 --aniso-ab

# v2 3-shot Vietnamese commercial benchmark (Cold vs Step 3-only edit)
npx vita-mockup-3d bench --v2 --duration 8
```
