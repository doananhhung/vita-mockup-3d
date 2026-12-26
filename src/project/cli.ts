import { readFile } from "node:fs/promises";
import { project } from "./index.js";
import { problem } from "./validate.js";

export async function projectCLI(args: string[]) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    const arg = (key: string) => args[args.indexOf(key) + 1];
    if (args.length !== 4 || ![args[0], args[2]].includes("--request") || ![args[0], args[2]].includes("--root"))
      throw new Error("project --root <directory> --request <json>");
    const input = JSON.parse((await readFile(arg("--request")!, "utf8")).replace(/^\uFEFF/, ""));
    const result = await project.execute(input, { root: arg("--root")!, signal: controller.signal });
    console.log(JSON.stringify(result));
    process.exitCode = { ok: 0, needs_input: 2, blocked: 3, failed: 1 }[result.status];
  } catch (e) {
    console.log(
      JSON.stringify({
        requestId: "invalid",
        elapsedMs: 0,
        warnings: [],
        status: "blocked",
        problems: [problem("INVALID_INPUT", "request", "valid JSON", String(e))],
      }),
    );
    process.exitCode = 3;
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}
