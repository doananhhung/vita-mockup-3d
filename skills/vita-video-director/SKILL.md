---
name: vita-video-director
description: Create agency-grade vertical and widescreen hybrid commercials combining multiple AI Video Diffusion clips (generate_video), 2-step 9:16 keyframe recomposition (generate_image), CPU-only 3D app UI mockups (8 framing presets, multi-device stacks, optical DOF, 17 transitions, and spatial micro-FX), kinetic Vietnamese typography, and 48 kHz broadcast audio with vita-mockup-3d v5.2.0.
---

Replace `VITA` with `npx --no-install vita-mockup-3d` (or `node dist/cli.js` in a built checkout).

**Sandbox install (`EALLOWREMOTE`):** Always fetch with `curl` first, never bare `npm install https://...`.

```bash
curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v5.2.0/vita-mockup-3d-5.2.0.tgz
npm install --no-audit --no-fund ./vita-mockup-3d.tgz
rm -f ./vita-mockup-3d.tgz
```

## Cinema-First Mandate (No Credit Caps)

When the user supplies `[UI screen recording + real product/context photos + logo]`, prioritize **best-in-class commercial quality** over credit conservation:

1. **Generate 2 to 4+ real Diffusion clips via `generate_video`:** Never substitute `ffmpeg zoompan`, pan-crop, or blurred vertical pillarboxes for real motion. `critique --strict` flags `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, and `FOOTAGE_SUSPECTED_STATIC_PAN`.
2. **2-step 9:16 recomposition + continuity & physical/state logic audit:** When `VITA inspect` returns `cinemaRecommendation: "landscape_or_lowres_photo_recompose_9x16_with_generate_image_then_generate_video"`, call `generate_image` (`aspectRatio: "9:16"`, `role: "subject to preserve"`). Lock ONE shared `time_of_day + weather + color_temp` clause across ALL keyframes/clips (exterior and interior/closeup shots MUST match). On `view`/`read` verify physical and state logic (moving subjects match active indicators/displays, digits and labels are legible, hands are natural, logos are sharp) before calling `generate_video` (`firstFrame`, `aspectRatio: "9:16"`, `generateAudio: false`).
3. **Reference Asset Fidelity (with Diffusion):** Keep authentic brand/partner marks and real product details intact by conditioning `generate_image`/`generate_video` with `firstFrame` + `subject to preserve` and regenerating bad takes, NEVER by skipping Diffusion. Auto-clean only OS screen-capture noise (`screenPatchRects` + `cleanEndSec`). For optional cosmetic elements, keep them intact and provide a concise post-delivery optional suggestion.
4. **First-Principles Composition (`v5.2.0`):** Study the app recording first and invent a visual language around that brand rather than recycling one layout. Consult `VITA grammars` and `VITA schema` to combine varied framing presets (`hero_large`, `top_bleed_macro`, `bottom_bleed_hero`, `bottom_peek`, `top_heavy`, `left_third`, `right_third`, `center`), multi-device stacks (`devices[]`), 3D angles (`hero_three_quarter`, `diagonal_macro_glide`, `flat_lay_glide`, `low_angle_pitch_reveal`, `dolly_hotspot_zoom`), optical DOF (`blurKeyframes`), and context-matched micro-FX (`lens_magnifier`, `donut_chart`, `counter`/`odometer_roll`, `callout_pointer`, `route_trace`, `pulse_beacon`, `ui_popout` `tactile_card`/`neon_frame`, `tap_ripple` with optional `followPopoutId`, `shockwave_ring`, `motion_asset`). Keep `>= 1` text-free breathing shot.

## End-to-End Pipeline (`v5.2.0`)

1. **Preflight, inspect & clean logo:** Run `VITA preflight`, `VITA inspect <file>` on every input, and `VITA clean-logo logo.png --out logo_rgba.png --min-width 1024` whenever `recommendedLogoAction === "strip_solid_bg_or_match_bg"` (never write ad-hoc PIL scripts).
2. **Deep UI dissection:** Run `VITA analyze-app app.mp4 --deep --heatmap ui-heatmap.png` and `VITA probe --image screen.png --uv-grid --out uv.png` for exact UV coordinates.
3. **Generate fresh cinema assets in parallel:** 2 to 4 `generate_video` clips (with `generate_image` 9:16 first for landscape/low-res stills), 1 cohesive Vietnamese `generate_speech` voiceover, and 1 original instrumental `generate_music` track tailored to the brand.
4. **Align voice & author/customize scene:**
   ```bash
   VITA analyze-voice vo.mp3
   VITA align-voice --text "Lời thoại..." --audio vo.mp3 --out vo-aligned.json
   VITA compose-from-app app.mp4 \
     --footage-hook hook.mp4 \
     --footage-cutaway cutaway.mp4 \
     --footage-closing closing.mp4 \
     --narrative-arc auto \
     --logo logo_rgba.png \
     --voiceover vo.mp3 \
     --bgm bgm.mp3 \
     --aspect 9:16 \
     --out scene.v1.json
   ```
   Treat `compose-from-app` as an optional scaffold (`resolveAdaptiveStoryAxes`), then customize shots, framing, camera angles, micro-FX, and copy around the app's best UI moments. Set `transitionTimingMode: "preserve_total"`, inspect `timelineSummary`, use `localStartSec`/`localEndSec`, per-shot `shot.edgeScrims` (frameless `textShadow: true` on footage; `[]` on bright 3D), `footage.grade`, `highlightSweep.direction` (`left_to_right` | `right_to_left`), `odometer.digitHeightFactor`/`staggerPerDigit`, and `normalizeLoudness: true` (`48 kHz` stereo).
5. **Pre-render & post-render QA before `finalize`:**
   - `VITA validate scene.v1.json --critique --strict` (resolve `0` errors, `0` warnings including `OVERLAY_OUTSIDE_SHOT_WINDOW`, `FOOTAGE_TEXT_NO_CONTRAST_GUARD`, `AUDIO_EXCEEDS_VIDEO_DURATION`, `OPAQUE_LOGO_ON_COLORED_BG`, `FOOTAGE_PILLARBOX_OR_BLUR_PAD`, `FOOTAGE_LOW_RESOLUTION`, `FOOTAGE_SUSPECTED_STATIC_PAN`).
   - `VITA contact-sheet --scene scene.v1.json --out sheet.png`
   - `VITA render --scene scene.v1.json --out final.mp4`
   - `VITA audit-render final.mp4 --scene scene.v1.json --out-grid audit-grid.png --interval 1.0`
   - Inspect `audit-grid.png` via `read`, extract final MP4 audio and run `transcribe_audio` to verify unclipped Vietnamese speech, then `finalize`.
