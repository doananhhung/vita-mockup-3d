# AGENT_GUIDE.md: Operating `vita-mockup-3d` in Vita Dream Sandbox

Makes 3D phone ads from an app or website recording or screenshot, on CPU. You are the director: idea, pictures, camera, colours, words. The package draws and measures. Shell output may be cut at 4,000 characters, so read one page per command. An edit or variation starts with `guide editing`, not here.

**1. Look at the source.** `npx vita-mockup-3d analyze-app app.mp4 --out changes.png --overwrite` lists each change with its time and place. A small one can matter most.

**2. Find the picture before you write JSON.** Notes for yourself, not for approval.
- *Explore* three directions that differ in what the viewer **sees**, not in words or colours. Start from what only this product does, who needs it and how that feels.
- *Choose* the one this recording can prove. Then pick its shots. The order of the recording is not the story: open with the result, leave parts out, or stay on one detail.
- *Picture* the two to four images the viewer will remember, and what joins them. "It shows bus times" is a message. "No more guessing" is an idea. "The minutes left fill the frame, then shrink into the phone" is a picture. A phone with a title above it, shot after shot, is a manual.

More: `guide creative-direction`.

**3. Write one 2.0 scene** that draws those pictures. `<...>` is yours to decide; `validate` refuses it as it stands.

```json
{
  "schemaVersion": "2.0", "purpose": "feature_demo", "targetDurationSec": "<seconds asked for, or leave out>",
  "resolution": { "width": 1080, "height": 1920 }, "background": "<from the product>",
  "recordings": [{ "path": "app.mp4", "moments": [{ "id": "saved", "kind": "result", "startSec": 2, "rect": [60, 900, 960, 240] }] }],
  "shots": [{ "id": "a", "durationSec": 3, "screenSegment": { "path": "app.mp4", "startSec": 1 }, "viewport": "<place and size>", "motion": "<movement>" }],
  "overlays": [{ "id": "t", "kind": "headline", "shotId": "a", "anchor": "<place>", "text": "<words>" }]
}
```

| To | Use |
| :--- | :--- |
| Place the phone anywhere, or larger than the frame | `viewport`: `heightRatio` 0.15 to 1.5 |
| Bring one part of the app close | `action`, `focusRect` |
| Point at a control, or lift it off the screen | `emphasis`: ring, card (`guide emphasis`) |
| Move freely; one take over several shots | `motion.keyframes` (`guide scene`) |
| Compare, or show many states | up to four phones in `devices` |
| Give words or colour the whole frame | `kind: "graphic"` |

Fields: `schema scene`, `schema shot`, `schema overlay`, `schema audio`.

**4. Check, look, render.**

```bash
npx vita-mockup-3d validate scene.json --critique
npx vita-mockup-3d moments scene.json --out moments.png --overwrite
npx vita-mockup-3d moments scene.json --confirm --save scene.v1.json
npx vita-mockup-3d contact-sheet --scene scene.v1.json --out key.png --key-moments --overwrite
npx vita-mockup-3d render --scene scene.v1.json --out final.mp4
```

Draw `key.png` once, again only after a fix. Without rings, cards, close-ups or words about the app, leave out `--key-moments`.

**Look at it as a viewer would**: does the first picture make you stay? Is each word true on screen when it appears? Does each shot add something? Is what matters large? Is it clear whose product it is?

`RECORDING_NOT_CONFIRMED` is expected until you confirm `moments.png`. `probe --scene scene.v1.json --time 2.5 --out probe.png` draws one full frame. Watch the MP4, and deliver as many videos as were asked for.

**More:** `guide scene`, `guide editing`, `guide troubleshooting`, `guide camera-and-shots`, `guide color-and-background`, `guide typography`, `guide audio-and-music`.

**Other formats, only when a 2.0 scene cannot do it:** [sequence](docs/sequence.md) puts filmed footage between phone shots. [showcase](docs/showcase.md) and `sequence` are for projects already made with them.

## Install, versions and hand over

For a new Dream project using npm, follow [Install, verify and render](docs/dream-npm.md). Run commands in a fresh private project directory. Use `npm install vita-mockup-3d@rc` for the release candidate. Verify the installed version with `node --input-type=module -e "import {getBuildInfo} from 'vita-mockup-3d'; console.log(JSON.stringify(await getBuildInfo()))"`. Calling JSON.stringify on the Promise directly prints `{}`.

For a trusted bundle with setup.mjs, run `node setup.mjs` before editing and use the CLI path it prints. For new direct and compose scenes, recordings default to safe fit with white padding. Check displayRisks and review sampled frames before delivery.

### Verify claims against the final MP4

For each caption about a selected option, price or completed action, identify the supporting UI state in the recording. On the exported timeline inspect the first and last visible caption frames, both sides of each UI change and any transition in between. Include fades and held frames. A contact sheet can miss a two-frame mismatch. For example, if the list still reads "Lesson 1", delay the caption "Lesson 2" until the title and the picture have both changed. End it before the next one. Omit a redundant caption if the UI already says it. If the evidence is unclear, use neutral wording or ask for confirmation.

After a cut, retime, recording swap or camera edit, check again in the rendered MP4. Record the checked time ranges and any uncertainty. Neither `validate --critique` nor `moments --confirm` verifies the meaning of copy. See `guide storytelling-and-copy` for a frame-by-frame check.

### Screen controls and editable handoff

Check the first and last visible UI in each shot. In a v2 scene, set `screenSegment.fit` to `"safe"` for a website with controls near the camera or corners. Set `padRgb` to the surrounding app colour, e.g. `[255,255,255]` for white. Use the same choice on `coverScreenSegment` if applicable. Safe fit centres the complete recording at 86% of its contained size. Review small type again after scaling. `validate scene.json --critique` lists potential display risks separately from social platform safe zones. These are framing reminders, not OCR or a camera visibility guarantee.

Render only the number of videos requested. For editable delivery, run `vita-mockup-3d handoff scene.json --out editable` from the scene working directory. Use a fresh output directory. Zip the complete folder, including scene.json, assets, README.txt and manifest.json. Reopen from inside the extracted folder. Keep each draft in a separate folder. Only include assets you may redistribute. System fonts, the renderer and external authoring scripts are not embedded. Preserve the matching renderer for unpublished builds.


For iterative drafts and scoped edits, see [Hybrid projects](docs/project-v1.md). Use a separate project root, explicit frame constraints and one version per idea. Review recording evidence before confirming. Only record an approval when the creator chose that version.

For schema 2.0, start with [Studio M](docs/studio-m.md). Keep the selected device and light rig when editing. Adjust `lighting.effects` selectively. Set `glassReflectionIntensity` to 0 for a glare-free display. Use `fit: "contain"` for a portrait recording on the Duo main screen and supply a cover clip when available.

Follow this playbook when building 3D device mockup commercials in a CPU-only sandbox (Node 20+, FFmpeg 5.1+, preinstalled `@napi-rs/canvas` via `NODE_PATH`, no GPU). Never patch files inside `node_modules/vita-mockup-3d`.

## 0. Fast Command Cheat Sheet (Zero Trial-and-Error)

1. Use the requested npm tag or exact version in a private project, as described above. If given a trusted tarball instead, install that file locally with `npm install --prefix . --workspaces=false --ignore-scripts --no-audit --no-fund ./renderer.tgz`. Use the actual filename. Keep the tarball with unpublished projects via `handoff scene.json --tarball renderer.tgz --out editable`.
2. **Never grep `dist/scene/schema.d.ts`:** Run `npx vita-mockup-3d schema` (or `schema overlay` / `schema shot`) for the complete compact JSON field reference (`< 80` lines).
3. **Never write ad-hoc `ffmpeg`/`PIL` frame-check scripts:** Use `npx vita-mockup-3d probe --scene scene.v1.json --time 2.5 --out probe.png` (1 Full HD frame with `0.1-0.9` grid + `overlayId`/`screen` boxes in `< 1s`), `contact-sheet`, `analyze-ref <ref.mp4>`, `diff-scene`, and `compare <a.mp4> <b.mp4> --out cmp.png --diff-mask`. Looking at the recording itself is another matter: `analyze-app` gives the times of its changes, and a frame taken out with FFmpeg at such a time shows a tap.
4. **Auto-Critique Guard:** `npx vita-mockup-3d render` automatically runs `critiqueScene` first and aborts on `errorCount > 0` (`--skip-critique` to override). Leave `lineHeight` out for uppercase multi-line Vietnamese headlines.

This text describes the package it comes with. Older releases have fewer devices and do not know `action`, `cutout`, `foldKeyframes` or the storyboards below.

Caches default to `<cwd>/.cache/vita-mockup-3d` (override with `VITA_CACHE_DIR`) under a single shared LRU cap (`VITA_MAX_CACHE_DISK_BYTES`), keeping `node_modules/vita-mockup-3d` small. `@napi-rs/canvas` is declared as an optional peer dependency and loaded dynamically from `NODE_PATH` in Sandbox.

## 1. Read The Request First

| Request | What to do |
| :--- | :--- |
| New video | Study the source, choose the idea yourself, build it |
| Variations | Settle what may change and what must stay. Four colours keep one idea; three camera angles change only the camera |
| Edit | Change the requested part and what depends on it. Keep everything approved. No new idea or storyboard |

Go ahead without asking by default, and name your assumptions (format, length, sound) when you deliver. Ask one short round, at most 3-4 questions, only if the creator wants to take part in the choice, or if a missing fact would change the message and the source does not answer it.

**Facts, always:** template copy in square brackets (`[...]`) is a placeholder; replace all of it. Every number or claim in an ad (percentages, speed, price, "free", ratings) comes from the user or is visible in the recording. If there is none, write a line without one; never invent it.

## Make an ad

Start from the idea in `guide creative-direction`, not from a template. The number of shots, their order and length, the place of the phone, effects and a call to action all follow from the idea and the request. One slow continuous shot can be right, and so can ten quick cuts. Give movement a purpose: a phone that stands upright and still in every shot without a reason looks like a slide show.

Then pick what can build it:

| The idea needs | Use | Limits |
| :--- | :--- | :--- |
| Almost everything: free layout and camera, text-only shots, up to four phones, rings and live cards on the UI, scrolling UI, music, voice, transitions | A 2.0 scene, written by you | A followed region moves up or down only; other movement needs a `track` |
| An existing `showcase/v1` project | [showcase](docs/showcase.md) | One to four phones, a phone on its own is centred, straight cuts, silent, one recording |
| Filmed footage between phone shots | [sequence](docs/sequence.md) | Straight cuts, a card follows a fixed area, only the sound of the clips |

No workflow puts a 3D phone over moving footage.

For a 2.0 scene: place the phone with `viewport` or `framing`, move towards a fixed part of the UI with `focusRect` and `motion.preset: "focus_zoom"` (it does not follow moving UI), write your own camera with `motion.keyframes`, and use `kind: "graphic"` for shots without a phone. A screenshot works as `screenSegment.path` too. See `schema shot` and `guide camera-and-shots`.

`direct` and `compose` below are optional shortcuts, good for a quick first version or if the creator wants one of their storyboards. Their variants share a structure, so do not use them alone if the creator asks for different ideas.

`SAME_FRAMING`, `LATE_PHONE`, `FLAT_CAMERA`, `PHONES_OVERLAP_IN_FADE` and `EFFECT_TOO_SHORT` from `critique` are advice on style, and `notes` are only facts about the shots. `EMPHASIS_CUTS_UI`, `EMPHASIS_UI_CHANGED` and `BUTTON_ON_APP` are about what the viewer sees of the app: look at the frame they name, and fix it unless it is meant. Keep a choice that serves the idea and say why. Do not turn the phone just to make one go away. Fix errors, unreadable text and hidden UI in every case.

### From a recording to an ad: `direct`

`direct` works the shots out from what happens in the recording and from your words, so another app gets another ad. `compose` fills a fixed storyboard; take it when there is no recording, or when the creator wants that storyboard.

```bash
npx vita-mockup-3d direct --draft recording.mp4 --save brief.json   # lists the changes in the recording
npx vita-mockup-3d analyze-app recording.mp4 --out changes.png      # look at them
npx vita-mockup-3d direct brief.json --save scene.v1.json
npx vita-mockup-3d moments scene.v1.json --out moments.png          # is each moment what it says?
npx vita-mockup-3d moments scene.v1.json --confirm --save scene.v2.json
```

| You decide, in the brief | The package calculates |
| :--- | :--- |
| What the video is for (`purpose`), and what the creator said about style and length | Which shots there are and in what order |
| Which changes matter, what each one is (`action` or `result`), and its `id` | Which part of the recording each shot plays, how long it takes to see and to read |
| Every word: `hook`, `problem`, `promise`, a caption for each moment, `name`, `cta` | Camera, phone and places of the texts, clear of each other and of the app |
| Colour, theme, pace, music | Letter colours that can be read on them |
| Whether it is a good ad: look at it | What is measurably wrong with it |

- `schema brief` lists every field of the brief, with an example.
- Read `guide storytelling-and-copy` before you write the words.
- `missing` in the output is what only you or the creator can answer. Do not fill it with invented facts.
- `decisions` says for each shot what was chosen, why, and what else there is. When the creator wants another view for one shot, put it in `choices` of the brief: `"choices": { "endcard": "name and button only" }`. `without` leaves shots out, `variant` gives other camera moves.
- The scene is an ordinary scene. Edit it like any other; nothing binds it to the brief.

### Repair what can be calculated: `improve`

```bash
npx vita-mockup-3d improve scene.v2.json --save scene.v3.json --log rounds.json --keep-rounds rounds
```
It moves texts, changes their times and lengthens shots, looks at the scene again, and takes a change back that did not help. It never changes words, the order of shots or what has to be seen. `open` lists what takes a decision of yours. `--keep-rounds` keeps the scene of each round, so you can go back to one. With `--approved approved.json --allow <parts>` it stays within what the creator allowed.

### From a storyboard: `compose`

1. **Watch the recording first.** Run `analyze-app <recording> --out events.png` and look at the picture: it lists every change with its time and place, the last frame, and the app's colours. What a change means is for you to see. Write down the seconds at which something happens (a tap, a result, a new screen), where it is, and the app's main colours. Everything below depends on this.
2. **Pick the storyboard that fits the app**, not the first one:

   | `--blueprint` | Feeling | Use it for |
   | :--- | :--- | :--- |
   | `kinetic_launch` (19 s) | Fast, on the beat, many angles | Most apps: habits, social, shopping, delivery, notes |
   | `fold_reveal` (14.5 s) | A foldable phone opens on a wide layout | Apps with a tablet or dashboard layout. Needs a landscape recording (about 1.42:1) for the open display |
   | `guided_tour` (16 s) | One calm camera move without cuts | Finance, health, work: trust before energy |

   ```bash
   npx vita-mockup-3d compose --blueprint kinetic_launch --theme apple_light --clip recording.mp4 --out scene.v1.json
   ```

   `--clip` puts the recording on every phone and plays it on from shot to shot. The phone is the newest one, `iphone-18-pro-max`, unless you give `--device`. For a recording made on Android use `galaxy-s26-ultra`.
3. **Make it the app's own.** Change all of these, or the result looks like a template:
   - *Colour:* take the background, accent and word cards from the app's own palette.
   - *Copy:* replace every `[...]`. One idea per shot, two to five words. The hook names the viewer's problem, not the app.
   - *Recording:* set `startSec` and `endSec` of each `screenSegment` so that the tap or result happens while that shot is on. While the phone shows its back, hold the recording with `playAtSec` (seconds into the shot), and let the next shot start `durationSec - playAtSec` later in the recording. Never show the same part twice; `critique` warns with `REPEATED_PART`.
   - *Close-up:* aim `detail` at the place where the action happens. Raise or lower `cameraTarget` and `cameraPosition` together, or use `action` (below), which computes the camera.
   - *Cards:* cut real pieces of the interface out of the recording and float them over the blurred phone in `cards`, in place of the text card:
     ```bash
     npx vita-mockup-3d cutout recording.mp4 --time 3.2 --rect 60,410,960,520 --radius 60 --out card.png
     ```
     Show it with an overlay of kind `logo`: `imagePath`, `anchor`, `maxHeightPx` (up to 600), `elevationShadow`, `allowScreenOverlap` and two or three `keyframes` that pop it in with `ease_out_back`. Two or three cards, 0.25 s apart.
   - *Opening:* show a phone within two seconds; `critique` warns with `LATE_PHONE` when the ad opens with text for longer. If the hook needs more words, keep `twist`, where the phone rises under the text.
   - *Shots:* drop or reorder shots that have nothing to show. A number card needs a real number; use `counter` for it.
   - *Text times:* `startSec` and `endSec` of an overlay are seconds of the whole video. After you remove, move or resize a shot, move these times of every overlay in the later shots by the same amount, and delete the overlays of a removed shot. Overlays with only a `shotId` follow by themselves. Do not delete `startSec` to save this work: the titles of `reveal` and `whole` wait until the phone has moved out of their place. `critique` warns with `TEXT_CROSSES_PHONE` and names the time to start at.
   - *What must be seen:* list the recording in `recordings` with the action and its result (see "What the video must show"). `render` then refuses a video that ends before the result.
4. **Sound.** Generate instrumental music at 120 bpm with a lift at the `reveal` or `open` shot, so the cuts fall on the beat; for other tempos stretch the shots to match, and the text times with them. Add a short sound for each camera swing, tap and card (`audio.sfx`). A mix with music or a voice is brought to the loudness of other ads; `normalizeLoudness: false` switches that off.
5. **Check like a viewer, in two or three rounds.** Render a `contact-sheet` with `--cols 6 --rows 4`, list everything that is wrong, and fix all of it at once; a new sheet for every small move costs minutes and credits. Fix what you see: an empty first frame, two neighbouring frames that look the same, a title touching the phone, cut-off text, the wrong moment of the recording. Then `validate --critique` until no warning is left that you cannot explain, render, and look at frames of the finished video.

Shots with `kind: "device"` take their camera from `motion.keyframes`. Useful distances: `cameraPosition` z 0.17 to 0.20 is a close-up, 0.24 the camera side, 0.38 to 0.40 a whole phone. Yaw 170 to 190 shows the back; go through 344 to 360 to spin on to the front. With three or more keyframes in one camera move, give them `easing: "smooth_spline"`: the camera then passes through the middle ones without stopping.

Three presets are finished camera moves and need no keyframes: `hero_three_quarter` (the whole phone turns slowly), `low_angle_pitch_reveal` (from close to the top edge back to the whole phone) and `diagonal_macro_glide` (a tilted close-up along the phone's side). `rollDeg: -1` mirrors them. With a `viewport`, the phone ends there at that size. An open `iphone-duo` is wide: outside 16:9 give it a `viewport` with `heightRatio` up to 0.32 in 9:16 or 0.55 in 1:1, or its sides are cut off. Cut hard between them; a crossfade shows two phones.

### Foldable phone

`iphone-duo` opens and shuts with `foldKeyframes` (`0` open, `1` shut). `screenSegment` plays on the inner display and `coverScreenSegment` on the outer one. It needs two recordings of the same app: a landscape one for the inner display (`open` and `sweep` in `fold_reveal`) and a portrait one for the outer display and the `phone` shot. `compose` puts each in its place:

```bash
npx vita-mockup-3d compose --blueprint fold_reveal --clip phone.mp4 --wide-clip tablet.mp4 --out scene.v1.json
```

A portrait recording on the inner display is cropped to a third of its height. Without a landscape recording, use another storyboard.

## 2. Standard 3-Step Workflow

1. **Preflight & catalog check:** Run `npx vita-mockup-3d preflight` and `npx vita-mockup-3d devices` once per session to verify WASM SIMD, FFmpeg, `@napi-rs/canvas`, lighting/typography presets, and recipes.
2. **Consult focused theory on demand:** Run `npx vita-mockup-3d guide <topic>` for only the area you are tuning (`workflow`, `lighting`, `camera-and-shots`, `color-and-background`, `creative-direction`, `storytelling-and-copy`, `typography`, `audio-and-music`, `recipes`).
3. **Inspect source media:** Run `npx vita-mockup-3d inspect <clip.mp4>` to verify resolution, duration, VFR status, and audio tracks.
4. **Author versioned scenes (`scene.v1.json`, `scene.v2.json`):** Never overwrite an approved scene config. Validate schema and aesthetics together:
   ```bash
   npx vita-mockup-3d validate scene.v1.json --critique --safe-zone tiktok
   ```
   Fix every `error` issue using its `suggestedFix` before rendering.
5. **Visual QA on 3x3 contact sheet:** Render all 3 steps (phone + screen/bg + typography) with platform guides:
   ```bash
   npx vita-mockup-3d contact-sheet --scene scene.v1.json --out sheet.v1.png --safe-zone tiktok
   ```
6. **Optional fast draft, then final MP4:** Pass `--draft` for quick motion review (`0.5x` resolution, `1x MSAA`, isolated from full-res cache), then render full resolution:
   ```bash
   npx vita-mockup-3d render --scene scene.v1.json --out final.mp4
   ```

Choose a `deviceId` from `npx vita-mockup-3d devices`. An existing output file is an error unless you pass `--overwrite`; prefer a new name for every render. A recording keeps its proportions (`fit`: `contain` pads it, `cover` crops it), and an unknown key or option is an error that names the closest valid one.

### Zoom to what matters: `action`

A whole phone in a vertical video leaves the text on its screen too small to read. If the viewer has to read or follow a detail (text being typed, a button pressed), show it as a close-up in a shot of its own. Do not write camera keyframes for it. Give the shot `motion.preset: "focus_zoom"` and say when and where it happens; the package computes a still, readable close-up that arrives just before it.

```json
{
  "schemaVersion": "2.0",
  "shots": [{
    "id": "typing",
    "durationSec": 5,
    "motion": { "preset": "focus_zoom" },
    "screenSegment": { "path": "recording.mp4" },
    "action": { "startSec": 1.5, "endSec": 3.5, "rect": [40, 1600, 1000, 220], "textPx": 48 }
  }]
}
```

- `startSec` and `endSec` are seconds of the recording; `rect` is `[x, y, width, height]` and `textPx` the letter height, both in recording pixels.
- The shot must be long enough to reach the end of the action, and takes no `devices`, `focusRect` or keyframes.
- The phone leans to the left in the close-up, so it looks like an object and not like a screenshot. Set `"tilt": "right"` for the second close-up of an ad. It leans less when the text would become too small; `"tilt": "none"` keeps it flat.
- Keep `rect` to the part that matters. The camera moves that part clear of the titles of the shot, which a `rect` of the whole screen does not allow.
- The close-up fills the frame, so give titles on that shot a `backdrop` (opacity 0.35 or more), and look at the frame with `probe`: the card must lie on an empty part of the app or below the phone, never on a row, number or button. `TEXT_COVERS_APP` names a free place for it.
- Heed `ACTION_TEXT_TOO_SMALL` and `RECORDING_TOO_SMALL` warnings from `critique` and `render`.

### What the video must show: `purpose` and `recordings`

Say what the video is for. It decides what the video owes the viewer:

| `purpose` | Must be in `recordings` |
| :--- | :--- |
| `feature_demo` | a result |
| `tutorial` | an action and a result |
| `brand`, `device`, `mood` | nothing; moments you list are still checked |

Without a `purpose`, a scene with `recordings` counts as `feature_demo`, and one that only plays a recording is refused with `PURPOSE_NOT_STATED`. Choose the purpose the creator asked for. **Never pick another one to get past a check.**

Times and places taken from a recording are right for that file only. Name them once, and every `critique` and `render` checks them:

```json
{
  "recordings": [{
    "path": "recording.mp4",
    "moments": [
      { "id": "typing", "kind": "action", "startSec": 1.5, "endSec": 3.5, "rect": [40, 1600, 1000, 220], "expect": "the name is typed" },
      { "id": "saved", "kind": "result", "startSec": 4.9, "rect": [40, 300, 1000, 380], "expect": "the new entry is first in the list" }
    ]
  }]
}
```

- An `action` must play and be in the picture from start to end. A `result` must be in the picture for a second in all, held last frame included. `minVisibleSec` can ask for more, not for less. Give a result an `endSec` only when it leaves the picture. Without `rect` only the time is checked.
- Look at the moments, then confirm them. A final render needs that; a draft does not:
  ```bash
  npx vita-mockup-3d moments scene.v1.json --out moments.png
  npx vita-mockup-3d moments scene.v1.json --confirm --save scene.v2.json
  ```
- `MOMENT_LOOKS_WRONG` is a warning: nothing happens at the time and place you gave, or the recording goes on to a screen you do not name. Look at that part again.
- `RECORDING_CHANGED` means that the file was replaced since. **Never confirm again without looking.**
- `MOMENT_NOT_SHOWN` says how long the shot must be. If the length of the video is fixed, take the time from another shot.

**Another recording for a finished video:** do not replace the path by hand. This finds the same moments in the new recording, moves the shots, and keeps camera, texts and cuts:
```bash
npx vita-mockup-3d swap-recording scene.v2.json --from old.mp4 --to new.mp4 --save scene.v3.json --out swap.png
```
Show the creator what `openPoints` lists, such as a result the new recording does not contain, or a card that was cut from the old one. `imagesToCheck` names other pictures: a logo may stay, a picture of the old app may not. Look at `swap.png`, then confirm as above. A moment that was not found carries a `check` note, and confirming is refused until you have set its time and `rect` and removed the note.

### Keep what was approved: `approve`

When the creator says a version is good, record it. Later versions may then change only what they asked for:
```bash
npx vita-mockup-3d approve scene.v2.json --save approved.json
npx vita-mockup-3d diff-scene approved.json scene.v3.json --allow background,light
npx vita-mockup-3d render --scene scene.v3.json --out v3.mp4 --approved approved.json --allow background,light
```
The parts are `copy`, `text_style`, `shots`, `device`, `camera`, `timing`, `recording`, `requirements`, `background`, `light`, `sound`, `format`, `emphasis` and `other`. `copy@endcard-cta` allows a part only in the shot, phone, text or moment with that id; prefer this for one button or one title. A file with new content under its old name counts as a change. Undo what `notAllowed` lists, or ask the creator; do not add a part to `--allow` by yourself.

`approve --keep-files <folder>` also keeps a copy of every clip, picture and font. Then the approved version can be brought back, even when the files were replaced since:
```bash
npx vita-mockup-3d approve scene.v2.json --save approved.json --keep-files approved-files
npx vita-mockup-3d restore approved.json --save restored.json --files approved-files
```

### Other frame shapes from an approved ad: `reformat`

```bash
npx vita-mockup-3d reformat scene.v2.json --aspect 16:9 --save scene.16x9.json
```
It tries several layouts for each shot and keeps the one that `critique` has the least against. Copy, recording, order and times stay. Look at a contact sheet of the result before you render it.

### Is the video finished? `acceptance`

`render` prints `acceptance.status`. `verified` means that every automatic check ran and passed. It does not say that a text is true of the picture or that the ad is good; look at `contact-sheet --key-moments` for that. `unverified`: the scene does not say what it is for. `bypassed`: `--skip-critique` was used. `draft`: a preview. Tell the creator the status and its `reasons`; do not call a `bypassed` or `draft` video finished.

### Shadow while the phone flies in

The floor shadow stays on the floor, so it looks detached from a phone that is still flying in. Make the entrance a shot of its own with `"shadow": { "mode": "none", "opacity": 0 }`, and keep the shadow for shots where the phone stands still.

### Time the text: `shotId`, `startSec`, `endSec`

- `shotId` ties an overlay to a shot and shows it for that whole shot. This is the usual choice: one shot, one title.
- `startSec` and `endSec` are seconds of the finished video, also when `shotId` is given. The times of `emphasis` count from the start of its shot.
- A crossfade or slide overlaps two shots and makes the video shorter. If a length was asked for, set `targetDurationSec`: `validate` says how many frames are missing, and `render` stops before it draws a video of another length.
- An overlay that lasts until the video ends stays; others fade out unless `exitAnimation` is `"none"`.
- A title must not appear before the thing it names. Something at second `r` of the recording is on screen at `shot start + (r - segment startSec) / playbackRate`, so start the title there, or start a new shot at that moment.

## 3. 3-Step Cache Reuse Rules

| Step | Scope | When Re-executed |
| :--- | :--- | :--- |
| Step 1 (3D & Lighting) | Device geometry, `shots[]` / `devices[]` camera, `viewport`, `framing`, `lighting`, `shadow`, resolution | Only re-renders changed devices/shots (`kind: "graphic"` skips Step 1 in `0ms`). |
| Step 2 (Screen & Background) | `screenSegment` trim/speed, `glassReflectionIntensity`, `background`, `backgroundOrbs`, `blurKeyframes`, `opacityKeyframes` | Reuses Step 1 cache; writes one lightweight MP4 for each changed shot to `<cacheDir>/step2/`. |
| Step 2 (Emphasis) | `emphasis` of a shot | Only that shot. |
| Step 3 (Typography & Audio) | `overlays`, `typographyPreset`, `edgeScrims`, `transitionIn`, `audio` (3 tracks + `sfx[]` + ducking) | Reuses Step 1 and Step 2 caches (`step2CacheHit: true`); finishes in seconds. |

## 4. Composable First-Principles Primitives (`v2.2.0`)

Use these to build your own scene or to change one from `direct` or `compose` (up to `32` shots, `64` overlays, and `32` SFX cues):

| Primitive | Field / Kind | When to Use |
| :--- | :--- | :--- |
| Graphic-only shot | `shot.kind: "graphic"` | Kinetic text hooks, color-flip stat cards, and brand endcards (`0ms` Step 1 cost). |
| Viewport framing | `viewport: { centerX, centerY, heightRatio }` | Aspect-ratio-exact 3D placement without manual meter math (e.g. `heightRatio: 0.72-0.80`). |
| Multi-device layers | `shot.devices[]` (1-4 devices) | 3-iPhone fan-out trios (Light + Dark mode), before/after comparisons, depth layering via `zIndex`. |
| Ambient studio orbs | `backgroundOrbs[]` (scene or shot) | Soft Apple-style pastel depth on light solids; override with `[]` on full-color stat flips. |
| Optical DOF curve | `blurKeyframes[]` | Premultiplied bokeh blur ramps for swoop-in (`14 -> 0`), chart rack-focus (`0 -> 16`), and outro blur. |
| 2D motion & polish | `keyframes[]`, `rotationDeg`, `glow`, `zIndex` | Spin-pop icons, rack-focus callout pills, tilted display headlines, layered compositing. |
| Kinetic animations | `blur_in`, `word_stagger`, `char_blur_in`, `spring_pop` | Match editorial pacing without raw cuts; reserve `char_blur_in` for brand titles and endcards. |
| Vector data & cards | `donut_chart`, `counter`, `callout` | Animated radial charts, hero counters (`fontSizePx` up to `420` + `staggerSec`), full-width iOS notifications (`minWidthRatio: 0.86-0.90`, `metaRightText: "now"`). |

## 5. Creative Presets & Production QA Rules

- **Lighting (`lighting.preset`):** `studio_dark`, `studio_bright`, `dramatic_rim`, `soft_editorial`, `warm_golden`, `dual_color_accent` (plus spherical `lighting.lights[]`, inheritable `scene -> shot -> device`).
- **Framing (`shot.framing` or `viewport`):** Use `viewport` for exact ratios, or `bottom_peek` / `top_heavy` / `center` (vertical `9:16`) and `left_third` / `right_third` (`16:9`, `1:1`, `4:5`).
- **Typography (`typographyPreset`):** `editorial_clean`, `minimal_keynote`, `editorial_serif`, `bold_campaign`. Keep `1080x1920` display hooks bold (`140-196px`, tracking `-0.04em`, leading `0.98-1.04`), keep accent colors dark enough for WCAG AA (`>= 4.5:1`) on pastel orbs, and place a matching bottom `edgeScrim` (`opacity: 0.80-0.85`) under macro captions.
- **Recipes** (three plain shots, for a quick draft only): `apple_minimal`, `tech_dark`, `warm_lifestyle`, `genz_dynamic`, `fintech_trust`.

## 6. Visual Self-Correction & Reference Verification Loop (`v2.3.0`)

Never evaluate a render by staring at a single isolated contact sheet when matching a reference video or fixing user feedback. Use the built-in diagnostic loop:

1. **Dissect any reference video first (`analyze-ref`):** Extract real cut timestamps, per-scene mood/palette, and a labeled storyboard before authoring `scene.v1.json`:
   ```bash
   npx vita-mockup-3d analyze-ref ./reference.mp4 --out ./ref-storyboard.png
   ```
2. **Inspect one exact frame with coordinates (`probe`):** When the user points out a flaw at a specific second or shot, render 1 Full HD frame (`< 1s`) overlaid with a `0.1-0.9` coordinate grid and exact overlay/screen bounding boxes:
   ```bash
   npx vita-mockup-3d probe --scene ./scene.v1.json --time 10.6 --out ./probe.png
   ```
3. **Plan targeted edits (`diff-scene`):** Compare `scene.v1.json` against `scene.v2.json` to see which pipeline step (`step1`, `step2`, `step3_only`) invalidates and which exact timestamps need visual verification:
   ```bash
   npx vita-mockup-3d diff-scene ./scene.v1.json ./scene.v2.json
   ```
4. **Verify side-by-side (`compare`):** Put reference vs output (or before vs after) side-by-side with SSIM, color delta, and optional `--diff-mask` before delivering to the user:
   ```bash
   npx vita-mockup-3d compare ./reference.mp4 ./out.mp4 --out ./compare.png --diff-mask
   ```
5. **Other themes and formats (`compose`):** Every storyboard comes in 5 themes and 4 formats (`9:16`, `4:5`, `1:1`, `16:9`); text scales with the short edge, `min(w, h) / 1080`:
   ```bash
   npx vita-mockup-3d compose --theme midnight_dark --blueprint guided_tour --aspect 16:9 --out ./scene.v1.json
   ```

## 7. Built-In Regression Benchmarks

Compare v1 GS-1 and v2 3-step commercial performance against [docs/benchmark-arm64.md](./docs/benchmark-arm64.md):

```bash
# GS-1 compatibility benchmark (v1.0.1 baseline comparison)
npx vita-mockup-3d bench --duration 5 --aniso-ab

# v2 3-shot Vietnamese commercial benchmark (Cold vs Step 3-only edit)
npx vita-mockup-3d bench --v2 --duration 8
```

## 8. Version 1.0 Template: One Device, Several Beats

Only to keep old scenes working. New ads use version 2.0.

```json
{
  "schemaVersion": "1.0",
  "deviceId": "iphone-18-pro-max",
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
