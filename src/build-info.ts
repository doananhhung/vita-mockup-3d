/** Which build of this package is running. A version number alone does not tell two builds apart. */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { PACKAGE_ROOT } from "./package-root.js";

export interface BuildInfo {
  version: string;
  /** SHA-256 over the code, the renderer and the models, lights and fonts it draws with. */
  fingerprint: string;
}

/** Everything in these folders can change a picture or a decision. Guides and licenses cannot. */
const PARTS: ReadonlyArray<{ folder: string; keep: RegExp }> = [
  { folder: "dist", keep: /\.js$/ },
  { folder: "pkg", keep: /\.(js|cjs|wasm)$/ },
  { folder: "assets", keep: /\.(glb|hdr|json|ttf|otf|woff2?)$/ },
];

async function readBuildInfo(): Promise<BuildInfo> {
  const { version } = JSON.parse(await readFile(path.join(PACKAGE_ROOT, "package.json"), "utf8")) as { version: string };
  const hash = createHash("sha256");
  for (const { folder, keep } of PARTS) {
    const root = path.join(PACKAGE_ROOT, folder);
    const files = (await readdir(root, { recursive: true })).map((file) => file.replaceAll("\\", "/")).filter((file) => keep.test(file)).sort();
    for (const file of files) hash.update(`${folder}/${file}\0`).update(createHash("sha256").update(await readFile(path.join(root, file))).digest());
  }
  return { version, fingerprint: hash.digest("hex") };
}

let known: Promise<BuildInfo> | undefined;

export function getBuildInfo(): Promise<BuildInfo> {
  known ??= readBuildInfo();
  known.catch(() => { known = undefined; });
  return known;
}
