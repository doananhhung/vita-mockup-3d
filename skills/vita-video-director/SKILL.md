---
name: vita-video-director
description: Create or revise vertical and widescreen phone mockup commercials from app screen recordings, real product/context photos, or hybrid Diffusion footage + 3D feature demos with vita-mockup-3d v4.0.0 pure-primitive architecture. Supports Zero-Hint Intent Routing, 3 pure-primitive tracks (Track D compose-from-app with resolveAdaptiveStoryAxes, Track A manual multi-act compose, Track C hybrid footage + voice-synced 3D mastering), Reference Asset Fidelity, and CPU-only Vita Dream Sandbox renders.
---

Run commands from one working directory. Replace `VITA` with the installed local binary (`npx --no-install vita-mockup-3d`) or `node dist/cli.js` in a built checkout.

**Sandbox install rule (`EALLOWREMOTE`):** Always fetch the tarball with `curl` first, then install `./vita-mockup-3d.tgz`. Never run bare `npm install https://...`.

```bash
curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v4.0.0/vita-mockup-3d-4.0.0.tgz
npm install --no-audit --no-fund ./vita-mockup-3d.tgz
rm -f ./vita-mockup-3d.tgz
```

## Zero-Hint Intent Routing (Unified UI-First Hybrid Director Protocol)

When the user supplies `[UI screen recording + real product/context photos + logo]` in a short natural prompt (even without explicitly mentioning "Diffusion" or "voiceover"), automatically infer the hybrid commercial workflow:

1. **Install via `curl` -> local `.tgz`** as shown above.
2. **Run `VITA inspect <file>` on every input** (video and still images). Read image hygiene fields (`isImage`, `hasAlphaChannel`, `hasTransparentPixels`, `opaqueCornerUniformity`, `cornerRgb`, `likelyOpaqueCard`, `recommendedLogoAction`). Never write ad-hoc PIL scripts.
3. **Run `VITA analyze-app <clip.mp4> --deep --heatmap ui-heatmap.png`** to extract `cleanEndSec`, `detectedStatusBarArtifacts`, `hotspotUvRect`, `safeTextRegions`, and `recommendedPalette`.
4. **Generate budget-conscious fresh media:** 1 cohesive VO + `VITA analyze-voice` / `VITA align-voice --audio` (because Vita Dream Sandbox `transcribe_audio` omits `words[]`), 1 focused Diffusion hook or closing clip, and 1 instrumental BGM (`normalizeLoudness: true`, always `48 kHz` stereo).
5. **Author/adapt scenes purely from UI hotspots and v4.0.0 primitives** (use `compose-from-app` with `resolveAdaptiveStoryAxes` automatic adaptation or explicit `<style> <camera> <text> <fx>` placeholders).

## Reference Asset Fidelity Hard Principle

- Never silently censor, obscure, erase, or distort authentic brand/partner logos or real product/vehicle details in user-provided reference photos. Real example: Green SM vehicles are VinFast cars, so preserve authentic VinFast emblems and steering wheel details.
- Auto-clean ONLY OS screen-capture noise on phone recordings (`screenPatchRects` + `cleanEndSec`).
- For optional cosmetic elements in reference photos (such as foreign license plates or corner editorial watermarks), preserve authentic details in the render and surface a concise **post-delivery optional suggestion** asking if the user wants that shot revised.

## Choose the Pure-Primitive Workflow Track

### Track D (Default): App Screen Recording via 4-Axis Adaptive Story Grammar

1. Run `VITA preflight`, `VITA grammars`, and `VITA analyze-app clip.mp4 --deep --heatmap ui-heatmap.png`.
2. Scaffold directly from measured UI geometry. Omit axis flags to let `resolveAdaptiveStoryAxes` pick orthogonal axes automatically, or pass explicit placeholders:
   ```bash
   VITA compose-from-app clip.mp4 \
     --style <style> \
     --camera-pack <camera> \
     --text-pack <text> \
     --fx-pack <fx> \
     --aspect 9:16 \
     --brand "Brand Name" \
     --cta "Kham pha ngay" \
     --out scene.v1.json
   ```
   Optional flags: `--diffusion-hook <mp4>`, `--voiceover <audio>`, `--bgm <audio>`, `--logo <png>`, `--safe-zone tiktok|reels|shorts`.
   - Trims `screenSegment` within `[cleanStartSec, cleanEndSec]` to exclude trailing OS pull-downs.
   - Injects `screenPatchRects` (`mode: "edge_sample"`) to clean status-bar recording pills in Pass 2 without invalidating Step-1 3D cache.
   - Binds `focusRect`, `lens_magnifier`, `callout_pointer`, `pulse_beacon`, `route_trace`, and `ui_popout` to measured `hotspotUvRect` coordinates.
3. Prefer `transitionTimingMode: "preserve_total"` when matching a fixed runtime or voiceover (default `"overlap"` shortens output by transition overlaps), inspect `timelineSummary` from `validate`/`critique`, and use shot-relative `localStartSec`/`localEndSec` for anchored overlays.
4. Run `VITA critique scene.v1.json --strict`, inspect `VITA contact-sheet --scene scene.v1.json --out sheet.png` and `probe --uv-grid`, then run `VITA render --scene scene.v1.json --out final.mp4`.

### Track A: Manual Multi-Act App Commercial

1. Run `VITA preflight`, `VITA inspect clip.mp4`, and `VITA analyze-app clip.mp4 --out app-map.png`. Read `VITA guide storytelling-and-copy`.
2. Scaffold with `VITA compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out v1.json` (or `feature_macro_dof`). Match colors to `recommendedPalette`.
3. Run `VITA validate v1.json --critique --strict`, fix all errors and warnings, inspect `VITA contact-sheet --scene v1.json --out sheet.png`, then render `VITA render --scene v1.json --out final.mp4`.

### Track C: Hybrid Diffusion Footage (`kind: "footage"`) + 3D Feature Demo Mastering

1. **Voice-first timing contract:** Generate 1 cohesive narration (`generate_speech`). When `transcribe_audio` omits `words[]`, run `VITA analyze-voice vo.wav` and `VITA align-voice --audio` (`silencedetect` defaults: `noiseDb: -32`, `minSilenceSec: 0.25`, `paddingSec: 0.04`) to align plain Vietnamese/English text monotonically while preserving diacritics:
   ```bash
   VITA analyze-voice vo.wav
   VITA align-voice transcript.json --audio vo.wav --scene v1.json --out v1.aligned.json
   ```
   Set `transitionTimingMode: "preserve_total"` so `outputDurationSec === sum(baseFrameCounts)/fps` matches the voiceover timeline exactly.
2. **Match-cut hook handoff:** Place the focused Diffusion clip as `kind: "footage"` (`fit: "cover"`, optional `keepAudio`) cutting into the first 3D `kind: "device"` shot via `cut`, `whip_pan`, `whip_zoom`, or `diagonal_wipe` plus `sfx[].preset` (`shutter_close` / `whoosh_short`).
3. **One-shot UV targeting:** Run `VITA probe --image screen.png --uv-grid --out screen-uv.png` (or `VITA probe --scene v1.aligned.json --time 3.2 --uv-grid --out probe-uv.png`) to read normalized `[u, v, w, h]` coordinates for `uiPopout.sourceUvRect`, `screenPatchRects`, `screenRedactRects`, and `screenUv`.
4. **Pure-primitive depth, contrast, and text FX:**
   - Use per-shot `shot.edgeScrims`: keep footage typography frameless with `textShadow: true` (or a covering edge scrim, no dark center `backdrop` box), and set `shot.edgeScrims: []` on bright 3D shots to disable scene scrims.
   - Anchor overlays with `localStartSec`/`localEndSec` relative to `shotId` instead of brittle absolute `startSec`/`endSec`.
   - Use `highlightSweep.direction` (`"left_to_right"` | `"right_to_left"`), `odometer.digitHeightFactor` (`[0.8, 2.0]`), and `odometer.staggerPerDigit` (`[0, 0.5]`).
   - Master audio with `normalizeLoudness: true` (`-14 LUFS`, forced `48 kHz` stereo via `aformat=sample_rates=48000:channel_layouts=stereo`).
   - Pair beats with `lens_magnifier`, `route_trace`, `pulse_beacon`, `ui_popout`, `callout_pointer`, `tap_ripple`, `shockwave_ring`, `motion_asset`, transitions (`diagonal_wipe`, `split_curtain_h`, `split_curtain_v`, `light_sweep`, `parallax_push`, `shape_portal`, `circle_iris_out`), and `sfx[].preset`.
5. **Verify strictly and render:** Check `timelineSummary` and resolve all 4 v4.0.0 critique codes (`OVERLAY_OUTSIDE_SHOT_WINDOW` error, `FOOTAGE_TEXT_NO_CONTRAST_GUARD` warning, `AUDIO_EXCEEDS_VIDEO_DURATION` warning, `OPAQUE_LOGO_ON_COLORED_BG` warning) plus anti-monotony warnings via `VITA validate v1.aligned.json --critique --strict`, inspect `contact-sheet`, and render `final.mp4`.
