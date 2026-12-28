---
name: vita-video-director
description: Create agency-grade vertical and widescreen hybrid commercials combining multiple AI Video Diffusion clips (generate_video), 2-step 9:16 keyframe recomposition (generate_image), bold real app UI 3D mockups (hero_large, top_bleed_macro, tactile_card ui_popout + followPopoutId tap_ripple), kinetic Vietnamese typography, and 48 kHz broadcast audio with vita-mockup-3d v5.1.0.
---

Replace `VITA` with `npx --no-install vita-mockup-3d` (or `node dist/cli.js` in a built checkout).

**Sandbox install (`EALLOWREMOTE`):** Always fetch with `curl` first, never bare `npm install https://...`.

```bash
curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v5.1.0/vita-mockup-3d-5.1.0.tgz
npm install --no-audit --no-fund ./vita-mockup-3d.tgz
rm -f ./vita-mockup-3d.tgz
```

## Cinema-First Mandate (No Credit Caps)

When the user supplies `[UI screen recording + real product/context photos + logo]`, prioritize **best-in-class commercial quality** over credit conservation:

1. **Generate 2 to 4+ real Diffusion clips via `generate_video`:** Never substitute `ffmpeg zoompan`, pan-crop, or blurred vertical pillarboxes for real product/vehicle/context motion. `critique --strict` flags `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, and `FOOTAGE_SUSPECTED_STATIC_PAN`.
2. **2-step 9:16 recomposition + continuity & AI logic audit:** When `VITA inspect` returns `cinemaRecommendation: "landscape_or_lowres_photo_recompose_9x16_with_generate_image_then_generate_video"`, call `generate_image` (`aspectRatio: "9:16"`, `role: "subject to preserve"`). Lock ONE shared `time_of_day + weather + color_temp` clause across ALL keyframes/clips (interior cabin windshield MUST match exterior!). On `view`/`read` verify **gear/mode indicator (`D`, not `P` while driving)**, legible dashboard numbers, natural hands, and sharp logos before calling `generate_video` (`firstFrame`, `aspectRatio: "9:16"`, `generateAudio: false`).
3. **Reference Asset Fidelity (with Diffusion):** Keep authentic brand/partner logos (for example, VinFast emblems and steering wheel details on Green SM vehicles) intact by conditioning `generate_image`/`generate_video` with `firstFrame` + `subject to preserve` and regenerating bad takes, NEVER by skipping Diffusion. Auto-clean only OS screen-capture noise (`screenPatchRects` + `cleanEndSec`). For optional cosmetic elements (foreign license plates, corner watermarks), keep them intact and provide a concise post-delivery optional suggestion.
4. **Bold Framing & Tactile Card Craft (`v5.1.0`):** Direct shots directly from real app screens rather than trapping every shot in a tiny phone + `top_safe` template. Alternate `hero_large` (`heightRatio: 0.74` + `top_safe` + borderless `ui_popout` `style: "tactile_card"` + synced `tap_ripple` via `followPopoutId`), `top_bleed_macro` (`centerY: 0.14, heightRatio: 0.94` bleeding off top + `bottom_safe` badge/price/metric), `bottom_bleed_hero`, text-free macro breathers (`diagonal_macro_glide` / `low_angle_pitch_reveal`), and Diffusion cutaways. Pick a fresh story lens and `--narrative-arc` (`hook_demo_proof`, `pov_journey`, `problem_relief`, `editorial_montage`, `feature_escalation`, or `auto`).

## End-to-End Pipeline (`v5.1.0`)

1. **Preflight, inspect & clean logo:** Run `VITA preflight`, `VITA inspect <file>` on every input, and `VITA clean-logo logo.png --out logo_rgba.png --min-width 1024` whenever `recommendedLogoAction === "strip_solid_bg_or_match_bg"` (never write ad-hoc PIL scripts).
2. **Deep UI dissection:** Run `VITA analyze-app app.mp4 --deep --heatmap ui-heatmap.png` and `VITA probe --image screen.png --uv-grid --out uv.png` for exact `ui_popout` and `tap_ripple` UV coordinates.
3. **Generate fresh cinema assets in parallel:** 2 to 4 `generate_video` clips (with `generate_image` 9:16 first for landscape/low-res stills), 1 cohesive Vietnamese `generate_speech` voiceover, and 1 instrumental `generate_music` track.
4. **Align voice & author/customize scene:**
   ```bash
   VITA analyze-voice vo.mp3
   VITA align-voice --text "Lời thoại..." --audio vo.mp3 --out vo-aligned.json
   VITA compose-from-app app.mp4 \
     --footage-hook hook.mp4 \
     --footage-cutaway cabin.mp4 \
     --footage-closing closing.mp4 \
     --narrative-arc auto \
     --logo logo_rgba.png \
     --voiceover vo.mp3 \
     --bgm bgm.mp3 \
     --aspect 9:16 \
     --out scene.v1.json
   ```
   Treat `compose-from-app` as an optional scaffold (`resolveAdaptiveStoryAxes`), then customize shots around the app's best UI moments (`hero_large`, `top_bleed_macro`, `tactile_card` `ui_popout` + `followPopoutId` `tap_ripple`). Set `transitionTimingMode: "preserve_total"`, inspect `timelineSummary`, use `localStartSec`/`localEndSec`, per-shot `shot.edgeScrims` (frameless `textShadow: true` on footage; `[]` on bright 3D), `footage.grade`, `highlightSweep.direction` (`left_to_right` | `right_to_left`), `odometer.digitHeightFactor`/`staggerPerDigit`, and `normalizeLoudness: true` (`48 kHz` stereo).
5. **Pre-render & post-render QA before `finalize`:**
   - `VITA validate scene.v1.json --critique --strict` (resolve `0` errors, `0` warnings including `OVERLAY_OUTSIDE_SHOT_WINDOW`, `FOOTAGE_TEXT_NO_CONTRAST_GUARD`, `AUDIO_EXCEEDS_VIDEO_DURATION`, `OPAQUE_LOGO_ON_COLORED_BG`, `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, `FOOTAGE_SUSPECTED_STATIC_PAN`).
   - `VITA contact-sheet --scene scene.v1.json --out sheet.png`
   - `VITA render --scene scene.v1.json --out final.mp4`
   - `VITA audit-render final.mp4 --scene scene.v1.json --out-grid audit-grid.png --interval 1.0`
   - Inspect `audit-grid.png` via `read`, extract final MP4 audio and run `transcribe_audio` to verify unclipped Vietnamese speech, then `finalize`.
