// Outputs are written to a temporary file beside the destination and only appear there when complete.
import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, realpath, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

export interface PendingOutput {
  /** Write here; same folder and extension as the destination. */
  tempPath: string;
  /** Moves the finished temporary file to the destination. */
  publish(): Promise<void>;
  /** Removes the temporary file if it is still there; safe after `publish()`. */
  discard(): Promise<void>;
}

/** Replaceable in tests to stand in for filesystems without hard links. */
export interface PublishFs {
  link: typeof link;
  rename: typeof rename;
}

const errorCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException).code;

async function ignoreMissing<T>(promise: Promise<T>): Promise<T | null> {
  try {
    return await promise;
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
}

function existsError(target: string): Error {
  return new Error(
    `outputPath: "${target}" already exists. Pass overwrite: true (CLI: --overwrite) to replace it, or choose another path.`,
  );
}

async function sameFile(a: string, b: string): Promise<boolean> {
  const [first, second] = await Promise.all([
    ignoreMissing(stat(a, { bigint: true })),
    ignoreMissing(stat(b, { bigint: true })),
  ]);
  if (!first || !second) return false;
  // Some filesystems report no file ID, so also compare resolved paths.
  if (first.ino !== 0n && first.ino === second.ino && first.dev === second.dev) return true;
  return (await realpath(a)) === (await realpath(b));
}

async function assertNotDirectory(target: string): Promise<void> {
  // stat follows links, so a link to a folder is refused like the folder itself.
  if ((await ignoreMissing(stat(target)))?.isDirectory()) {
    throw new Error(`outputPath: "${target}" is a directory; give a file path.`);
  }
}

/**
 * Atomically gives `tempPath` the name `target`. Without `overwrite` this never replaces anything,
 * even a file that appeared after the render started. It may leave `tempPath` behind.
 */
export async function commitFile(
  tempPath: string,
  target: string,
  overwrite: boolean,
  fsOps: PublishFs = { link, rename },
): Promise<void> {
  await assertNotDirectory(target);
  if (overwrite) {
    try {
      await fsOps.rename(tempPath, target);
    } catch (err) {
      if (!["EPERM", "EACCES", "EBUSY"].includes(errorCode(err) ?? "")) throw err;
      throw new Error(
        `outputPath: "${target}" cannot be replaced (${errorCode(err)}): it is read-only, open in another ` +
          "program, or in a folder you may not write to. Close it, or choose another path.",
        { cause: err },
      );
    }
    return;
  }
  try {
    // Unlike rename, a hard link fails when the name is taken.
    await fsOps.link(tempPath, target);
    return;
  } catch (err) {
    if (errorCode(err) === "EEXIST") throw existsError(target);
  }
  // No hard links here (exFAT, some network and Android storage): claim the name exclusively,
  // then rename over our own placeholder.
  try {
    await (await open(target, "wx")).close();
  } catch (err) {
    throw errorCode(err) === "EEXIST" ? existsError(target) : err;
  }
  try {
    await fsOps.rename(tempPath, target);
  } catch (err) {
    // Remove the placeholder, but not a file another process has since written there.
    const left = await stat(target).catch(() => null);
    if (left?.size === 0) await rm(target, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * One output file: `write` fills the temporary file it is given, and only when it has succeeded
 * does the file get the destination's name. The arguments are those of `prepareOutput`.
 */
export async function publishOutput<T>(
  outputPath: string,
  overwrite: boolean | undefined,
  inputs: string[],
  write: (tempPath: string) => Promise<T>,
): Promise<T> {
  const output = await prepareOutput(outputPath, overwrite, inputs);
  try {
    const result = await write(output.tempPath);
    await output.publish();
    return result;
  } finally {
    await output.discard();
  }
}

/**
 * Checks the destination before any rendering work and reserves a temporary name beside it.
 * `inputs` are files the output must not replace, even with `overwrite`.
 */
export async function prepareOutput(
  outputPath: string,
  overwrite = false,
  inputs: string[] = [],
): Promise<PendingOutput> {
  const target = path.resolve(outputPath);
  await assertNotDirectory(target);
  for (const input of inputs) {
    if (await sameFile(target, input)) {
      throw new Error(`outputPath: "${target}" is also an input of this render; choose another path.`);
    }
  }
  // lstat also counts a dangling link as existing.
  if (!overwrite && (await ignoreMissing(lstat(target)))) throw existsError(target);

  await mkdir(path.dirname(target), { recursive: true });
  const tempPath = path.join(path.dirname(target), `.vita-${randomUUID()}.tmp${path.extname(target)}`);
  return {
    tempPath,
    publish: () => commitFile(tempPath, target, overwrite),
    // Cleanup must not replace the render's own outcome, for example while a virus scanner holds the file.
    discard: () => rm(tempPath, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}),
  };
}
