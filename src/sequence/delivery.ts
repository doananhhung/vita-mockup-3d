import { createHash } from "node:crypto";

import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { getBuildInfo } from "../build-info.js";
import { publishOutput } from "../media/publish.js";
import { assets, prepare, digest, type Finding } from "./project.js";
import { auditRender, type AuditBrief } from "./audit.js";
import { outputFrames, type SequenceInput, type Sequence } from "./schema.js";

const hex = z.string().regex(/^[a-f0-9]{64}$/);
const record = z.strictObject({
  schema: z.literal("delivery/v1"),
  build: z.object({ version: z.string(), fingerprint: hex }),
  scene: hex,
  layout: hex,
  output: hex,
  sourceHashes: z.array(hex),
  shots: z.array(z.strictObject({ id: z.string(), first: z.number(), last: z.number(), hash: hex })),
  parent: hex.optional(),
  findings: z
    .array(
      z.strictObject({
        level: z.enum(["warning", "error"]),
        code: z.string(),
        message: z.string(),
        shot: z.string().optional(),
      }),
    )
    .optional(),
});
export function mergeFindings(...groups: Finding[][]): Finding[] {
  const unique = new Map<string, Finding>();
  for (const group of groups)
    for (const issue of group) unique.set(JSON.stringify([issue.level, issue.code, issue.shot, issue.message]), issue);
  return [...unique.values()];
}
export type DeliveryRecord = z.infer<typeof record>;
export type DeliveryStatus = "PASS" | "WARN" | "FAIL" | "UNVERIFIED";
function fingerprint(obj: unknown) {
  return createHash("sha256")
    .update(
      JSON.stringify(obj, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, v[k]]),
            )
          : v,
      ),
    )
    .digest("hex");
}
export function identity(input: Sequence, hashes: Map<string, string>) {
  const s = structuredClone(input);
  for (const ref of assets(s)) {
    const h = hashes.get(ref.path);
    if (!h) throw Error("Missing input digest");
    ref.path = h;
  }
  const { shots, ...base } = s;
  let offset = 0;
  return {
    scene: fingerprint(s),
    layout: fingerprint({
      ...base,
      shots: shots.map((c) =>
        c.kind === "graphic"
          ? { ...c, overlays: c.overlays.map((o) => (o.text === undefined ? o : { ...o, text: "" })) }
          : c.band
            ? { ...c, band: { ...c.band, text: "", detail: c.band.detail === undefined ? undefined : "" } }
            : c,
      ),
    }),
    sourceHashes: [...new Set(hashes.values())].sort(),
    shots: shots.map((c) => {
      const first = offset;
      offset += outputFrames(c, s.fps);
      return { id: c.id, first, last: offset - 1, hash: fingerprint([base, c]) };
    }),
  };
}
export async function readReceipt(file: string) {
  return record.parse(JSON.parse(await readFile(file, "utf8")));
}
export function compareCuts(current: ReturnType<typeof identity>, prior: DeliveryRecord) {
  const old = new Map(prior.shots.map((s) => [s.id, s]));
  const changed: string[] = [];
  for (const c of current.shots) {
    const prev = old.get(c.id);
    if (!prev || prev.hash !== c.hash || prev.first !== c.first) changed.push(c.id);
    old.delete(c.id);
  }
  return changed.concat([...old.keys()]);
}
export async function writeReceipt(file: string, receipt: DeliveryRecord) {
  await publishOutput(file, false, [], (tmp) => writeFile(tmp, JSON.stringify(record.parse(receipt), null, 2)));
}
export interface DeliveryCheck {
  root?: string;
  brief?: AuditBrief;
  receipt?: string;
  parent?: string;
  allowedShots?: string[];
  copyOnly?: boolean;
}
export async function verifyDelivery(scene: SequenceInput, video: string, options: DeliveryCheck = {}) {
  const report = await auditRender(scene, video, options.brief);
  const issues = report.issues;
  const fail = (code: string, message: string) => issues.push({ level: "error", code, message });
  let saved: DeliveryRecord | undefined;
  try {
    saved = await readReceipt(options.receipt ?? video + ".manifest.json");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      fail("INVALID_RECEIPT", "Unreadable manifest. Re-export from the original project.");
  }
  let changed: string[] | undefined;
  if (saved) {
    if (saved.findings === undefined)
      issues.push({
        level: "warning",
        code: "NO_FINDINGS",
        message: "Original findings unavailable. Review the export report.",
      });
    else for (const { shot, ...issue } of saved.findings) issues.push(shot === undefined ? issue : { ...issue, shot });
    if ((await digest(video)) !== saved.output)
      fail("WRONG_OUTPUT", "Select the original export. Check transcoded copies separately.");
    if (saved.build.fingerprint !== (await getBuildInfo()).fingerprint)
      fail("WRONG_BUILD", "Use the renderer recorded in the manifest.");
    try {
      const { s, hashes } = await prepare(scene, options.root ?? process.cwd());
      const actual = identity(s, hashes);
      if (fingerprint(actual.sourceHashes) !== fingerprint(saved.sourceHashes))
        fail("WRONG_SOURCE", "Restore the original assets or render a new revision.");
      if (
        saved.layout !== actual.layout ||
        saved.scene !== actual.scene ||
        fingerprint(saved.shots) !== fingerprint(actual.shots)
      )
        fail("WRONG_SCENE", "Render the requested timeline or select its matching output.");
      if (options.parent) {
        const prior = await readReceipt(options.parent);
        if (saved.parent !== prior.output || prior.build.fingerprint !== saved.build.fingerprint)
          fail("WRONG_PARENT", "Select the original parent export and matching renderer.");
        changed = compareCuts(actual, prior);
        if (options.copyOnly && actual.layout !== prior.layout) fail("NOT_COPY_ONLY", "Only graphic text may change");
        if (options.allowedShots && changed.some((id) => !options.allowedShots!.includes(id)))
          fail("UNEXPECTED_EDIT", "Review changed cuts: " + changed.join(", "));
      }
    } catch (e) {
      fail("INPUT_UNAVAILABLE", String(e));
    }
  } else
    issues.push({
      level: "warning",
      code: "NO_RECEIPT",
      message: "Technical checks only. Supply the original render manifest.",
    });
  if ((options.allowedShots || options.copyOnly) && !options.parent)
    fail("MISSING_PARENT", "Provide the parent manifest to check edit scope.");
  const status: DeliveryStatus = issues.some((i) => i.level === "error")
    ? "FAIL"
    : !saved
      ? "UNVERIFIED"
      : issues.length
        ? "WARN"
        : "PASS";
  return { ...report, issues: mergeFindings(issues), status, changed };
}
