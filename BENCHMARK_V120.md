# v1.2.0 vs v1.1.0 on Windows x64

A historical record of the 1.2.0 release, measured before it was merged with the BT.709 colour correction. Pixels now differ from 1.1.0 on purpose, so these figures cannot be reproduced on this branch.

These are local CPU measurements, not power measurements or ARM64 forecasts. Each row reports independent medians across three fresh Node processes per version. Lower is better. Raw samples are in [test/windows-v120.jsonl](test/windows-v120.jsonl) with fields [run, scenario, version index (0 for v1.1.0), CPU seconds, peak MiB, elapsed seconds].

| Scenario | CPU s 1.1 → 1.2 | Peak RSS MiB 1.1 → 1.2 | Wall s 1.1 → 1.2 |
| --- | --- | --- | --- |
| Still PNG, fixed pose, cold | 3.703 → 2.172 | 309.17 → 297.55 | 3.389 → 1.299 |
| Moving test clip, fixed pose, cold | 3.813 → 3.094 | 320.88 → 322.98 | 3.065 → 2.842 |
| PNG, moving pose, cold | 10.609 → 9.766 | 361.32 → 354.34 | 6.307 → 6.922 |
| Moving pose, clip swap, warm disk | 3.094 → 2.703 | 224.80 → 221.58 | 2.116 → 2.228 |

Galaxy S26 Ultra, 540×960, 24 fps, 1 s, no audio, 2 configured workers, default 4x MSAA, 8 taps, CRF 20. Node 22.20.0, FFmpeg 9.0.2. Inputs were a 1080×2400 gradient clock PNG and 540×1170 testsrc2 H.264 clip. The baseline used the published v1.1.0 tarball. The candidate used the local SIMD build. Order alternated by run. Only swap reused the corresponding rotate cache. Windows Job Object user + kernel time includes Node, workers and FFmpeg descendants. RSS sums sampled working sets at roughly 15 ms plus polling overhead, so shared pages can count twice and brief peaks can be missed.

All 288 decoded frame pairs matched SHA-256. A separate 1080×1920 preview at 24° yaw and 1080 px texture limit also produced identical PNG bytes. The workload is short and timings noisy, including a 23.175 s moving-pose run. CPU savings do not imply lower latency in every scene. No power meter was available.

## Repeating the comparison

The baseline is the last commit before the merge, `d3beac6`, and the candidate is `ab3c40b`: the same colour handling, so decoded frames must be equal. A later fix for bright pixels inside the screen changes frames on purpose, so newer code fails this check. Extract the two with `git archive` into `.cache/baseline` and `.cache/candidate`, then run `npm ci`, `npm run build:wasm` and `npm run build:ts` in each, with `CARGO_TARGET_DIR` unset: Cargo would otherwise reuse the other build. On Windows with pywin32 and psutil installed, put `still.png` and `motion.mp4` in a new directory `.cache/run` and run

```sh
python test/compare-windows.py .cache/baseline .cache/candidate .cache/run 3
```

Use a fresh work directory each time. The benchmark checks cold/warm status and decoded hashes, and exits on differences.

Use a fresh work directory each time. The benchmark checks cold/warm status and decoded hashes, and exits on differences.
