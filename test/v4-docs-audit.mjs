import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const AUDITED_FILES = [
  "AGENT_GUIDE.md",
  "skills/vita-video-director/SKILL.md",
  "llms.txt",
  "README.md",
  "assets/guides/workflow.md",
  "assets/guides/storytelling-and-copy.md",
  "assets/guides/audio-and-music.md",
  "assets/guides/typography.md",
  "assets/guides/camera-and-shots.md",
  "assets/guides/recipes.md",
  ".agents/skills/verify-project/SKILL.md",
];

const FORBIDDEN_PATTERNS = [
  { label: "legacy assets/director path", regex: /assets\/director/i },
  { label: "legacy director.mjs test", regex: /director\.mjs/i },
  { label: "legacy templates --query command", regex: /templates\s+--query/i },
  { label: "legacy story --template command", regex: /story\s+--template/i },
  { label: "legacy starterCombos symbol", regex: /starterCombos/ },
  { label: "legacy gallery.jpg reference", regex: /gallery\.jpg/i },
  { label: "legacy Track B static template reference", regex: /\bTrack B\b/ },
  {
    label: "hardcoded 4-axis combo command string",
    regex: /kinetic_mobility\s+--camera-pack\s+dynamic_whip\s+--text-pack\s+highlight_editorial\s+--fx-pack\s+diagonal_loupe/,
    normalizeWhitespace: true,
  },
  { label: "stale v3.1.0 tarball URL/name", regex: /vita-mockup-3d-3\.1\.0\.tgz/ },
  { label: "stale v2.6.0 tarball URL/name", regex: /vita-mockup-3d-2\.6\.0\.tgz/ },
  { label: "stale v4.0.0 tarball URL/name", regex: /vita-mockup-3d-4\.0\.0\.tgz/ },
  { label: "stale v5.0.0-rc.1 tarball URL/name", regex: /vita-mockup-3d-5\.0\.0-rc\.1\.tgz/ },
  { label: "stale v5.0.0-rc.2 tarball URL/name", regex: /vita-mockup-3d-5\.0\.0-rc\.2\.tgz/ },
  { label: "stale v5.0.0 tarball URL/name", regex: /vita-mockup-3d-5\.0\.0\.tgz/ },
  { label: "stale v5.1.0 tarball URL/name", regex: /vita-mockup-3d-5\.1\.0\.tgz/ },
  { label: "brand leak Green SM", regex: /Green\s*SM/i, excludeFiles: [".agents/skills/verify-project/SKILL.md"] },
  { label: "brand leak VinFast", regex: /VinFast/i },
  { label: "domain leak car.jpg", regex: /car\.jpg/i },
  { label: "domain leak wheel.jpg", regex: /wheel\.jpg/i },
  { label: "domain leak cabin.mp4", regex: /cabin\.mp4/i },
  { label: "domain leak Green SM insurance copy", regex: /BẢO HIỂM|2\.000đ\/chuyến|500\.000\.000đ/i },
  { label: "cliche fintech recipe copy", regex: /Chuyển tiền quốc tế|Mở tài khoản miễn phí/i },
  { label: "stock BGM prompt leak", regex: /soft Rhodes piano|light brush drums/i },
  { label: "forbidden budget-conscious credit cap phrasing", regex: /budget-conscious/i },
  { label: "forbidden 1 focused Diffusion cap phrasing", regex: /1 focused Diffusion/i },
  { label: "forbidden file:/// URI inside workspace doc", regex: /file:\/\/\//i },
];

const REQUIRED_DOC_SET_MARKERS = [
  { label: "v5.2.0 version marker", test: (text) => text.includes("v5.2.0") },
  { label: "hero_large framing preset", test: (text) => text.includes("hero_large") },
  { label: "top_bleed_macro framing preset", test: (text) => text.includes("top_bleed_macro") },
  { label: "tactile_card popout style", test: (text) => text.includes("tactile_card") },
  { label: "followPopoutId synchronized ripple", test: (text) => text.includes("followPopoutId") },
  { label: "curl sandbox install marker", test: (text) => /\bcurl\b/.test(text) },
  { label: "preserve_total timing mode", test: (text) => text.includes("preserve_total") },
  { label: "localStartSec shot-relative window", test: (text) => text.includes("localStartSec") },
  { label: "shot.edgeScrims per-shot scrims", test: (text) => text.includes("shot.edgeScrims") },
  { label: "analyze-voice CLI command", test: (text) => text.includes("analyze-voice") },
  { label: "align-voice --audio fallback", test: (text) => /align-voice\s+.*--audio/.test(text) },
  { label: "OVERLAY_OUTSIDE_SHOT_WINDOW critique code", test: (text) => text.includes("OVERLAY_OUTSIDE_SHOT_WINDOW") },
  { label: "FOOTAGE_TEXT_NO_CONTRAST_GUARD critique code", test: (text) => text.includes("FOOTAGE_TEXT_NO_CONTRAST_GUARD") },
  { label: "FOOTAGE_PILLARBOX_OR_BLUR_PAD critique code", test: (text) => text.includes("FOOTAGE_PILLARBOX_OR_BLUR_PAD") },
  { label: "FOOTAGE_LOW_RESOLUTION critique code", test: (text) => text.includes("FOOTAGE_LOW_RESOLUTION") },
  { label: "FOOTAGE_SUSPECTED_STATIC_PAN critique code", test: (text) => text.includes("FOOTAGE_SUSPECTED_STATIC_PAN") },
  { label: "AUDIO_EXCEEDS_VIDEO_DURATION critique code", test: (text) => text.includes("AUDIO_EXCEEDS_VIDEO_DURATION") },
  { label: "OPAQUE_LOGO_ON_COLORED_BG critique code", test: (text) => text.includes("OPAQUE_LOGO_ON_COLORED_BG") },
  { label: "clean-logo CLI command", test: (text) => text.includes("clean-logo") },
  { label: "audit-render CLI command", test: (text) => text.includes("audit-render") },
  { label: "generate_video tool direction", test: (text) => text.includes("generate_video") },
  { label: "generate_image 9:16 recomposition direction", test: (text) => text.includes("generate_image") },
  { label: "--footage-cutaway CLI flag", test: (text) => text.includes("--footage-cutaway") },
  { label: "--footage-closing CLI flag", test: (text) => text.includes("--footage-closing") },
  { label: "--narrative-arc CLI flag", test: (text) => text.includes("--narrative-arc") },
  { label: "recommendedLogoAction hygiene field", test: (text) => text.includes("recommendedLogoAction") },
  { label: "likelyOpaqueCard hygiene field", test: (text) => text.includes("likelyOpaqueCard") },
  { label: "cinemaRecommendation hygiene field", test: (text) => text.includes("cinemaRecommendation") },
  { label: "time_of_day lighting continuity rule", test: (text) => text.includes("time_of_day") },
  { label: "physical/state logic audit rule", test: (text) => /physical and state logic|physical\/state logic/i.test(text) },
  { label: "resolveAdaptiveStoryAxes helper", test: (text) => text.includes("resolveAdaptiveStoryAxes") },
  { label: "subject to preserve reference fidelity rule", test: (text) => text.includes("subject to preserve") && text.includes("firstFrame") },
  {
    label: "post-delivery optional suggestion guidance",
    test: (text) => text.toLowerCase().includes("post-delivery optional suggestion"),
  },
  { label: "timelineSummary ergonomics", test: (text) => text.includes("timelineSummary") },
  { label: "highlightSweep.direction RTL support", test: (text) => text.includes("highlightSweep.direction") && text.includes("right_to_left") },
  { label: "odometer digitHeightFactor & staggerPerDigit", test: (text) => text.includes("digitHeightFactor") && text.includes("staggerPerDigit") },
  { label: "48 kHz stereo loudness normalization", test: (text) => text.includes("normalizeLoudness") && /48\s*kHz|48000/.test(text) },
];

const VERIFY_RUNBOOK_REQUIRED = [
  "vita-mockup-3d-5.2.0.tgz",
  "v4-audio-media-voice.mjs",
  "v4-text-fx.mjs",
  "v4-core-contract.mjs",
  "v4-cli-pure-primitives.mjs",
  "v4-docs-audit.mjs",
  "v5-cinema-hybrid.mjs",
  "v51-tactile-macro.mjs",
  "v52-detemplate.mjs",
  "v52-render-speed.mjs",
  "v31-ui-analyzer.mjs",
  "v31-story-grammar.mjs",
];

async function run() {
  const contents = new Map();
  const failures = [];

  for (const relPath of AUDITED_FILES) {
    const absPath = path.join(REPO_ROOT, relPath);
    const text = await readFile(absPath, "utf8");
    assert.ok(text.trim().length > 0, `File is empty: ${relPath}`);
    contents.set(relPath, text);
  }

  for (const [relPath, text] of contents.entries()) {
    const lines = text.split(/\r?\n/);
    const collapsed = text.replace(/\s+/g, " ");
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.excludeFiles?.includes(relPath)) continue;
      if (rule.normalizeWhitespace) {
        const hit = collapsed.match(rule.regex);
        if (hit) {
          failures.push(`[FORBIDDEN] ${relPath}: matched ${rule.label} -> "${hit[0]}"`);
        }
        continue;
      }
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        if (rule.regex.test(line)) {
          failures.push(`[FORBIDDEN] ${relPath}:${i + 1}: matched ${rule.label} -> ${line.trim()}`);
        }
      }
    }

    if (relPath.endsWith(".md")) {
      let inFence = false;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        if (/^\s*```/.test(line)) {
          inFence = !inFence;
          continue;
        }
        if (inFence) continue;
        const outsideInlineCode = line.replace(/`[^`]*`/g, "");
        if (/[—–]/.test(outsideInlineCode) || / -- /.test(outsideInlineCode)) {
          failures.push(`[STYLE] ${relPath}:${i + 1}: contains long dash or spaced double hyphen in prose -> ${line.trim()}`);
        }
      }
    }
  }

  const agentGuideText = contents.get("AGENT_GUIDE.md") ?? "";
  if (agentGuideText.includes('"sourceUvRect"') || agentGuideText.includes('"tapRipple"')) {
    failures.push("[FORBIDDEN] AGENT_GUIDE.md must not include copy-paste uiPopout/tapRipple JSON snippets");
  }
  const recipesText = contents.get("assets/guides/recipes.md") ?? "";
  if (recipesText.includes('"schemaVersion"')) {
    failures.push("[FORBIDDEN] assets/guides/recipes.md must not include copy-paste JSON scene templates");
  }

  const agentGuideBytes = Buffer.byteLength(agentGuideText, "utf8");
  if (agentGuideBytes > 12000) {
    failures.push(`[SIZE] AGENT_GUIDE.md is ${agentGuideBytes} bytes (must be <= 12000 bytes so 1 sandbox cat never truncates it)`);
  }

  const combinedText = Array.from(contents.values()).join("\n");
  for (const marker of REQUIRED_DOC_SET_MARKERS) {
    if (!marker.test(combinedText)) {
      failures.push(`[MISSING] Doc set lacks required marker: ${marker.label}`);
    }
  }

  const verifyRunbook = contents.get(".agents/skills/verify-project/SKILL.md") ?? "";
  for (const token of VERIFY_RUNBOOK_REQUIRED) {
    if (!verifyRunbook.includes(token)) {
      failures.push(`[MISSING] .agents/skills/verify-project/SKILL.md lacks required token: ${token}`);
    }
  }
  if (!verifyRunbook.includes("'^package/assets/' + 'director/'")) {
    failures.push("[MISSING] .agents/skills/verify-project/SKILL.md lacks runtime tarball exclusion check for legacy assets dir");
  }

  if (failures.length > 0) {
    console.error(`v4-docs-audit FAILED (${failures.length} violation(s)):`);
    for (const msg of failures) {
      console.error(`  - ${msg}`);
    }
    process.exit(1);
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        auditedFiles: AUDITED_FILES.length,
        agentGuideBytes,
        forbiddenRulesChecked: FORBIDDEN_PATTERNS.length,
        requiredMarkersVerified: REQUIRED_DOC_SET_MARKERS.length,
        verifyRunbookTokensVerified: VERIFY_RUNBOOK_REQUIRED.length + 1,
      },
      null,
      2,
    ),
  );
}

run().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
