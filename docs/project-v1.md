# Hybrid projects (experimental)

Use this interface when a creator will compare concepts, revise a chosen version or reopen work. Use a dedicated local workspace per creator. The host controls access, resource limits and authorisation. Treat project files and bundles as trusted local data. Do not import third-party bundles or expose this CLI as a service.

## A first draft

Put a screenshot named app.png in an existing work directory. Run this from an ESM consumer with the package, Canvas and FFmpeg installed.

~~~js
import { project } from "vita-mockup-3d";

async function send(requestId, request) {
  const reply = await project.execute(
    { api: "project/v1", project: "launch", requestId, request },
    { root: "./work" }
  );
  if (reply.status !== "ok") throw Error(JSON.stringify(reply.problems));
  for (const warning of reply.warnings) console.warn(warning);
  return reply.result;
}

await send("check", { action: "check", needs: ["core", "decode", "text", "encode"] });
const scene = {
  schemaVersion: "2.0", purpose: "brand", resolution: { width: 480, height: 600 }, fps: 30,
  background: { type: "solid", rgb: [237, 242, 249] },
  shots: [{ id: "app", durationSec: 2, screenSegment: { path: "app.png" },
    motion: { preset: "gentle_float", yawStartDeg: -8, yawEndDeg: 10 } }]
};
const rules = { output: { kind: "mp4", ...scene.resolution, fps: 30,
  timing: { exactFrames: 60 }, audio: "silent" } };
const version = await send("plan", {
  action: "concept", version: "a", idea: "Introduce the app screen",
  plan: { mode: "scene", scene }, rules
});
await send("draft", {
  action: "render", version: version.version, quality: "draft", outputPath: "draft.mp4"
});
~~~

The CLI takes the same JSON envelope as the first argument of execute. Use
`vita-mockup-3d project --root ./work --request request.json`.
Read one JSON reply. Exit codes are 0 for ok, 2 for needs_input, 3 for blocked and 1 for failed. Use a new requestId for a changed request. Keep paths relative to root, avoid links and use a fresh output filename. The returned scenePath points to a version manifest containing a scene property.

## Decisions the agent owns

- With a vague prompt, choose one idea and use a brief or scene. With precise instructions, supply the scene directly. For a recording, use real timestamps and rectangles. Set the output timing to either exactFrames or maxFrames. Brief retiming only handles a simple graphic intro, labelled device shots and an endcard. If the constraints conflict, show the user the conflicting values.
- For different stories, create separate concepts. For different camera moves, derive variants from the same parent using a shot change and camera@shotId. Compare actual renders.
- To replace a CTA, derive a revision with allow set to ["copy@cta"], changes set to [{"op":"copy","overlayId":"cta","text":"Try now"}] and the complete updated rules if the original rules locked this CTA. Keep all unrelated constraints. Use the actual overlay ID.
- For recording moments, inspect, look at the returned sheet, resolve issues, then confirm using its reviewHash. For a still, use render with quality preview and an explicit frame. Never treat a successful check, review or render as creator approval. Send approve with sceneHash only after an explicit creator decision.
- For final output, use quality final. Read warnings and watch the result. Drafts can use smaller dimensions. Technical checks cannot judge whether an ad is convincing.
- Bundle a version and its ancestors into a new directory. Include only assets authorised for transfer. Restore into a fresh workspace on the same build. Review and approve again after restore. Keep the original workspace for the approval history.

The exported ProjectCommand, ProjectRules and ProjectResult types describe all requests. validateProjectScene checks timing and structural constraints. It does not decode media or assess pixels. check reports dependencies detected by preflight. Render a sample before accepting a new environment.
