// Match the original selected patch, not a chain of previous estimates.
// Each row stores vertical contrast energy at several horizontal positions.
// Rectified differences tolerate light/dark state changes.
export function locateRows(frames, W, H, region, visible, anchor, lo, hi) {
  const [x, y, w, h] = region,
    height = Math.round(h * H),
    origin = Math.round(y * H);
  const minTop = Math.ceil(visible[0] * H),
    maxTop = Math.floor((visible[1] - h) * H);
  const cols = 20,
    step = 4;
  if (height < 24 || w * W < 10 || minTop > origin || maxTop < origin)
    throw Error("Select a larger visible textured patch");
  const xs = Array.from({ length: cols }, (_, i) =>
    Math.min(W - 1, Math.floor(W * (x + (w * (i + 0.5)) / cols))),
  );
  function features(i) {
    const full = new Uint8Array(H * cols),
      coarse = new Float32Array(Math.ceil(H / step) * cols);
    for (let r = 1; r < H - 1; r++) {
      const k = (i * H + r) * W;
      for (let j = 0; j < cols; j++) {
        const u = k + xs[j],
          v = Math.min(100, Math.abs(frames[u + W] - frames[u - W]));
        full[r * cols + j] = v;
        coarse[Math.floor(r / step) * cols + j] += v / step;
      }
    }
    return { full, coarse };
  }
  const ref = features(anchor);
  function template(data, start, count, stride) {
    const offsets = [],
      values = [];
    for (let i = 0; i < count; i += stride)
      for (let j = 0; j < cols; j++) {
        const k = i * cols + j,
          v = data[start * cols + k];
        if (v >= 8 || stride === 2) {
          offsets.push(k);
          values.push(v);
        }
      }
    if (values.length < 12) throw Error("Not enough distinct detail in anchor");
    const sum = values.reduce((s, v) => s + v, 0),
      norm = values.reduce((s, v) => s + v * v, 0);
    if (sum < 100) throw Error("Low detail");
    return (buf, top) => {
      if (stride === 2) {
        let dot = 0,
          power = 0,
          shared = 0;
        for (let k = 0; k < values.length; k++) {
          const v = buf[top * cols + offsets[k]];
          dot += values[k] * v;
          power += v * v;
          shared += Math.min(values[k], v);
        }
        return (
          (0.65 * shared) / sum +
          (0.35 * dot) / Math.sqrt(norm * Math.max(1, power))
        );
      }
      let common = 0;
      for (let k = 0; k < values.length; k++)
        common += Math.min(values[k], buf[top * cols + offsets[k]]);
      return common / sum;
    };
  }
  const coarseMatch = template(
    ref.coarse,
    Math.floor(origin / step),
    Math.floor(height / step),
    1,
  );
  const fineMatch = template(ref.full, origin, height, 2);
  const points = new Map([[anchor, origin / H]]),
    events = [];
  function match(i) {
    const cur = features(i),
      rank = [];
    for (let t = Math.floor(minTop / step); t <= Math.floor(maxTop / step); t++)
      rank.push({
        top: t * step + (origin % step),
        score: coarseMatch(cur.coarse, t),
      });
    rank.sort((a, b) => b.score - a.score);
    const candidates = [];
    for (const a of rank) {
      if (candidates.some((b) => Math.abs(b.top - a.top) < step * 2)) continue;
      let best = { top: a.top, score: -1 };
      for (
        let t = Math.max(minTop, a.top - step);
        t <= Math.min(maxTop, a.top + step);
        t++
      ) {
        const score = fineMatch(cur.full, t);
        if (score > best.score) best = { top: t, score };
      }
      candidates.push(best);
      if (candidates.length === 8) break;
    }
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0],
      second = candidates.find(
        (c) => Math.abs(c.top - best.top) > height * 0.35,
      );
    const margin = best.score - (second?.score ?? 0);
    return { ...best, margin };
  }
  for (const dir of [-1, 1]) {
    let missing = false,
      pending = null;
    for (let i = anchor + dir; i >= lo && i <= hi; i += dir) {
      const { top, score, margin } = match(i);
      if (score < 0.7 || margin < 0.08) {
        if (!missing)
          events.push({ i, reason: "uncertain or hidden", score, margin });
        missing = true;
        pending = null;
        continue;
      }
      if (missing) {
        if (!pending || Math.abs(top - pending.top) > 0.22 * H) {
          pending = { top, i };
          continue;
        }
        points.set(pending.i, pending.top / H);
        events.push({ i: pending.i, reason: "reacquired" });
        missing = false;
        pending = null;
      }
      points.set(i, top / H);
    }
  }
  return { points, events };
}
