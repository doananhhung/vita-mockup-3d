# Dream Sandbox | vita-mockup-3d from npm

Use this workflow for an existing scene and its assets. Keep user-provided scenes unchanged unless the brief requests an edit. Use one private working directory per project. Node 20+, FFmpeg and ffprobe must be on PATH.

## 1. Install in the project

Unpack the input into a fresh directory under /workspace. Change to the directory containing scene.json and assets. Never install in /workspace. Record parent package.json and lockfile hashes and sorted names of top-level node_modules before installation and again after handoff. Use a new npm cache. Stop on failed checks. These examples use Bash.

```bash
set -euo pipefail
test -f scene.json && test -d assets || exit 1
test "$(pwd -P)" != /workspace
if [ ! -e package.json ]; then
  printf '%s\n' '{"name":"render-job","private":true}' > package.json
fi
test "$(npm prefix)" = "$(pwd -P)"
export npm_config_registry=https://registry.npmjs.org/
export npm_config_cache="$(mktemp -d)"
npm install vita-mockup-3d@rc --ignore-scripts --no-audit --no-fund --workspaces=false
npm ls vita-mockup-3d --workspaces=false
```

## 2. Verify the installed build

The rc tag can move. Keep the lockfile. Call getBuildInfo with await. Stringifying the pending Promise gives {} even when Node exits successfully. If you see {}, correct that call in the same folder, then check the result before continuing.

Save the entire JavaScript block below as verify-build.mjs in the project folder. Include this file in the logs. For release acceptance, set VITA_EXPECTED_FINGERPRINT and VITA_EXPECTED_INTEGRITY from the trusted release record. For normal use leave them unset: the values are printed, and you keep the lockfile. For sequence/v1 see [sequence.md](sequence.md).

```js
const expectedVersion = process.env.VITA_EXPECTED_VERSION;
const expectedFingerprint = process.env.VITA_EXPECTED_FINGERPRINT;
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { getBuildInfo } from 'vita-mockup-3d';
const meta = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages['node_modules/vita-mockup-3d'];
const build = await getBuildInfo();
console.log(JSON.stringify({build, resolved: meta.resolved, integrity: meta.integrity}));
if (expectedVersion) assert.equal(build.version, expectedVersion);
if (expectedFingerprint) assert.equal(build.fingerprint, expectedFingerprint);
assert.equal(meta.version, build.version);
assert.equal(meta.resolved, 'https://registry.npmjs.org/vita-mockup-3d/-/vita-mockup-3d-' + build.version + '.tgz');
if (process.env.VITA_EXPECTED_INTEGRITY) assert.equal(meta.integrity, process.env.VITA_EXPECTED_INTEGRITY);
console.log('Verified version, fingerprint, registry and integrity');
```

Run the saved file once in the same directory. Require exit code zero and the verification message.

```bash
node verify-build.mjs
```

If the version differs, report it. Do not switch renderers or tags. Test Canvas with node -p "require.resolve('@napi-rs/canvas')". If missing and needed, install @napi-rs/canvas@1.0.13 with the same project flags and log it.

## 3. Render once and return an editable project

Use the installed CLI from the same directory. For a cold run do not render a preview first. Read the JSON from validate, including displayRisks. Report any risk that remains. Do not skip critique.

```bash
CLI=node_modules/vita-mockup-3d/dist/cli.js
node "$CLI" devices
node "$CLI" guide creative-direction   # new ads only
node "$CLI" guide storytelling-and-copy
node "$CLI" validate scene.json --critique
node "$CLI" render --scene scene.json --out output.mp4
node "$CLI" handoff scene.json --out editable
ffprobe -v error -show_format -show_streams -of json output.mp4
sha256sum scene.json assets/* output.mp4
```

Review the first and last visible UI and frames around state changes in the MP4. Check labels against the selection and check that camera openings or captions do not obscure key controls. Record sampled timestamps. If there are no added captions, say so. Do not edit an acceptance fixture to hide a warning.

Return output.mp4, the full editable directory, package-lock.json and logs in one ZIP. Record architecture, tool versions, UTC start/end, exact commands, exit codes, stdout/stderr, timing per step and the parent comparison. Include any failed attempts. Exclude caches, node_modules, credentials and environment dumps. To reopen a published project, follow editable/README.txt using the exact version in manifest.json.
