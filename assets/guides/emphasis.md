# Point at the real UI (`emphasis`)

A list in a shot of a 2.0 scene. Each entry marks a part of the recording and stays on it while the phone turns, moves or comes closer. Nothing here is required: use it when the viewer would otherwise miss what the idea depends on.

| `type` | Shows | Good for |
| :--- | :--- | :--- |
| `ring` | An outline around the control, which stays where it is | A button, switch or price in its place. Never hides or repeats the UI |
| `card` | A larger, moving copy lifted off the phone, cut from the same frame | Text too small to read at this distance |

Other ways to the same end: `action` (the camera moves close), a shorter shot, a calmer background, or a second phone.

```json
"emphasis": [
  { "id": "save", "type": "ring", "region": [0.36, 0.72, 0.28, 0.06], "startSec": 0.6, "endSec": 2.4,
    "colorRgb": [255, 213, 74], "shape": "rounded", "motion": "draw" },
  { "id": "total", "type": "card", "region": [0.05, 0.30, 0.90, 0.12], "startSec": 2.6, "endSec": 4.2, "width": 0.9 }
]
```

- `region` is `[x, y, width, height]` as shares of the **recording**, not of the frame. From pixels: divide by the width and height of the recording. `analyze-app` gives such places in pixels.
- `startSec` and `endSec` count from the start of the **shot**. Without `endSec` it lasts to the end of the shot.
- With several phones, name one with `device`.
- Ring: `colorRgb`, `widthPx`, `paddingPx`, `shape` (`rounded`, `ellipse`), `roundness` (0 square, 1 pill), `glow`, `opacity`, `motion` (`draw`, `fade`, `pop`, `pulse`).
- Card: `width` (share of the frame), `area` (part of the frame it may use), `shadow`, `allowDuplicate`.
- Later entries are drawn over earlier ones. An effect fades with its phone and stays behind a phone in front of it.

## When the UI scrolls

Say when `region` is right, and give a larger patch that moves with it. A small icon has too little detail to be found again; the part of the list around it has enough.

```json
{ "id": "dose", "type": "ring", "region": [0.10, 0.34, 0.22, 0.05],
  "follow": { "atSec": 3.0, "region": [0.06, 0.30, 0.88, 0.14], "visible": [0.15, 0.92] } }
```

`atSec` is a second of the recording. `visible` is the top and bottom of the scrolling part, without fixed bars. It finds movement up and down only. For other movement write a `track`: `[{ "atSec": 1, "region": [...] }, ...]`.

## Check before rendering

`validate scene.json` looks at every entry and names the shot, the time and a change that works. Then look at `contact-sheet --key-moments`: under each title, is the ring on the thing the title names? `probe --time N` draws one full frame.

- `EMPHASIS_NOT_VISIBLE`, `EMPHASIS_LOST`: the target is hidden, out of the picture or not found again. The package does not guess another place. Change what the message says; `"whenHidden": "hide"` accepts the gap.
- `EMPHASIS_REPEATS_UI`: the card and its source are both in view, so there seem to be two buttons. Use a ring, let the card lie over its source, or move the camera. If it is meant, set `allowDuplicate`.
- `EMPHASIS_CUTS_UI`: an edge of the card goes through text or a control. It gives a region that cuts nothing.
- `EMPHASIS_UI_CHANGED`: the page is replaced while the effect stays. It gives the time that fits. A tick or a number that changes inside the region is fine.
- `EMPHASIS_UNDER_TEXT`, `EMPHASIS_COVERED`: something lies on it.

Never point at something else because the requested target is hard to show. A ring is not a tap: do not use one to claim an action the recording does not contain.
