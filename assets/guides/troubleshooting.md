# When a check or a render fails (`troubleshooting`)

Read the shot, the reason and the suggestion in the message and change only that. If the same shot fails for the same reason twice, stop repeating small edits: change the approach (camera, timing or layout), or tell the user what failed and what you tried. **Never drop or replace something the user asked for just to make a render pass.**

| Message | Do |
| :--- | :--- |
| `Unknown key ...` | The message names the right field and where it belongs |
| `PURPOSE_NOT_STATED` | Say what the video is for with `purpose`, as the creator asked |
| `RECORDING_NOT_CONFIRMED` | Look at `moments scene.json --out moments.png`, then `--confirm --save` |
| `MOMENT_NOT_SHOWN` | Make the shot as long as the message says, or start its recording at another time |
| `EMPHASIS_...` | See `guide emphasis` |
| `TEXT_OVERLAPS_SCREEN`, `TEXT_COVERS_APP` | Move the text or the phone. `improve scene.json --save next.json` can work it out |
| `DURATION_MISMATCH` | Add or take the frames it names in shots that can bear it, and move the texts of later shots. Do not cut the finished MP4 |
| `LOW_TEXT_CONTRAST` | Change the field it names. A button is filled with `accentRgb` |
| `PHONES_OVERLAP_IN_FADE` | Cut, or start the shot where the last one ended |
| `EFFECT_TOO_SHORT` | Give the ring or card more time |
| `... already exists` | Add `--overwrite` for a picture you made to look at. Give a new name to a video or a scene |
| `SAME_FRAMING`, `LATE_PHONE`, `FLAT_CAMERA`, `notes` | Advice and facts. Keep a choice that serves the idea; do not turn the phone only to silence it |
| `BAND_EDGE` (sequence) | In a new video set `band.layout` to `"full"` |
| `No space left on the disk` | Another folder with `--cache-dir` |
| A still inside a transition | `probe` and `preview` draw only the new shot and warn. `contact-sheet --key-moments` draws both shots of a crossfade; for slides and zooms look at a render |
| A long wait | `render --draft` for a small version; `probe` for one frame |

Before you deliver, look at `contact-sheet --key-moments` (moments named in `recordings` come first; `notOnSheet` lists what has no picture, see it with `probe --time`) and at the finished MP4: the first and last frame of every text, both sides of each change in the UI, and every cut. A result named in the text must be in the picture at that time.

`render` prints `acceptance.status`. `verified` means that every automatic check passed, not that the texts are true or the ad is good. Tell the user the status and the `reasons`.
