export { resolveRuntimeConfig, type RuntimeConfig } from "./config.js";
export {
  DEFAULT_DEVICE_ID,
  deviceMetaSchema,
  sceneConfigSchema,
  SceneValidationError,
  validateScene,
  type DeviceMeta,
  type MotionKeyframe,
  type SceneConfig,
  type SceneConfigInput,
} from "./schema.js";
export { inspectMedia, type MediaInfo } from "./media.js";
export {
  computePass1CacheKey,
  Pass1Cache,
  type CachedPass1Frame,
} from "./cache.js";
export {
  computeFramePose,
  listDevices,
  listEnvPresets,
  preflight,
  renderContactSheet,
  renderPreview,
  renderVideo,
  type FramePosePayload,
  type PreflightReport,
  type RenderContactSheetOptions,
  type RenderContactSheetResult,
  type RenderPreviewOptions,
  type RenderPreviewResult,
  type RenderVideoOptions,
  type RenderVideoResult,
} from "./renderer.js";
export {
  runBenchmark,
  type BenchmarkAnisoAbMetrics,
  type BenchmarkRunMetrics,
  type RunBenchmarkOptions,
  type RunBenchmarkResult,
} from "./bench.js";
