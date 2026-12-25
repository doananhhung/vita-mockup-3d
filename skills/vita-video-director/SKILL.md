---
name: vita-video-director
description: Create or revise vertical phone mockup commercials from app screen recordings or static screenshots with vita-mockup-3d v2.6.0. Supports 2-track routing (Track A analyze-app + multi-act compose, Track B 15 AI Director storyboards + --eco static reuse), Vietnamese typography, and CPU-only Dream Sandbox renders.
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
