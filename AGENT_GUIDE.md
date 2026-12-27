# AGENT_GUIDE.md: `vita-mockup-3d` v5.0.0 (Cinema-First Hybrid Engine)

CPU-only 3-step 3D device mockup commercial renderer + AI Video Diffusion hybrid pipeline for Vita Dream Sandbox (Node 20+, FFmpeg 5.1+, optional `@napi-rs/canvas` via `NODE_PATH`, no GPU). Never patch files inside `node_modules/vita-mockup-3d`.

## 0. Cinema-First Quality Mandate (Read First: No Credit Caps)

Priority #1 is **agency-grade broadcast commercial quality**, NOT credit savings. When the user supplies `[app screen recording + real product/context photos + logo]`, execute the full Cinema-First hybrid workflow automatically even if the prompt never mentions Diffusion, voiceover, or BGM:

- **Generate 2 to 4+ real AI Diffusion video clips with `generate_video`:** Use Diffusion freely for the opening hook, lifestyle/interior/exterior cutaways, and hero closing shot. Top models (call `list_models(kind="video")` if picking explicitly, or leave `Auto`): `Seedance 2.0`, `Veo 3.1 Fast`, `Wan 3.0 Prime`, `FLUX 3.1 Video`. Set `generateAudio: false` when mixing custom BGM + SFX.
- **HARD BAN on `ffmpeg zoompan`, pan-crop, and blurred pillarboxes:** NEVER fake cinematic motion from product/vehicle/context still photos with `ffmpeg zoompan`, horizontal pan-crops, or landscape stills centered on blurred vertical backdrops. `critique --strict` mechanically flags these via `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, and `FOOTAGE_SUSPECTED_STATIC_PAN`.
- **2-step pipeline for landscape or low-res reference photos (`inspect` reports `cinemaRecommendation: "landscape_or_lowres_photo_recompose_9x16_with_generate_image_then_generate_video"`):**
  1. Call `generate_image` (`aspectRatio: "9:16"`, passing the photo with `role: "subject to preserve"`) to recompose it into a crisp native `9:16` vertical cinematic keyframe preserving authentic brand/partner identity (e.g., VinFast emblem, steering wheel, center touchscreen). Inspect pixels with `view`; regenerate if identity warps.
  2. Call `generate_video` (`aspectRatio: "9:16"`, `firstFrame` = the crisp `9:16` keyframe, `durationSeconds: 4..6`, `resolution: "720p"` or `"1080p"`). Extract keyframes via `ffmpeg`, inspect with `read`, and **regenerate** any flawed shot.
- **Unified Time-of-Day Continuity & AI Logic Audit:** Lock ONE shared `time_of_day + weather + color_temp` clause verbatim across ALL `generate_image`/`generate_video` prompts so exterior and cabin shots match (never dusk exterior -> sunny afternoon cabin). On `view`/`read`, audit: **gear/mode matches motion (`D`, never `P` while driving!)**, legible dashboard/AC digits (no `222`/garbled text), natural hands, crisp logos. Regenerate BEFORE animating.
- **Reference Asset Fidelity (With Diffusion):** Keep authentic brand/partner logos (e.g., VinFast emblems on Green SM cars) by conditioning `generate_image`/`generate_video` with `firstFrame` + `role: "subject to preserve"` and regenerating bad takes. NEVER skip Diffusion! Auto-clean ONLY OS screen-capture noise (`screenPatchRects` + `cleanEndSec`) and skip raw app splash/spinner/skeleton loading frames. Preserve optional cosmetic details (foreign plates) and offer a post-delivery optional suggestion.

## 1. Creative Story Freedom (6 Archetypes: Never Clone One Formula)

Design a fresh story, hook concept, Vietnamese voiceover script, pacing, and effect pairing for every brief. Choose one distinct narrative lens (or blend two) instead of repeating one fixed formula:

1. **Sensory Arrival:** Open mid-motion in real light (Diffusion exterior), match-cut into the 3D phone tap, cutaway to cabin relief, close on arrival.
2. **Friction-to-Relief:** Open with a sharp problem (`problem_relief` arc), jump to metric/price certainty in 3D, cut to smooth ride, close with CTA.
3. **POV Passenger Ride:** First-person flow (`pov_journey` arc) from curb pickup through route UI into cabin interior, ending on moving footage.
4. **Metric Proof Escalation:** Fast cuts (`editorial_montage` arc) intercutting 2 to 3 Diffusion clips with `odometer_roll`, `ui_popout`, and text-free 3D macros.
5. **Visual Metaphor Match-Cut:** Match motion exit (wheel spin, door slide, tap) to 3D phone entrance (`whip_pan`, `diagonal_wipe`, `light_sweep`, `cut`).
6. **Editorial Brand Film:** Calm typography (`minimal_keynote`/`editorial_serif`), warm `footage.grade`, breathing shots, resolved musical swell.

Rule of truth: 100% of app features, prices, and proof metrics MUST come verbatim from the analyzed UI recording (`analyze-app --deep`). Match backdrop/accent colors to `recommendedPalette` for independent apps.

## 2. End-to-End Hybrid Production Pipeline (`v5.0.0`)

1. **Install locally (`EALLOWREMOTE` rule):** Always fetch with `curl` first, never bare `npm install https://...`.
   ```bash
   curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v5.0.0-rc.2/vita-mockup-3d-5.0.0-rc.2.tgz
   npm install --no-audit --no-fund ./vita-mockup-3d.tgz
   rm -f ./vita-mockup-3d.tgz
   ```
2. **Preflight, inspect every input & clean opaque logos (no ad-hoc PIL scripts):**
   ```bash
   npx vita-mockup-3d preflight
   npx vita-mockup-3d inspect app.mp4
   npx vita-mockup-3d inspect car.jpg
   npx vita-mockup-3d inspect wheel.jpg
   npx vita-mockup-3d inspect logo.png
   ```
   Read `cinemaRecommendation`, `likelyOpaqueCard`, `hasTransparentPixels`, `cornerRgb`, and `recommendedLogoAction`. When `recommendedLogoAction === "strip_solid_bg_or_match_bg"` (or `cinemaRecommendation === "opaque_logo_run_clean_logo"`), run:
   ```bash
   npx vita-mockup-3d clean-logo logo.png --out logo_rgba.png --min-width 1024
   ```
3. **Dissect UI recording:**
   ```bash
   npx vita-mockup-3d analyze-app app.mp4 --deep --heatmap ui-heatmap.png
   ```
   Use `cleanEndSec`, `detectedStatusBarArtifacts`, `hotspotUvRect`, `safeTextRegions`, and `recommendedPalette`. Extract key UI frames and run `probe --image screen.png --uv-grid --out uv.png` for exact `[u, v, w, h]` coordinates.
4. **Generate fresh cinema media in parallel:**
   - **2 to 4 Diffusion clips (`generate_video`):** Recompose landscape/low-res refs to `9:16` with `generate_image` first (`view` to verify). Verify generated clip keyframes with `read` and regenerate any distorted shot.
   - **1 cohesive Vietnamese voiceover (`generate_speech`):** Natural, punchy commercial script matching the chosen creative archetype.
   - **1 custom instrumental BGM (`generate_music`):** Explicitly state `"Instrumental only, no vocals"` and BPM matching `beatSync`.
5. **Align voice directly without JSON boilerplate:**
   Because Sandbox `transcribe_audio` omits word-level `words[]`, run standalone `align-voice` (no `--scene` required to get phrase/word timestamps; pass `--scene` only to write aligned overlays):
   ```bash
   npx vita-mockup-3d align-voice --text "Câu thoại tiếng Việt đầy đủ..." --audio vo.mp3 --out vo-aligned.json
   ```
6. **Compose hybrid scene (multi-clip Diffusion + 3D primitives):**
   ```bash
   npx vita-mockup-3d compose-from-app app.mp4 \
     --footage-hook hook.mp4 \
     --footage-cutaway cabin.mp4 \
     --footage-closing closing.mp4 \
     --narrative-arc auto \
     --logo logo_rgba.png \
     --voiceover vo.mp3 \
     --bgm bgm.mp3 \
     --aspect 9:16 \
     --brand "Brand Name" \
     --cta "Đặt ngay" \
     --out scene.v1.json
   ```
   Omit `--style`, `--camera-pack`, `--text-pack`, `--fx-pack` to let `resolveAdaptiveStoryAxes` adapt to UI luminance/palette/motion, or pick orthogonal axes from `npx vita-mockup-3d grammars`. Refine copy, `footage.grade` (`contrast`, `saturation`, `brightness`, `warmth`), `shot.edgeScrims`, `localStartSec`/`localEndSec`, `ui_popout`, `odometer_roll`, `highlight_sweep`, `callout_pointer`, `lens_magnifier`, `route_trace`, `pulse_beacon`, and `sfx[].preset`.
7. **Strict QA before AND after render:**
   ```bash
   npx vita-mockup-3d validate scene.v1.json --critique --strict
   npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png
   npx vita-mockup-3d render --scene scene.v1.json --draft --out draft.mp4
   npx vita-mockup-3d render --scene scene.v1.json --out final.mp4
   npx vita-mockup-3d audit-render final.mp4 --scene scene.v1.json --out-grid audit-grid.png --interval 1.0
   ```
   - Visually inspect `audit-grid.png` with `read` (check logos, text contrast, diacritics, framing, match-cuts, zero pillarboxes/glitches).
   - Extract the final audio track (`ffmpeg -y -i final.mp4 -vn -acodec libmp3lame -q:a 2 final_audio.mp3`) and run `transcribe_audio(path="final_audio.mp3")` to confirm Vietnamese speech is complete, unclipped, and intelligible.
   - Only after `validate --critique --strict` AND `audit-render` pass (`ok: true`, `0` errors, `0` warnings), call `finalize` on the final MP4.

## 3. Compact Primitives & `v5.0.0` Critique Reference

Never grep `dist/schema.d.ts`: run `npx vita-mockup-3d schema` (or `schema shot`, `schema overlay`, `schema audio`). Read targeted guides via `npx vita-mockup-3d guide <topic>` (`workflow`, `storytelling-and-copy`, `lighting`, `camera-and-shots`, `color-and-background`, `typography`, `audio-and-music`, `recipes`).

- **Timing:** Use `transitionTimingMode: "preserve_total"` when locking to VO/multi-clip footage (default `"overlap"` shortens output). Check `timelineSummary` in `validate`/`critique` output. Prefer `localStartSec`/`localEndSec` over absolute `startSec`/`endSec`.
- **Contrast & Text FX:** Use per-shot `shot.edgeScrims` (frameless `textShadow: true` or covering edge scrim on `footage`, never a dark center `backdrop` box; `[]` on bright 3D shots). Supports `highlightSweep.direction` (`"left_to_right"` | `"right_to_left"`), `odometer.digitHeightFactor` (`[0.8, 2.0]`), `odometer.staggerPerDigit` (`[0, 0.5]`).
- **Audio:** `normalizeLoudness: true` forces `-14 LUFS` at `48000` Hz stereo (`aformat=sample_rates=48000:channel_layouts=stereo`).

| Critique Code | Severity | Meaning & Fix |
| :--- | :--- | :--- |
| `OVERLAY_OUTSIDE_SHOT_WINDOW` | `error` | Absolute `startSec`/`endSec` spills past `shotId`; switch to `localStartSec`/`localEndSec`. |
| `FOOTAGE_PILLARBOX_OR_BLUR_PAD` | `warning` | Blurred vertical pad or heavy `contain` letterbox; recompose `9:16` via `generate_image` then `generate_video`. |
| `FOOTAGE_LOW_RESOLUTION` | `warning` | Source `< 720px` short edge or `> 48%` cover crop loss; regenerate native `>= 720p` clip via `generate_video`. |
| `FOOTAGE_SUSPECTED_STATIC_PAN` | `warning` | Clip looks like 2D `ffmpeg zoompan`/pan-crop; replace with real `generate_video` clip. |
| `FOOTAGE_TEXT_NO_CONTRAST_GUARD` | `warning` | Footage text lacks `textShadow: true`, `edgeScrim` (`>= 0.25`), or `backdrop` (`>= 0.35`). |
| `AUDIO_EXCEEDS_VIDEO_DURATION` | `warning` | VO runs past video end (`+0.5s`); extend shots, trim VO, or use `preserve_total`. |
| `OPAQUE_LOGO_ON_COLORED_BG` | `warning` | Logo has opaque rectangular background; run `clean-logo` first. |
| `MONOTONOUS_SHOT_LAYOUT` / `REPETITIVE_MOTION_PRESET` / `MISSING_VISUAL_VARIETY` / `TEXT_ON_EVERY_SHOT` / `REPETITIVE_OVERLAY_ANIMATION` | `warning` | Vary camera angles, add macro/DOF/footage contrast, keep `>= 1` text-free shot, mix entrances. |

3-Step Cache: Step 1 (3D/lighting/`transitionTimingMode`), Step 2 (`screenSegment`/`footage`/`grade`/`screenPatchRects`/`background`), Step 3 (`overlays`/`edgeScrims`/`transitionIn`/`audio`/`sfx[]`). Tools: `diff-scene`, `probe --uv-grid`, `compare --diff-mask`.
