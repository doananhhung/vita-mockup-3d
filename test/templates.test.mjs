// Templates must not put invented claims into an ad, and must pass their own checks.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  composeSceneBlueprint, critiqueScene, getRecipeTemplate, listPacingBlueprints, listRecipeTemplates, listThemePresets, readGuideTopic,
} from "../dist/index.js";
import { writeCopy } from "./helpers.mjs";

const scenes = [
  ...listRecipeTemplates().map(({ id }) => [id, getRecipeTemplate(id)]),
  ...listPacingBlueprints().flatMap(({ id }) =>
    ["9:16", "4:5", "1:1", "16:9"].map((aspectRatio) => [`${id} ${aspectRatio}`, composeSceneBlueprint({ theme: "apple_light", blueprint: id, aspectRatio })])),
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

for (const shape of new Set([...scenes].map(([, { resolution }]) => `${resolution.width}x${resolution.height}`))) {
  test(`no ${shape} template is rejected by the critique that guards a render`, { timeout: 180000 }, async () => {
    for (const [name, scene] of scenes) {
      if (`${scene.resolution.width}x${scene.resolution.height}` !== shape) continue;
      const errors = (await critiqueScene({ scene: writeCopy(scene) })).issues.filter((i) => i.severity === "error" || i.code === "TEXT_CROSSES_PHONE");
      assert.deepEqual(errors.map((i) => `${i.code} ${i.overlayId}: ${i.measuredValue}`), [], name);
    }
  });
}

test("tall storyboards keep every text clear of the TikTok, Reels and Shorts buttons, and of the phone", { timeout: 180000 }, async () => {
  for (const { id } of listPacingBlueprints().slice(0, 3)) {
    for (const safeZone of ["tiktok", "reels", "shorts"]) {
      const scene = composeSceneBlueprint({ theme: "apple_light", blueprint: id, safeZone });
      const { issues } = await critiqueScene({ scene: writeCopy(scene) });
      assert.deepEqual(issues.filter((i) => i.severity === "error" || ["FLAT_CAMERA", "LATE_PHONE"].includes(i.code)).map((i) => `${i.code} ${i.overlayId}: ${i.measuredValue}`), [], `${id} ${safeZone}`);
    }
  }
});

test("compose plays the recording on from shot to shot, and holds its end", () => {
  const scene = composeSceneBlueprint({ theme: "apple_light", blueprint: "guided_tour", clip: { path: "app.mp4", durationSec: 7 }, deviceId: "galaxy-s26-ultra" });
  assert.equal(scene.deviceId, "galaxy-s26-ultra");
  assert.deepEqual(scene.shots.map((shot) => shot.screenSegment?.startSec), [0, 3, 6, 6.9, undefined]);
});

test("the recording waits while only the back of the phone is seen", () => {
  const { shots } = composeSceneBlueprint({ theme: "apple_light", blueprint: "kinetic_launch", clip: { path: "app.mp4", durationSec: 12 } });
  const start = (id) => shots.find((shot) => shot.id === id).screenSegment.startSec;
  assert.deepEqual([start("twist"), start("reveal")], [0, 0]);
  // It plays when the turn is nearly over, and the next shot goes on from there.
  const reveal = shots.find((shot) => shot.id === "reveal");
  const { playAtSec } = reveal.screenSegment;
  assert.ok(playAtSec > 1.2 && playAtSec < 1.6, String(playAtSec));
  assert.ok(Math.abs(start("detail") - (reveal.durationSec - playAtSec)) < 1e-6);
  assert.ok(shots.filter((shot) => shot.screenSegment && shot.id !== "reveal").every((shot) => shot.screenSegment.playAtSec === undefined));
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

test("a foldable phone gets the landscape recording inside and the portrait one outside", () => {
  const scene = composeSceneBlueprint({
    theme: "apple_light", blueprint: "fold_reveal", clip: { path: "phone.mp4", durationSec: 9 }, wideClip: { path: "wide.mp4", durationSec: 9 },
  });
  const [open, sweep, phone] = scene.shots;
  const shown = (segment) => [segment.path, segment.startSec];
  assert.deepEqual([open, sweep].map(({ devices: [duo] }) => [shown(duo.screenSegment), shown(duo.coverScreenSegment)]),
    [[["wide.mp4", 0], ["phone.mp4", 0]], [["wide.mp4", 4], ["phone.mp4", 0]]]);
  assert.deepEqual(shown(phone.screenSegment), ["phone.mp4", 0]);
});

test("every storyboard lasts as long as the list of blueprints says", () => {
  for (const { id, targetDurationSec } of listPacingBlueprints().slice(0, 3)) {
    const { shots } = composeSceneBlueprint({ theme: "apple_light", blueprint: id });
    assert.equal(shots.reduce((sum, shot) => sum + shot.durationSec, 0), targetDurationSec, id);
  }
});

test("every timed text of a storyboard lies inside its own shot", () => {
  for (const { id } of listPacingBlueprints().slice(0, 3)) {
    const { shots, overlays } = composeSceneBlueprint({ theme: "apple_light", blueprint: id });
    for (const overlay of overlays.filter((o) => o.startSec !== undefined)) {
      const index = shots.findIndex((shot) => shot.id === overlay.shotId);
      const start = shots.slice(0, index).reduce((sum, shot) => sum + shot.durationSec, 0);
      assert.ok(overlay.startSec >= start && overlay.endSec <= start + shots[index].durationSec, `${id}: ${overlay.id}`);
    }
  }
});
