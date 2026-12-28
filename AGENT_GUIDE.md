# AGENT_GUIDE.md: `vita-mockup-3d` v5.1.0 (Cinema-First Hybrid + Tactile Macro Engine)

CPU-only 3-step 3D device mockup commercial renderer + AI Video Diffusion hybrid pipeline for Vita Dream Sandbox (Node 20+, FFmpeg 5.1+, optional `@napi-rs/canvas` via `NODE_PATH`, no GPU). Never patch files inside `node_modules/vita-mockup-3d`.

## 0. Cinema-First Quality Mandate (No Credit Caps)

Priority #1 is **agency-grade broadcast commercial quality**, NOT credit savings. When the user supplies `[app screen recording + real product/context photos + logo]`, execute the full Cinema-First hybrid workflow automatically:

- **Generate 2 to 4+ real AI Diffusion video clips with `generate_video`:** Use Diffusion for the opening hook, lifestyle/interior/exterior cutaways, and hero closing shot. Top models (or `Auto`): `Seedance 2.0`, `Veo 3.1 Fast`, `Wan 3.0 Prime`, `FLUX 3.1 Video`. Set `generateAudio: false` when mixing custom BGM + SFX.
- **HARD BAN on `ffmpeg zoompan`, pan-crop, and blurred pillarboxes:** NEVER fake cinematic motion from still photos with `ffmpeg zoompan` or blurred vertical backdrops (`critique --strict` flags `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, `FOOTAGE_SUSPECTED_STATIC_PAN`).
- **2-step pipeline for landscape/low-res reference photos (`cinemaRecommendation: "landscape_or_lowres_photo_recompose_9x16_with_generate_image_then_generate_video"`):**
  1. `generate_image` (`aspectRatio: "9:16"`, `role: "subject to preserve"`) preserving authentic brand/partner identity (e.g., VinFast emblem, steering wheel, center touchscreen). Inspect pixels via `view`; regenerate if warped.
  2. `generate_video` (`aspectRatio: "9:16"`, `firstFrame`, `durationSeconds: 4..6`, `resolution: "720p"` or `"1080p"`). Inspect keyframes via `read` and regenerate flaws.
- **Unified Time-of-Day Continuity & AI Logic Audit:** Lock ONE shared `time_of_day + weather + color_temp` clause verbatim across ALL `generate_image`/`generate_video` prompts (exterior MUST match cabin windshield!). On `view`/`read`, audit: **gear/mode matches motion (`D`, never `P` while driving!)**, legible dashboard/AC digits, natural hands, crisp logos.
- **Reference Asset Fidelity:** Preserve authentic brand/partner logos (e.g., VinFast emblems on Green SM cars) by conditioning `generate_image`/`generate_video` with `firstFrame` + `role: "subject to preserve"` and regenerating bad takes. Auto-clean ONLY OS screen-capture noise (`screenPatchRects` + `cleanEndSec`). Preserve optional cosmetic details (foreign plates) and offer a concise post-delivery optional suggestion.

## 1. Bold Framing & Tactile Card Craft (`v5.1.0` - Do Not Use Tiny Phones or Rigid Templates)

Read the actual screens of the app recording FIRST, then **direct each shot around what that screen shows**. Never trap every device shot in a tiny centered box (`heightRatio: 0.56`) or lock every headline to `top_safe`! Alternate between these 4 signature grammars:

1. **Hero Large + Tactile Popout + Synced Tap Ripple** (interactive UI toggle/row/card):
   Phone fills `~74%` of frame height (`framing: "hero_large"` or `viewport: { centerX: 0.5, centerY: 0.615, heightRatio: 0.74 }`) so UI text is crisp and legible. Lift the active row/card **cleanly with borderless dual-layer shadow** (`style: "tactile_card"`, `popScale: 1.06`, no neon border/glow) AND layer a synchronized `tap_ripple` (`followPopoutId`) right over the button/checkbox UV while camera pushes in:
   ```json
   { "id": "pop-row", "kind": "ui_popout", "shotId": "s_opt", "localStartSec": 0.4, "localEndSec": 3.2,
     "enterDurationSec": 0.45,
     "uiPopout": { "sourceUvRect": [0.06, 0.56, 0.88, 0.12], "mode": "perspective_match", "style": "tactile_card", "popScale": 1.06, "liftYPx": -6, "radiusPx": 22, "elevationShadow": true, "shadowStrength": 1.1 } },
   { "id": "tap-row", "kind": "tap_ripple", "shotId": "s_opt", "localStartSec": 0.7, "localEndSec": 1.9,
     "screenUv": [0.86, 0.62], "colorRgb": [0, 198, 212],
     "tapRipple": { "followPopoutId": "pop-row", "radiusPx": 78, "ringCount": 2, "opacity": 0.92 } }
   ```
2. **Top-Bleed Macro + Bottom Metric Hero** (modal popup, price, insurance, key benefit):
   Intentionally push the top half of the phone **off the top edge** (`framing: "top_bleed_macro"`, i.e., `viewport: { centerX: 0.5, centerY: 0.14, heightRatio: 0.94 }`, bottom sits around `61%`), magnifying the modal/card cleanly while opening the bottom `~39%` for a `badge` + big metric `headline` + `*accent*` detail line in `slot: "bottom_safe"`!
   ```json
   { "id": "s_modal", "kind": "device", "durationSec": 3.0, "framing": "top_bleed_macro",
     "motion": { "preset": "closeup_hold", "yawStartDeg": -4, "yawEndDeg": 2, "floatAmplitude": 0.0012 },
     "screenSegment": { "path": "app.mp4", "startSec": 12.0, "endSec": 15.0 } }
   ```
   Pair with `slot: "bottom_safe"` overlays (`badge`: `"BẢO HIỂM"`, huge `headline`: `"2.000đ/chuyến"`, `subheadline`: `"Quyền lợi tối đa *500.000.000đ*"`).
3. **Text-Free 3D / Macro Breather:** `diagonal_macro_glide`, `low_angle_pitch_reveal`, or `bottom_bleed_hero` (`centerY: 0.72, heightRatio: 0.88`) with zero text overlays so UI craft breathes.
4. **Cinema Diffusion Cutaway:** Opening hook, cabin/lifestyle cutaway, and hero arrival (`generate_image` -> `generate_video`, unified `time_of_day`).

Creative rule: Pick a fresh narrative lens (*Sensory Arrival*, *Friction-to-Relief*, *POV Passenger Ride*, *Metric Proof Escalation*, *Visual Metaphor Match-Cut*, *Editorial Brand Film*) and alternate `top_safe` / `bottom_safe` / text-free shots. Use `highlightSweep.direction` (`"left_to_right"` | `"right_to_left"`), inline `*accent*` color spans, and `odometer.digitHeightFactor`/`staggerPerDigit`. 100% of app features, prices, and metrics MUST come verbatim from `analyze-app --deep`.

## 2. End-to-End Hybrid Production Pipeline (`v5.1.0`)

1. **Install locally (`EALLOWREMOTE` rule):** Always fetch with `curl` first, never bare `npm install https://...`.
   ```bash
   curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v5.1.0/vita-mockup-3d-5.1.0.tgz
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
   When `recommendedLogoAction === "strip_solid_bg_or_match_bg"` (or `likelyOpaqueCard: true` / `cinemaRecommendation === "opaque_logo_run_clean_logo"`), run:
   ```bash
   npx vita-mockup-3d clean-logo logo.png --out logo_rgba.png --min-width 1024
   ```
3. **Dissect UI recording & extract UV coordinates:**
   ```bash
   npx vita-mockup-3d analyze-app app.mp4 --deep --heatmap ui-heatmap.png
   npx vita-mockup-3d probe --image screen_row.png --uv-grid --out uv_row.png
   ```
   Read `uv_row.png` to grab exact `[u, v, w, h]` rects for `ui_popout` and exact `[u, v]` centers for `tap_ripple` (`screenUv`).
4. **Generate fresh cinema media in parallel:** 2 to 4 `generate_video` clips (`generate_image` 9:16 first for landscape/low-res refs, `view`/`read` every take), 1 Vietnamese `generate_speech` voiceover, and 1 instrumental `generate_music` track.
5. **Align voice directly without JSON boilerplate:**
   ```bash
   npx vita-mockup-3d analyze-voice vo.mp3
   npx vita-mockup-3d align-voice --text "Câu thoại tiếng Việt đầy đủ..." --audio vo.mp3 --out vo-aligned.json
   ```
6. **Author `scene.v1.json` directly around the real UI moments** (or use `compose-from-app` ONLY as an optional starting scaffold, then heavily direct framing, `top_bleed_macro`, `hero_large`, `ui_popout` + `followPopoutId` `tap_ripple`, copy, and pacing!):
   ```bash
   # Optional quick scaffold (always customize shots[] afterward!)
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
     --out scene.scaffold.json
   ```
   Omit style axes to let `resolveAdaptiveStoryAxes` adapt to UI palette, or pick from `npx vita-mockup-3d grammars`. Set `transitionTimingMode: "preserve_total"`, `localStartSec`/`localEndSec`, per-shot `shot.edgeScrims`, `footage.grade`, and `normalizeLoudness: true` (`48 kHz` / `48000` Hz stereo `-14 LUFS`).
7. **Strict QA before AND after render:**
   ```bash
   npx vita-mockup-3d validate scene.v1.json --critique --strict
   npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png
   npx vita-mockup-3d render --scene scene.v1.json --draft --out draft.mp4
   npx vita-mockup-3d render --scene scene.v1.json --out final.mp4
   npx vita-mockup-3d audit-render final.mp4 --scene scene.v1.json --out-grid audit-grid.png --interval 1.0
   ```
   Visually inspect `audit-grid.png` (and extract close-up PNGs of key device shots via `ffmpeg` + `read`) to check phone scale, tactile popout shadow, diacritics, logos, and transitions. Extract final audio (`ffmpeg -y -i final.mp4 -vn -acodec libmp3lame -q:a 2 final_audio.mp3`) and run `transcribe_audio`. Only after `validate --critique --strict` AND `audit-render` return `ok: true` (`0` errors, `0` warnings), call `finalize`.

## 3. Compact Schema & Critique Reference (`v5.1.0`)

Never grep `dist/schema.d.ts`: run `npx vita-mockup-3d schema [scene|shot|overlay|audio]` or `guide <topic>`. Always check `timelineSummary` in `validate`/`critique` output.

| Critique Code | Severity | Meaning & Fix |
| :--- | :--- | :--- |
| `OVERLAY_OUTSIDE_SHOT_WINDOW` | `error` | Absolute `startSec`/`endSec` spills past `shotId`; switch to `localStartSec`/`localEndSec`. |
| `LOW_BOTTOM_MARGIN` | `warning` | Small phone sunk near bottom with huge empty top void; enlarge to `hero_large` (`0.74`) or use `top_bleed_macro` / `bottom_bleed_hero`. |
| `FOOTAGE_PILLARBOX_OR_BLUR_PAD` | `warning` | Blurred vertical pad or `contain` letterbox; recompose `9:16` via `generate_image` then `generate_video`. |
| `FOOTAGE_LOW_RESOLUTION` | `warning` | Source `< 720px` short edge or `> 48%` cover crop loss; regenerate native `>= 720p` clip. |
| `FOOTAGE_SUSPECTED_STATIC_PAN` | `warning` | Clip looks like 2D `ffmpeg zoompan`/pan-crop; replace with real `generate_video` clip. |
| `FOOTAGE_TEXT_NO_CONTRAST_GUARD` | `warning` | Footage text lacks `textShadow: true`, `edgeScrim` (`>= 0.25`), or `backdrop` (`>= 0.35`). |
| `AUDIO_EXCEEDS_VIDEO_DURATION` | `warning` | VO runs past video end (`+0.5s`); extend shots, trim VO, or use `preserve_total`. |
| `OPAQUE_LOGO_ON_COLORED_BG` | `warning` | Logo has opaque rectangular background; run `clean-logo` first. |
| `MONOTONOUS_SHOT_LAYOUT` / `REPETITIVE_MOTION_PRESET` / `MISSING_VISUAL_VARIETY` / `TEXT_ON_EVERY_SHOT` / `REPETITIVE_OVERLAY_ANIMATION` | `warning` | Alternate `hero_large` (`top_safe`) with `top_bleed_macro` (`bottom_safe`), add text-free close-up, mix entrances. |

3-Step Cache: Step 1 (3D/lighting/`transitionTimingMode`), Step 2 (`screenSegment`/`footage`/`grade`/`screenPatchRects`/`background`), Step 3 (`overlays`/`edgeScrims`/`transitionIn`/`audio`/`sfx[]`).
