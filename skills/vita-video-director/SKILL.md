---
name: vita-video-director
description: Create or revise vertical phone mockup commercials from app screen recordings, static screenshots, or hybrid Diffusion footage + 3D feature demos with vita-mockup-3d. Supports 3-track routing (Track A analyze-app + multi-act compose, Track B 15 AI Director storyboards + --eco static reuse, Track C hybrid footage + voice-synced 3D mastering), Vietnamese typography, and CPU-only Dream Sandbox renders.
---

Run commands from one working directory. Replace `VITA` with the installed local binary (`npx --no-install vita-mockup-3d`) or `node dist/cli.js` in a built checkout.

Choose the workflow track from the user's input media:

## Track A: App Screen Recording (`.mp4` / `.mov`, multi-screen 10-25s commercial)

1. Run `VITA preflight`, `VITA inspect clip.mp4`, and `VITA analyze-app clip.mp4 --out app-map.png`. Inspect `app-map.png` to locate the highest-activity Hero Moment (`suggestedRole: "macro_highlight"`), segment timestamps, and `recommendedPalette` (`dominantRgb`, `accentPalette`, `recommendedTheme`).
2. Read `VITA guide storytelling-and-copy` before writing copy or scenes. Pick 2-3 sharpest benefits instead of walking through every tab sequentially.
3. Scaffold with `VITA compose --theme <recommendedTheme> --blueprint launch_multi_act --aspect 9:16 --out v1.json` (or `feature_macro_dof` for shorter ads). Match backdrop and accent colors to `recommendedPalette` (never mix workspace brand colors when advertising an independent app).
4. Run `VITA validate v1.json --critique`. Fix every `error` AND every anti-monotony `warning` (`MONOTONOUS_SHOT_LAYOUT`, `REPETITIVE_MOTION_PRESET`, `MISSING_VISUAL_VARIETY`, `TEXT_ON_EVERY_SHOT`, `REPETITIVE_OVERLAY_ANIMATION`).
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
3. **Exact UV targeting in one call:** Run `VITA probe --image screen.png --uv-grid --out screen-uv.png` (or `VITA probe --scene v1.json --time 3.2 --uv-grid --out probe-uv.png`) to read exact normalized `[u, v, w, h]` coordinates for `uiPopout.sourceUvRect`, `screenRedactRects`, and `screenUv` markers without guessing.
4. **Composable depth and micro-FX separation:** Keep the underlying screen readable by layering independent primitives instead of baking static overlays:
   - Dim or blur inactive screen regions in Pass 2 via `screenDimKeyframes`, `screenBlurKeyframes`, and `screenRedactRects` (Step-1 cache invariant).
   - Elevate target UI controls with `kind: "ui_popout"` (`mode: "perspective_match"` while angled, or `mode: "flatten_overflow"` when breaking past bezels), timed with `tap_ripple` / `shockwave_ring` at `screenUv` and procedural/external `motion_asset` (`padlock`, `shield_check`, or PNG `framePaths`).
   - Animate clean screens offline as Sandbox Canvas Motion-UI `.mp4` clips when no raw app recording exists, and pair beat cuts with custom transitions (`shape_portal`, `circle_iris_out`/`circle_iris_in`, `whip_zoom`, `whip_pan`), `line_stagger` / `scale_implode` text timing, and built-in `sfx[].preset` cues (`tap_soft`, `lock_click`, `whoosh_short`, `pop_elevate`, `shutter_close`, `brand_chime`).
5. **Verify and render:** Run `VITA validate v1.aligned.json --critique` (footage shots count as visual variety and FX layers are exempt from text-overlap false positives), inspect `VITA contact-sheet --scene v1.aligned.json --out sheet.png` plus `probe --uv-grid` on pop-out frames, then run `VITA render --scene v1.aligned.json --out final.mp4`.
