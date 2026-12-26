---
name: vita-video-director
description: Create or revise vertical phone mockup commercials from app screen recordings, static screenshots, or hybrid Diffusion footage + 3D feature demos with vita-mockup-3d v3.1. Supports 4-track routing (Track A analyze-app + multi-act compose, Track B 15 AI Director storyboards + --eco static reuse, Track C hybrid footage + voice-synced 3D mastering, Track D v3.1 UI-driven 4-axis Story Grammar via analyze-app --deep + compose-from-app), Vietnamese typography, and CPU-only Dream Sandbox renders.
---

Run commands from one working directory. Replace `VITA` with the installed local binary (`npx --no-install vita-mockup-3d`) or `node dist/cli.js` in a built checkout.

Choose the workflow track from the user's input media:

## Track A: App Screen Recording (`.mp4` / `.mov`, manual multi-act compose)

1. Run `VITA preflight`, `VITA inspect clip.mp4`, and `VITA analyze-app clip.mp4 --out app-map.png`. Inspect `app-map.png` to locate the highest-activity Hero Moment (`suggestedRole: "macro_highlight"`), segment timestamps, and `recommendedPalette` (`dominantRgb`, `accentPalette`, `recommendedTheme`).
2. Read `VITA guide storytelling-and-copy` before writing copy or scenes. Pick 2 to 3 sharpest benefits instead of walking through every tab sequentially.
3. Scaffold with `VITA compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out v1.json` (or `feature_macro_dof` for shorter ads). Match backdrop and accent colors to `recommendedPalette` (never mix workspace brand colors when advertising an independent app).
4. Run `VITA validate v1.json --critique --strict`. Fix every `error` and every anti-monotony `warning` (`MONOTONOUS_SHOT_LAYOUT`, `REPETITIVE_MOTION_PRESET`, `MISSING_VISUAL_VARIETY`, `TEXT_ON_EVERY_SHOT`, `REPETITIVE_OVERLAY_ANIMATION`).
5. Inspect `VITA contact-sheet --scene v1.json --out sheet.png` (plus `probe` on any tight shot), optionally render `--draft`, then render final `VITA render --scene v1.json --out final.mp4`.

## Track B: Static Screenshots (`.png` / `.jpg`) or Fast 8s `--eco` Promo

1. Run `VITA preflight` once and inspect each screenshot with `VITA inspect FILE`.
2. Run `VITA templates --query "keyboard"` using a short English or Vietnamese keyword. Inspect the top preview image (or `./assets/director/gallery.jpg`) before choosing. Prefer `cost: "low"` on constrained workers.
3. Run `VITA story --template notes --screen shot.png --brand "Memo" --cta "Ghi ngay" --eco --out v1.json`. Repeat `--screen` in narrative order for two-input templates. Omit `--eco` for full camera motion; `--eco` locks single-device poses for fast composite reuse while preserving text animation.
4. Edit overlay text to match the brief and supplied material (keep claims grounded; scenes are silent). Query `VITA schema overlay` only when changing layout.
5. Run `VITA validate v1.json --critique`, inspect `VITA contact-sheet --scene v1.json --out sheet.png`, optionally test `--draft --cache-dir .vita-cache`, then render final once without `--draft`. Report output path, size, duration, render time, and any remaining warnings.

## Track C: Hybrid Diffusion Footage (`kind: "footage"`) + 3D Feature Demo Mastering

Use Track C when combining live-action or AI-generated Diffusion B-roll/hook clips with 3D device feature demonstrations and voiceover-driven pacing:

1. **Voice-first timing contract:** Generate narration first (`generate_speech`), extract word timestamps (`transcribe_audio`), and budget every shot `durationSec` directly from spoken phrase boundaries before writing overlays. Run `VITA align-voice transcript.json --scene v1.json --out v1.aligned.json` to populate relative `wordTimingsSec` automatically on matching text overlays (preserving Vietnamese diacritics).
2. **Match-cut hook handoff:** Place the opening Diffusion clip as a `kind: "footage"` shot (`fit: "cover"`, optional `dim`/`vignette`, `keepAudio`). Design its `first/last frame` practical wipe (such as a closing door, sliding curtain, hand cover, or shutter sweep) to cut cleanly on the occlusion frame into the first 3D `kind: "device"` shot using a hard `cut` or `whip_pan`/`whip_zoom`, paired with `sfx[].preset` (`shutter_close` or `whoosh_short`).
3. **Exact UV targeting in one call:** Run `VITA probe --image screen.png --uv-grid --out screen-uv.png` (or `VITA probe --scene v1.json --time 3.2 --uv-grid --out probe-uv.png`) to read exact normalized `[u, v, w, h]` coordinates for `uiPopout.sourceUvRect`, `screenRedactRects`, `screenPatchRects`, and `screenUv` markers without guessing.
4. **Composable depth and micro-FX separation:** Keep the underlying screen readable by layering independent primitives instead of baking static overlays:
   - Clean OS recording pills or status artifacts in Pass 2 via `screenPatchRects` (`mode: "edge_sample"` or `"solid"`, Step-1 cache invariant), alongside `screenDimKeyframes`, `screenBlurKeyframes`, and `screenRedactRects`.
   - Elevate target UI controls with `kind: "ui_popout"` (`perspective_match` or `flatten_overflow`), `lens_magnifier` (`circle` / `squircle` optical loupe), `route_trace` (animated glowing bezier/polyline waypoint path), `pulse_beacon` (concentric radar beacon), `tap_ripple`, `shockwave_ring`, and `motion_asset` (`padlock`, `shield_check`, or PNG `framePaths`).
   - Pair beat cuts with v3/v3.1 transitions (`diagonal_wipe`, `split_curtain_h`, `split_curtain_v`, `light_sweep`, `parallax_push`, `shape_portal`, `circle_iris_out`/`circle_iris_in`, `whip_zoom`, `whip_pan`), kinetic typography (`highlight_sweep`, `split_curtain`, `callout_pointer`, `counter.style: "odometer_roll"`, `line_stagger`, `scale_implode`), camera motions (`whip_orbit_reveal`, `dolly_hotspot_zoom`, `flat_lay_glide`, `parallax_duo_stack`), and built-in `sfx[].preset` cues.
5. **Verify and render:** Run `VITA validate v1.aligned.json --critique --strict`, inspect `VITA contact-sheet --scene v1.aligned.json --out sheet.png` plus `probe --uv-grid` on pop-out frames, then run `VITA render --scene v1.aligned.json --out final.mp4`.

## Track D: v3.1 UI-Driven Composable Story Grammar (`analyze-app --deep` + `compose-from-app`)

Use Track D as the default fast path for raw mobile screen recordings (`.mp4` / `.mov`) when you want data-driven hotspot binding, automatic OS Control Center exclusion, automatic status-bar recording-pill patching, and non-template visual variety across 4 orthogonal axes:

1. **Inspect axes and deep UI map:** Run `VITA grammars` to list all 4 orthogonal axes (`style`, `cameraPack`, `textPack`, `fxPack`) and curated starter combinations. Run `VITA analyze-app clip.mp4 --deep --heatmap ui-heatmap.png` to inspect detected UI interaction events (`tap_control`, `modal_popup`, `scroll_feed`, `screen_transition`, `os_chrome_artifact`), `cleanEndSec`, `detectedStatusBarArtifacts`, and measured `hotspotUvRect` regions.
2. **Compose directly from measured UI geometry:** Generate a strict-critique-ready scene in one command by choosing 4 independent axes (zero hardcoded brand templates):
   ```bash
   VITA compose-from-app clip.mp4 \
     --style kinetic_mobility \
     --camera-pack dynamic_whip \
     --text-pack highlight_editorial \
     --fx-pack diagonal_loupe \
     --aspect 9:16 \
     --brand "Brand Name" \
     --cta "Khám phá ngay" \
     --out scene.v1.json
   ```
   Optional media flags: `--diffusion-hook <mp4>`, `--voiceover <audio>`, `--bgm <audio>`, `--logo <png>`, `--safe-zone tiktok|reels|shorts`.
   - Every `screenSegment` is trimmed strictly within `[cleanStartSec, cleanEndSec]`, excluding trailing OS Control Center or system pull-downs.
   - Every device shot and multi-device layer automatically receives `screenPatchRects` (`mode: "edge_sample"`) erasing detected status-bar recording pills in Pass 2 without invalidating Step-1 3D cache.
   - `focusRect`, `lens_magnifier`, `callout_pointer`, `pulse_beacon`, `route_trace`, and `ui_popout` bind directly to measured `hotspotUvRect` coordinates from the recording.
3. **Customize copy and verify strictly:** Adapt Vietnamese/English copy to the brief if needed, run `VITA critique scene.v1.json --strict` (target `0 errors` and `0 warnings`), inspect `VITA contact-sheet --scene scene.v1.json --out sheet.png` and `probe --uv-grid` on hotspot frames, then run `VITA render --scene scene.v1.json --out final.mp4`.
