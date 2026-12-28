import fs from "node:fs";
import path from "node:path";
import { renderShowcase, ShowcaseError } from "./index.js";
import { showcaseSchema } from "./schema.js";
import { z } from "zod";
const usage =
  "showcase check|preview|render <config.json> <output-dir> [--cache dir] [--cache-mib N] | showcase schema. See docs/showcase.md.";
export async function showcaseCLI([mode, file, outputDir, ...args]: string[]) {
  try {
    if (mode === "--help" || mode === "-h") return console.log(usage);
    if (mode === "schema")
      return console.log(
        JSON.stringify(z.toJSONSchema(showcaseSchema, { io: "input" })),
      );
    if (
      !file ||
      !outputDir ||
      !(mode === "check" || mode === "preview" || mode === "render")
    )
      throw Error(usage);
    const opt: { cacheDir?: string; cacheMiB?: number } = {};
    while (args.length) {
      const flag = args.shift(),
        value = args.shift();
      if (!value || value.startsWith("--")) throw Error(usage);
      if (flag === "--cache") opt.cacheDir = value;
      else if (flag === "--cache-mib") opt.cacheMiB = Number(value);
      else throw Error(usage);
    }
    const input = JSON.parse(
      fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""),
    );
    console.log(
      JSON.stringify(
        await renderShowcase(input, {
          mode,
          outputDir,
          baseDir: path.dirname(file),
          ...opt,
        }),
      ),
    );
  } catch (e) {
    console.error(
      JSON.stringify({
        code: e instanceof ShowcaseError ? e.code : "CONFIG",
        message: e instanceof Error ? e.message : String(e),
        ...(e instanceof ShowcaseError && e.issues ? { issues: e.issues } : {}),
      }),
    );
    process.exitCode = 1;
  }
}
