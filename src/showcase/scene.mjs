export function sceneFor(spec) {
  const { shots, source, pad, background, width, height, fps } = spec;
  const bg = ([a, b]) => ({
    type: "linear_gradient",
    topRgb: rgb(a),
    bottomRgb: rgb(b),
  });
  function rgb(h) {
    return h.match(/../g).map((x) => parseInt(x, 16));
  }
  function layer(l, d) {
    const {
      start,
      rate = 1,
      view: [centerX, centerY, heightRatio],
      poses,
    } = l;
    return {
      screenSegment: {
        path: source,
        startSec: start,
        endSec: Math.min(spec.sourceEnd, start + d * rate),
        playbackRate: rate,
        keepAudio: false,
        holdEndFrame: true,
        fit: "contain",
        padRgb: pad,
      },
      viewport: { centerX, centerY, heightRatio },
      motion: {
        preset: "keyframes",
        floatAmplitude: 0,
        keyframes: poses.map(([f, p, y, r, scale = 1]) => ({
          timeSec: f * d,
          deviceRotationDeg: [p, y, r],
          deviceScale: scale,
          cameraPosition: [0, 0, 0.42],
          cameraTarget: [0, 0, 0],
        })),
      },
    };
  }
  const scene = {
    ...(spec.deviceId ? { deviceId: spec.deviceId } : {}),
    schemaVersion: "2.0",
    purpose: "device",
    resolution: { width, height },
    fps,
    background: bg(background),
    shots: shots.map(({ id, frames, phones, colors }) => {
      const d = frames / fps,
        layers = phones.map((l) => layer(l, d));
      return {
        id,
        kind: phones.length ? "device" : "graphic",
        durationSec: d,
        background: bg(colors ?? background),
        ...(layers.length > 1
          ? {
              devices: layers.map((p, i) => ({
                ...p,
                id: "dev" + i,
                zIndex: i,
              })),
            }
          : layers[0]),
      };
    }),
  };
  return scene;
}
