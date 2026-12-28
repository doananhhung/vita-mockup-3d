# Showcase · one recording, silent MP4

For existing `showcase/v1` projects. New ads use a 2.0 scene, whose [emphasis](../assets/guides/emphasis.md) has the same live card and scroll following with a free camera, transitions and sound.

Use this workflow for a phone ad with custom shots, copy outside the screen and optional live UI emphasis. Use [sequence](sequence.md) for audio, mixed footage, holds or a delivery bundle. The two JSON formats are independent.

## Agent workflow

1. Inspect the recording. Pick a visible action that supports the user benefit. Choose the idea first (`guide creative-direction`), then write copy to fit it and the brief. A hook or CTA is optional unless the brief asks for one. Never sell camera motion, tracking or a popout as an app feature. Remove unsupported claims about speed, price or features. If there is a CTA, match it to an available action.
2. Save the editable JSON near the recording. Check the installed version, FFmpeg, FFprobe and @napi-rs/canvas. Run these commands from an installed project.

```sh
npx --no-install vita-mockup-3d showcase schema
npx --no-install vita-mockup-3d showcase check ad.json builds
npx --no-install vita-mockup-3d showcase preview ad.json builds
npx --no-install vita-mockup-3d showcase render ad.json builds
```

3. Read stdout JSON for the new directory. Check writes result.input.json, result.resolved.json, result.scene.json, result.plan.json and result.receipt.json. Inspect report, stops and warnings. Check validates layout, tracking and whether each card can be drawn in every frame. It cannot certify that the copy is right or that a card cuts cleanly around the UI.
4. Preview renders every card shot in full, or the first shot if none has a card. Inspect result.jpg and play result.mp4 at normal speed through scrolls, occlusions and transitions. If the card obscures evidence, adjust its interval or safe area, change the camera or remove the card.
5. Render and watch the full video. Verify each claim against its on-screen action, check text legibility and review the CTA. Deliver the requested number of final videos. Keep the editable input, source, plan, receipt and review sheet together for revisions. Relative source paths resolve from the original JSON folder. Rebase them if moving the project. The scene alone excludes the graphics pass.

## Example

Replace the source, duration, wording and timing with evidence from the actual recording.

```json
{
  "width": 540, "height": 960, "fps": 30,
  "source": "screen.mp4", "sourceEnd": 6,
  "pad": [0,0,0], "background": ["102938","16394A"],
  "shots": [{
    "id": "focus", "frames": 60,
    "phones": [{
      "id": "main", "start": 0,
      "poses": [[0,4,-12,0,1],[1,0,3,0,1]]
    }],
    "copy": [{"at":"top","value":"Your next event","size":38,"color":"FFFFFF"}]
  }]
}
```

- Use an even resolution, 1–60 fps, 1–30 shots and up to 30 seconds of output. Set sourceEnd to the actual duration in seconds (up to 30). Use a local video up to 4096 pixels per side. Optional workers is 1 or 2. Choose a deviceId from the devices command. Pad uses RGB bytes. Background and shot colors are pairs of six-digit hex values without #.
- Use unique shot IDs. Each shot has 0–4 phones, with at least one device shot per project. Each phone needs a unique id within its shot, start in absolute source seconds and ordered poses [fraction, pitch°, yaw°, roll°, optional scale] from 0 to 1. Optional rate controls playback, slot controls horizontal order. Last phone is in front. Check hold warnings at source end. Use framing "close" only for intentional crops.
- Copy is one line per item. Use top or bottom, or middle on graphic-only shots. Kind is center, label or pill (color is the background and fill is the text for a pill). Size is scaled to the canvas. Delay is local seconds, negative for an entrance already in progress. Optional decor supports star, underline and dots. Dot colors include #. Use the schema command for exact fields.

## Optional shot.card

```json
{
  "device":"main", "region":[0.05,0.4,0.9,0.15],
  "width":0.84, "begin":0.2, "end":1.8,
  "follow":{"time":0.8,"visible":[0.14,0.86]}
}
```

Region is [x,y,width,height] in normalized source coordinates, from the top left. Width is relative to output width. Optional safe uses normalized output coordinates. Begin and end are seconds within the shot.

- Omit follow for a fixed region. For manual movement use track instead, an ordered array of {time,rect} in absolute source seconds. Endpoints hold, positions interpolate.
- For vertical scrolling use follow. Select a detailed row at one fully visible absolute source time inside the interval. Exclude sticky headers and footers using visible. Use constant frame rate, height up to 2400 and a grayscale tracking buffer up to 160 MiB (96 × height × source frames). Trim or resample long inputs. Leave at least 0.4 seconds of usable tracking.
- A missing or ambiguous match hides the card. Reacquisition requires two consistent matches. Inspect the resolved source-frame rows and any shortened interval. Horizontal motion, scaling and identity recognition require manual review.

### If a card cannot be drawn

The error has code CARD and lists every failing shot in `issues`. Frames count from the start of the shot.

```json
{ "shot": "result", "frame": 10, "timeSec": 0.333, "reason": "CORNER_HIDDEN", "at": "top left",
  "measured": 64, "limit": 128, "suggestion": { "region": [0.01, 0.86, 0.98, 0.1] } }
```

- CORNER_HIDDEN: a corner of the region is at a rounded display corner, a camera cutout or outside the frame. OUTSIDE_PICTURE: the region reaches past the recording as fitted on the glass. Both are common if a region spans the full width.
- TOO_WIDE: the region is already larger in the frame than card.width. NO_ROOM: it does not fit the safe area.
- NO_FLAT_FACE: the display faces away, or the region crosses a fold. OFF_OUTPUT: the card would leave the frame.

A suggestion has passed the same check, including tracking. Copy its fields into the card of that shot, then look at the edges of the card in the preview. Without a suggestion, change the pose, phone scale, card interval or safe area.

Read the shot, reason and suggestion in the error and change only that. If the same shot fails for the same reason twice, stop repeating small edits: change the approach (camera, timing or layout), or tell the user what failed and what you tried. Never drop or replace something the user asked for just to make a render pass.

## JavaScript and revisions

```js
import { renderShowcase } from "vita-mockup-3d";
const result = await renderShowcase(input, {
  mode: "render", baseDir: projectDir, outputDir: "builds",
  cacheDir: ".clips", cacheMiB: 256
});
```

Mode defaults to check. Base directory defaults to the current directory. Edit the original input, never the resolved rows. Use the same output root or pass --cache DIR for reuse. Each run creates a fresh directory. The default clip cache under builds/.cache/showcase-v1 is 256 MiB. Set --cache-mib 0 to bypass it. Temporary rendering space and final outputs are separate. Cached clips contain screen content. Use a private project directory.

The receipt reports frame count, elapsed milliseconds, warnings and per-shot reuse. A text edit can reuse a clip if geometry and card stay unchanged. Cache hits skip base rendering and its warnings. Inspect the original receipt too.

CLI failures return nonzero and JSON on stderr. The API throws ShowcaseError with code, message and, for CARD, issues. Fix CONFIG fields, SOURCE timing or path, LAYOUT space, DEPENDENCY installation or OUTPUT permissions first. For CARD apply the suggestion to the named shot. For RENDER or VERIFY inspect the failing shot and media, retry with caching off and check the completed file before delivery.
