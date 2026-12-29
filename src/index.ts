export { resolveRuntimeConfig, type RuntimeConfig } from "./config.js";
export {
  computeReferenceScale,
  getLightingPreset,
  getTypographyPreset,
  LIGHTING_PRESETS,
  listLightingPresets,
  listMotionPresets,
  listTypographyPresets,
  resolveFocusZoomTarget,
  resolveFramingOffset,
  resolveFramingViewport,
  resolveViewportTransform,
  SHOT_MOTION_PRESETS,
  TYPOGRAPHY_PRESETS,
  type FramingPresetId,
  type LightingPresetDefinition,
  type LightingPresetId,
  type ShotMotionPresetId,
  type SphericalLightSpec,
  type TypographyPresetDefinition,
  type TypographyPresetId,
  type TypographyRoleDefaults,
} from "./scene/presets.js";
export {
  anySceneConfigSchema,
  applyBeatSyncToShotFrames,
  audioV2Schema,
  backgroundV2Schema,
  beatSyncSchema,
  DEFAULT_DEVICE_ID,
  deviceMetaSchema,
  edgeScrimSchema,
  normalizeScene,
  overlayButtonShapeSchema,
  momentSchema,
  overlaySchema,
  purposeSchema,
  recordingSchema,
  safeZonePresetSchema,
  sceneConfigSchema,
  SceneValidationError,
  sceneConfigV2Schema,
  typographyPresetIdSchema,
  validateScene,
  validateSceneAny,
  type AmbientOrbConfig,
  type AnySceneConfig,
  type AnySceneConfigInput,
  type AudioConfigV2,
  type BackgroundConfigV2,
  type BeatSyncConfig,
  type CalloutConfig,
  type CounterConfig,
  type DeviceLayerConfig,
  type DeviceMeta,
  type DonutChartConfig,
  type DonutSliceConfig,
  type EasingId,
  type EdgeScrimConfig,
  type LightingConfigV2,
  type MotionKeyframe,
  type NormalizedTimeline,
  type OverlayAnchorConfig,
  type OverlayAnimationId,
  type OverlayButtonShape,
  type OverlayConfig,
  type OverlayGlowConfig,
  type OverlayKeyframe2D,
  type OverlayKind,
  type OverlaySlotId,
  type ResolvedDeviceLayer,
  type ResolvedLightingConfig,
  type ResolvedOverlay,
  type ResolvedShot,
  type ResolvedTransition,
  type SafeZonePresetId,
  type ScalarKeyframe,
  type SceneConfig,
  type SceneConfigInput,
  type SceneConfigV2,
  type SceneConfigV2Input,
  type ScreenSegmentConfig,
  type SfxTrackConfig,
  type ShotConfig,
  type ShotKind,
  type ShotTransitionType,
  type VideoPurpose,
  type ViewportPlacementConfig,
} from "./scene/schema.js";
export {
  fitClip,
  mapOutputFrame,
  resolveClipRange,
  screenTextureSize,
  sourceIndexAt,
  type ClipFitMode,
  type ClipFrameChoice,
  type ClipRange,
  type ClipRangeOptions,
  type ClipTimeline,
  type Rect,
  type RenderWarning,
  type RenderWarningCode,
  type ScreenFit,
  type Size,
} from "./media/clip.js";
export {
  applyAmbientOrbsRgb24,
  applyBoxBlurRgb24,
  applyBoxBlurRgba,
  applyOpticalBlurRgba,
  blendRgbaWithOpacityOverRgb24,
  blendRgbaWithOpacityOverRgba,
  evaluateScalarKeyframes,
  renderBackgroundFrameRgb24,
  renderBackgroundFrameRgba,
  renderGraphicBackgroundRgb24,
  renderGraphicBackgroundRgba,
} from "./render/blur.js";
export {
  blendRgbaOverRgb24,
  blendRgbaOverRgba,
  computeOverlayAnimState,
  createOverlayMeasurer,
  createOverlaySession,
  evaluateOverlayKeyframes2D,
  formatCounterValue,
  getOverlaySlotBounds,
  getSafeZoneRects,
  measureOverlayRectsAtTime,
  parseInlineRichText,
  probeCanvasSupport,
  validateOverlayAssets,
  type CanvasSupportReport,
  type MeasuredOverlayPlacement,
  type OverlayAnimState,
  type OverlayMeasurer,
  type OverlaySession,
  type PixelRect,
  type RichTextSpan,
  type SafeZoneLayout,
} from "./render/overlay.js";
export {
  buildAudioFilterGraph,
  inspectAudioStream,
  validateSceneAudioInputs,
  type AudioFilterGraphResult,
  type AudioStreamInfo,
} from "./media/audio.js";
export {
  buildShotTransitionFilter,
  createInlineStep3Compositor,
  hasStep3Work,
  runStep3FromStep2File,
  type InlineStep3Compositor,
  type Step3FromFileParams,
  type Step3RunResult,
} from "./render/step3.js";
export {
  buildScreenDecodeArgs,
  decodeBackgroundImageRgb24,
  inspectMedia,
  openScreenDecodePipe,
  remuxStep2Video,
  type DecodedFrameStream,
  type MediaInfo,
  type ScreenDecodeSegmentOptions,
} from "./media/ffmpeg.js";
export {
  computeDeviceStep1CacheKey,
  computePass1CacheKey,
  computeShotStep1CacheKey,
  computeStep2CacheKey,
  enforceSharedCacheDiskBudget,
  Pass1Cache,
  Step2Cache,
  type CachedPass1Frame,
  type FileFingerprint,
} from "./render/cache.js";
export {
  computeDeviceFramePose,
  computeFramePose,
  checkMoments,
  computeShotFramePose,
  listDevices,
  listEnvPresets,
  preflight,
  projectSceneCheckpoints,
  renderContactSheet,
  renderPreview,
  renderVideo,
  type FramePosePayload,
  type PreflightReport,
  type ProjectedCheckpoint,
  type RenderContactSheetOptions,
  type RenderContactSheetResult,
  type RenderPreviewOptions,
  type RenderPreviewResult,
  type RenderVideoOptions,
  type RenderVideoResult,
} from "./render/renderer.js";
export { hashRecording, type IssueFix, type MomentIssue, type MomentIssueCode, type MomentReport, type MomentSighting } from "./director/moments.js";
export { type KeyMoment, type LeftOutMoment } from "./director/key-moments.js";
export { type SceneTiming } from "./director/timing.js";
export { analyzeRecording, type AnalyzeRecordingOptions, type OmittedEvent, type RecordingAnalysis, type RecordingEvent, type RecordingRegion } from "./director/recording.js";
export { confirmRecordings, reviewMoments, swapRecording, type MomentMatch, type ReviewMomentsResult, type SwapRecordingResult } from "./director/swap.js";
export {
  APPROVAL_PARTS, handoffScene, approveScene, compareWithApproval, isApproval, keepApprovedFiles, parseApprovalParts, restoreApproved,
  type ApprovalAllowance, type ApprovalChange, type ApprovalPart, type ApprovalReport, type RestoredScene, type SceneApproval,
} from "./director/approved.js";
export { adBriefSchema, directAd, draftBrief, draftFromRecording, type AdBrief, type AdBriefInput, type DirectAdOptions, type DirectAdResult, type DirectorDecision } from "./director/direct.js";
export { improveScene, type ImproveRound, type ImproveSceneOptions, type ImproveSceneResult } from "./director/improve.js";
export { reformatScene, type ReformatOptions, type ReformatResult } from "./director/reformat.js";
export { renderFinal, type Acceptance, type RenderFinalOptions, type RenderFinalResult } from "./director/final.js";
export { ASPECT_RESOLUTIONS } from "./director/guide.js";
export { getBuildInfo, type BuildInfo } from "./build-info.js";
export { cutOut, type CutOutOptions } from "./media/cutout.js";
export {
  composeSceneBlueprint,
  getCompactSchemaReference,
  getRecipeTemplate,
  listGuideTopics,
  listPacingBlueprints,
  listRecipeTemplates,
  listThemePresets,
  readGuideTopic,
  type AspectRatioId,
  type GuideTopicId,
  type GuideTopicSummary,
  type PacingBlueprintId,
  type PacingBlueprintSummary,
  type RecipeId,
  type RecipeTemplateSummary,
  type SchemaSectionId,
  type ThemePresetDefinition,
  type ThemePresetId,
} from "./director/guide.js";
export {
  analyzeReferenceVideo,
  compareVideos,
  computeFrameDiffMetrics,
  diffScenes,
  probeSceneFrame,
  type AnalyzeReferenceOptions,
  type AnalyzeReferenceReport,
  type ComparePairMetrics,
  type CompareVideosOptions,
  type CompareVideosReport,
  type InvalidationLevel,
  type ProbeOverlaySummary,
  type ProbeSceneOptions,
  type ProbeSceneReport,
  type ReferenceSceneSegment,
  type SceneDiffOverlayEntry,
  type SceneDiffReport,
  type SceneDiffShotEntry,
} from "./director/visual.js";
export {
  computeWcagContrastRatio,
  critiqueScene,
  sampleBackgroundLuminanceAndRgb,
  type CritiqueIssue,
  type CritiqueIssueCode,
  type CritiqueReport,
  type CritiqueSceneOptions,
} from "./director/critique.js";
export {
  runBenchmark,
  runBenchmarkV2,
  type BenchmarkAnisoAbMetrics,
  type BenchmarkRunMetrics,
  type RunBenchmarkOptions,
  type RunBenchmarkResult,
  type RunBenchmarkV2Options,
  type RunBenchmarkV2Result,
} from "./bench.js";
export { project } from "./project/index.js";
export { validateProjectScene } from "./project/validate.js";
export type { ProjectAPI, Command as ProjectCommand, Rules as ProjectRules, Result as ProjectResult } from "./project/contract.js";
export {sequenceSchema,type SequenceInput,type Sequence} from "./sequence/schema.js";
export {renderSequence,type SequenceOptions} from "./sequence/render.js";
export {saveSequence,openSequence,type Finding} from "./sequence/project.js";
export {auditSequence,auditRender,validateSequence,type AuditBrief} from "./sequence/audit.js";

export {verifyDelivery,writeReceipt,readReceipt,type DeliveryRecord,type DeliveryCheck} from "./sequence/delivery.js";
export {previewSequence,reviewVideo} from "./sequence/review.js";
export {deliverSequence,type DeliverOptions} from "./sequence/agent.js";
export {inspectOutput,type QualityPolicy} from "./sequence/quality.js";

export { renderShowcase, ShowcaseError, type CardIssue, type ShowcaseResult } from "./showcase/index.js";
export { showcaseSchema, type ShowcaseInput, type ShowcaseOptions } from "./showcase/schema.js";
