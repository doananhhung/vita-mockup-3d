# vita-mockup-3d

CPU-only 3D device mockup video renderer built in Rust (compiled to WebAssembly SIMD `v128`) and TypeScript for GPU-free sandboxes such as Vita Dream (Linux ARM64, 2 vCPU).

## Core Architecture

`vita-mockup-3d` splits rendering into two passes so screen video swaps and background edits avoid re-rendering 3D geometry:

1. **Pass 1 (3D Body & Projection, Cached):** Rasterizes the device body, 2.5D curved glass bevel, shadows, exact 4x RGSS MSAA screen coverage mask, unscaled clear-glass Fresnel reflections, and exact planar 3x3 screen homography. Outputs are cropped to a tight bounding box and stored deflate-compressed (`VP1C` v2) in RAM LRU and disk cache under a 7-factor SHA-256 key.
2. **Pass 2 (Linear Screen Composite & Encode):** Samples the screen video frame in linear light using clamped anisotropic filtering via the analytical homography Jacobian, adds optical clear-glass reflection, bypasses ACES tone mapping on UI pixels so brand hex colors stay exact, composites over `transparent`, `solid`, or `linear_gradient` backgrounds, and pipes raw RGB24 frames directly into FFmpeg (`libx264 yuv420p +faststart`, BT.709 limited range and tagged as such, + AAC audio).

## Requirements

- Node.js `>= 20.0.0` with WebAssembly SIMD support.
- `ffmpeg` and `ffprobe` available in `PATH` (FFmpeg 5.1+ with `-fps_mode`).
- No GPU, Chromium, or C/C++/Rust toolchain required at runtime.

## Installation

Standard registry or local tarball install:

```bash
npm install vita-mockup-3d
```

In restricted sandboxes where `npm install https://...tgz` is blocked with `EALLOWREMOTE` (such as Vita Dream Sandbox), download the release tarball first and install from the local file:

```bash
curl -fsSL -o vita-mockup-3d.tgz https://github.com/doananhhung/vita-mockup-3d/releases/download/v1.1.0/vita-mockup-3d-1.1.0.tgz
npm install ./vita-mockup-3d.tgz
rm -f ./vita-mockup-3d.tgz
```

## CLI Quick Start

```bash
# 1. Verify runtime, WASM SIMD, FFmpeg, models, and HDRI presets
npx vita-mockup-3d preflight

# 2. List bundled devices and environment lighting presets
npx vita-mockup-3d devices

# 3. Inspect a screen recording (resolution, VFR detection, audio)
npx vita-mockup-3d inspect ./recording.mp4

# 4. Validate a scene JSON file
npx vita-mockup-3d validate ./scene.v1.json

# 5. Render a fast 3x3 contact sheet to review motion and framing
npx vita-mockup-3d contact-sheet --scene ./scene.v1.json --out ./sheet.png

# 6. Render a single preview PNG (transparent by default)
npx vita-mockup-3d preview --scene ./scene.v1.json --out ./preview.png --progress 0.5 --transparent true

# 7. Render the final H.264 MP4 video
npx vita-mockup-3d render --scene ./scene.v1.json --out ./mockup.mp4

# 8. Run a fast single-command benchmark (1 Cold + 1 Warm Disk pair, auto-cleaned)
npx vita-mockup-3d bench --duration 2
```

Pass `--duration 5` to match the full 150-frame GS-1 benchmark, `--aniso-ab` to also measure steep-yaw Aniso 8x vs Bilinear 1x previews, and `--out-dir <dir>` to retain generated outputs.

Scene files are strict: an unknown key at any depth, or an unknown CLI option, is an error that names it and suggests the closest valid one.

## Output files

`render`, `preview` and `contact-sheet` write to a temporary `.vita-*.tmp.*` file next to the destination, decode it to check size, frame count, frame rate and audio, and only then give it the requested name. An existing file is an error unless you pass `--overwrite` (API: `overwrite: true`). A failed render leaves an existing file untouched. The screen clip is never accepted as the output. Killing the process may leave the temporary file behind. An encoder that makes no progress for two minutes is stopped and the render fails.

Video width and height must be even.

## Screen recordings (`screenClip`)

| Field | Default | Meaning |
| :--- | :--- | :--- |
| `path` | required | Video or still image. |
| `fit` | `"contain"` | `contain` shows the whole clip and pads; `cover` fills the screen and crops centrally. The clip is never stretched. Rotation metadata and non-square pixels are applied first. |
| `padRgb` | `[0, 0, 0]` | Padding colour for `contain`. |
| `sourceStartSec` | `0` | First source time used. |
| `sourceEndSec` | end of clip | Source time at which the range ends (exclusive). |
| `playAtSec` | `0` | Output time at which the range starts; its first frame is shown before that. |
| `endBehavior` | `"hold"` | When the range ends before the video: `hold` repeats its last frame and warns; `error` fails before rendering. |
| `keepAudio` | `true` | Use the clip's audio. |

Each output frame at time `t` shows the source frame on screen at `sourceStartSec + (t - playAtSec)`, judged by the recording's own timestamps, so variable-frame-rate recordings keep their timing. Times are seconds from the first video frame. Video, preview and contact sheet use the same mapping.

Audio follows the same range and offset and is padded with silence, so it never changes the video's length. It is AAC at up to 96 kb/s per channel, mono or stereo (more channels are downmixed to stereo).

Results carry `warnings` (text) and `warningDetails` (`{ code, message }`). Codes are stable:

| Code | Meaning |
| :--- | :--- |
| `CLIP_PADDED` | `contain` added bars; the message gives their size. |
| `CLIP_CROPPED` | `cover` cut part of the clip; the message says how much. |
| `CLIP_SOURCE_TRUNCATED` | The range is longer than the video after `playAtSec`. |
| `CLIP_HELD_LAST_FRAME` | The range ended first; its last frame is repeated. |
| `CLIP_VFR` | The recording has a variable frame rate. |
| `SCREEN_SMALL` | The screen is too narrow in the frame for its text to be readable. |

## Programmatic API

```ts
import {
  listDevices,
  listEnvPresets,
  preflight,
  renderContactSheet,
  renderPreview,
  renderVideo,
  runBenchmark,
} from "vita-mockup-3d";

const check = await preflight();
if (!check.ok) throw new Error(check.errors.join("; "));

const sheet = await renderContactSheet({
  scene: {
    schemaVersion: "1.0",
    deviceId: "iphone-15-pro-max",
    materialMode: "realistic",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    durationSec: 5,
    motion: { archetype: "hero_reveal", yawStartDeg: -24, yawEndDeg: 18 },
    lighting: { envPreset: "studio" },
    shadow: { mode: "floating", opacity: 0.52 },
    background: { type: "linear_gradient", topRgb: [10, 14, 24], bottomRgb: [26, 34, 52] },
    screenClip: { path: "./recording.mp4", keepAudio: true },
  },
  outputPath: "./out/sheet.png",
});

const result = await renderVideo({
  scene: {
    schemaVersion: "1.0",
    deviceId: "iphone-15-pro-max",
    durationSec: 5,
    motion: { archetype: "hero_reveal" },
    screenClip: { path: "./recording.mp4", keepAudio: true },
  },
  outputPath: "./out/mockup.mp4",
});
```

## Runtime Configuration (`VITA_*` Env Vars)

Every quality, concurrency, and cache limit is configurable via `runtime` options or environment variables:

| Env Variable | Default | Purpose |
| :--- | :--- | :--- |
| `VITA_MSAA_SAMPLES` | `4` | Pass 1 MSAA samples (`4` for 4x RGSS MSAA, `1` for fast draft). |
| `VITA_ANISO_MAX_TAPS` | `8` | Maximum anisotropic taps in Pass 2 (`1` disables anisotropy for A/B tests). |
| `VITA_TILE_SIZE` | `32` | Rasterizer tile size in pixels (`8` to `128`). |
| `VITA_WORKER_COUNT` | `min(cpus, 8)` | Worker threads used for parallel Pass 1 rendering. |
| `VITA_GLASS_REFLECTION` | `0.04` | Default optical clear-glass reflection intensity over the screen. |
| `VITA_CACHE_DIR` | `<cwd>/.cache/vita-mockup-3d` | Directory for compressed Pass 1 disk cache (stored outside `node_modules`). |
| `VITA_MAX_CACHE_RAM_BYTES` | `536870912` | Max bytes kept in Pass 1 RAM LRU cache (`512 MiB`). |
| `VITA_MAX_CACHE_DISK_BYTES` | `402653184` | Max bytes kept in Pass 1 disk cache (`384 MiB`). |
| `VITA_MIN_SCREEN_PX` | `320` | Projected screen width threshold for readability warnings. |
| `VITA_VIDEO_CRF` | `20` | H.264 x264 CRF quality factor. |
| `VITA_VIDEO_PRESET` | `veryfast` | H.264 x264 encoding preset. |

## Bundled Assets, Benchmarks & Licenses

- Default device is `iphone-15-pro-max` in Black Titanium. All models use their own built-in finish.

### Android mockups

Set `deviceId` in the scene to one of these original, unofficial models.

| ID | Finish and camera design | Suggested input |
| --- | --- | --- |
| `android-pixel-8` | Rose, dual camera bar | 1080 × 2400 |
| `android-bar` | Sage, triple camera bar | 1080 × 2340 |
| `android-ultra` | Graphite, individual lens rings | 1440 × 3056 |
| `android-orbit` | Cobalt, circular camera island | 1440 × 3140 |

Use `node scripts/generate-android.mjs` to regenerate the four GLBs and metadata. Dimensions and details are approximate. For close-ups set `VITA_MAX_SCREEN_WIDTH=1440` or pass `runtime: { maxScreenWidth: 1440 }` to renderVideo or renderPreview. The default is 720. Higher values cost memory and CPU. Contact sheets keep their own draft resolution.

Identical poses share one Pass 1 body render within a video. The screen still updates on every frame. `pass1ReusedFrames` counts duplicates separately from cache hits.

### References

- Recorded Linux ARM64 2-vCPU benchmark vs Chromium Three.js and Remotion: [BENCHMARK_ARM64.md](./BENCHMARK_ARM64.md).
- AI Agent operational playbook: [AGENT_GUIDE.md](./AGENT_GUIDE.md).
- Package code (`src/`, `bindings/`, `core/`): MIT License ([LICENSE](./LICENSE)).
- Bundled 3D device model (`assets/models/iphone-15-pro-max.glb`): CC BY 4.0 ([CREDITS.md](./CREDITS.md)).

### Additional Sketchfab devices

| Scene deviceId | Model | Suggested input |
| --- | --- | --- |
| galaxy-s26-ultra | Samsung Galaxy S26 Ultra | 1440 × 3120 |
| galaxy-s23-ultra-green | Samsung Galaxy S23 Ultra Green | 1440 × 3088 |
| iphone-18-pro-max | iPhone 18 Pro Max by Ranguel | 1320 × 2868 |

These unofficial models are supplied under CC BY 4.0. See [credits and modifications](./CREDITS.md).
