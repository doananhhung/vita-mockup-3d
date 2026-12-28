# Cinematic shots

All of this belongs to scene 2.0. `schema shot` lists every field and range. Times inside a shot count from its start.

| Want | Use |
| :--- | :--- |
| A piece of the UI flies out | `uiCards: [{ "rect": [0.06, 0.33, 0.88, 0.11], "startSec": 0.5, "endSec": 2.8, "toX": 0.36, "toY": 0.22, "widthRatio": 0.62, "rollDeg": -5 }]` |
| A finger taps | `touches: [{ "timeSec": 1.9, "x": 0.5, "y": 0.9 }]` |
| Light streaks or a place behind the phone | `background: { "type": "video", "path": "assets/bg.mp4", "dim": 0.2 }` |
| The app alone, full screen | `kind: "graphic"` with the recording as a video background, and `touches` |
| Speed that feels filmed | `motionBlur: {}` |
| Macro look on a tilted phone | `depthOfField: { "focusY": 0.4, "blurPx": 12 }` |
| A wall of phones | `grid: { "columns": 4, "rows": 3, "clips": [{ "path": "a.mp4" }, { "path": "b.mp4" }] }` |
| Into the display without a visible cut | `motion: { "preset": "dive_in" }`, then a graphic shot with the same recording |

- `rect`, `x` and `y` are shares of the upright recording, also when `fit` pads it. In a graphic shot `x` and `y` are shares of the frame.
- With several phones each card and tap needs `deviceId`. Phones of a grid are `r0c0`, `r0c1` and so on.
- For the cut after `dive_in`, start the full picture at the source time that the phone has reached: `startSec` + `durationSec` of the dive. Use `fit: "cover"` on the phone.
- A card shows the recording live. It cannot leave a display that faces away; the render then stops and names the card and the time.
- Stills (`probe`, `contact-sheet`, `preview`) show everything except motion blur.

## Time

Motion blur draws up to `maxSamples` poses for a fast frame and one for a still phone. A grid draws every phone. On two cores keep a grid with motion blur under two seconds, or lower `maxSamples` to 5. Check with `render --draft` first.
