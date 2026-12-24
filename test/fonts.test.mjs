// Default text uses the bundled font, and other fonts are reported when they cannot do the job.
import assert from "node:assert/strict";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { critiqueScene } from "../dist/index.js";
import { findOverlayFontProblems, measureOverlayRectsAtTime } from "../dist/render/overlay.js";
import { normalizeScene } from "../dist/scene/schema.js";
import { freshDir } from "./helpers.mjs";

const fonts = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "fonts");
const text = "Trang ghi chú sẵn sàng, đầy đủ dấu: ẵ ữ ợ Ề";
const scene = (overlay) => ({
  schemaVersion: "2.0",
  resolution: { width: 1080, height: 1920 },
  shots: [{ id: "g", kind: "graphic", durationSec: 4, background: { type: "solid", rgb: [10, 12, 18] } }],
  overlays: [{ id: "t", kind: "headline", slot: "center", text, maxWidthRatio: 0.95, fontSizePx: 30, ...overlay }],
});
const overlays = (overlay) => normalizeScene(scene(overlay)).overlays;
const problems = (overlay) => findOverlayFontProblems(overlays(overlay));
const width = async (overlay) => (await measureOverlayRectsAtTime({ width: 1080, height: 1920, overlays: overlays(overlay), timeSec: 2 }))[0].rect.width;

test("the bundled font draws all Vietnamese letters, and each weight has its own file", async () => {
  const alphabet = "aăâeêioôơuưyđ".split("").flatMap((v) => [v, ...["\u0300", "\u0301", "\u0303", "\u0309", "\u0323"].map((tone) => (v + tone).normalize("NFC"))]).join("");
  assert.deepEqual(await problems({ text: `${alphabet} ${alphabet.replace(/đ./gu, "đ").toUpperCase()}`.replace(/[^\p{L}\s]/gu, "") }), []);
  const widths = [];
  for (const fontWeight of [400, 600, 700, 800]) widths.push(await width({ fontWeight }));
  assert.equal(new Set(widths).size, 4, `widths ${widths}`);
});

test("a font that is not installed is named and replaced by the bundled one", async () => {
  assert.deepEqual(await problems({ fontFamily: "No Such Font" }), [{ overlayId: "t", font: "No Such Font" }]);
  assert.equal(await width({ fontFamily: "No Such Font" }), await width({}));
  const report = await critiqueScene({ scene: scene({ fontFamily: "No Such Font" }) });
  assert.equal(report.ok, true, "a warning, not an error");
  assert.ok(report.issues.some((i) => i.code === "FONT_NOT_INSTALLED" && i.message.includes("No Such Font")));
});

test("characters that the font cannot draw are named", async () => {
  assert.deepEqual(await problems({ text: "Xong 🎉 rồi 漢" }), [{ overlayId: "t", font: "Be Vietnam Pro", missingCharacters: "🎉漢" }]);
});

test("a font file is used for its own overlay only", async () => {
  const own = path.join(freshDir("fonts"), "own.ttf");
  copyFileSync(path.join(fonts, "BeVietnamPro-ExtraBold.ttf"), own);
  const before = await width({ fontWeight: 400 });
  assert.equal(await width({ fontWeight: 400, fontPath: own }), await width({ fontWeight: 800 }));
  assert.equal(await width({ fontWeight: 400 }), before, "default text must not change");
});
