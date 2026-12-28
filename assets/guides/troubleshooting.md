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
| `LOW_TEXT_CONTRAST` | Change the colour of the text or add `backdrop` |
| `SAME_FRAMING`, `LATE_PHONE`, `FLAT_CAMERA` | Advice on style. Keep a choice that serves the idea |
| `BAND_EDGE` (sequence) | In a new video set `band.layout` to `"full"` |
| `No space left on the disk` | Another folder with `--cache-dir` |
| A long wait | `render --draft` for a small version; `probe` for one frame |

Before you deliver, look at the finished MP4, not only at the contact sheet: the first and last frame of every text, both sides of each change in the UI, and every cut. A result named in the text must be in the picture at that time.

`render` prints `acceptance.status`. Only `verified` means that every check ran and passed. Tell the user the status and the `reasons`.
