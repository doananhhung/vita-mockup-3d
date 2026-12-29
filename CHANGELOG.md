# Changelog

## 3.0.0-rc.10 (candidate)

- `validate`, `critique` and `render` compare the recording under each ring and card. `EMPHASIS_CUTS_UI` warns when an edge of a card goes through text or a control and gives a region that cuts nothing. `EMPHASIS_UI_CHANGED` warns when the page is replaced while the effect stays, or appears after it starts, and gives the time that fits. A control that changes on its own is not reported.
- `critique` warns with `BUTTON_ON_APP` when a `cta_pill` lies on the phone display, also with `allowScreenOverlap`.
- The guide says to settle the idea first and then pick shots, in any order the recording can prove, and to let words appear only once the app shows what they say.
- The default way of working looks at `contact-sheet --key-moments` once when a scene has rings, cards, close-ups or words about the app, and again only after a fix.

## 3.0.0-rc.9 (candidate)

- A recording, picture or font is told apart by its SHA-256. A file replaced under its old name, size and date no longer brings back pictures of the old one, in one program or in several that share a cache. Shots cached by earlier releases are drawn once more.
- `targetDurationSec` holds a 2.0 scene to a length. `validate`, `critique` and `render` report the length in frames and what transitions take from it, and `render` refuses another length before it draws anything.
- `contact-sheet --key-moments` shows the frames in which a text, an effect, the app or the shot changes, and lists the texts and effects on screen in each. Moments named in `recordings` come first, and `notOnSheet` lists what has no picture. `probe` and `preview` warn inside a transition, of which they draw one shot. Contact sheets draw both shots of a crossfade.
- `critique` warns about a fade between two places of the phone and about effects that are gone before a viewer finds them. New `notes` say when phone shots share place and size although the phone is turned; they are facts, not warnings.
- The first page of AGENT_GUIDE and `guide creative-direction` lead from the idea to a picture before any JSON. The example leaves the layout open, so that it cannot be copied.
- Say which field fills a button, that overlay fields are not nested, and that `verified` covers automatic checks only.
- `FileFingerprint` has `sha256` in place of `size` and `mtimeMs`.

## 3.0.0-rc.8 (candidate)

- Add `emphasis` to the shots of a 2.0 scene: rings and lifted cards that stay on the real UI while the phone turns, moves or comes closer. Several in one shot, on any phone, with fixed regions, tracks or following of vertical scrolling. The followed patch and the marked region can differ.
- `validate`, `critique` and `render` check every emphasis before rendering, report all problems at once and suggest a change that works. A card next to its own source in view is reported and can be kept on purpose.
- Stills, contact sheets and probes draw cards and rings as the video does. A sequence preview no longer loses the part of a card outside the phone when phones are layered.
- Cache Step 2 for each shot and the finished pictures between hard cuts, so an edit draws only what it changes and leaves other frames as they were. Results list `shotsRendered` and `partsReused`. Highlights of `renderVideo` use the cache too.
- Slides and zooms between shots are drawn when the Step 2 cache is off. They were fades before.
- `renderVideo` refuses highlights for a shot that does not exist.
- `analyze-app` and `direct --draft` name changes alike (`change-7`), list those they leave out and the separate places inside one change. `analyze-app --events` shows chosen ones.
- Sequence bands: `layout: "full"` keeps the background whole and moves the phone. Bands without it keep their picture and report `BAND_EDGE`.
- The first page of AGENT_GUIDE is enough to start. Add `guide scene`, `emphasis`, `editing` and `troubleshooting`.

## 3.0.0-rc.7 (candidate)

- Showcase check finds cards that cannot be drawn, with the same decision as the renderer. Errors list every failing shot with its frame, reason, measured value, limit and a checked change of the card.
- Sequence validate reports hidden and clipped popouts before rendering.
- Tell Agents when to stop repeating an edit.
- Add `guide creative-direction` for choosing an idea before building, and tell new videos, variations and edits apart. `direct` and `compose` are optional shortcuts, and Agents go ahead without a question round by default.

## 3.0.0-rc.6 (candidate)

- Add the showcase CLI and typed renderShowcase API for silent ads from a screen recording. Preserve the sequence workflow.
- Measure copy, plan device positions and project a live UI card from the same decoded frame. Support manual tracks or vertical tracking with gaps and reacquisition.
- Check the layout before rendering, preview entire card shots and reuse verified base clips across revisions. Keep separate outputs and receipts.

## 3.0.0-rc.5 (local candidate)

- Add optional caption bands and silent frame holds to sequence device and footage cuts, including preview, delivery and scoped edits.
- Add moving UI cards, two touch anchors and camera continuity warnings. Expose sequence in CLI help.
- Isolate encoded cut storage from geometry eviction and report both cache sizes.

## 3.0.0-rc.4 (candidate)

- Direct stills, review grids and one-command delivery for sequence/v1.
- Verify parent, edit scope and export identity. CLI audit now requires a matching manifest by default. Use --technical for legacy files.
- Optional scene-aware signal checks and explicit audio limits.

## 3.0.0-rc.3

- Add sequence/v1 and sequence CLI for device shots, full-frame SDR clips, projected UI and graphic cuts.
- Reuse encoded cuts across edits. Verify technical delivery against an optional brief and reopen a single revision with hashed local assets.
- Support explicit BT.601 and BT.709 screen input matrices.

## 3.0.0-rc.2

- Inset new recordings in direct and compose. Existing scenes keep their fit.
- Report possible UI cropping at sampled frames and camera motion keys in displayRisks.
- Export editable scenes with relative asset paths and hashes. Use handoff --tarball to include a matching renderer and an isolated installer.
- Add final-frame checks for captions that describe a changing UI state.

## 3.0.0-rc.1

- Reuse one decoded phone body per compositor for held poses within the configured cache budget. Adapt inflation buffers to recent frames.
- Speed up opaque screen compositing, solid backgrounds and texture sampling. Keep the existing decoder and encoder settings.
- Softened moving reflections in Studio M and adjusted the finishes and camera optics of the three bundled phones. Screen glass and shadow formulas are unchanged.
- Pass 1 cache format is now 9. Regenerate cached frames. Reopen older project bundles with the build that created them.

## 3.0.0-contrib.3

- Added the experimental project/v1 Node and CLI interfaces for brief or scene input, scoped edits, recording review, local bundles and output checks.
- Added validateProjectScene for duration, format, CTA and moment constraints. See [Hybrid projects](docs/project-v1.md) for limits.

## 3.0.0-contrib.2 - 2026-12-26

- Studio M is the default light rig for v2 scenes without a preset and for the midnight_dark theme.
- Added device-specific materials, coated optics, edge-weighted glass and adaptive floating shadows. Each effect can be overridden per scene, shot or device.
- The pass cache is invalidated. For an existing v2 scene, see [migration and controls](docs/studio-m.md) before approving a new render.

## 3.0.0-contrib.1 - 2026-12-26

A contribution build. It does not continue 2.4 to 2.6 of the main branch.

### Breaking changes
- A scene that plays a recording has to say its `purpose` or list the recording before a final render. A `feature_demo`, which is also what a listed recording without a purpose counts as, and a `tutorial` have to list a result. To move a scene over, add `"purpose"` (see "What the video must show" in AGENT_GUIDE.md). `schemaVersion` stays `"2.0"`; drafts and previews need no change.
- `APPROVAL_PARTS` has two more parts, `shots` and `requirements`. Approvals of 2.3.1 can still be read; those changes were `other`, `timing` or `recording` there, so an old `--allow` list may now refuse.
- Scenes now support only `iphone-18-pro-max`, `galaxy-s26-ultra` and `iphone-duo`. Choose a supported device and check the framing before reusing a scene.

### Added
- `direct`: works out an ad from a brief, which says what the video is for, what happens in the recording, and the words. The shots, their lengths and cameras follow from it, and every choice is listed and can be changed. `direct --draft` starts the brief from a recording.
- `schema brief` lists every field of the brief for `direct`. A 9:16 ad from a brief keeps clear of TikTok's buttons unless `safeZone` says otherwise, and its problem shot puts the dark phone before a light ground.
- `guide storytelling-and-copy`: what to tell and how to word it, based on the guide of 2.5.0 by Hùng Đoàn (466d55f).
- `improve`: repairs what `critique` measures and numbers can repair, in rounds that are logged and can be gone back to. It keeps words, order and requirements.
- Issues of `critique` carry the repair as numbers in `fix` where there is one.
- `renderFinal`, and `acceptance` in the output of `render`: `verified`, `unverified`, `bypassed` or `draft`, with the reasons, the hash of the video and the build that made it.
- `restore`, and `approve --keep-files`: brings back an approved version with the files it was approved with.
- `reformat`: the same ad in another frame shape, with several layouts tried for each shot.
- `--allow copy@endcard-cta` lets a part change only in the shot, phone, text or moment with that id.
- `signal` in `renderVideo` and `renderFinal`, and Ctrl+C in `render`, stop workers and FFmpeg and leave no half-written file.
- `critique` warns with `MOMENT_LOOKS_WRONG` when nothing happens in the recording at the time and place of a moment.
- A full disk is reported with the folders in use, the room left in each and the settings that choose another one.
- `getBuildInfo` returns the version and a fingerprint of the code and assets.
- `recordings`: a scene names the action and the result its video must show. `critique` and `render` measure whether both are long enough in the picture, and a final render needs a recording that was confirmed with `moments --confirm` and has not changed since.
- `swap-recording` finds the same moments in another recording, moves shots and close-ups to them, and reports a moment that is missing or at another place. Camera, texts and cuts stay. Cards made with `cutout` remember where they were cut, so one that still shows the old recording is reported.
- `analyze-app` lists every change in a recording with its time and place, and the colours of the app. The colour ranking follows `analyze-app` of 2.5.0 by Hùng Đoàn (466d55f).
- `approve`, and `--allow` for `diff-scene` and `render --approved`: only the named parts of an approved video may change, contents of files included.
- `TEXT_COVERS_APP` warns when a caption lies on what the app shows, and names a free place. `TEXT_LEAVES_FRAME` warns when a text touches the edge of the frame.
- `shot.action` with the motion preset `focus_zoom`: name when and where something happens in the recording, and the camera frames a readable close-up of it, with the phone leaning left or right (`tilt`) and the action clear of the shot's titles.
- Be Vietnam Pro ships with the package, and a warning names text that a font cannot draw.
- `fit` (`contain` or `cover`), `padRgb`, `playbackRate` and a clip's own sound work the same in version 1.0 and 2.0 scenes.
- `--overwrite`. Without it, an existing output file is an error.
- `npm test` runs every test, also on Linux ARM64 with FFmpeg 7.1 for each push.
- `critique` warns with `FLAT_CAMERA` when most phone shots show an upright phone from the front, and with `LATE_PHONE` when the ad opens with text only for more than two seconds.
- A result has to be in the picture for at least a second. `minVisibleSec` can ask for more, not for less.
- `screenSegment.playAtSec` holds the recording until a time in the shot. `compose --clip` uses it to wait while the phone shows its back.
- `critique` warns with `TEXT_CROSSES_PHONE` when a moving phone passes under a text, and says when to start the text. The titles of `whole` and, in wide pictures, `trio` in `kinetic_launch` wait for the phone.
- `critique` warns with `SAME_FRAMING` when three or more shots in a row end with the phone at the same place, size and angle. Follows `MONOTONOUS_SHOT_LAYOUT` of 2.5.0 by Hùng Đoàn (466d55f), measured in the picture.
- `critique` warns with `REPEATED_PART` when a change of the recording, such as a page that opens, plays in two shots.
- In `kinetic_launch` the back of the phone rises under the last opening text, 1.5 s into the ad.
- The 9:16 storyboards keep their texts clear of the TikTok, Reels and Shorts buttons.

### Changed
- A phone that stands still is drawn once in version 2.0 scenes too, whatever its motion preset, and frames that repeat are not composed again. The idea is from the held poses of AI Director by hadatttt (22dfc65).
- `audio.normalizeLoudness` is on for a mix with music or a voice unless the scene says otherwise, so an ad is as loud as others.
- The back of the Galaxy S26 Ultra looks like frosted glass. It looked like polished metal, and turned from white to dark grey as the phone turned.
- A final render refuses template text in square brackets. `--draft` and `--skip-critique` still render it.
- Recordings are read by their timestamps, so variable frame rates, trims and late sound stay in sync.
- Video is written as tagged BT.709, text included.
- An output file appears only when it is complete and checked.
- Unknown scene keys and command-line options are errors that name the closest valid one.
- Text contrast is measured against the rendered picture behind the text.
- Gradient and orb backgrounds are dithered, which removes visible rings.
- Source files are grouped into `src/scene`, `src/media`, `src/render` and `src/director`; benchmark files are in `bench/` and reports in `docs/`. The public API is unchanged.
- Capitals with stacked Vietnamese marks (Ế, Ố) get a line height of 1.28 unless the scene sets one.
- Blurred phones and moving backgrounds are drawn up to four times faster, with the same pixels.
- The Wasm module no longer holds the folders of the computer that built it, so the same source and tools give the same file.

### Fixed
- `npm pack` made an empty package from a folder that had not been built. It now refuses.
- An approval let any change through under an overlay or shot whose id was the name of a field, such as `background`, and did not see that overlays had changed places.
- Two short showings of a result, or the frames of a cross-fade, counted as one long one. A result now has to be on for its time without a break.
- A result or action drawn too small or too much from the side to make out counted as seen.
- `swap-recording` could place an action on another button that lights up at the same time, and a moment it had not found could be confirmed.
- `moments` and `render` counted an action as seen while the phone showed its back, and did not see that the back of a phone in front hides one. An action now has to be seen once, also when it plays again out of view.
- A lamp near a bright metal back no longer burns a white spot into it.
- Mixed sound (music, voice, effects, clips of several phones or shots) could clip after AAC, also with `normalizeLoudness`, above all with FFmpeg 5.1. A last limiter now sees the peaks between samples and leaves room for AAC.
- `critique` rejected a caption with a backdrop on a close-up while the camera was still on its way in, and advised to add a backdrop.
- `diff-scene` missed a change of the fold or of the outer display, and called another recording under a computed close-up a change of step 2 only.
- A phone in `devices` ignored the `motion` of its shot, and an only phone also `framing`, `viewport` and `focusRect`.
- A scene with a huge list of invalid items could use up the memory (zod GHSA-mrhx-c7xc-m3w5). zod is now version 4, and `motion.keyframes` holds at most 3600 entries.
- A caption card stood empty until its first word arrived.
- Cross-fades failed on FFmpeg 7.1.
- The last frame of a recording was lost when the file gave it less than a millisecond.
- On ARM, scenes with text came out slightly dark.
- FFmpeg 7.1 could not save an image in a folder with `%d` in its name.
- Bright dots inside the device screen, from holes between triangles.
- Two renders sharing a cache could read each other's half-written frames.
- A remux or text pass that makes no progress is stopped.
- The command-line schema reference named fields that the schema rejects.

## 2.3.1 - 2026-12-24
- Compact `schema` command, and a critique before every `render`.

## 2.3.0 - 2026-12-24
- Version 2.0 scenes: several shots and devices, text, three audio tracks, critique, `compose` and visual comparison tools.

## 1.2.0 - 2026-12-24
- SIMD compositor, partial screen updates and frame reuse.

## 1.1.0 - 2026-12-24
- Eight devices and reuse of repeated poses.

## 1.0.1 - 2026-12-23
- Darker OLED screens at steep angles, cache folder outside `node_modules`, `bench` command and the ARM64 report.

## 1.0.0 - 2026-12-23
- First release.
