---
name: vita-video-director
description: Create or revise short vertical phone mockup videos from screenshots or clips with vita-mockup-3d 2.5. Use for app ads, feature demos, storyboard selection, Vietnamese titles and CPU-limited Dream renders.
---

Run commands from one working directory. Replace VITA with the installed local binary (npx --no-install vita-mockup-3d) or node dist/cli.js in a built checkout.

1. Run VITA preflight once. Check Node 20+, FFmpeg, ffprobe and @napi-rs/canvas for titles. Inspect each user file with VITA inspect FILE.
2. Run VITA templates --query "keyboard" using a short topic in English or Vietnamese. Read the JSON array. If empty, run VITA templates. Match inputs to the number of available screens. Open the top preview locally before choosing. Cost is an estimate. Prefer low on constrained workers.
3. Run VITA story --template notes --screen shot.png --brand "Memo" --cta "Ghi ngay" --eco --out v1.json. Repeat --screen in narrative order for two inputs. For a requested sample only, substitute --demo for all screens. Use fresh filenames. Omit --eco for camera motion. Eco locks single-device poses and preserves text animation. Use PNGs for static content.
4. Edit overlay text to fit the brief and language. Keep claims grounded in supplied material. Scenes are silent. Query VITA schema overlay only when changing layout. Keep the generated absolute paths on this machine.
5. Run VITA validate v1.json --critique. Resolve errors and review warnings. Run VITA contact-sheet --scene v1.json --out sheet.png. Check that the screen, headline and CTA are readable. Inspect a difficult transition with VITA probe --scene v1.json --time 1.6 --out check.png.
6. Use VITA render --scene v1.json --draft --cache-dir .vita-cache --out draft.mp4 for timing. For revisions keep the cache directory, change only needed fields and use VITA diff-scene v1.json v2.json. Render final once without --draft. Report output path, size, duration and any remaining warnings.
