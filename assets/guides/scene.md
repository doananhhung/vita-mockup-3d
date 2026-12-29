# Write a 2.0 scene (`scene`)

One JSON file for the whole video. `schema scene`, `schema shot`, `schema overlay` and `schema audio` list every field; unknown fields are errors that name the right one.

## Shots

- `kind: "device"` (default) has a phone, `kind: "graphic"` only a background and text. Up to 32 shots, 60 s.
- `screenSegment`: `path`, `startSec`, `endSec`, `playbackRate`. A screenshot works as `path` too. `fit: "safe"` keeps controls clear of the camera and the corners.
- Place the phone with `viewport` (`centerX`, `centerY`, `heightRatio`) and move it with `motion.preset`, or write your own path in `motion.keyframes`. Camera places and `floatAmplitude` are in metres; a phone is about 0.16 high, so a float of 0.003 is already visible.
- Up to four phones in `devices`, each with its own recording, place, movement, blur and opacity.
- `transitionIn`: `cut`, `crossfade`, `slide_up`, `slide_down`, `smooth_left`, `smooth_right`, `zoom_in`. All but `cut` overlap two shots, so the video gets shorter by that time. A crossfade between two places of the phone shows two half transparent phones: cut, or let the next shot start where the last one ended.
- `targetDurationSec` at the root holds the video to a length, to the frame.
- `background` and `backgroundOrbs` can differ in every shot. Take colours from the product, not from habit.

## One camera move over several shots

Use the same `background`, set `motion.floatAmplitude` to 0 and let the first keyframe of a shot repeat the last one of the shot before it. With a `cut` the two look like one take, also when the recording plays at another speed. This is how to rush through a long scroll and slow down for a result.

## Text

- `shotId` alone shows a text for its whole shot. `startSec` and `endSec` are seconds of the finished video.
- Two colours in one line: put stars around the words and set the second colour: `"text": "Learn *one chord*", "accentRgb": [240, 120, 60]`.
- Several sizes: use several overlays, such as `headline` and `subheadline`, or set `fontSizePx`.
- Keep text off the UI it talks about. `probe` shows the boxes of both. Inside a transition it draws only the new shot and says so.
- Every field stands directly in the overlay, for example `colorRgb`; there is no `style` object. On a `cta_pill`, `accentRgb` fills the button and `colorRgb` is its text.

## A close look

`action` computes a readable close-up of a place in the recording. `focusRect` with `focus_zoom` moves towards a fixed part. To mark a part in its place, see `guide emphasis`.

## Colour, light and sound

See `guide color-and-background`, `guide lighting` and `guide audio-and-music`. A dark phone needs a lighter background behind it.

## What the video owes the viewer

`purpose` says what it is for. `feature_demo` needs a result in `recordings`, `tutorial` an action and a result, both with a `rect`. Look at them with `moments scene.json --out moments.png`, then `moments scene.json --confirm --save scene.v2.json`. Never pick another purpose to get past a check.
