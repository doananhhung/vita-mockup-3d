// Templates must not put invented claims into an ad, and must pass their own checks.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  composeSceneBlueprint, critiqueScene, getRecipeTemplate, listPacingBlueprints, listRecipeTemplates, listThemePresets, readGuideTopic,
} from "../dist/index.js";

const scenes = [
  ...listRecipeTemplates().map(({ id }) => [id, getRecipeTemplate(id)]),
  ...listPacingBlueprints().flatMap(({ id }) =>
    ["9:16", "16:9"].map((aspectRatio) => [`${id} ${aspectRatio}`, composeSceneBlueprint({ theme: "apple_light", blueprint: id, aspectRatio })])),
];

test("all template copy is a placeholder in square brackets, without numbers", async () => {
  for (const [name, scene] of scenes) {
    for (const overlay of scene.overlays) {
      assert.match(overlay.text ?? "", /^\[[^\]\d%]+\]$/s, `${name}: ${overlay.id}`);
      assert.equal(overlay.counter ?? overlay.donut, undefined, `${name}: ${overlay.id} shows an invented number`);
    }
  }
  const { markdown } = await readGuideTopic("recipes");
  for (const [, text] of markdown.matchAll(/"text": "([^"]*)"/g)) assert.match(text, /^\[.*\]$/);
});

test("no template is rejected by the critique that guards a render", { timeout: 180000 }, async () => {
  for (const [name, scene] of scenes) {
    const errors = (await critiqueScene({ scene })).issues.filter((i) => i.severity === "error");
    assert.deepEqual(errors.map((i) => `${i.code} ${i.overlayId}: ${i.measuredValue}`), [], name);
  }
});
