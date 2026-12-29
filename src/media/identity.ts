/** What a source file is: its content. A name, a size or a date can stay the same when the content changes. */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

const hashes = new Map<string, Promise<string>>();

/**
 * Forgets what was read. Each video and each critique starts with this, so that within one of them a file is
 * read once, and a file replaced since is read again, whatever its date says.
 */
export function forgetContentHashes(): void {
  hashes.clear();
}

/** SHA-256 of a file's content. */
export async function hashContent(file: string): Promise<string> {
  const target = path.resolve(file.replace(/^file:/i, ""));
  const { size, mtimeMs, ctimeMs, ino } = await stat(target);
  const key = `${target}|${size}|${mtimeMs}|${ctimeMs}|${ino}`;
  let found = hashes.get(key);
  if (!found) {
    found = (async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(target)) hash.update(chunk as Buffer);
      return hash.digest("hex");
    })();
    hashes.set(key, found);
    found.catch(() => hashes.delete(key));
  }
  return found;
}
