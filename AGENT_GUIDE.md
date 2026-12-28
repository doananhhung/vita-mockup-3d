# AGENT_GUIDE.md: `vita-mockup-3d` v5.2.0 (Cinema-First Hybrid 3D Engine)

CPU-only 3-step 3D device mockup commercial renderer + AI Video Diffusion hybrid pipeline for Vita Dream Sandbox (Node 20+, FFmpeg 5.1+, optional `@napi-rs/canvas` via `NODE_PATH`, no GPU). Never patch files inside `node_modules/vita-mockup-3d`.

## 0. Cinema-First Quality Mandate (No Credit Caps)

Priority #1 is **agency-grade broadcast commercial quality**, NOT credit savings. When the user supplies `[app screen recording + real product/context photos + logo]`, execute the full Cinema-First hybrid workflow automatically:

- **Generate 2 to 4+ real AI Diffusion video clips with `generate_video`:** Use Diffusion for the opening hook, lifestyle/environment/detail cutaways, and hero closing shot. Top models (or `Auto`): `Seedance 2.0`, `Veo 3.1 Fast`, `Wan 3.0 Prime`, `FLUX 3.1 Video`. Set `generateAudio: false` when mixing custom BGM + SFX.
- **HARD BAN on `ffmpeg zoompan`, pan-crop, and blurred pillarboxes:** NEVER fake cinematic motion from still photos with `ffmpeg zoompan` or blurred vertical backdrops (`critique --strict` flags `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, `FOOTAGE_SUSPECTED_STATIC_PAN`).
- **2-step pipeline for landscape/low-res reference photos (`cinemaRecommendation: "landscape_or_lowres_photo_recompose_9x16_with_generate_image_then_generate_video"`):**
  1. `generate_image` (`aspectRatio: "9:16"`, `role: "subject to preserve"`) preserving authentic brand/partner identity, product silhouette, hardware details, and packaging markings. Inspect pixels via `view`; regenerate if warped.
  2. `generate_video` (`aspectRatio: "9:16"`, `firstFrame`, `durationSeconds: 4..6`, `resolution: "720p"` or `"1080p"`). Inspect keyframes via `read` and regenerate flaws.
- **Unified Time-of-Day Continuity & Physical/State Logic Audit:** Lock ONE shared `time_of_day + weather + color_temp` clause verbatim across ALL `generate_image`/`generate_video` prompts (exterior and interior/closeup shots MUST match). On `view`/`read`, audit physical and state logic: moving subjects match active indicators/displays, digits and labels are legible, hands are natural, and logos are crisp.
- **Reference Asset Fidelity:** Preserve authentic brand/partner marks and real product details by conditioning `generate_image`/`generate_video` with `firstFrame` + `role: "subject to preserve"` and regenerating bad takes. Auto-clean ONLY OS screen-capture noise (`screenPatchRects` + `cleanEndSec`). Keep optional cosmetic details intact and offer a concise post-delivery optional suggestion.

## 1. First-Principles Composition & Creative Range (`v5.2.0`)

Study the actual screens of the app recording FIRST, then **design a fresh visual language tailored to the brand's domain, mood, and audience**. Avoid shrinking every device shot into a tiny box (`heightRatio: 0.56`), locking every headline to one edge slot, or recycling a single layout formula across brands.

- **Explore the full primitive catalog before authoring:** Run `npx vita-mockup-3d grammars` and `npx vita-mockup-3d schema [scene|shot|overlay|audio]` to see all 3D framing presets (`hero_large`, `top_bleed_macro`, `bottom_bleed_hero`, `bottom_peek`, `top_heavy`, `left_third`, `right_third`, `center`), multi-device stacks (`devices[]`), camera motions (`hero_three_quarter`, `diagonal_macro_glide`, `flat_lay_glide`, `low_angle_pitch_reveal`, `dolly_hotspot_zoom`, `parallax_duo_stack`, `orbit_showcase`), optical DOF (`blurKeyframes`), and 17 `transitionIn` types.
- **Pick micro-FX that fit the screen content (1 to 2 per beat, never all at once):**
  - Data / scores / breakdowns: `donut_chart`, `counter` (`standard` or `odometer_roll` with `digitHeightFactor`/`staggerPerDigit`), or `callout`.
  - Spatial details / tiny typography / maps / charts: `lens_magnifier`, `route_trace`, `callout_pointer`, or `pulse_beacon`.
  - Interactive rows / toggles / confirmations: `ui_popout` (`style: "tactile_card"` borderless dual-layer shadow or `"neon_frame"`, optional true 3D `+Z` lift with `zLiftMeters`, `thicknessMeters`, `autoScreenDim`, `sheenOpacity`), `tap_ripple` (`followPopoutId` when targeting a lifted popout), `shockwave_ring`, or `motion_asset`.
- **Cohesive auto-stacking & surface polish:** Portrait `top_safe`/`bottom_safe` stacks automatically anchor close to the phone bounding box using optical pair gaps. Do NOT stack extra `offsetYPx` overrides on top of auto-stacking. Optionally apply `badgeStyle: "glass_pill"` and `textGradient` (`topRgb`/`bottomRgb`) for crisp focal hierarchy.
- **Rhythm & restraint:** Vary camera distance, angle, and text placement (`top_safe`, `bottom_safe`, `left_col`/`right_col`, `center`) across adjacent shots. Keep at least 1 text-free breathing shot (close-up 3D motion or cinema cutaway). Mix text entrances (`highlight_sweep` LTR/RTL, `split_curtain`, `word_stagger`, `blur_in`, `char_blur_in`, `mask_reveal`) and inline `*accent*` spans. All app features, prices, and metrics MUST come verbatim from `analyze-app --deep`.

## 2. End-to-End Hybrid Production Pipeline (`v5.2.0`)

1. **Install locally (`EALLOWREMOTE` rule):** Always fetch with `curl` first, never bare `npm install https://...`.
   ```bash
   curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v5.2.0/vita-mockup-3d-5.2.0.tgz
   npm install --no-audit --no-fund ./vita-mockup-3d.tgz
   rm -f ./vita-mockup-3d.tgz
   ```
2. **Preflight, inspect every input & clean opaque logos (no ad-hoc PIL scripts):**
   ```bash
   npx vita-mockup-3d preflight
   npx vita-mockup-3d inspect app.mp4
   npx vita-mockup-3d inspect product.jpg
   npx vita-mockup-3d inspect context.jpg
   npx vita-mockup-3d inspect logo.png
   ```
   When `recommendedLogoAction === "strip_solid_bg_or_match_bg"` (or `likelyOpaqueCard: true` / `cinemaRecommendation === "opaque_logo_run_clean_logo"`), run:
   ```bash
   npx vita-mockup-3d clean-logo logo.png --out logo_rgba.png --min-width 1024
   ```
3. **Dissect UI recording & extract UV coordinates:**
   ```bash
   npx vita-mockup-3d analyze-app app.mp4 --deep --heatmap ui-heatmap.png
   npx vita-mockup-3d probe --image screen_frame.png --uv-grid --out uv_frame.png
   ```
   Read `uv_frame.png` to grab exact `[u, v, w, h]` rects and `[u, v]` centers for spatial micro-FX.
4. **Generate fresh cinema media in parallel:** 2 to 4 `generate_video` clips (`generate_image` 9:16 first for landscape/low-res refs, `view`/`read` every take), 1 Vietnamese `generate_speech` voiceover, and 1 instrumental `generate_music` track tailored to the brand's sonic identity.
5. **Align voice directly without JSON boilerplate:**
   ```bash
   npx vita-mockup-3d analyze-voice vo.mp3
   npx vita-mockup-3d align-voice --text "Câu thoại tiếng Việt đầy đủ..." --audio vo.mp3 --out vo-aligned.json
   ```
6. **Author `scene.v1.json` around the brand's real UI moments** (or use `compose-from-app` as an optional starting scaffold, then customize shots, framing, micro-FX, copy, and pacing):
   ```bash
   # Optional starting scaffold (customize shots[] and copy afterward)
   npx vita-mockup-3d compose-from-app app.mp4 \
     --footage-hook hook.mp4 \
     --footage-cutaway cutaway.mp4 \
     --footage-closing closing.mp4 \
     --narrative-arc auto \
     --logo logo_rgba.png \
     --voiceover vo.mp3 \
     --bgm bgm.mp3 \
     --aspect 9:16 \
     --brand "<Brand Name>" \
     --cta "<CTA>" \
     --out scene.scaffold.json
   ```
   Omit style axes to let `resolveAdaptiveStoryAxes` adapt to the UI palette, or pick from `npx vita-mockup-3d grammars`. Set `transitionTimingMode: "preserve_total"`, `localStartSec`/`localEndSec`, per-shot `shot.edgeScrims`, `footage.grade`, and `normalizeLoudness: true` (`48 kHz` / `48000` Hz stereo `-14 LUFS`).
7. **Strict QA before AND after render:**
   ```bash
   npx vita-mockup-3d validate scene.v1.json --critique --strict
   npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png
   npx vita-mockup-3d render --scene scene.v1.json --draft --out draft.mp4
   npx vita-mockup-3d render --scene scene.v1.json --out final.mp4
   npx vita-mockup-3d audit-render final.mp4 --scene scene.v1.json --out-grid audit-grid.png --interval 1.0
   ```
   Run `render` directly in the foreground (never background with `sleep` polling). Step-2 cache stays warm across overlay, copy, audio, and transition edits (including `ui_popout` and `tap_ripple`).
   Visually inspect `audit-grid.png` (plus close-up PNGs of key device shots via `ffmpeg` + `read`) to check phone scale, overlay contrast, diacritics, logos, and transitions. Extract final audio (`ffmpeg -y -i final.mp4 -vn -acodec libmp3lame -q:a 2 final_audio.mp3`) and run `transcribe_audio`. Only after `validate --critique --strict` AND `audit-render` return `ok: true` (`0` errors, `0` warnings), call `finalize`.

## 3. Compact Schema & Critique Reference (`v5.2.0`)

Never grep `dist/schema.d.ts`: run `npx vita-mockup-3d schema [scene|shot|overlay|audio]` or `guide <topic>`. Always check `timelineSummary` in `validate`/`critique` output.

| Critique Code | Severity | Meaning & Fix |
| :--- | :--- | :--- |
| `OVERLAY_OUTSIDE_SHOT_WINDOW` | `error` | Absolute `startSec`/`endSec` spills past `shotId`; switch to `localStartSec`/`localEndSec`. |
| `LOW_BOTTOM_MARGIN` | `warning` | Small phone sunk near bottom leaving empty top void; enlarge scale, pick a bold framing/bleed preset, or use an angled 3D/multi-device shot. |
| `FOOTAGE_PILLARBOX_OR_BLUR_PAD` | `warning` | Blurred vertical pad or `contain` letterbox; recompose `9:16` via `generate_image` then `generate_video`. |
| `FOOTAGE_LOW_RESOLUTION` | `warning` | Source `< 720px` short edge or `> 48%` cover crop loss; regenerate native `>= 720p` clip. |
| `FOOTAGE_SUSPECTED_STATIC_PAN` | `warning` | Clip looks like 2D `ffmpeg zoompan`/pan-crop; replace with real `generate_video` clip. |
| `FOOTAGE_TEXT_NO_CONTRAST_GUARD` | `warning` | Footage text lacks `textShadow: true`, `edgeScrim` (`>= 0.25`), or `backdrop` (`>= 0.35`). |
| `AUDIO_EXCEEDS_VIDEO_DURATION` | `warning` | VO runs past video end (`+0.5s`); extend shots, trim VO, or use `preserve_total`. |
| `SEGMENT_SHORTER_THAN_PADDED_SHOT` | `warning` | `footage`/`screenSegment` ends before the shot (plus `preserve_total` transition overlap); set `holdEndFrame: true` or extend `endSec`. |
| `OPAQUE_LOGO_ON_COLORED_BG` | `warning` | Logo has opaque rectangular background; run `clean-logo` first. |
| `EXCESSIVE_TEXT_STACK_GAP` / `TEXT_DEVICE_TOO_FAR` | `warning` | Large vertical gap between stacked overlays or between `top_safe`/`bottom_safe` copy and the phone; remove stacked `offsetYPx` overrides and let optical auto-stacking anchor text to the device. |
| `MONOTONOUS_SHOT_LAYOUT` / `REPETITIVE_MOTION_PRESET` / `MISSING_VISUAL_VARIETY` / `TEXT_ON_EVERY_SHOT` / `REPETITIVE_OVERLAY_ANIMATION` | `warning` | Vary camera angles, framing scale, edge-bleeds, DOF/multi-device beats, text slots, and entrances; keep `>= 1` text-free shot. |

3-Step Cache: Step 1 (3D/lighting/`transitionTimingMode`), Step 2 (`screenSegment`/`footage`/`grade`/`screenPatchRects`/`background`), Step 3 (`overlays`/`edgeScrims`/`transitionIn`/`audio`/`sfx[]`).
