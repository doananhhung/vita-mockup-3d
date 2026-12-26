import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, writeFile, rename, rm, copyFile } from "node:fs/promises";
import path from "node:path";
import { getBuildInfo } from "../build-info.js";
import { sceneConfigV2Schema, type SceneConfigV2Input as Scene } from "../scene/schema.js";
import type { Rules } from "./contract.js";
import { id, rulesSchema } from "./schema.js";
import { deny } from "./plan.js";

export const digest = (x: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify(x, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
          : v,
      ),
    )
    .digest("hex");
export async function sha(file: string) {
  const h = createHash("sha256");
  for await (const data of createReadStream(file)) h.update(data);
  return h.digest("hex");
}
export async function exists(file: string) {
  try {
    return await lstat(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
export async function local(root: string, name: string) {
  const parts = name.split(/[\\/]/);
  if (
    parts.some((p) => !p || p === "." || p === ".." || /[. ]$|[:\x00-\x1f]/.test(p) || p.toLowerCase() === ".project")
  )
    deny("INVALID_INPUT", "path", "relative workspace path", name);
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    if ((await exists(current))?.isSymbolicLink()) deny("INVALID_INPUT", "path", "no links", name);
  }
  return current;
}
export async function json(file: string) {
  return JSON.parse(await readFile(file, "utf8"));
}
export async function save(file: string, value: unknown) {
  if (await exists(file)) deny("DUPLICATE", "path", "unused", path.basename(file));
  const tmp = file + "." + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2), { flag: "wx" });
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}
export async function resolveFiles<T>(root: string, value: T, brief = false) {
  const files: Record<string, string> = Object.create(null);
  const resolved = structuredClone(value);
  async function walk(obj: unknown): Promise<void> {
    if (!obj || typeof obj !== "object") return;
    for (const [key, v] of Object.entries(obj)) {
      if (
        typeof v === "string" &&
        (["path", "iconPath", "imagePath", "fontPath"].includes(key) || (brief && obj === resolved && key === "music"))
      ) {
        const file = await local(root, v);
        if (!(await exists(file))?.isFile()) deny("ASSET_MISSING", key, "local file", v);
        files[v] ??= await sha(file);
        Object.assign(obj, { [key]: file });
      } else await walk(v);
    }
  }
  await walk(resolved);
  return { resolved, files };
}
export interface Version {
  version: string;
  parent?: string;
  rules: Rules;
  scene: Scene;
  files: Record<string, string>;
  build: string;
  sceneHash: string;
  source: unknown;
}
export const fingerprint = (v: Omit<Version, "sceneHash">) =>
  digest({ scene: v.scene, rules: v.rules, files: v.files, build: v.build });
export async function verify(root: string, v: Version) {
  id.parse(v.version);
  if (v.parent !== undefined) id.parse(v.parent);
  rulesSchema.parse(v.rules);
  sceneConfigV2Schema.parse(v.scene);
  if ((await getBuildInfo()).fingerprint !== v.build) deny("BUILD_MISMATCH", "build", "same renderer", v.build);
  const { resolved, files } = await resolveFiles(root, v.scene);
  if (fingerprint(v) !== v.sceneHash || digest(files) !== digest(v.files))
    deny("ASSET_CHANGED", "version", v.sceneHash, fingerprint({ ...v, files }));
  return resolved;
}
export async function load(root: string, dir: string, version: string) {
  const v: Version = await json(path.join(dir, id.parse(version) + ".json"));
  if (v.version !== version) deny("CONFLICT", "version", version, v.version);
  return { v, scene: await verify(root, v) };
}

// Bundles contain only the selected ancestry. Never import executable state or grant approvals on restore.
export async function bundle(root: string, dir: string, version: string, dest: string) {
  if (await exists(dest)) deny("DUPLICATE", "directory", "new directory", dest);
  const versions: Version[] = [],
    seen = new Set<string>(),
    files = new Map<string, string>();
  let current: string | undefined = version;
  while (current) {
    if (seen.has(current)) deny("CONFLICT", "parent", "acyclic", current);
    seen.add(current);
    const item: Version = (await load(root, dir, current)).v;
    versions.push(item);
    for (const [name, hash] of Object.entries(item.files)) files.set(name, hash);
    current = item.parent;
  }
  const tmp = dest + "." + randomUUID();
  await mkdir(tmp);
  try {
    for (const [name, hash] of files) {
      const target = path.join(tmp, hash);
      if (!(await exists(target))) await copyFile(await local(root, name), target);
      if ((await sha(target)) !== hash) deny("ASSET_CHANGED", "bundle", hash, name);
    }
    await save(path.join(tmp, "manifest.json"), { api: "project/v1", versions });
    await rename(tmp, dest);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export async function restore(root: string, dir: string, src: string) {
  const data = await json(await local(src, "manifest.json"));
  const versions: Version[] = data.versions;
  if (data.api !== "project/v1" || !Array.isArray(versions) || !versions.length || versions.length > 256)
    deny("INVALID_INPUT", "bundle", "project/v1", null);
  const seen = new Set<string>(),
    copies = new Map<string, string>();
  for (const [i, v] of versions.entries()) {
    id.parse(v.version);
    if (seen.has(v.version) || v.parent !== versions[i + 1]?.version)
      deny("CONFLICT", "parent", "linear ancestry", v.version);
    seen.add(v.version);
    for (const [name, hash] of Object.entries(v.files)) {
      if (!/^[a-f0-9]{64}$/.test(hash)) deny("INVALID_INPUT", "sha256", "hex", hash);
      const target = await local(root, name),
        origin = await local(src, hash);
      if ((await exists(target)) || (await sha(origin)) !== hash)
        deny("CONFLICT", "asset", "new file with matching hash", name);
      copies.set(target, origin);
    }
  }
  const written: string[] = [];
  try {
    for (const [target, origin] of copies) {
      await mkdir(path.dirname(target), { recursive: true });
      await copyFile(origin, target, 1);
      written.push(target);
    }
    for (const v of versions) {
      await verify(root, v);
      const file = path.join(dir, v.version + ".json");
      await save(file, v);
      written.push(file);
    }
    return versions[0]!;
  } catch (e) {
    for (const file of written.reverse()) await rm(file, { force: true });
    throw e;
  }
}
