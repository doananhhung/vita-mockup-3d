import path from "node:path";
import { fileURLToPath } from "node:url";

/** The installed package's folder, which holds `assets/` and `pkg/`. This file must stay directly in `src/`. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
