# Dream Agent · sequence/v1

For a new ad choose the idea first with `vita-mockup-3d guide creative-direction`. For an edit skip this and change only the requested part.

If the idea needs a live UI card that follows scrolling, use [showcase](showcase.md): silent, straight cuts, a single phone stays centred. Review the visible action, and the CTA if there is one, before delivery. For audio, footage or a sequence bundle, use the sequence workflow below.

For sequence ads run `vita-mockup-3d sequence deliver scene.json v1 --cache .cuts --bundle`. Preserve the project, manifest and report together. For a revision use a fresh directory and the original build.

On RC.5, use a [band](sequence.md#captions-and-timing) when copy would hide the UI. If it overflows, shorten the wording or request a layout change. Use holdSec only on a silent result that needs more reading time. Inspect CAMERA_JUMP in motion and verify a visible action before adding a tap marker. A cache hit saves rendering work but does not certify the result.

Use for a phone ad with footage, screen recordings or local graphic cards. Keep existing scene 2.0 projects on their original workflow. Work in a private directory with FFmpeg, ffprobe, the pinned package and @napi-rs/canvas. Check the installed build with `await getBuildInfo()`. Only use this workflow if `sequence --help` includes deliver.

1. Inspect the source at the action and result. Decide how many drafts the brief requests (default one). Choose order, camera and wording yourself. Never invent actions, claims or performance numbers. Use [the schema and example](sequence.md) to write scene.json and optional brief.json. No forced audio, style or external generation.
2. If needed, preview selected zero-based frames before encoding. Otherwise go straight to deliver. Use a new directory per draft, with one shared cache per trusted project.

```sh
BIN=./node_modules/.bin/vita-mockup-3d
$BIN sequence deliver scene.json v1 --brief brief.json --cache .cuts --bundle
```

3. Read v1/report.json and look at v1/review.png. Verify action, UI, wording and timing against the source, including changed cuts. Inspect the original MP4 for motion or audio. Do not rerender to extract stills. Fix only real problems. Do not deliver from incomplete directories. PASS covers automated checks only. Review WARN. Stop on FAIL. UNVERIFIED means missing evidence.
4. Keep v1/video.mp4 and v1/video.mp4.manifest.json together. Include v1/project, the dependency lock and permitted assets for editing. Keep reports private if paths are sensitive. Verify the selected files again after copying. Never use an old manifest for a new export. For one requested CTA change in a cut called end:

```sh
$BIN sequence deliver changed.json v2 --parent v1/video.mp4.manifest.json --allow end --copy-only --cache .cuts --bundle
$BIN sequence audit v2/project v2/video.mp4 --parent v1/video.mp4.manifest.json --allow end --copy-only
```

Repeat --allow for each permitted cut. Add --copy-only to lock everything except existing graphic text and, from RC.5, existing band text and detail. Inspect the JSON diff if only one of several text fields may change. Changes to global defaults and displaced cuts count too. Keep the parent manifest from a trusted render. A receipt is a consistency check, not a signature. Transcoding changes the MP4 digest. Keep the original export as the delivery master.

## When a check or render fails

Read the shot, reason and suggestion in the error and change only that. If the same shot fails for the same reason twice, stop repeating small edits: change the approach (camera, timing or layout), or tell the user what failed and what you tried. Never drop or replace something the user asked for just to make a render pass. `sequence validate` reports a popout that cannot be drawn (POPOUT_HIDDEN) or is missing in some frames (POPOUT_CLIPPED), with a checked rectangle if one exists. Deliver reports them after rendering.

## Optional tools

- `sequence preview scene.json samples.png --frames 0,30,60` draws only requested frames before encoding. Use valid indices. One frame gives a full-size PNG. Grids are scaled. Full scene probes and source decoding still take time.
- `sequence review scene.json sheet.png --video v1/video.mp4` samples an existing video at the reported shot indices. Override with --frames for an action or result. Review does not validate delivery.
- `sequence audit scene.json video.mp4 --technical` allows diagnostics without a receipt. The result remains unverified. Ordinary audit fails closed on missing evidence. CLI render writes the sidecar. With the JS API save result.receipt via writeReceipt or use deliverSequence.
- Add --deep to audit or deliver for near-black and freeze checks. Graphic cards may be dark or still by design. Inspect spans visually. For custom rules use --quality policy.json, e.g. `{"allowDark":["intro"],"motionRequired":["demo"]}`. Sustained stillness of at least 1.2 s in a required motion cut fails. Other unexpected stillness and near-black spans (0.5 s) warn. These are heuristics. If the brief requires sound, optionally provide loudness with numeric minLUFS, maxLUFS and maxPeakDbTP. Omit targets for silent briefs.
- JS exports deliverSequence, verifyDelivery, previewSequence, reviewVideo and inspectOutput. auditRender only checks the technical stream and timeline. No action uploads files or orders AI generation.

## Handoff checks

Preserve report.json with the master and its manifest. A normal audit carries the original findings forward, even without the original brief or deep scan. Report WARN and the affected shots to the creator, including what you inspected. Never describe WARN as PASS. FAIL blocks delivery. NO_FINDINGS means the original findings are unavailable. A technical-only check cannot clear them. Use a fresh export after fixing a problem. Cached edits are separate exports. Keep earlier reports for comparison. Manifests contain issue text which may mention input names or paths. Keep these with the private editing files.
