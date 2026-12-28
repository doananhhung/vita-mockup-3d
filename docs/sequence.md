# Editing a device commercial

Use `sequence/v1` for straight cuts between a phone, full-frame footage and graphic cards. Keep scene 2.0 for existing projects, stills, transitions, multiple devices, fold animation, separate cover content or a mixed soundtrack. Do not convert a scene by dropping unsupported fields.

## Start with the brief

- Give one result unless variants are requested. For N drafts write N independent JSON files. Vary the opening, emphasis, camera or order according to the brief. Reuse one private cache and distinct output paths. Never infer a required number of scenes, specific branding, metrics or a call to action.
- Inspect supplied clips first. Check action times, visible UI and source aspect ratios. Keep explicit wording verbatim. For each claim record the source or timecode outside the scene. Omit unsupported claims. If the user changes app, reconsider every title, asset, soundtrack and colour.
- Keep stable shot IDs. Edit a copy, change only requested fields, then review the changed interval and its neighbours. Do not replace user footage with synthesized UI.

## Run

Node 20+, FFmpeg with libx264 and ffprobe on PATH. In a fresh npm project install `vita-mockup-3d@rc` and `@napi-rs/canvas` (needed for typography). Keep the lockfile. This example needs a local SDR clip at least three seconds long next to the JSON.

```json
{"schemaVersion":"sequence/v1","fps":30,"resolution":{"width":720,"height":1280},"shots":[
  {"id":"intro","kind":"footage","durationSec":1,"footage":{"path":"clip.mp4","fit":"contain"}},
  {"id":"detail","kind":"device","durationSec":2,"screenSegment":{"path":"clip.mp4","startSec":1},
   "motion":{"preset":"tilt_settle"},"popout":{"rect":[0.2,0.3,0.5,0.2],"startSec":0.3,"endSec":1.7}}
]}
```

```sh
BIN=./node_modules/.bin/vita-mockup-3d
$BIN sequence validate ad.json
$BIN sequence render ad.json ad.mp4 --cache .cuts
$BIN sequence audit ad.json ad.mp4
$BIN sequence preview ad.json inspect.png --frame 60 --cache .cuts
$BIN sequence bundle ad.json handoff
$BIN sequence render handoff reopened.mp4 --cache .fresh
```

Use `--brief brief.json` for validate, render, preview or audit. All fields are optional. Example `{"requiredIds":["detail"],"exactFrames":90,"maxFrames":100,"suppliedClips":1,"audio":false,"minShotSec":0.5,"maxDurationSec":4}`. `requiredCopy` is an array of exact graphic strings. Errors stop delivery. Check warnings and inspect review frame indices (zero-based). Preview draws selected frames directly. For delivery verification keep the adjacent MP4 manifest. See [Agent workflow](agent-quickstart.md). For an existing MP4, extract frames directly with FFmpeg.

## Contract

- 1–32 shots, at most 60 seconds total, integer 1–60 fps, even sides 64–3840. Use whole frame durations. Higher resolutions depend on available RAM. Use opaque backgrounds. Paths resolve beside the JSON, or relative to `root` in the JS API.
- Each shot has unique `id`, `kind` and `durationSec`. Device takes one `screenSegment`, optional `deviceId`, motion, framing, viewport, glassReflectionIntensity, lighting and background. Footage takes `footage`. Both clip fields take path, startSec (default 0), optional endSec equal to startSec + durationSec × playbackRate, rate `playbackRate` (0.25–4), fit (contain, cover, also safe on phone), padRgb, matrix (auto, bt601, bt709), keepAudio (default false). Prefer zero-based square-pixel SDR sources. Check colour warnings. Convert HDR first. Unselected audio is silent. Selected sound follows trim and rate.
- Optional device `popout` follows a fixed source rectangle in each decoded frame. Supply [left,top,width,height] fractions of the upright source before fitting, and local startSec/endSec (end exclusive). Defaults are scale 1.35, lift 0.04, easeSec 0.2. Check the actual content during motion. For an unfolded device in portrait output, inspect both device edges and reduce viewport.heightRatio as needed. Match padRgb to the app. A portrait recording cannot supply a native tablet layout. This is not object tracking. Use a single visible plane. Avoid hinges, cameras and rounded edges. Hidden projections can be skipped with a warning. A wholly invisible effect fails.
- Graphic takes an optional background and scene 2.0 overlays with local timing, e.g. `{"kind":"graphic","id":"out","durationSec":2,"overlays":[{"kind":"headline","id":"copy","slot":"center","text":"Explore"}]}`. Check font coverage and line breaks.
- JS exports `sequenceSchema`, `validateSequence(scene,root,brief)`, `renderSequence({scene,root,outputPath,cacheDir,workers,cutCacheBytes,signal,brief})`, `auditSequence(scene,brief)`, `auditRender(scene,file,brief)`, `saveSequence(scene,folder,root)`, `openSequence(folder)`. Import from the package root. Use a private local cache supporting hard links, outside output paths. Encoded cuts default to 192 MiB after a job, separate from geometry and scratch. Zero disables encoded cut reuse.
- A bundle contains one editable revision, hashed assets and a build fingerprint. Transfer the entire folder, pinned package lock and rights information separately. Use the same build and fonts. Do not distribute restricted sources. A sandbox cache is disposable.
- auditRender checks the timeline and stream properties separately. verifyDelivery also binds the original output to source and timeline. It does not prove the video depicts the supplied brief. Check first, inspect and last frames of each cut, sound, timing, UI, copy and claims against the source before delivery.

Delivery manifests include automated findings for that export. Rechecking the same master combines them with current checks and retains the highest severity. Keep manifests private alongside the project and report, since diagnostics may include paths. Do not infer content approval from a technical audit.
