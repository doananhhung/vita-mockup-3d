import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertActionAllowed, solveActionShot } from "../dist/director/action.js";

const modelsDir = new URL("../assets/models/", import.meta.url);

/** Centre of the SCREEN_0 surface, read from the model itself (translation, rotation and scale of each node). */
function screenCentre(id) {
  const glb = readFileSync(new URL(`${id}.glb`, modelsDir));
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
  const place = (node, p) => {
    if (node.matrix) {
      const a = node.matrix;
      return [0, 1, 2].map((r) => a[r] * p[0] + a[4 + r] * p[1] + a[8 + r] * p[2] + a[12 + r]);
    }
    const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1];
    const v = p.map((c, i) => c * (node.scale?.[i] ?? 1));
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const t = cross([qx, qy, qz], v).map((c) => 2 * c);
    const u = cross([qx, qy, qz], t);
    return v.map((c, i) => c + qw * t[i] + u[i] + (node.translation?.[i] ?? 0));
  };
  const find = (index, chain) => {
    const node = gltf.nodes[index];
    const next = [node, ...chain];
    if (node.name === "SCREEN_0") return next;
    for (const child of node.children ?? []) {
      const found = find(child, next);
      if (found) return found;
    }
    return undefined;
  };
  const chain = gltf.scenes[gltf.scene ?? 0].nodes.map((i) => find(i, [])).find(Boolean);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const primitive of gltf.meshes[chain[0].mesh].primitives) {
    const box = gltf.accessors[primitive.attributes.POSITION];
    for (let corner = 0; corner < 8; corner++) {
      let p = [0, 1, 2].map((i) => ((corner >> i) & 1 ? box.max[i] : box.min[i]));
      for (const node of chain) p = place(node, p);
      p.forEach((c, i) => {
        min[i] = Math.min(min[i], c);
        max[i] = Math.max(max[i], c);
      });
    }
  }
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2]];
}

const DEVICES = ["iphone-18-pro-max", "galaxy-s26-ultra"].map((id) => {
  const meta = JSON.parse(readFileSync(new URL(`${id}.meta.json`, modelsDir), "utf8"));
  return {
    screen: { widthMeters: meta.screens[0].widthMeters, heightMeters: meta.screens[0].heightMeters },
    body: { heightMeters: meta.dimensionsMeters.height, depthMeters: meta.dimensionsMeters.depth },
    screenCentreMeters: screenCentre(id),
  };
});

// An independent camera: a general look-at basis and a vertical-FOV perspective.
const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const unit = (a) => a.map((v) => v / Math.sqrt(dot(a, a)));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function project(pose, point, frame) {
  const forward = unit(sub(pose.cameraTarget, pose.cameraPosition));
  const right = unit(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const rel = sub(point, pose.cameraPosition);
  const scale = dot(rel, forward) * Math.tan((pose.cameraFovDeg * Math.PI) / 360);
  return [
    (0.5 + dot(rel, right) / scale / (frame.width / frame.height) / 2) * frame.width,
    (0.5 - dot(rel, up) / scale / 2) * frame.height,
  ];
}

/** Recording pixel to world, placing the recording on the screen the way a clip fit does. */
function worldOf(input, pose, u, v) {
  const { screen, recording, fit, screenCentreMeters: c } = input;
  const wider = recording.width / recording.height > screen.widthMeters / screen.heightMeters;
  const byWidth = fit === "cover" ? !wider : wider;
  const m = byWidth ? screen.widthMeters / recording.width : screen.heightMeters / recording.height;
  return [
    pose.devicePosition[0] + c[0] + (u - recording.width / 2) * m,
    pose.devicePosition[1] + c[1] - (v - recording.height / 2) * m,
    pose.devicePosition[2] + c[2],
  ];
}

/** The renderer's keyframe evaluation, rewritten. */
function poseAt(keyframes, t) {
  const next = keyframes.findIndex((k) => k.timeSec >= t);
  if (next === 0) return keyframes[0];
  if (next < 0) return keyframes.at(-1);
  const a = keyframes[next - 1];
  const b = keyframes[next];
  let s = (t - a.timeSec) / (b.timeSec - a.timeSec);
  if (b.easing === "ease_in_out_sine") s = (1 - Math.cos(Math.PI * s)) / 2;
  const mix = (p, q) => p.map((v, i) => v + (q[i] - v) * s);
  return {
    devicePosition: mix(a.devicePosition, b.devicePosition),
    cameraPosition: mix(a.cameraPosition, b.cameraPosition),
    cameraTarget: mix(a.cameraTarget, b.cameraTarget),
    cameraFovDeg: a.cameraFovDeg + (b.cameraFovDeg - a.cameraFovDeg) * s,
  };
}

const base = (over = {}) => ({
  shotId: "typing",
  frame: { width: 1080, height: 1920 },
  cameraFovDeg: 34,
  ...DEVICES[0],
  recording: { width: 540, height: 1170 },
  fit: "contain",
  action: { startSec: 2, endSec: 4, rect: [40, 200, 300, 160], textPx: 20 },
  segment: { startSec: 0, playbackRate: 1 },
  shotDurationSec: 6,
  fps: 30,
  freeRegion: { x: 86, y: 154, width: 908, height: 1593 },
  ...over,
});

test("200 seeded targets stay inside the region, with readable text or a warning", () => {
  let seed = 20260101;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const frames = [[1080, 1920], [1080, 1080], [1920, 1080]];
  const recordings = [[540, 1170], [1080, 2400], [1920, 1080], [1080, 1080]];
  let readable = 0;
  let warned = 0;
  for (let i = 0; i < 200; i++) {
    const [width, height] = frames[i % 3];
    const device = DEVICES[Math.floor(random() * DEVICES.length)];
    const [sw, sh] = recordings[Math.floor(random() * recordings.length)];
    const fit = i % 2 ? "cover" : "contain";
    const screenAspect = device.screen.widthMeters / device.screen.heightMeters;
    const vw = fit === "cover" ? Math.min(sw, sh * screenAspect) : sw;
    const vh = fit === "cover" ? Math.min(sh, sw / screenAspect) : sh;
    const w = vw * (0.03 + 0.97 * random() ** 2);
    const h = vh * (0.02 + 0.98 * random() ** 2);
    const x = (sw - vw) / 2 + random() * (vw - w);
    const y = (sh - vh) / 2 + random() * (vh - h);
    const textPx = sw * (0.015 + 0.05 * random());
    // Sometimes a title above and a caption below take part of the frame.
    const top = random() < 0.4 ? 0.3 : 0.07;
    const bottom = random() < 0.4 ? 0.29 : 0.07;
    const freeRegion = { x: width * 0.08, y: height * top, width: width * 0.84, height: height * (1 - top - bottom) };
    const viewport = random() < 0.3 ? { centerX: 0.35 + 0.3 * random(), centerY: 0.4 + 0.2 * random(), heightRatio: 0.6 + 0.3 * random() } : undefined;
    const input = base({
      ...device,
      frame: { width, height },
      recording: { width: sw, height: sh },
      fit,
      action: { startSec: 2, endSec: 4, rect: [x, y, w, h], textPx },
      freeRegion,
      ...(viewport ? { viewport } : {}),
    });
    const result = solveActionShot(input);
    const pose = result.keyframes.at(-1);
    const [left, topPx] = project(pose, worldOf(input, pose, x, y), input.frame);
    const [rightPx, bottomPx] = project(pose, worldOf(input, pose, x + w, y + h), input.frame);
    const where = `case ${i}`;
    assert.ok(left >= freeRegion.x - 1e-6 && rightPx <= freeRegion.x + freeRegion.width + 1e-6, `${where}: x ${left}..${rightPx}`);
    assert.ok(topPx >= freeRegion.y - 1e-6 && bottomPx <= freeRegion.y + freeRegion.height + 1e-6, `${where}: y ${topPx}..${bottomPx}`);
    const letter = project(pose, worldOf(input, pose, x, y + textPx), input.frame)[1] - topPx;
    const small = result.warnings.some((warning) => warning.code === "ACTION_TEXT_TOO_SMALL");
    const minimum = (30 * Math.min(width, height)) / 1080;
    assert.equal(small, letter < minimum - 1e-6, `${where}: text ${letter}`);
    if (small) warned++;
    else readable++;
    const [fx, fy, fw, fh] = result.focusRect;
    assert.ok(fx >= 0 && fy >= 0 && fw > 0 && fh > 0 && fx + fw <= 1 + 1e-9 && fy + fh <= 1 + 1e-9, where);
  }
  assert.ok(readable > 20 && warned > 5, `readable ${readable}, warned ${warned}`);
});

test("without a measured screen centre the target still stays in the region", () => {
  for (const device of DEVICES) {
    const truth = base(device);
    const { screenCentreMeters: _unused, ...input } = truth;
    const pose = solveActionShot(input).keyframes.at(-1);
    const [x, y, w, h] = truth.action.rect;
    const [left, top] = project(pose, worldOf(truth, pose, x, y), truth.frame);
    const [right, bottom] = project(pose, worldOf(truth, pose, x + w, y + h), truth.frame);
    const r = truth.freeRegion;
    assert.ok(left >= r.x && top >= r.y && right <= r.x + r.width && bottom <= r.y + r.height);
  }
});

test("a tilted close-up keeps the whole target in the region, or stays flat to keep text readable", () => {
  // The renderer turns the phone about x, then y, then z.
  const turn = ([x, y, z], [a, b, c]) => {
    const rad = Math.PI / 180;
    const spin = (p, q, deg) => [p * Math.cos(deg * rad) - q * Math.sin(deg * rad), p * Math.sin(deg * rad) + q * Math.cos(deg * rad)];
    [x, y] = spin(x, y, c);
    [z, x] = spin(z, x, b);
    [y, z] = spin(y, z, a);
    return [x, y, z];
  };
  let tilted = 0;
  let cases = 0;
  for (const device of DEVICES) for (const tilt of ["left", "right"]) for (const frame of [{ width: 1080, height: 1920 }, { width: 1920, height: 1080 }]) {
    for (const rect of [[40, 200, 300, 160], [20, 20, 500, 1100], [400, 1000, 120, 120], [0, 600, 540, 90]]) {
      const freeRegion = { x: frame.width * 0.08, y: frame.height * 0.2, width: frame.width * 0.8, height: frame.height * 0.6 };
      const input = base({ ...device, frame, freeRegion, action: { startSec: 2, endSec: 4, rect, textPx: 20, tilt } });
      const result = solveActionShot(input);
      const flat = solveActionShot({ ...input, action: { ...input.action, tilt: "none" } });
      const pose = result.keyframes.at(-1);
      const [x, y, w, h] = rect;
      for (const [u, v] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]]) {
        const local = worldOf(input, { devicePosition: [0, 0, 0] }, u, v);
        const world = turn(local, pose.deviceRotationDeg).map((value, i) => value + pose.devicePosition[i]);
        const [px, py] = project(pose, world, frame);
        assert.ok(px >= freeRegion.x && px <= freeRegion.x + freeRegion.width && py >= freeRegion.y && py <= freeRegion.y + freeRegion.height,
          `${tilt} ${rect} in ${frame.width}: ${px}, ${py}`);
      }
      assert.equal(result.warnings.length, flat.warnings.length);
      cases++;
      if (pose.deviceRotationDeg[1] !== 0) tilted++;
    }
  }
  assert.ok(tilted > cases / 2, `only ${tilted} of ${cases} were tilted`);
});

test("the camera is still from 0.25 s before the action to its end", () => {
  const cases = [
    { startSec: 4, rate: 1, moves: true },
    { startSec: 0.3, rate: 1, moves: false },
    { startSec: 8, rate: 2, moves: true },
    { startSec: 0.6, rate: 2, moves: false },
  ];
  for (const { startSec, rate, moves } of cases) {
    const input = base({
      action: { startSec: startSec + 1, endSec: startSec + 2.5, rect: [40, 200, 300, 160] },
      segment: { startSec: 1, playbackRate: rate },
    });
    const { keyframes } = solveActionShot(input);
    assert.ok(keyframes.length >= 2);
    const start = startSec / rate;
    const end = (startSec + 1.5) / rate;
    const from = Math.max(0, start - 0.25);
    const still = poseAt(keyframes, from);
    for (let t = from; t <= end; t += 1 / 120) {
      const pose = poseAt(keyframes, t);
      for (const key of ["devicePosition", "cameraPosition", "cameraTarget"]) {
        pose[key].forEach((v, i) => assert.ok(Math.abs(v - still[key][i]) < 1e-9, `${key} moves at ${t}`));
      }
    }
    const opening = poseAt(keyframes, 0).cameraPosition[2];
    assert.equal(opening > still.cameraPosition[2] + 0.01, moves, `start ${startSec}, rate ${rate}`);
    for (let i = 1; i < keyframes.length; i++) assert.ok(keyframes[i].timeSec > keyframes[i - 1].timeSec);
  }
});

test("errors: rectangle", () => {
  const rect = (r, over = {}) => () => solveActionShot(base({ action: { startSec: 2, endSec: 4, rect: r }, ...over }));
  assert.throws(rect([10, 10, 0, 50]), /Shot "typing": action\.rect .*above 0/);
  assert.throws(rect([500, 10, 100, 50]), /action\.rect .*inside the 540x1170/);
  assert.throws(rect([0, 10, 300, 50], { recording: { width: 1920, height: 1080 }, fit: "cover" }), /action\.rect .*crops/);
});

test("the close-up comes later when the recording waits", () => {
  const times = (playAtSec) => solveActionShot(base({ action: { startSec: 2, endSec: 3, rect: [40, 200, 300, 160] }, segment: { startSec: 0, playAtSec, playbackRate: 2 } })).keyframes.map(({ timeSec }) => timeSec);
  const [now, later] = [times(undefined), times(1)];
  assert.ok(Math.abs(later[2] - now[2] - 1) < 1e-9, `${now} and ${later}`);
});

test("errors: time", () => {
  const at = (startSec, endSec, over = {}) => () =>
    solveActionShot(base({ action: { startSec, endSec, rect: [40, 200, 300, 160] }, ...over }));
  assert.throws(at(3, 3), /action\.endSec .*later than/);
  assert.throws(at(1, 3, { segment: { startSec: 2, playbackRate: 1 } }), /action\.startSec .*segment starts at 2/);
  assert.throws(at(1, 5, { segment: { startSec: 0, endSec: 4, playbackRate: 1 } }), /action\.endSec .*segment ends at 4/);
  assert.throws(at(2, 7.01), /action\.endSec .*durationSec to at least 7\.033/);
  assert.throws(at(2, 6, { segment: { startSec: 0, playAtSec: 1.5, playbackRate: 1 } }), /action\.endSec .*durationSec to at least 7\.5/);
  assert.doesNotThrow(at(2, 6.01));
});

test("errors: excluded fields", () => {
  const good = { id: "typing", motion: { preset: "focus_zoom" }, screenSegment: {} };
  assert.doesNotThrow(() => assertActionAllowed(good, false));
  assert.doesNotThrow(() => assertActionAllowed({ ...good, screenSegment: undefined }, true));
  const bad = [
    [{ kind: "graphic" }, /kind/],
    [{ motion: { preset: "rise_in" } }, /motion\.preset/],
    [{ devices: [] }, /devices/],
    [{ focusRect: [0, 0, 1, 1] }, /focusRect/],
    [{ motion: { preset: "focus_zoom", keyframes: [] } }, /motion\.keyframes/],
    [{ screenSegment: undefined }, /screenSegment/],
  ];
  for (const [change, message] of bad) assert.throws(() => assertActionAllowed({ ...good, ...change }, false), message);
});

test("warnings carry their codes", () => {
  const codes = (over) => solveActionShot(base(over)).warnings.map((w) => w.code);
  assert.deepEqual(codes({ action: { startSec: 2, endSec: 4, rect: [0, 0, 540, 1170], textPx: 8 } }), ["ACTION_TEXT_TOO_SMALL"]);
  const message = (textPx) => solveActionShot(base({ action: { startSec: 2, endSec: 4, rect: [0, 0, 540, 1170], ...textPx } })).warnings[0].message;
  assert.match(message({}), /is an estimate; measure/);
  assert.doesNotMatch(message({ textPx: 8 }), /estimate/);
  assert.deepEqual(
    codes({ recording: { width: 270, height: 585 }, action: { startSec: 2, endSec: 4, rect: [20, 100, 100, 50], textPx: 8 } }),
    ["RECORDING_TOO_SMALL"],
  );
});
