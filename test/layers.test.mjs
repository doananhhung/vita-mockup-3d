// Drawing only the part of a layer that is not empty, and a moving background from its still part, must not change a pixel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyOpticalBlurRgba, blendRgbaWithOpacityOverRgb24, blurredArea, createBackgroundPainter, renderBackgroundFrameRgb24 } from "../dist/render/blur.js";

const width = 90;
const height = 120;

/** A layer that is empty outside `area`, with varied colours and see-through pixels inside. */
function layer({ x, y, w, h }) {
  const rgba = new Uint8Array(width * height * 4);
  for (let row = y; row < y + h; row++) {
    for (let column = x; column < x + w; column++) {
      const seed = row * 131 + column * 77;
      rgba.set([seed % 256, (seed * 3) % 256, (seed * 7) % 256, (seed * 5) % 256], (row * width + column) * 4);
    }
  }
  return rgba;
}

const areas = {
  inside: { x: 30, y: 40, w: 25, h: 30 },
  "at a corner": { x: 0, y: 0, w: 20, h: 25 },
  "at the far corner": { x: 70, y: 90, w: 20, h: 30 },
  "the whole frame": { x: 0, y: 0, w: width, h: height },
  nothing: { x: 0, y: 0, w: 0, h: 0 },
};

for (const [where, area] of Object.entries(areas)) {
  test(`a layer blurs and blends the same when its area is named: ${where}`, () => {
    const rgba = layer(area);
    for (const radius of [0.3, 1, 6, 40]) {
      const expected = applyOpticalBlurRgba(rgba, width, height, radius);
      assert.deepEqual(applyOpticalBlurRgba(rgba, width, height, radius, area), expected, `blur ${radius}`);
      const whole = new Uint8Array(width * height * 3).fill(90);
      const part = Uint8Array.from(whole);
      blendRgbaWithOpacityOverRgb24(whole, expected, 0.7);
      blendRgbaWithOpacityOverRgb24(part, expected, 0.7, width, blurredArea(area, radius, width, height));
      assert.deepEqual(part, whole, `blend ${radius}`);
    }
  });
}

test("a painter gives the same background at any time, in any order", () => {
  const orb = { centerX: 0.4, centerY: 0.3, radius: 0.5, opacity: 0.6, colorRgb: [200, 80, 255], driftX: 0.2, driftY: 0.1 };
  const image = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 7) % 256);
  const backgrounds = [
    { type: "solid", rgb: [20, 30, 40] },
    { type: "linear_gradient", topRgb: [10, 14, 24], bottomRgb: [26, 34, 52] },
    { type: "radial_gradient", innerRgb: [40, 60, 110], outerRgb: [8, 10, 20], centerX: 0.5, centerY: 0.5, radius: 0.8 },
    { type: "image", path: "x.png", blur: 0, dim: 0.2, vignette: 0.3 },
    { type: "transparent" },
  ];
  for (const background of backgrounds) {
    for (const orbs of [[], [orb]]) {
      const paint = createBackgroundPainter(background, width, height, orbs, image);
      for (const time of [1.5, 0, 0.4, 0]) {
        const frame = paint(time);
        assert.deepEqual(frame, renderBackgroundFrameRgb24(background, width, height, orbs, time, image), `${background.type} at ${time}`);
        frame.fill(1); // the caller may draw on it
      }
    }
  }
});
