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

test("compose plays the recording on from shot to shot, and holds its end", () => {
  const scene = composeSceneBlueprint({ theme: "apple_light", blueprint: "guided_tour", clip: { path: "app.mp4", durationSec: 7 }, deviceId: "galaxy-s26-ultra" });
  assert.equal(scene.deviceId, "galaxy-s26-ultra");
  assert.deepEqual(scene.shots.map((shot) => shot.screenSegment?.startSec), [0, 3, 6, 6.9, undefined]);
});

test("the calm storyboard has no visible cut between its phone shots", () => {
  const { shots } = composeSceneBlueprint({ theme: "apple_light", blueprint: "guided_tour" });
  const phone = shots.filter((shot) => shot.motion?.keyframes);
  assert.equal(phone.length, 4);
  for (let i = 1; i < phone.length; i++) {
    const { timeSec: end, easing: a, ...last } = phone[i - 1].motion.keyframes.at(-1);
    const { timeSec: start, easing: b, ...first } = phone[i].motion.keyframes[0];
    assert.deepEqual([first, start, end], [last, 0, phone[i - 1].durationSec], phone[i].id);
  }
});
