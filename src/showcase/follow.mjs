import { locateRows } from "./tracker.mjs";
import { execFileSync as exec } from "node:child_process";
export function follow(spec) {
  const info = JSON.parse(
    exec("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,avg_frame_rate,r_frame_rate,duration",
      "-of",
      "json",
      spec.source,
    ]),
  ).streams[0];
  if (!info) throw Error("No video stream in recording");
  const [a, b] = info.avg_frame_rate.split("/").map(Number),
    fps = a / b,
    W = 96,
    H = info.height;
  const tracking = spec.shots.some((s) => s.card?.follow);
  if (
    !Number.isFinite(fps) ||
    fps <= 0 ||
    !Number.isFinite(Number(info.duration)) ||
    info.width > 4096 ||
    H > 4096 ||
    spec.sourceEnd > 30 ||
    Math.abs(info.duration - spec.sourceEnd) > 0.05
  )
    throw Error(
      "Expected a local video up to 4096px per side, accurate sourceEnd <=30s",
    );
  if (tracking && (info.avg_frame_rate !== info.r_frame_rate || H > 2400))
    throw Error(
      "For follow, use CFR and height <=2400 or supply a manual track",
    );
  let frames,
    report = [],
    warnings = [];
  for (const s of spec.shots) {
    for (const p of s.phones) {
      if (
        !(p.start >= 0 && p.start < spec.sourceEnd && (p.rate ?? 1) > 0) ||
        p.poses[0][0] !== 0 ||
        p.poses.at(-1)[0] !== 1
      )
        throw Error("bad timing " + s.id);
      if (
        p.start + (s.frames / spec.fps) * (p.rate ?? 1) >
        spec.sourceEnd + 0.001
      )
        warnings.push(s.id + ": holding last frame");
    }
    const c = s.card;
    if (!c?.follow) continue;
    const p = s.phones.find((v) => v.id === c.device),
      [x, y, w, h] = c.region,
      { time, visible } = c.follow;
    if (
      !p ||
      c.track ||
      !(
        time >= 0 &&
        time < spec.sourceEnd &&
        visible[0] >= 0 &&
        visible[1] <= 1 &&
        visible[0] <= y &&
        visible[1] >= y + h &&
        c.begin >= 0 &&
        c.end <= s.frames / spec.fps &&
        c.end > c.begin
      )
    )
      throw Error(s.id + ": bad anchor/time/visible band");
    if (
      time < p.start + c.begin * (p.rate ?? 1) ||
      time >= p.start + c.end * (p.rate ?? 1)
    )
      throw Error(s.id + ": anchor outside card interval");
    if (Math.ceil(fps * spec.sourceEnd) * W * H > 160 * 1024 * 1024)
      throw Error(
        "Tracking exceeds 160 MiB. Shorten the source or reduce resolution or fps.",
      );
    frames ??= exec(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        spec.source,
        "-t",
        String(spec.sourceEnd),
        "-vf",
        "scale=" + W + ":" + H,
        "-pix_fmt",
        "gray",
        "-f",
        "rawvideo",
        "pipe:1",
      ],
      { maxBuffer: 160 * 1024 * 1024 },
    );
    const N = frames.length / (W * H),
      rate = p.rate ?? 1,
      anchor = Math.min(N - 1, Math.floor((time + 0.001) * fps)),
      lo = Math.floor((p.start + c.begin * rate + 0.001) * fps),
      hi = Math.min(N - 1, Math.ceil((p.start + c.end * rate) * fps));
    if (!Number.isInteger(N) || N < 1 || anchor < lo || anchor > hi)
      throw Error(s.id + ": anchor outside card interval");
    const { points, events: stops } = locateRows(
      frames,
      W,
      H,
      c.region,
      visible,
      anchor,
      lo,
      hi,
    );
    c.rows = Object.fromEntries(points);
    c.track = [...points]
      .sort((a, b) => a[0] - b[0])
      .map(([i, Y]) => ({ time: i / fps, rect: [x, Y, w, h] }));
    const requested = [c.begin, c.end];
    c.begin = Math.max(c.begin, (c.track[0].time - p.start) / rate);
    c.end = Math.min(c.end, (c.track.at(-1).time + 1 / fps - p.start) / rate);
    if (c.end - c.begin < 0.4) throw Error("Not enough visible time " + s.id);
    report.push({
      id: s.id,
      requested,
      actual: [c.begin, c.end],
      points: points.size,
      stops,
    });
    delete c.follow;
  }
  return { report, warnings };
}
