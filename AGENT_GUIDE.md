# AGENT_GUIDE.md: Operating `vita-mockup-3d` v3.1.0 in Vita Dream Sandbox

Follow this playbook when building 3D device mockup commercials in a CPU-only sandbox (Node 20+, FFmpeg 5.1+, preinstalled `@napi-rs/canvas` via `NODE_PATH`, no GPU). Never patch files inside `node_modules/vita-mockup-3d`.

## 0. Fast Command Cheat Sheet (Zero Trial-and-Error)

1. **Install locally (`EALLOWREMOTE` safe):**
   ```bash
   curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v3.1.0/vita-mockup-3d-3.1.0.tgz
   npm install --no-audit --no-fund ./vita-mockup-3d.tgz
   rm -f ./vita-mockup-3d.tgz
   ```
2. **Choose the right track (4-Track Routing Rule):**
   - **Track D (Recommended for raw app screen recordings `.mp4` / `.mov`, v3.1 Story Grammar):** Run `preflight` -> `grammars` -> `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` -> `compose-from-app <clip.mp4> --style <style> --camera-pack <cam> --text-pack <text> --fx-pack <fx> --aspect 9:16 --out scene.v1.json` -> adapt copy -> `critique scene.v1.json --strict` -> `contact-sheet` -> `render`. Automatically trims OS Control Center artifacts (`endSec <= cleanEndSec`), patches red status-bar recording pills via `screenPatchRects` (`mode: "edge_sample"`), and binds `focusRect` / micro-FX / pointers directly to measured `hotspotUvRect` coordinates.
   - **Track A (Manual multi-act app commercial):** Run `preflight` -> `inspect` -> `analyze-app <clip.mp4> --out app-map.png` -> read `guide storytelling-and-copy` -> scaffold via `compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out scene.v1.json` -> pull colors from `recommendedPalette` -> `validate --critique --strict` -> `contact-sheet` -> `render`.
   - **Track B (Static screenshots `.png` / `.jpg` or fast 8s `--eco` promo):** Run `preflight` -> `templates --query "<topic>"` (inspect `./assets/director/gallery.jpg` or preview `.jpg`) -> `story --template <id> --screen shot.png [--eco] --out scene.v1.json` -> adapt copy/CTA -> `validate --critique` -> `contact-sheet` -> `render`.
   - **Track C (Hybrid Diffusion footage + 3D feature demo mastering):** Generate voiceover first (`generate_speech` -> `transcribe_audio`) -> author `kind: "footage"` match-cut hook + 3D `kind: "device"` demo shots -> map UI coordinates with `probe --image screen.png --uv-grid --out uv.png` -> layer Pass-2 screen FX + `ui_popout` / `lens_magnifier` / `route_trace` / `pulse_beacon` + `callout_pointer` + custom/extra transitions + `sfx[].preset` -> sync copy with `align-voice transcript.json --scene scene.v1.json --out scene.v1.aligned.json` -> `validate --critique --strict` -> `contact-sheet` -> `render`.
3. **Never grep `dist/schema.d.ts`:** Run `npx vita-mockup-3d schema` (or `schema overlay` / `schema shot`) for the complete compact JSON field reference.
4. **Never write ad-hoc `ffmpeg`/`PIL` frame-check scripts:** Use `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` for dense UI event/hotspot/artifact analysis, `probe --scene scene.v1.json --time 2.5 --uv-grid --out probe.png` (1 Full HD frame with `0.1-0.9` grid, `overlayId`/`screen` boxes, and per-screen UV grid in `< 1s`), `probe --image screen.png --uv-grid --out uv.png`, `align-voice`, `contact-sheet`, `analyze-ref <ref.mp4>`, `diff-scene`, and `compare <a.mp4> <b.mp4> --out cmp.png --diff-mask`.
5. **Auto-Critique & Choreography Guard:** `npx vita-mockup-3d render` automatically runs `critiqueScene` first and aborts on `errorCount > 0` (`--skip-critique` to override). Always run `--strict` and fix both `error` issues and anti-monotony `warning` issues (`MONOTONOUS_SHOT_LAYOUT`, `REPETITIVE_MOTION_PRESET`, `MISSING_VISUAL_VARIETY`, `TEXT_ON_EVERY_SHOT`, `REPETITIVE_OVERLAY_ANIMATION`) before final render. Uppercase multi-line Vietnamese headlines auto-default to `lineHeight >= 1.24` (`1.28` with stacked diacritics), and `callout_pointer` cards plus `highlight_sweep` ribbons are strictly verified against WCAG AA contrast and safe-zone rules.
6. **Independent App Branding:** When advertising an independent app whose UI has its own palette, match backdrop and accent colors to `recommendedPalette` rather than mixing workspace brand colors.

Caches default to `<cwd>/.cache/vita-mockup-3d` (override with `VITA_CACHE_DIR`) under a single shared LRU cap (`VITA_MAX_CACHE_DISK_BYTES`), keeping `node_modules/vita-mockup-3d` small. `@napi-rs/canvas` is declared as an optional peer dependency and loaded dynamically from `NODE_PATH` in Sandbox.

## 1. Two Interaction Modes With Creators

1. **Clarify 1 round (default):** Use `Ask to clarify` with at most 3 to 4 focused questions (video goal, visual mood / 4-axis style, aspect ratio `9:16` / `4:5` / `1:1` / `16:9`, text/music/voiceover needs), then propose a storyboard and contact sheet before final render.
2. **Direct build mode:** When the user asks to build directly without questions, run `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png`, select 4 orthogonal axes from `grammars`, scaffold with `compose-from-app <clip.mp4> --style ... --camera-pack ... --text-pack ... --fx-pack ... --out scene.v1.json`, refine copy, verify `critique scene.v1.json --strict` (`0 errors`, `0 warnings`), inspect `contact-sheet`, and render the MP4.

## 2. Standard 3-Step Workflow

1. **Preflight & deep app dissection:** Run `npx vita-mockup-3d preflight`, `npx vita-mockup-3d inspect <clip.mp4>`, and `npx vita-mockup-3d analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` once per session to verify runtime, map functional UI interactions (`tap_control`, `modal_popup`, `scroll_feed`, `screen_transition`, `os_chrome_artifact`), detect status-bar recording pills, and extract `recommendedPalette`.
2. **Consult grammars & focused theory on demand:** Run `npx vita-mockup-3d grammars` to pick orthogonal `style x cameraPack x textPack x fxPack` axes, and read targeted guides (`npx vita-mockup-3d guide <topic>`) only for what you tune (`workflow`, `storytelling-and-copy`, `lighting`, `camera-and-shots`, `color-and-background`, `typography`, `audio-and-music`, `recipes`).
3. **Compose versioned scenes (`scene.v1.json`, `scene.v2.json`):** Start from `compose-from-app` (Track D) or `compose` (Track A). Never overwrite an approved scene config. Validate schema, aesthetics, and choreography strictly:
   ```bash
   npx vita-mockup-3d validate scene.v1.json --critique --strict
   ```
4. **Visual QA on 3x3 contact sheet:** Render all 3 steps (phone + screen/bg + typography):
   ```bash
   npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png
   ```
5. **Optional fast draft, then final MP4:** Pass `--draft` for quick motion review (`0.5x` resolution, `1x MSAA`, isolated from full-res cache), then render full resolution:
   ```bash
   npx vita-mockup-3d render --scene scene.v1.json --out final.mp4
   ```

## 3. 3-Step Cache Reuse Rules

| Step | Scope | When Re-executed |
| :--- | :--- | :--- |
| Step 1 (3D & Lighting) | Device geometry, `shots[]` / `devices[]` camera, `viewport`, `framing`, `lighting`, `shadow`, resolution | Only re-renders changed devices/shots (`kind: "graphic"` and `kind: "footage"` skip Step 1 in `0ms`). |
| Step 2 (Screen & Background) | `screenSegment` trim/speed, `footage`, `glassReflectionIntensity`, `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`, `screenPatchRects`, `background`, `backgroundOrbs`, `blurKeyframes`, `opacityKeyframes` | Reuses Step 1 cache (including `screenPatchRects` edits); writes intermediate MP4 to `<cacheDir>/step2/`. |
| Step 3 (Typography & Audio) | `overlays` (including `highlight_sweep`, `split_curtain`, `odometer_roll`, `callout_pointer`, `lens_magnifier`, `route_trace`, `pulse_beacon`, `ui_popout`, `tap_ripple`, `shockwave_ring`, `motion_asset`, `wordTimingsSec`), `typographyPreset`, `edgeScrims`, `transitionIn`, `audio` (3 tracks + `sfx[].preset` + ducking) | Reuses Step 1 and Step 2 caches (`step2CacheHit: true`); finishes in seconds. |

## 4. Composable First-Principles Primitives (`v2.2.0` to `v3.1.0`)

Combine orthogonal primitives to match any app vertical or commercial style without template lock-in (supports up to `32` shots, `64` overlays, and `32` SFX cues):

| Primitive | Field / Kind | When to Use |
| :--- | :--- | :--- |
| Deep UI analyzer (`v3.1`) | `analyze-app <clip.mp4> --deep --heatmap <png>` | Dense `0.25s` spatial `16x28` grid diffing: separates `tap_control`, `modal_popup`, `scroll_feed`, `screen_transition`, `static_read`, and `os_chrome_artifact` (`cleanEndSec`), detects persistent status-bar recording pills, and extracts `hotspotUvRect` + `safeTextRegions`. |
| 4-Axis Story Grammar (`v3.1`) | `grammars`, `compose-from-app <clip.mp4>` | Orthogonal `style` (5) x `cameraPack` (4) x `textPack` (4) x `fxPack` (4) composition with auto clean-trim, auto `screenPatchRects`, measured hotspot binding, and WCAG AA contrast protection. |
| Status-bar screen patching (`v3.1`) | `screenPatchRects: [{ u, v, w, h, mode: "edge_sample" \| "solid", rgb?, featherPx? }]` | Erase iOS/Android red recording pills or status-bar badges cleanly in Pass 2 by feather-sampling surrounding header edges (`Step-1` cache invariant, invalidates `Step-2` only). |
| Kinetic typography & pointers (`v3.1`) | `highlight_sweep`, `split_curtain`, `counter.style: "odometer_roll"`, `kind: "callout_pointer"` | Animated highlighter ribbon sweeps with WCAG AA ink auto-contrast, center/baseline curtain text reveals, rolling digit odometers, and leader-line callout cards anchored to live `targetUv`. |
| Micro-FX extras (`v3.1`) | `kind: "lens_magnifier"`, `kind: "route_trace"`, `kind: "pulse_beacon"` | Optical glass loupe magnifying `sourceUvRect` (`1.4x-2.6x`) with connector line, glowing dashed/solid bezier path across `waypointsUv`, and concentric radar/sonar beacons at `screenUv`. |
| Extra transitions (`v3.1`) | `diagonal_wipe`, `split_curtain_h`, `split_curtain_v`, `light_sweep`, `parallax_push` | Dual-tone angled slash wipes, split horizontal/vertical curtains with accent seams, additive directional light blooms, and depth-receding parallax pushes. |
| Extra 3D camera motions (`v3.1`) | `whip_orbit_reveal`, `dolly_hotspot_zoom`, `flat_lay_glide`, `parallax_duo_stack` | High-velocity decelerating hero arrival, hotspot-tracking dolly zoom bound to `focusRect`, isometric flat-lay list glide, and multi-device depth stack choreography. |
| Cinematic 3D & viewport (`v2.2+`) | `hero_three_quarter`, `low_angle_pitch_reveal`, `diagonal_macro_glide`, `viewport`, `devices[]` | True 3-axis studio camera angles, aspect-exact viewport placement, and 1 to 4 multi-device layers (`zIndex` sorted) with `glassReflectionIntensity` and optical `blurKeyframes`. |
| Footage & v3 micro-FX (`v3.0`) | `shot.kind: "footage"`, `screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`, `ui_popout`, `tap_ripple`, `shockwave_ring`, `motion_asset`, `shape_portal`, `circle_iris_out`, `whip_pan`, `whip_zoom`, `wordTimingsSec`, `sfx[].preset` | Hybrid Diffusion/live hooks, Pass-2 screen dimming/blurring/redaction, perspective/overflow UI card pop-outs, voice-aligned captions (`align-voice`), and built-in studio SFX presets. |

## 4b. Track D Playbook: 4-Axis UI-Driven Story Grammar (`v3.1.0`)

Use Track D to turn any raw app recording into radically different, strict-critique-clean commercials by mixing orthogonal axes independently:

| Axis | Available Options | Controls |
| :--- | :--- | :--- |
| `--style` | `kinetic_mobility` \| `minimal_swiss` \| `dark_neon_pulse` \| `tactile_loupe` \| `editorial_warm` | Palette harmonized with `recommendedPalette`, background type, lighting preset, typography preset, shadows, CTA shape, and WCAG AA contrast guard. |
| `--camera-pack` | `dynamic_whip` \| `precision_dolly` \| `isometric_editorial` \| `cinema_macro` | 4 distinct 3D motion choreographies per scene, viewport geometry, optical DOF curves, and multi-device stacking. |
| `--text-pack` | `highlight_editorial` \| `split_bold` \| `pointer_annotated` \| `minimal_kinetic` | Overlay hierarchy, headline enter animations, proof-card format (`subheadline` / `odometer_roll` / `callout` + `callout_pointer` / `donut_chart`). |
| `--fx-pack` | `diagonal_loupe` \| `curtain_beacon` \| `light_trace` \| `whip_clean` | Shot transitions, hotspot-bound micro-FX (`lens_magnifier` + `tap_ripple` / `pulse_beacon` + `shockwave_ring` / `route_trace` + `ui_popout` / `motion_asset`), and synced SFX cues. |

## 4c. Track C Playbook: Hybrid Diffusion Footage + 3D Feature Demo Mastering

Use this sequence whenever combining generated or filmed footage (`kind: "footage"`) with precision 3D app feature demos:

1. **Voice-first timing contract:** Run `generate_speech` first, then `transcribe_audio` to obtain word-level JSON (`{ words: [{ word, startSec, endSec }] }` or Whisper `{ segments: [{ words: [{ word, start, end }] }] }`). Lock every shot's `durationSec` to spoken beats before layout, then bind caption timing in one command:
   ```bash
   npx vita-mockup-3d align-voice ./transcript.json --scene ./scene.v1.json --out ./scene.v1.aligned.json
   ```
2. **Match-cut hook handoff:** Generate the opening Diffusion clip with an explicit `first/last frame` practical wipe so the occluded frame cuts directly into the first 3D `kind: "device"` shot via `cut`, `whip_pan`, `whip_zoom`, or `diagonal_wipe` plus `sfx[].preset` (`shutter_close` / `whoosh_short`).
3. **One-shot UV coordinate lookup:** Inspect any app screenshot or rendered 3D frame with `--uv-grid` to read exact `sourceUvRect: [u, v, w, h]`, `screenPatchRects`, `screenRedactRects`, and `screenUv` positions before authoring pop-outs or magnifiers:
   ```bash
   npx vita-mockup-3d probe --image ./screen.png --uv-grid --out ./screen-uv.png
   npx vita-mockup-3d probe --scene ./scene.v1.aligned.json --time 3.4 --uv-grid --out ./frame-uv.png
   ```

## 5. Creative Presets & Production QA Rules

- **Lighting (`lighting.preset`):** `studio_dark`, `studio_bright`, `dramatic_rim`, `soft_editorial`, `warm_golden`, `dual_color_accent` (plus spherical `lighting.lights[]`, inheritable `scene -> shot -> device`).
- **Framing (`shot.framing` or `viewport`):** Use `viewport` for exact ratios, or `bottom_peek` / `top_heavy` / `center` (vertical `9:16`) and `left_third` / `right_third` (`16:9`, `1:1`, `4:5`).
- **Typography (`typographyPreset`):** `editorial_clean`, `minimal_keynote`, `editorial_serif`, `bold_campaign`. Keep accent colors dark or bright enough for WCAG AA (`>= 4.5:1`), and keep Vietnamese uppercase multi-line headlines at `lineHeight >= 1.24` (`1.28` with stacked diacritics).
- **Recipes:** `apple_minimal`, `tech_dark`, `warm_lifestyle`, `genz_dynamic`, `fintech_trust`.

## 6. Visual Self-Correction & Reference Verification Loop

Never evaluate a render by staring at a single isolated contact sheet when matching a reference video or fixing user feedback. Use the built-in diagnostic loop:

1. **Dissect any reference or raw app recording first:** Run `analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png` for raw app recordings, or `analyze-ref <ref.mp4> --out ref-storyboard.png` for commercial references.
2. **Inspect one exact frame with coordinates (`probe`):** Render 1 Full HD frame (`< 1s`) overlaid with a `0.1-0.9` coordinate grid and exact overlay/screen bounding boxes (`--uv-grid` for per-screen UV grid):
   ```bash
   npx vita-mockup-3d probe --scene ./scene.v1.json --time 4.2 --uv-grid --out ./probe.png
   ```
3. **Plan targeted edits (`diff-scene`):** Compare `scene.v1.json` against `scene.v2.json` to see which pipeline step (`step1`, `step2`, `step3_only`) invalidates and which exact timestamps need visual verification:
   ```bash
   npx vita-mockup-3d diff-scene ./scene.v1.json ./scene.v2.json
   ```
4. **Verify side-by-side (`compare`):** Put reference vs output (or before vs after) side-by-side with SSIM, color delta, and optional `--diff-mask` before delivering to the user:
   ```bash
   npx vita-mockup-3d compare ./reference.mp4 ./out.mp4 --out ./compare.png --diff-mask
   ```

## 7. Built-In Regression Benchmarks

Compare v1 GS-1 and v2/v3 3-step commercial performance against [BENCHMARK_ARM64.md](./BENCHMARK_ARM64.md):

```bash
# GS-1 compatibility benchmark (v1.0.1 baseline comparison)
npx vita-mockup-3d bench --duration 5 --aniso-ab

# Multi-shot Vietnamese commercial benchmark (Cold vs Step 3-only edit)
npx vita-mockup-3d bench --v2 --duration 8
```
