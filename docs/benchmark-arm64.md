> Historical results from a retired device. Run a new benchmark before comparing the current models.

# ARM64 Sandbox Benchmark Report (`vita-mockup-3d`)

Controlled comparative benchmark executed on the live Vita Dream Agent Sandbox (**Linux ARM64, 2 vCPU, 8 GiB RAM, 1 GB disk budget, no GPU**) comparing `vita-mockup-3d@1.0.0` (Rust WASM SIMD `1a`) against Headless Chromium + Three.js SwiftShader and Remotion + Three.js SwiftShader on the same GS-1 scenario.

## 1. Test Environment & Scenario (GS-1)

- **Host:** Vita Dream Agent Sandbox, Linux ARM64, 2 vCPU, 8 GiB RAM, Node `v24.22.2`, FFmpeg `7.1.5`, WASM SIMD `v128` verified active via `preflight`.
- **Scene (`GS-1`):** `1080x1920` (9:16), `30 fps`, `5 s` (`150` frames), `iphone-15-pro-max.glb`, linear yaw `-35 deg` to `+35 deg`, camera `[0, 0.035, 0.44]`, `fov = 34 deg`, `4x MSAA`, `aniso = 8`, `workerCount = 2`, H.264 `libx264 veryfast crf 20 yuv420p` + AAC `48 kHz`.
- **Screen Clips (`Clip A` & `Clip B`):** `1290x2796` H.264 `yuv420p`, `30 fps` CFR, `5.0 s`, AAC audio, dark OLED UI containing 12pt, 13pt, and 14pt typography.
- **Interleaving:** Pairs 1 and 3 ran B1 before B2; Pair 2 reversed order (B2 before B1). Process tree RSS and cgroup `memory.current` were sampled every 200 ms.

## 2. Aggregate Results (GS-1, 150 Frames)

`vita-mockup-3d` finished fastest in every scenario (**2.29x faster cold** and **6.83x faster warm** than Chromium Three.js) with the lowest process-tree RAM, lowest disk peak, and zero warnings.

| Branch / Group | Runs | Mean Wall (s) | Median Wall (s) | Min-Max (s) | Peak Tree RSS (MiB) | Peak cgroup `memory.current` (MiB) | Peak / End Disk (MiB) | Max Procs | Output Format & Notes |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **B1: `vita-mockup-3d` Cold (Clip A)** | 3 | 96.05 | 95.976 | 95.946-96.217 | 876.7 | 1678.6 | 29.6 / 29.6 | 3 | `yuv420p`, 0 warnings |
| **B1: `vita-mockup-3d` Warm Disk (Clip B)** | 3 | 32.24 | 32.431 | 31.870-32.432 | 803.6 | 1612.5 | 1.1 / 1.1 | 3 | `yuv420p`, 0 warnings, 2.98x vs cold |
| **B2: Chromium + Three.js (Clip A)** | 3 | 220.02 | 220.123 | 219.367-220.560 | 1410.6 | 1877.5 | 78.8 / 0.8 | 9 | `yuv420p`, fallback to `chrome-headless-shell` + `ReadPixels` stall |
| **B2: Chromium + Three.js (Clip B)** | 3 | 220.21 | 220.202 | 219.541-220.877 | 1396.8 | 1868.6 | 83.1 / 1.0 | 9 | `yuv420p`, no cache across clip swap |
| **B3: Remotion Default JPEG (A / B)** | 2 | 213.35 | 213.35 | 205.236-221.466 | 2453.5 | 2750.0 | 311.3 / 229.4 (A) | 12 | `yuvj420p` (full-range mismatch), required `--gl=swangle` |
| **B3: Remotion PNG (A / B)** | 2 | 215.08 | 215.08 | 207.729-222.421 | 2272.8 | 2637.8 | 313.1 / 229.3 (A) | 12 | `yuv420p`, ~1-2 s slower than JPEG |

## 3. Raw Per-Run Data (`bench/results.jsonl`)

Every row below is recorded verbatim from `bench/results.jsonl` (all runs exited with code `0`):

| Run Label | Clip | Wall (s) | Peak Tree RSS (MiB) | Peak cgroup `memory.current` (MiB) | Disk Peak / End (MiB) | Max Procs | Output (MiB) | Pixel Format |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `pair1-cold-A` (B1) | A | 96.217 | 876.7 | 1664.2 | 29.6 / 29.6 | 3 | 0.96 | `yuv420p` |
| `pair1-warm-B` (B1) | B | 32.431 | 796.9 | 1592.5 | 1.1 / 1.1 | 3 | 1.05 | `yuv420p` |
| `pair2-cold-A` (B1) | A | 95.976 | 871.7 | 1678.6 | 29.6 / 29.6 | 3 | 0.96 | `yuv420p` |
| `pair2-warm-B` (B1) | B | 31.870 | 803.6 | 1612.5 | 1.1 / 1.1 | 3 | 1.05 | `yuv420p` |
| `pair3-cold-A` (B1) | A | 95.946 | 837.0 | 1646.9 | 29.6 / 29.6 | 3 | 0.96 | `yuv420p` |
| `pair3-warm-B` (B1) | B | 32.432 | 781.5 | 1593.3 | 1.1 / 1.1 | 3 | 1.05 | `yuv420p` |
| `pair1-a` (B2) | A | 220.560 | 1399.5 | 1870.3 | 78.8 / 0.8 | 9 | 0.80 | `yuv420p` |
| `pair1-b` (B2) | B | 219.541 | 1396.8 | 1861.7 | 83.1 / 1.0 | 9 | 0.97 | `yuv420p` |
| `pair2-a` (B2) | A | 219.367 | 1410.6 | 1877.5 | 78.8 / 0.8 | 9 | 0.80 | `yuv420p` |
| `pair2-b` (B2) | B | 220.877 | 1393.5 | 1868.6 | 83.1 / 1.0 | 9 | 0.97 | `yuv420p` |
| `pair3-a` (B2) | A | 220.123 | 1410.3 | 1877.0 | 78.8 / 0.8 | 9 | 0.80 | `yuv420p` |
| `pair3-b` (B2) | B | 220.202 | 1376.1 | 1847.0 | 83.1 / 1.0 | 9 | 0.97 | `yuv420p` |
| `run-A` (B3 JPEG) | A | 221.466 | 2453.5 | 2750.0 | 311.3 / 229.4 | 12 | 1.02 | `yuvj420p` |
| `run-B` (B3 JPEG) | B | 205.236 | 1810.2 | 2125.9 | 85.0 / 1.2 | 11 | 1.16 | `yuvj420p` |
| `run-A-png` (B3 PNG) | A | 222.421 | 2272.8 | 2637.8 | 313.1 / 229.3 | 12 | 0.91 | `yuv420p` |
| `run-B-png` (B3 PNG) | B | 207.729 | 1814.4 | 2180.3 | 85.0 / 1.1 | 12 | 1.07 | `yuv420p` |

Note: Cumulative container `memory.peak` was `2134.4 MiB` through the end of B2 and reached `2750.5 MiB` during B3 Run A.

## 4. Post-H.264 Text Sharpness Check (`bench/results_aniso.jsonl`)

Scenario: `2 s` (`60` frames), steep oblique yaw `60 deg` to `68 deg`, H.264 `yuv420p veryfast crf 20`, compared at `t = 1.0 s` (`frame 30`) under 3x nearest-neighbor zoom.

| Variant | Wall (s) | Peak Tree RSS (MiB) | Disk Peak (MiB) | Exit | Visual Result (12pt-14pt UI Text) |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `vita-mockup-3d` Aniso 8x (cold) | 38.224 | 820.3 | 19.4 | 0 | Crisp, legible 12pt/13pt white and red labels |
| `vita-mockup-3d` Bilinear 1x (`VITA_ANISO_MAX_TAPS=1`, warm Pass 1) | 9.567 | 752.4 | 0.3 | 0 | Visibly blurred and smeared across 12pt/13pt text |
| Three.js + SwiftShader (`aniso 8`, 60 frames) | 88.629 | 1389.4 | 20.5 | 0 | Crisp text on pure-black screen (no glass reflection layer) |

## 5. Sandbox Pitfalls Observed & `v1.0.1` Follow-Up Fixes

1. **Baseline reliability pitfalls:** Sandbox `/opt/chromium/chromium` failed WebGL initialization (`BindToCurrentSequence failed`), requiring fallback to Remotion's `chrome-headless-shell`. Remotion's `--gl=swiftshader` rendered a blank black canvas and required `--gl=swangle`; its default JPEG intermediate also emitted `yuvj420p` instead of `yuv420p`. `vita-mockup-3d` had zero warnings across all runs.
2. **Grazing-angle OLED black lift (fixed in `v1.0.1`):** In `v1.0.0`, `STUDIO_BLACK_FLOOR = 0.14` in `shade_screen_glass_spec` allowed broad studio ambient fill panels (`0.20` to `1.18`) to lift pure `#000000` OLED areas to dark gray at `60-68 deg` yaw. Raising `STUDIO_BLACK_FLOOR` to `1.20` in `v1.0.1` restores pitch-black OLED backgrounds at steep angles while preserving crisp linear studio tube reflections (`1.45-3.80`).
3. **Default cache path & fast re-benchmarking (fixed in `v1.0.1`):** Moved default `cacheDir` out of `node_modules` to `<cwd>/.cache/vita-mockup-3d` (`VITA_CACHE_DIR`), documented the Sandbox `EALLOWREMOTE` local tarball install step, and bundled `npx vita-mockup-3d bench` so future checks run in ~1-2 minutes without re-running B2/B3.
4. **Architecture decision:** WASM SIMD (`1a`) meets all latency, memory, disk, sharpness, and reliability criteria for v1. Prebuilt native Linux ARM64 N-API (`1b`) remains optional for a future release only if long cold renders (`10-15 s` close-ups) require lower cold latency.
