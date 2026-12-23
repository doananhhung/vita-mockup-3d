# AGENT_GUIDE.md: Operating `vita-mockup-3d` in a Sandbox

Follow this workflow when generating 3D device mockup videos or transparent stills inside a CPU-only sandbox.

## 1. Standard 5-Step Workflow

1. **Preflight once per session:** Run `npx vita-mockup-3d preflight` and `npx vita-mockup-3d devices` to verify WASM SIMD, FFmpeg, bundled `deviceId`s, and `envPreset`s.
2. **Inspect the screen recording:** Run `npx vita-mockup-3d inspect <clip.mp4>` to verify resolution, duration, audio presence, and whether the clip is VFR (handled automatically via PTS-locked CFR normalization).
3. **Author a versioned scene file (`scene.v1.json`):** Never overwrite an approved scene file blindly. Bump to `scene.v2.json` on each revision and validate with `npx vita-mockup-3d validate scene.v1.json`.
4. **Verify visually before full render:** Run `npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png` (renders 9 evenly spaced timestamps in ~2 seconds). Inspect the contact sheet to confirm framing, legibility, lighting, and shadow before rendering the full MP4.
5. **Render final output:** Run `npx vita-mockup-3d render --scene scene.v1.json --out final.mp4` and verify the output with `inspect`.

## 2. Presets and Visual Defaults

| Setting | Recommended Value | When to Use |
| :--- | :--- | :--- |
| `deviceId` | `"iphone-15-pro-max"` | Default flagship smartphone (Black Titanium, 2.5D bevel, clear screen glass). |
| `materialMode` | `"realistic"` (v1 only) | v1 is calibrated exclusively for Black Titanium (black finish). Do not attempt to recolor the body in v1. |
| `lighting.envPreset` | `"studio"` | Dark or navy gradient backgrounds; pairs with soft spotlight pool (`spotIntensity: 0.32`). |
| `lighting.envPreset` | `"studio_bright"` | White/light backgrounds (`spotIntensity: 0.10`) while keeping Black Titanium surfaces clean and readable. |
| `shadow.mode` | `"floating"` or `"floor"` | `"floating"` for hovering shots; `"floor"` for grounded 360 turntable with real shadow catcher. |
| `glassReflectionIntensity` | `0.035` to `0.05` | Optical clear-glass gleam when tilted while keeping OLED blacks unwashed straight-on. |

## 3. Fast Iteration Rules (Pass 1 Cache Reuse)

Pass 1 caches 3D body renders by a 7-factor hash (`model`, `materialMode`, `resolution/msaa/tile`, `fps/duration`, `motion`, `lighting`, `shadow`).

- **Zero Pass 1 re-render (instant clip/background swap):** Changing `screenClip`, `background`, or `glassReflectionIntensity` reuses 100% of cached Pass 1 frames.
- **Triggers Pass 1 re-render:** Changing `deviceId`, `resolution`, `motion`, `lighting`, or `shadow` creates a new cache bucket automatically.

## 4. Minimal Multi-Beat `scene.v1.json` Template

```json
{
  "schemaVersion": "1.0",
  "deviceId": "iphone-15-pro-max",
  "materialMode": "realistic",
  "resolution": { "width": 1080, "height": 1920 },
  "fps": 30,
  "durationSec": 8,
  "motion": {
    "archetype": "keyframes",
    "floatAmplitude": 0.002,
    "keyframes": [
      {
        "timeSec": 0.0,
        "easing": "linear",
        "devicePosition": [0, -0.02, 0],
        "deviceRotationDeg": [14, -40, -8],
        "deviceScale": 0.95,
        "cameraPosition": [0, 0.05, 0.50],
        "cameraTarget": [0, 0, 0],
        "cameraFovDeg": 34
      },
      {
        "timeSec": 2.5,
        "easing": "ease_out_quint",
        "devicePosition": [0, 0, 0],
        "deviceRotationDeg": [4, -14, 0],
        "deviceScale": 1.0,
        "cameraPosition": [0, 0.035, 0.40],
        "cameraTarget": [0, 0, 0],
        "cameraFovDeg": 34
      },
      {
        "timeSec": 5.0,
        "easing": "ease_in_out_cubic",
        "devicePosition": [0, 0, 0],
        "deviceRotationDeg": [8, 165, 2],
        "deviceScale": 1.0,
        "cameraPosition": [0, 0.04, 0.38],
        "cameraTarget": [0, 0.005, 0],
        "cameraFovDeg": 33
      },
      {
        "timeSec": 8.0,
        "easing": "ease_in_out_cubic",
        "devicePosition": [0, 0, 0],
        "deviceRotationDeg": [3, 352, 0],
        "deviceScale": 1.0,
        "cameraPosition": [0, 0.025, 0.36],
        "cameraTarget": [0, 0, 0],
        "cameraFovDeg": 32
      }
    ]
  },
  "lighting": {
    "envPreset": "studio",
    "envIntensity": 1.0,
    "envRotationDeg": 0,
    "exposure": 1.0,
    "toneMapping": "aces"
  },
  "shadow": { "mode": "floating", "opacity": 0.55 },
  "glassReflectionIntensity": 0.035,
  "background": {
    "type": "linear_gradient",
    "topRgb": [10, 14, 24],
    "bottomRgb": [26, 34, 52]
  },
  "screenClip": { "path": "./recording.mp4", "keepAudio": true }
}
```
