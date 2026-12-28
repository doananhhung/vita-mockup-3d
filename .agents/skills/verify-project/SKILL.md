---
name: verify-project
description: Verified 4-layer QA runbook for vita-mockup-3d v5.2.0 covering Static TypeScript checks, Rust and Node unit/integration suites (including v5.2.0 de-templating tests), isolated npm pack tarball smoke QA, and parallel worktree isolation using read-only node_modules/pkg junctions and per-task VITA_CACHE_DIR.
---

# Verify Project Runbook (`vita-mockup-3d` v5.2.0)

Run these 4 verification layers in order on Windows PowerShell 5.1 (use `;` and check `$LASTEXITCODE`; do not use `&&` or `||`). Always isolate temp outputs and render caches inside a task-scoped directory (`$TEMP_DIR`) and delete `$TEMP_DIR` completely before committing.

## Layer 1: Static & Build Verification

Verify strict TypeScript compilation (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) and fresh `dist/` output:

```powershell
npm run typecheck
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build:ts
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

Check modified TypeScript files for forbidden escapes (`any`, `as any`, `@ts-ignore`, `@ts-expect-error`, `eslint-disable`) before advancing.

## Layer 2: Rust & Node Unit / Integration Suites

Set an isolated render cache so tests never collide with other workers or dirty the repository root:

```powershell
$TEMP_DIR = Join-Path (Get-Location) ".tmp-verify"
New-Item -ItemType Directory -Force -Path "$TEMP_DIR\cache" | Out-Null
$env:VITA_CACHE_DIR = "$TEMP_DIR\cache"
```

Run Rust core tests (when Rust/WASM or geometry code is in scope) and Node verification suites:

```powershell
# Rust core suite (only required when core/ or bindings/ changed; safe to run anytime)
npm run test:rust

# v3.1 & v4.0.0 pure-primitive, audio, text FX, core contract, CLI, and docs audits
node test/v31-ui-analyzer.mjs
node test/v31-text-fx.mjs
node test/v31-fx-camera.mjs
node test/v31-integration.mjs
node test/v31-story-grammar.mjs
node test/v4-audio-media-voice.mjs
node test/v4-text-fx.mjs
node test/v4-core-contract.mjs
node test/v4-cli-pure-primitives.mjs
node test/v4-docs-audit.mjs
node test/v5-cinema-hybrid.mjs
node test/v51-tactile-macro.mjs
node test/v52-detemplate.mjs
node test/v52-render-speed.mjs
node test/v52-layout-popout3d.mjs
```

Every test script must exit `0` with zero skipped or weakened assertions.

## Layer 3: Package Tarball Smoke QA (`npm pack`)

Verify the published tarball ships all required runtime artifacts and leaks zero test fixtures, caches, legacy preset directories, or internal agent files:

1. **Pack into `$TEMP_DIR` and inspect contents:**
   Note for junctioned worktrees: `npm pack` (`npm-packlist`) skips directory junctions/symlinks, so if `pkg/` is a Windows junction in an isolated worktree, stage a clean read-only copy of the package files with `pkg/` copied as a real directory inside `$TEMP_DIR\pack-stage` and run `npm pack` there (never replace the worktree's `pkg/` junction).
   ```powershell
   npm pack --pack-destination "$TEMP_DIR"
   $tgz = Join-Path $TEMP_DIR "vita-mockup-3d-5.2.0.tgz"
   $entries = tar -tzf $tgz
   $entries
   $legacyAssets = '^package/assets/' + 'director/'
   $forbidden = @('^package/test/', '\.tmp-', '\.cache', 'greensm-assets', '^\.agents/', $legacyAssets)
   $leaks = $entries | Where-Object { $e = $_; $forbidden | Where-Object { $e -match $_ } }
   if ($leaks) { throw "Forbidden tarball entries found: $($leaks -join ', ')" }
   ```
   Confirm the listing includes `package/dist/`, `package/pkg/`, `package/assets/`, `package/skills/`, `package/AGENT_GUIDE.md`, and `package/llms.txt`, and contains ZERO entries matching `test/`, `.tmp-`, `.cache`, `greensm-assets`, `.agents/`, or the removed legacy assets directory (`^package/assets/` + `director/`).
2. **Install into an isolated smoke directory and invoke CLI commands:**
   `@napi-rs/canvas` is an optional peer dependency loaded via `NODE_PATH` in sandboxed installs. In restricted sandboxes (`EALLOWREMOTE`), always download release tarballs with `curl` first and install the local `.tgz` (never bare `npm install https://...`).
   ```powershell
   $smokeDir = Join-Path $TEMP_DIR "pkg-smoke"
   New-Item -ItemType Directory -Force -Path $smokeDir | Out-Null
   Set-Location $smokeDir
   npm init -y | Out-Null
   npm install --offline --no-audit --no-fund $tgz
   $env:NODE_PATH = "<primary-checkout>\node_modules"

   npx --no-install vita-mockup-3d preflight
   npx --no-install vita-mockup-3d devices
   npx --no-install vita-mockup-3d grammars
   npx --no-install vita-mockup-3d schema
   ```
   All 4 CLI commands must exit `0` and emit valid output (`preflight` reports `"ok": true`).

## Layer 4: Parallel Worktree Isolation Discipline

When running multiple workers concurrently on git worktrees:

| Resource | Rule | Reason |
| :--- | :--- | :--- |
| `node_modules/` and `pkg/` | Provisioned as read-only directory junctions (`mklink /J`) pointing to the verified base checkout. Never run `npm install` or mutate files inside them. | Avoids duplicate multi-hundred-MB installs and prevents parallel workers from corrupting shared WASM/npm artifacts. |
| Render & Step-1/Step-2 caches | Always set `$env:VITA_CACHE_DIR = "<worktree>\.tmp-<TASK_ID>\cache"` before running tests or renders. | Prevents concurrent LRU eviction races or cache-file lock contention across worktrees. |
| Scratch files & tarballs | Write all temporary clips, heatmaps, smoke installs, and `.tgz` packs inside `<worktree>\.tmp-<TASK_ID>`, then remove the entire directory before `git commit`. | Guarantees a clean working tree and prevents accidental leakage into commits or tarballs. |
| Git staging | Stage only explicitly assigned files (`git add <explicit paths>`), verify `git status --short` and `git diff --cached --stat`, and never run `git push` from an isolated worker. | Enforces strict file-scope ownership across parallel branches. |
