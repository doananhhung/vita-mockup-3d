# vita-mockup-3d

If the idea needs a live UI card that follows scrolling, use [showcase](docs/showcase.md): silent, straight cuts, a single phone stays centred. Review the visible action and the CTA before delivery. For audio, footage or a sequence bundle, use the sequence workflow below.

For a recording with a caption outside the UI, use a [sequence band](docs/sequence.md#captions-and-timing). Check the installed version first. The examples with bands, holds and moving cards require 3.0.0-rc.5 or a compatible later build.

For sequence ads start with the [short Agent workflow](docs/agent-quickstart.md). Use sequence deliver to render, check and review in one command.

For footage, projected UI and editable cuts, see [Sequence workflow](docs/sequence.md).

For a new Dream project using npm, follow [Install, verify and render](docs/dream-npm.md). Run commands in a fresh private project directory. Use `npm install vita-mockup-3d@rc` for the release candidate. Verify the installed version with `node --input-type=module -e "import {getBuildInfo} from 'vita-mockup-3d'; console.log(JSON.stringify(await getBuildInfo()))"`. Calling JSON.stringify on the Promise directly prints `{}`.

For a trusted bundle with setup.mjs, run `node setup.mjs` before editing and use the CLI path it prints. For new direct and compose scenes, recordings default to safe fit with white padding. Check displayRisks and review sampled frames before delivery.

### Screen controls and editable handoff

Check the first and last visible UI in each shot. In a v2 scene, set `screenSegment.fit` to `"safe"` for a website with controls near the camera or corners. Set `padRgb` to the surrounding app colour, e.g. `[255,255,255]` for white. Use the same choice on `coverScreenSegment` if applicable. Safe fit centres the complete recording at 86% of its contained size. Review small type again after scaling. `validate scene.json --critique` lists potential display risks separately from social platform safe zones. These are framing reminders, not OCR or a camera visibility guarantee.

Render only the number of videos requested. For editable delivery, run `vita-mockup-3d handoff scene.json --out editable` from the scene working directory. Use a fresh output directory. Zip the complete folder, including scene.json, assets, README.txt and manifest.json. Reopen from inside the extracted folder. Keep each draft in a separate folder. Only include assets you may redistribute. System fonts, the renderer and external authoring scripts are not embedded. Preserve the matching renderer for unpublished builds.


[Studio M settings and migration](docs/studio-m.md) covers the default v2 finish, camera glass, screen reflections and floating shadows for all three bundled devices.

CPU-only 3-step 3D device mockup commercial video renderer built in Rust (WebAssembly SIMD `v128`) and TypeScript for GPU-free sandboxes such as Vita Dream (Linux ARM64, 2 vCPU).

## AI Agent Quickstart (Read First)

Do not grep `dist/scene/schema.d.ts` or write manual `ffmpeg`/`PIL` frame-inspection scripts. Use the built-in CLI loop directly (read [AGENT_GUIDE.md](./AGENT_GUIDE.md) for full details):

| Step | Command | Purpose |
| :--- | :--- | :--- |
| 1. Setup & Schema | `npx vita-mockup-3d preflight` / `npx vita-mockup-3d schema` | Verify runtime and print the compact JSON schema (`< 80` lines) |
| 1b. Idea, for a new ad | `npx vita-mockup-3d guide creative-direction` | Choose the message and the story before a template or an effect |
| 2. Reference / Start | `npx vita-mockup-3d analyze-ref ref.mp4 --out ref.png` or `compose --theme midnight_dark --blueprint kinetic_launch --aspect 9:16 --out scene.v1.json` | Dissect a reference video, or scaffold a `Theme x Blueprint` scene as an optional shortcut |
| 3. Check & Inspect | `npx vita-mockup-3d validate scene.v1.json --critique` & `probe --scene scene.v1.json --time 2.5 --out probe.png` | Catch overlaps/contrast (`0` errors) and inspect 1 Full HD frame with `0.1-0.9` coordinate grid (`< 1s`) |
| 4. Sheet & Render | `npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.png` then `render --scene scene.v1.json --out final.mp4` | `render` auto-runs `critique` before encoding (`--skip-critique` to override) |
| 5. Before/After QA | `npx vita-mockup-3d diff-scene v1.json v2.json` & `compare a.mp4 b.mp4 --out cmp.png --diff-mask` | Verify targeted edits side-by-side with SSIM and pixel diff heatmap |

## Core 3-Step Architecture

`vita-mockup-3d` separates rendering into three cache-aware steps so screen swaps, background tweaks, copy edits, transitions, and music changes never re-render 3D geometry unnecessarily:

1. **Step 1 (3D Body, Lighting & Projection, Cached):** Reuses prepared Rust `Scene` and baked shadow textures across frames inside `MockupSession`. Supports `schemaVersion: "2.0"` multi-shot storyboards (`shots[]` up to `32`, `kind: "device"` or zero-cost `kind: "graphic"`), multi-device layers (`shot.devices[]`, 1-4 devices sorted by `zIndex`), normalized `viewport` camera solving, `framing`, `focusRect`, `beatSync`, 6 calibrated studio lighting presets plus spherical custom lights, exact 4x RGSS MSAA screen masks, and 3x3 planar homographies stored per device in RAM/disk LRU cache.
2. **Step 2 (Linear Screen Composite, DOF & Backgrounds, Cached):** Trims and normalizes VFR/CFR screen clips in source time (`screenSegment`), filters UI pixels in linear light via clamped anisotropic filtering without ACES tone-mapping distortion, applies per-device optical premultiplied bokeh curves (`blurKeyframes`, `opacityKeyframes`), composites over `transparent`, `solid`, `linear_gradient`, `radial_gradient`, `mesh_gradient`, or `image` backgrounds layered with ambient `backgroundOrbs[]`, and commits a lightweight intermediate MP4 (`Step2Cache`) sharing the global disk LRU budget.
3. **Step 3 (Kinetic Typography, Data Graphics, Transitions & Audio):** Dynamically loads `@napi-rs/canvas` (reusing Sandbox `NODE_PATH` installations), renders anti-slop Vietnamese typography (`editorial_clean`, `minimal_keynote`, `editorial_serif`, `bold_campaign`), 2D keyframes (`OverlayKeyframe2D`), `char_blur_in` / `word_stagger` / `blur_in` / `spring_pop`, animated `donut_chart`, hero `counter` (`fontSizePx <= 420`, `staggerSec`), wide iOS `callout` cards (`minWidthRatio`, `metaRightText`), logos with `glow`, `edgeScrims`, and 7 `xfade` shot transitions in a single FFmpeg pass with zero temporary PNGs on disk, while mixing `clipAudio`, `bgm`, `voiceover` (with automatic `sidechaincompress` ducking), and up to `32` `sfx[]` cues.

For version 1.0 scenes, a video keeps the current body and screen mipmaps in WASM. Unchanged poses with identical decoded RGB reuse the final frame. Partial changes update a contiguous band of texture rows and its mip levels. The compositor still samples the full projected screen when content changes. Hidden screens continue to advance on the decoder timeline. Render results report `pass2ReusedFrames` and `screenRowsUploaded`. See [Windows comparison](./BENCHMARK_V120.md).

Full backwards compatibility is preserved for `schemaVersion: "1.0"` scenes and v1 APIs.

## Requirements

- Node.js `>= 20.0.0` with WebAssembly SIMD support.
- `ffmpeg` and `ffprobe` available in `PATH` (FFmpeg 5.1+ with `-fps_mode cfr`).
- Optional `@napi-rs/canvas` `>= 1.0.0` (peer dependency, preinstalled in Vita Dream Sandbox via `NODE_PATH`) for Step 3 overlays and safe-zone guides.
- No GPU, Chromium, or C/C++/Rust toolchain required at runtime.

## Installation

For the current release candidate use [the Sandbox workflow](docs/dream-npm.md). The following command installs the latest tag, which can point to a different version.

```bash
npm install vita-mockup-3d
```

Restricted sandboxes (`EALLOWREMOTE`): install a package file that you were given, or one downloaded from the project's GitHub releases page.

```bash
npm install --prefix . --workspaces=false --ignore-scripts --no-audit --no-fund ./vita-mockup-3d-*.tgz
```

This text describes the package it comes with. Older releases have fewer devices and do not know `action`, `cutout` or `foldKeyframes`.

## CLI Quick Start

```bash
# 1. Verify runtime, WASM SIMD, FFmpeg, Canvas fonts, and bundled assets
npx vita-mockup-3d preflight

# 2. List bundled devices, lighting/typography presets, recipes, and guide topics
npx vita-mockup-3d devices

# 3. Read concise domain theory by topic (creative-direction | workflow | lighting | camera-and-shots | color-and-background | typography | audio-and-music | storytelling-and-copy | recipes)
npx vita-mockup-3d guide typography

# 4. Inspect a screen recording (resolution, VFR detection, audio)
npx vita-mockup-3d inspect ./recording.mp4

# 5. Validate schema AND run aesthetic critique with platform safe-zone checks
npx vita-mockup-3d validate ./scene.v2.json --critique --safe-zone tiktok
npx vita-mockup-3d critique ./scene.v2.json --safe-zone tiktok

# 6. Render a 3x3 3-step contact sheet with dashed TikTok/Reels/Shorts safe-zone guides
npx vita-mockup-3d contact-sheet --scene ./scene.v2.json --out ./sheet.png --safe-zone tiktok

# 7. Render fast draft MP4 or final 1080p H.264 MP4
npx vita-mockup-3d render --scene ./scene.v2.json --out ./draft.mp4 --draft
npx vita-mockup-3d render --scene ./scene.v2.json --out ./final.mp4

# 8. Visual Self-Correction & Reference Verification (v2.3.0)
npx vita-mockup-3d analyze-ref ./reference.mp4 --out ./ref-storyboard.png
npx vita-mockup-3d probe --scene ./scene.v2.json --time 10.6 --out ./probe.png
npx vita-mockup-3d diff-scene ./scene.v1.json ./scene.v2.json

# 8b. Read a recording, check that its action and result are shown, replace it, and keep what was approved
npx vita-mockup-3d analyze-app ./recording.mp4 --out ./events.png
npx vita-mockup-3d moments ./scene.v1.json --out ./moments.png
npx vita-mockup-3d swap-recording ./scene.v2.json --from ./old.mp4 --to ./new.mp4 --save ./scene.v3.json --out ./swap.png
npx vita-mockup-3d approve ./scene.v2.json --save ./approved.json --keep-files ./approved-files
npx vita-mockup-3d restore ./approved.json --save ./restored.json --files ./approved-files
npx vita-mockup-3d reformat ./scene.v2.json --aspect 16:9 --save ./scene.16x9.json
npx vita-mockup-3d direct ./brief.json --save ./scene.v1.json
npx vita-mockup-3d improve ./scene.v1.json --save ./scene.v2.json --log ./rounds.json
npx vita-mockup-3d compare ./v1.mp4 ./v2.mp4 --out ./compare.png --diff-mask
npx vita-mockup-3d compose --theme midnight_dark --blueprint kinetic_launch --aspect 9:16 --out ./scene.v1.json

# 9. Run standardized benchmarks (v1 GS-1 or v2 3-shot commercial)
npx vita-mockup-3d bench --duration 5 --aniso-ab
npx vita-mockup-3d bench --v2 --duration 8
```

## Checked output and exact clips

The output, colour and clip rules in this section hold for both scene versions. Unknown keys in a scene, at any depth, and unknown command-line options are errors that suggest the closest valid name.

A version 1.0 scene describes its recording in `screenClip` (below). In a version 2.0 scene a `screenSegment` takes `fit`, `padRgb`, `startSec`, `endSec` (source seconds), `playbackRate`, `holdEndFrame` and `keepAudio`, and its times count from the start of the shot.

### Output files

`render`, `preview`, `contact-sheet`, `probe`, `compare`, `analyze-ref` and `compose --out` write to a temporary `.vita-*.tmp.*` file next to the destination, decode it to check size, frame count, frame rate and audio, and only then give it the requested name. An existing file is an error unless you pass `--overwrite` (API: `overwrite: true`). A failed render leaves an existing file untouched. Killing the process may leave the temporary file behind.

Refused even with `--overwrite`: a directory (or a link to one), and any file the render reads used as the output, under any name that reaches the same file. A symbolic link to a file is replaced by the new file, and what it pointed to is left alone; a hard link is detached the same way. A file that is read-only or open in another program may refuse to be replaced.

Video output must be `.mp4`, `.mov` or `.mkv`, with an even width and height.

FFmpeg or ffprobe that stops making progress is stopped and the render fails: after two minutes while encoding (longer above 1080p) or decoding, and after one minute for a question to ffprobe.

### Screen recordings (`screenClip`)

| Field | Default | Meaning |
| :--- | :--- | :--- |
| `path` | required | Video or still image: a file path (`file:` is accepted) or a URL FFmpeg can read. |
| `fit` | `"contain"` | `contain` shows the whole clip and pads; `cover` fills the screen and crops centrally. Bars of up to 2 px per side are cropped instead. The clip is never stretched, with one exception: a recording whose picture size changes part way (a resized window, a rotated screen) is fitted by its first size, so later pictures are stretched to that shape. Rotation (video metadata or a photo's EXIF) and non-square pixels are applied first. |
| `padRgb` | `[0, 0, 0]` | Padding colour for `contain`. |
| `sourceStartSec` | `0` | First source time used. |
| `sourceEndSec` | end of clip | Source time at which the range ends (exclusive). Sound that runs on past the last video frame counts as part of the clip; the last frame is held under it. |
| `playAtSec` | `0` | Output time at which the range starts; its first frame is shown before that. |
| `endBehavior` | `"hold"` | When the range ends before the video: `hold` repeats its last frame and warns; `error` fails before rendering. |
| `keepAudio` | `true` | Use the clip's audio. |

Each output frame at time `t` shows the source frame on screen at `sourceStartSec + (t - playAtSec)`, judged by the recording's own timestamps (read by decoding it once), so variable-frame-rate recordings keep their timing. Times are seconds from the first video frame. Video, preview and contact sheet use the same mapping.

Audio follows the same range and offset and is padded with silence, so it never changes the video's length. It is AAC at up to 96 kb/s per channel, mono or stereo (more channels are downmixed to stereo).

Results carry `warnings` (text) and `warningDetails` (`{ code, message }`). Codes are stable:

| Code | Meaning |
| :--- | :--- |
| `CLIP_PADDED` | `contain` added bars; the message gives their size. |
| `CLIP_CROPPED` | `cover` cut part of the clip; the message says how much. |
| `CLIP_SOURCE_TRUNCATED` | The range is longer than the video after `playAtSec`. |
| `CLIP_HELD_LAST_FRAME` | The picture ended first; its last frame is repeated. |
| `CLIP_VFR` | The recording has a variable frame rate. |
| `CLIP_COLOR_ASSUMED_BT709` | An HD video (longer side 1280 px or more) has no colour matrix tag and is read as BT.709. VP8 is always BT.601 and is left alone. |
| `SCREEN_SMALL` | The screen is too narrow in the frame for its text to be readable. |

## Programmatic API

```ts
import {
  critiqueScene,
  getRecipeTemplate,
  preflight,
  readGuideTopic,
  renderContactSheet,
  renderFinal,
} from "vita-mockup-3d";

const check = await preflight();
if (!check.ok) throw new Error(check.errors.join("; "));

const lightingGuide = await readGuideTopic("lighting");
const scene = getRecipeTemplate("fintech_trust");
scene.screenClip = { path: "./recording.mp4", keepAudio: false };

const report = await critiqueScene({ scene, safeZone: "tiktok" });
if (!report.ok) console.log(report.issues);

await renderContactSheet({ scene, outputPath: "./out/sheet.png", safeZone: "tiktok" });
const video = await renderFinal({ scene, outputPath: "./out/final.mp4", signal: AbortSignal.timeout(600_000) });
if (!video.ok) console.log(video.blockedBy); // "critique" or "approval"
else console.log(video.acceptance.status); // "verified", "unverified", "bypassed" or "draft"
```

`renderFinal` compares with an approval, runs the critique, renders, and says whether the result may be called finished. `renderVideo` only renders. Both take a `signal`; stopping one ends its workers and FFmpeg processes and leaves no output file. Ctrl+C does the same for `render`.

## Runtime Configuration (`VITA_*` Env Vars)

| Env Variable | Default | Purpose |
| :--- | :--- | :--- |
| `VITA_MSAA_SAMPLES` | `4` | Step 1 MSAA samples (`4` for 4x RGSS MSAA, `1` for fast draft). |
| `VITA_ANISO_MAX_TAPS` | `8` | Maximum anisotropic taps in Step 2 (`1` disables anisotropy for A/B tests). |
| `VITA_TILE_SIZE` | `32` | Rasterizer tile size in pixels (`8` to `128`). |
| `VITA_WORKER_COUNT` | `min(cpus, 8)` | Worker threads used for parallel Step 1 rendering. |
| `VITA_GLASS_REFLECTION` | `0.04` | Default optical clear-glass reflection intensity over the screen. |
| `VITA_CACHE_DIR` | `<cwd>/.cache/vita-mockup-3d` | Shared root directory for Step 1 and Step 2 caches (outside `node_modules`). |
| `VITA_MAX_CACHE_RAM_BYTES` | `536870912` | Max bytes kept in Step 1 RAM LRU cache (`512 MiB`). |
| `VITA_MAX_CACHE_DISK_BYTES` | `402653184` | Shared max disk bytes across Step 1 and Step 2 caches (`384 MiB`). |
| `VITA_STEP2_CACHE` | `true` | Enables lightweight Step 2 intermediate MP4 cache for fast Step 3 edits. |
| `VITA_STEP2_CACHE_CRF` | `15` | H.264 CRF used for Step 2 intermediate cache MP4 (`10` to `23`). |
| `VITA_DRAFT_SCALE` | `0.5` | Resolution scale factor used when `--draft` is enabled (`0.25` to `1.0`). |
| `VITA_MIN_SCREEN_PX` | `320` | Projected screen width threshold for readability warnings. |
| `VITA_VIDEO_CRF` | `20` | Final H.264 x264 CRF quality factor. |
| `VITA_VIDEO_PRESET` | `veryfast` | H.264 x264 encoding preset. |

## Bundled Assets, Benchmarks & Licenses

- Default device is `iphone-18-pro-max`. All models use their own built-in finish.

For close-ups set `VITA_MAX_SCREEN_WIDTH=1440` or pass `runtime: { maxScreenWidth: 1440 }` to renderVideo or renderPreview. The default is 720. Higher values cost memory and CPU. Contact sheets keep their own draft resolution.

In version 1.0 scenes, identical poses share one Pass 1 body render within a video. The screen still updates on every frame. `pass1ReusedFrames` counts duplicates separately from cache hits.

- Historical Linux ARM64 benchmark (retired device): [docs/benchmark-arm64.md](./docs/benchmark-arm64.md).
- AI Agent operational playbook: [AGENT_GUIDE.md](./AGENT_GUIDE.md).
- Package code (`src/`, `bindings/`, `core/`): MIT License ([LICENSE](./LICENSE)).

### Bundled devices

| Scene deviceId | Model | Suggested input |
| --- | --- | --- |
| galaxy-s26-ultra | Samsung Galaxy S26 Ultra | 1440 × 3120 |
| iphone-18-pro-max | iPhone 18 Pro Max by Ranguel | 1320 × 2868 |
| iphone-duo | iPhone Duo foldable concept by Ranguel | inner 2048 × 1442, outer 1080 × 1610 |

These unofficial models are supplied under CC BY 4.0. See [credits and modifications](./CREDITS.md).

### Foldable phone

`iphone-duo` opens and shuts with `foldKeyframes` on a shot or device (`0` is open, `1` is shut). Both displays play video: `screenSegment` on the inner one and `coverScreenSegment` on the outer one.

```json
{
  "id": "open", "durationSec": 2.5,
  "devices": [{
    "id": "duo", "deviceId": "iphone-duo",
    "screenSegment": { "path": "tablet-layout.mp4", "fit": "cover" },
    "coverScreenSegment": { "path": "phone-layout.mp4", "fit": "cover" },
    "foldKeyframes": [{ "timeSec": 0.3, "value": 1 }, { "timeSec": 1.5, "value": 0, "easing": "ease_in_out_sine" }]
  }]
}
```

## Development

| Folder | Contents |
| --- | --- |
| `src/scene` | Scene schema, defaults and presets |
| `src/media` | Reading recordings and sound, FFmpeg, checked output |
| `src/render` | Rendering, compositing, text, caches |
| `src/director` | Action camera, recordings and their moments, approvals, critique, scene templates, visual comparison |
| `core`, `bindings/wasm` | Rust renderer and its WebAssembly interface |
| `test`, `bench`, `docs` | Tests, benchmark files, benchmark reports |

Building needs Rust with the `wasm32-unknown-unknown` target and `wasm-bindgen` 0.2.100. The tests need FFmpeg.

```bash
npm ci
npm run build
npm test            # one suite: node --test test/clip-render.test.mjs
npm run test:rust
```

Changes are listed in [CHANGELOG.md](./CHANGELOG.md).
