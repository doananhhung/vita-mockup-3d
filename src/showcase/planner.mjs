import { createCanvas } from "@napi-rs/canvas";
import "./font.mjs";
const ctx = createCanvas(1, 1).getContext("2d");
function valid(box) {
  return (
    Array.isArray(box) &&
    box.length === 4 &&
    box.every(Number.isFinite) &&
    box[0] >= 0 &&
    box[1] >= 0 &&
    box[2] > 0 &&
    box[3] > 0 &&
    box[0] + box[2] <= 1 &&
    box[1] + box[3] <= 1
  );
}
export function plan(input) {
  const spec = structuredClone(input),
    { width: w, height: h, fps } = spec,
    highlights = Object.create(null),
    summary = [];
  const scale = Math.min(w / 540, h / 680),
    pad = Math.ceil(20 * scale);
  const maxPhones = Math.max(...spec.shots.map((s) => s.phones.length)),
    workers = spec.workers ?? 2;
  if (![1, 2].includes(workers)) throw Error("Invalid workers");
  if (w % 2 || h % 2 || !fps || !maxPhones)
    throw Error("Invalid dimensions, fps or devices");
  const ids = new Set();
  for (const s of spec.shots) {
    if (ids.has(s.id) || !Number.isInteger(s.frames) || s.frames < 1)
      throw Error(s.id + ": Duplicate shot or invalid frames");
    ids.add(s.id);
    const areas = { top: [], bottom: [], middle: [] },
      layers = [];
    for (const item of s.copy) {
      const { at, kind = "center", value, color, fill, delay = 0 } = item;
      let size = Math.round(item.size * scale);
      const extra = kind === "pill" ? 64 : 0,
        x = kind === "label" ? 0.1 * w : w / 2;
      const allowed = kind === "label" ? w - x - pad : w - 2 * pad - extra;
      while (size > 0) {
        ctx.font = "800 " + size + "px Be";
        if (ctx.measureText(value).width < allowed) break;
        size--;
      }
      if (size < Math.max(15, Math.round(item.size * 0.7 * scale)))
        throw Error(s.id + ": shorten copy or change layout");
      areas[at].push({
        size,
        height: size * 1.32 + (extra ? 44 : 0),
        build: (y) => [
          kind,
          value,
          x,
          y,
          size,
          color,
          ...(extra ? [fill] : []),
          delay,
        ],
      });
    }
    const gap = 11 * scale;
    const extent = (items) => items.reduce((v, b) => v + b.height + gap, 0);
    const top = Math.max(h * 0.05, pad) + extent(areas.top),
      bottom = h - Math.max(h * 0.055, pad) - extent(areas.bottom);
    if (
      top >= bottom ||
      extent(areas.middle) > bottom - top ||
      (areas.middle.length && s.phones.length)
    )
      throw Error(s.id + ": no safe space");
    for (const [key, items] of Object.entries(areas)) {
      let y =
        key === "top"
          ? top - extent(items)
          : key === "bottom"
            ? bottom
            : Math.max(
                top,
                Math.min(bottom - extent(items), (h - extent(items)) / 2),
              );
      for (const b of items) {
        layers.push(b.build(y + b.height / 2));
        y += b.height + gap;
      }
    }
    const decorations = s.decor ?? [];
    let start = top,
      end = bottom;
    for (const a of decorations) {
      if (a.kind === "dots") {
        if (
          !Array.isArray(a.colors) ||
          !a.colors.length ||
          a.colors.some((x) => !/^#[a-f0-9]{6}$/i.test(x)) ||
          a.colors.length * 40 > w - 2 * pad ||
          !Number.isInteger(a.selected) ||
          a.selected < -1 ||
          a.selected >= a.colors.length
        )
          throw Error(s.id + ": Invalid swatches");
        layers.push(["swatches", a.selected, start + 16, a.colors]);
        start += 43;
      }
      if (a.kind === "underline") {
        layers.push(["line", w * 0.28, start, w * 0.44, a.color, 0.17]);
        start += 19;
      }
      if (a.kind === "star")
        layers.push(["star", a.u * w, a.v * h, a.r * scale, a.color, a.delay]);
    }
    const free = end - start;
    if (free < h * 0.32 && s.phones.length)
      throw Error(s.id + ": Not enough room for devices");
    const n = s.phones.length;
    const cells = s.phones
      .map((p, i) => ({ i, rank: p.slot ?? i }))
      .sort((a, b) => a.rank - b.rank);
    for (const [j, { i }] of cells.entries()) {
      const phone = s.phones[i],
        hero = i === n - 1;
      const zoom = s.framing === "close";
      const height = Math.min(
        zoom ? 1.5 * h : free * 0.965,
        zoom
          ? free * 1.56
          : (w / n) * 2.06 * (n === 1 ? 1 : hero ? 1.17 : 0.96),
      );
      const cx = (j + 0.5) / n,
        cy = zoom
          ? start + height / 2 + pad * 0.5
          : (start + end) / 2 + (n > 1 && !hero ? 0.025 * h : 0);
      phone.view = [cx, cy / h, height / h];
    }
    if (s.card) {
      const c = s.card;
      if (
        !valid(c.region) ||
        c.begin < 0 ||
        c.end > s.frames / fps ||
        c.begin >= c.end ||
        !(c.width > 0 && c.width <= 1)
      )
        throw Error(s.id + ": Invalid highlight");
      if (
        c.track?.some(
          (v, i) =>
            !valid(v.rect) ||
            !Number.isFinite(v.time) ||
            v.time < 0 ||
            v.time > spec.sourceEnd ||
            (i && v.time <= c.track[i - 1].time),
        )
      )
        throw Error(s.id + ": Invalid track");
      const index = s.phones.findIndex((p) => p.id === c.device);
      if (index < 0) throw Error(s.id + ": Unknown device");
      const safe = [pad / w, start / h, 1 - (2 * pad) / w, free / h];
      if (c.safe) {
        if (!valid(c.safe)) throw Error(s.id + ": Invalid safe area");
        const lower = Math.min((start + free) / h, c.safe[1] + c.safe[3]),
          right = Math.min(1 - pad / w, c.safe[0] + c.safe[2]);
        safe[0] = Math.max(safe[0], c.safe[0]);
        safe[1] = Math.max(safe[1], c.safe[1]);
        safe[2] = right - safe[0];
        safe[3] = lower - safe[1];
        if (!valid(safe)) throw Error(s.id + ": No permitted area");
      }
      highlights[s.id] = {
        device: n === 1 ? "primary" : "dev" + index,
        width: c.width,
        safe,
        track: c.track,
        rows: c.rows,
        effect: {
          rect: c.region,
          scale: 1,
          lift: 0,
          startSec: c.begin,
          endSec: c.end,
          easeSec: Math.min(0.33, (c.end - c.begin) / 2),
          shadow: "layered",
        },
      };
    }
    s.layers = layers;
    summary.push({
      id: s.id,
      start,
      end,
      views: s.phones.map((p) => p.view),
      layers,
    });
  }
  return { spec, highlights, summary, workers };
}
