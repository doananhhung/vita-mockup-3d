import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
export function digest(data: string) {
  return createHash("sha256").update(data).digest("hex");
}
export async function hashFile(file: string) {
  const h = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}
// Base clips are independent of overlay copy. Include installed code and device assets.
export async function fingerprint() {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const files = [
    "package.json",
    "pkg/vita_mockup_wasm_bg.wasm",
    ...["dist", "assets/models", "assets/env"].flatMap((dir) =>
      fs
        .readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((p) => /\.(js|mjs|glb|json|png|hdr|bin|webp)$/.test(p))
        .map((p) => join(dir, p)),
    ),
  ].sort();
  const sums = [];
  for (const p of files) sums.push(await hashFile(join(root, p)));
  return digest(sums.join(""));
}
const managed = /^[a-f0-9]{64}-[a-f0-9]{64}\.mp4$/;
export class ClipCache {
  constructor(
    private dir: string,
    private limit: number,
    private warnings: string[],
  ) {}
  private entries() {
    return fs
      .readdirSync(this.dir, { withFileTypes: true })
      .filter((e) => e.isFile() && managed.test(e.name))
      .map((e) => join(this.dir, e.name));
  }
  async restore(key: string, out: string) {
    if (!this.limit) return false;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      for (const p of this.entries()) {
        if (!basename(p).startsWith(key + "-")) continue;
        fs.copyFileSync(p, out);
        if ((await hashFile(out)) === p.slice(-68, -4)) {
          fs.utimesSync(p, new Date(), new Date());
          return true;
        }
        fs.rmSync(out, { force: true });
        fs.rmSync(p, { force: true });
        this.warnings.push("Corrupt clip removed. Rendering again.");
      }
    } catch {
      fs.rmSync(out, { force: true });
      this.warnings.push("Cache unavailable. Rendering without reuse.");
    }
    return false;
  }
  async store(key: string, src: string) {
    if (!this.limit) return;
    const tmp = join(this.dir, randomUUID() + ".tmp");
    try {
      if (fs.statSync(src).size <= this.limit) {
        fs.copyFileSync(src, tmp);
        fs.renameSync(
          tmp,
          join(this.dir, key + "-" + (await hashFile(tmp)) + ".mp4"),
        );
      }
    } catch {
      this.warnings.push("Could not write clip cache");
    } finally {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {}
    }
  }
  trim() {
    if (!this.limit) return;
    try {
      let size = 0;
      for (const { p, s } of this.entries()
        .map((p) => ({ p, s: fs.statSync(p) }))
        .sort((a, b) => b.s.mtimeMs - a.s.mtimeMs)) {
        if (size + s.size > this.limit) fs.rmSync(p, { force: true });
        else size += s.size;
      }
    } catch {
      this.warnings.push("Could not trim clip cache");
    }
  }
}
