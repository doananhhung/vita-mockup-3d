# Change a finished video (`editing`)

Change the requested part and what depends on it. Copy the scene to a new file, edit that, and keep the old one.

## What is drawn again

| Change | Drawn again |
| :--- | :--- |
| Text, logo, edge shade, transition | The stretch between two hard cuts in which it is on screen |
| Sound | Nothing; the pictures are copied |
| Ring or card, background, recording, opacity | The pictures of that shot. The 3D phone is reused |
| Camera, phone, light, size | That shot, with its 3D phone |

`render` prints `shotsRendered` and `partsReused`. Stretches that were reused have exactly the same frames as before. Keep the same `--cache-dir`, or the default folder, between versions. Shots joined by a crossfade or another transition belong to one stretch.

## Keep what was approved

```bash
npx vita-mockup-3d approve scene.v2.json --save approved.json --keep-files approved-files
npx vita-mockup-3d diff-scene approved.json scene.v3.json --allow copy@cta
npx vita-mockup-3d render --scene scene.v3.json --out v3.mp4 --approved approved.json --allow copy@cta
npx vita-mockup-3d restore approved.json --save restored.json --files approved-files
```

Parts: `copy`, `text_style`, `shots`, `device`, `camera`, `timing`, `recording`, `requirements`, `background`, `light`, `sound`, `format`, `emphasis`, `other`. `part@id` allows one shot, phone, text, moment or effect only. How a ring looks is `emphasis`; the place it points at is `recording`. Do not add a part by yourself: undo the change or ask.

## Another recording

`swap-recording scene.json --from old.mp4 --to new.mp4 --save next.json --out swap.png` finds the same moments again and moves shots, rings, cards and tracks with them. `openPoints` lists what to look at.

## Another shape

`reformat scene.json --aspect 16:9 --save wide.json` lays the video out again. Rings stay on the UI, cards keep their size next to the phone. Look at a contact sheet of the result.

## Hand it over

`handoff scene.json --out editable` copies the scene and its files into one folder that opens anywhere. Zip the whole folder.
