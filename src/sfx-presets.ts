import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(__dirname, "..");

export const SFX_PRESET_IDS = [
  "tap_soft",
  "lock_click",
  "whoosh_short",
  "pop_elevate",
  "shutter_close",
  "brand_chime",
] as const;

export type SfxPresetId = (typeof SFX_PRESET_IDS)[number];

const SFX_PRESET_DESCRIPTIONS: Readonly<Record<SfxPresetId, string>> = {
  tap_soft: "Soft tactile glass/capacitive tap (~80ms)",
  lock_click: "Crisp metallic latch/padlock snap (~140ms)",
  whoosh_short: "Filtered bandpass noise sweep (~260ms)",
  pop_elevate: "Bright rising pitch bubble/card pop (~120ms)",
  shutter_close: "Low damped wooden/glass door thud + click (~180ms)",
  brand_chime: "Clean warm harmonic two-note chime (~550ms)",
};

export function isSfxPresetId(value: unknown): value is SfxPresetId {
  return typeof value === "string" && (SFX_PRESET_IDS as readonly string[]).includes(value);
}

export function resolveSfxPresetPath(preset: SfxPresetId): string {
  if (!isSfxPresetId(preset)) {
    throw new Error(
      `Invalid SFX preset "${String(preset)}". Valid presets: ${SFX_PRESET_IDS.join(", ")}`,
    );
  }
  return path.join(PACKAGE_ROOT, "assets", "sfx", `${preset}.wav`);
}

export function listSfxPresets(): Array<{ id: SfxPresetId; path: string; description: string }> {
  return SFX_PRESET_IDS.map((id) => ({
    id,
    path: resolveSfxPresetPath(id),
    description: SFX_PRESET_DESCRIPTIONS[id],
  }));
}
