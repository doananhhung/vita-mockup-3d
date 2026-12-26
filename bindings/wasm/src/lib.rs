//! Thin wasm-bindgen bridge exposing Vita Mockup Core Pass 1 & Pass 2 to Node.js.

use std::cell::RefCell;
use std::sync::Arc;

use glam::{Quat, Vec3};
use serde::{Deserialize, Serialize};
use vita_mockup_core::pass2::{
    ScreenRedactRect, apply_screen_fx_rgb24, build_background_buffer,
    composite_pass2_from_bg_cache, composite_pass2_with_bg,
};
use vita_mockup_core::{
    BackgroundSpec, Camera, Environment, EnvironmentMap, Geometry, Light, Material, MaterialMode,
    Model, Node, NodeId, Pass1Config, Pass1Frame, Pass2Config, Rgb, Scene, ScreenProjection,
    Texture, ToneMapping, apply_material_mode, render_pass1,
};
use wasm_bindgen::prelude::*;

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SphericalLightDto {
    role: String,
    kind: String,
    azimuth_deg: f32,
    elevation_deg: f32,
    distance: f32,
    color_rgb: [u8; 3],
    intensity: f32,
    #[serde(default)]
    angle_deg: Option<f32>,
    #[serde(default)]
    softness: Option<f32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SceneSetupDto {
    width: u32,
    height: u32,
    msaa_samples: u8,
    tile_size: usize,
    exposure: f32,
    tone_mapping: String,
    material_mode: MaterialMode,
    shadow_mode: String,
    shadow_opacity: f32,
    env_intensity: f32,
    env_rotation_deg: f32,
    #[serde(default = "default_spot_intensity")]
    spot_intensity: f32,
    #[serde(default)]
    custom_lights: Option<Vec<SphericalLightDto>>,
}

fn default_spot_intensity() -> f32 {
    0.32
}

const DEFAULT_SPOT_ANGLE_DEG: f32 = 20.0;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FramePoseDto {
    device_position: [f32; 3],
    device_rotation_deg: [f32; 3],
    device_scale: f32,
    camera_position: [f32; 3],
    camera_target: [f32; 3],
    camera_fov_deg: f32,
    shadow_offset_y: Option<f32>,
    shadow_scale: Option<f32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Pass1MetaDto {
    frame_width: u32,
    frame_height: u32,
    bbox_x: u32,
    bbox_y: u32,
    bbox_w: u32,
    bbox_h: u32,
    screens: Vec<ScreenProjection>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pass2ParamsDto {
    aniso_max_taps: f32,
    glass_reflection_intensity: f32,
    background: BackgroundSpec,
    rgba_output: bool,
    #[serde(default)]
    screen_dim: f32,
    #[serde(default)]
    screen_blur_px: f32,
    #[serde(default)]
    screen_redact_rects: Vec<ScreenRedactRect>,
    #[serde(default)]
    screen_scrim_opacity: f32,
    #[serde(default)]
    screen_scrim_rgb: [u8; 3],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pass1MetaIn {
    frame_width: u32,
    frame_height: u32,
    bbox_x: u32,
    bbox_y: u32,
    bbox_w: u32,
    bbox_h: u32,
    screens: Vec<ScreenProjection>,
}

#[wasm_bindgen]
pub struct WasmPass1Result {
    inner: Pass1Frame,
    meta_json: String,
}

#[wasm_bindgen]
impl WasmPass1Result {
    #[wasm_bindgen(getter)]
    pub fn meta_json(&self) -> String {
        self.meta_json.clone()
    }

    pub fn body_rgba(&self) -> Vec<u8> {
        self.inner.body_rgba.clone()
    }

    pub fn screen_alpha(&self) -> Vec<u8> {
        self.inner.screen_alpha.clone()
    }

    pub fn glass_spec(&self) -> Vec<u8> {
        self.inner.glass_spec.clone()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ShadowModeKind {
    Floating,
    Floor,
    None,
}

struct CachedPreparedScene {
    setup_key: String,
    scene: Scene,
    root_node: NodeId,
    screen_node: Option<NodeId>,
    shadow_node: Option<NodeId>,
    shadow_mode: ShadowModeKind,
}

/// Stateful renderer session holding the decoded `.glb` model, `.hdr` environment map,
/// pre-baked floating shadow texture, and reusable prepared `Scene` across frames.
#[wasm_bindgen]
pub struct MockupSession {
    model: Model,
    env_map: Option<Arc<EnvironmentMap>>,
    floating_shadow_tex: Texture,
    cached: RefCell<Option<CachedPreparedScene>>,
}

impl MockupSession {
    fn ensure_prepared_scene<'a>(
        &self,
        cache_slot: &'a mut Option<CachedPreparedScene>,
        setup_json: &str,
        setup: &SceneSetupDto,
    ) -> Result<&'a mut CachedPreparedScene, JsValue> {
        if cache_slot.as_ref().is_none_or(|c| c.setup_key != setup_json) {
            *cache_slot = Some(build_prepared_scene(
                &self.model,
                &self.env_map,
                &self.floating_shadow_tex,
                setup_json,
                setup,
            )?);
        }
        cache_slot
            .as_mut()
            .ok_or_else(|| JsValue::from_str("Missing prepared scene"))
    }
}

#[wasm_bindgen]
impl MockupSession {
    /// Parses the `.glb` device model and optional `.hdr` studio environment once.
    #[wasm_bindgen(constructor)]
    pub fn new(glb_bytes: &[u8], hdr_bytes: Option<Vec<u8>>) -> Result<MockupSession, JsValue> {
        let model = Model::from_gltf(glb_bytes)
            .map_err(|e| JsValue::from_str(&format!("Failed to load GLB model: {e}")))?;
        let env_map = match hdr_bytes {
            Some(bytes) if !bytes.is_empty() => {
                let map = EnvironmentMap::decode(&bytes)
                    .map_err(|e| JsValue::from_str(&format!("Failed to decode HDR map: {e}")))?;
                Some(Arc::new(map))
            }
            _ => None,
        };
        Ok(Self {
            model,
            env_map,
            floating_shadow_tex: build_floating_shadow_texture(),
            cached: RefCell::new(None),
        })
    }

    /// Renders Pass 1 for a single frame pose, reusing the prepared `Scene` whenever `setup_json`
    /// matches the previous frame.
    pub fn render_pass1_frame(
        &self,
        setup_json: &str,
        pose_json: &str,
    ) -> Result<WasmPass1Result, JsValue> {
        let setup: SceneSetupDto = serde_json::from_str(setup_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid setup JSON: {e}")))?;
        let pose: FramePoseDto = serde_json::from_str(pose_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid pose JSON: {e}")))?;
        let tone_mapping = parse_tone_mapping(&setup.tone_mapping)?;

        let mut cache_slot = self.cached.borrow_mut();
        let prepared = self.ensure_prepared_scene(&mut cache_slot, setup_json, &setup)?;
        apply_frame_transforms(prepared, &pose);

        let camera = Camera::perspective(pose.camera_fov_deg)
            .at(pose.camera_position[0], pose.camera_position[1], pose.camera_position[2])
            .look_at(Vec3::from(pose.camera_target));
        let config = Pass1Config {
            width: setup.width,
            height: setup.height,
            msaa_samples: setup.msaa_samples,
            tile_size: setup.tile_size,
            exposure: setup.exposure,
            tone_mapping,
        };
        serialize_pass1_result(render_pass1(&prepared.scene, &camera, prepared.screen_node, &config))
    }
}

fn parse_tone_mapping(raw: &str) -> Result<ToneMapping, JsValue> {
    match raw.to_lowercase().as_str() {
        "aces" => Ok(ToneMapping::Aces),
        "neutral" => Ok(ToneMapping::Neutral),
        "linear" => Ok(ToneMapping::Linear),
        other => Err(JsValue::from_str(&format!(
            "Unsupported toneMapping '{other}'; expected 'aces', 'neutral', or 'linear'"
        ))),
    }
}

fn parse_shadow_mode(raw: &str) -> Result<ShadowModeKind, JsValue> {
    match raw.to_lowercase().as_str() {
        "floating" => Ok(ShadowModeKind::Floating),
        "floor" => Ok(ShadowModeKind::Floor),
        "none" => Ok(ShadowModeKind::None),
        other => Err(JsValue::from_str(&format!(
            "Unsupported shadowMode '{other}'; expected 'floating', 'floor', or 'none'"
        ))),
    }
}

fn build_prepared_scene(
    model: &Model,
    env_map: &Option<Arc<EnvironmentMap>>,
    floating_shadow_tex: &Texture,
    setup_key: &str,
    setup: &SceneSetupDto,
) -> Result<CachedPreparedScene, JsValue> {
    let shadow_mode = parse_shadow_mode(&setup.shadow_mode)?;
    let env = match env_map {
        Some(map) => Environment::Map {
            map: Arc::clone(map),
            intensity: setup.env_intensity,
            rotation: setup.env_rotation_deg.to_radians(),
        },
        None => Environment::studio(),
    };

    let mut scene = Scene::new().environment(env);
    let inst = model.add_to(&mut scene, None);
    let screen_node = apply_material_mode(&mut scene, setup.material_mode);
    let use_floor_shadow = shadow_mode == ShadowModeKind::Floor;

    if let Some(lights) = &setup.custom_lights {
        add_spherical_lights(&mut scene, lights, use_floor_shadow)?;
    } else {
        add_legacy_v1_lights(&mut scene, setup.spot_intensity, use_floor_shadow);
    }

    let shadow_node = add_shadow_node(&mut scene, shadow_mode, setup.shadow_opacity, floating_shadow_tex);
    Ok(CachedPreparedScene {
        setup_key: setup_key.to_string(),
        scene,
        root_node: inst.root,
        screen_node,
        shadow_node,
        shadow_mode,
    })
}

fn add_shadow_node(
    scene: &mut Scene,
    mode: ShadowModeKind,
    opacity: f32,
    floating_shadow_tex: &Texture,
) -> Option<NodeId> {
    if opacity <= 0.0 {
        return None;
    }
    let clamped = opacity.clamp(0.0, 1.0);
    match mode {
        ShadowModeKind::Floor => Some(scene.add(
            Node::mesh(Geometry::floor(1.2, 1.2), Material::shadow_catcher(clamped))
                .at(0.0, -0.095, 0.0),
        )),
        ShadowModeKind::Floating => Some(add_baked_soft_shadow_plane(
            scene,
            floating_shadow_tex.clone(),
            clamped,
        )),
        ShadowModeKind::None => None,
    }
}

fn apply_frame_transforms(prepared: &mut CachedPreparedScene, pose: &FramePoseDto) {
    let rot = Quat::from_euler(
        glam::EulerRot::YXZ,
        pose.device_rotation_deg[1].to_radians(),
        pose.device_rotation_deg[0].to_radians(),
        pose.device_rotation_deg[2].to_radians(),
    );
    prepared.scene[prepared.root_node].position = Vec3::from(pose.device_position);
    prepared.scene[prepared.root_node].rotation = rot;
    prepared.scene[prepared.root_node].scale = Vec3::splat(pose.device_scale);

    let Some(shadow_id) = prepared.shadow_node else {
        return;
    };
    match prepared.shadow_mode {
        ShadowModeKind::Floor => {
            prepared.scene[shadow_id].position = Vec3::new(0.0, pose.shadow_offset_y.unwrap_or(-0.095), 0.0);
            prepared.scene[shadow_id].scale = Vec3::ONE;
        }
        ShadowModeKind::Floating => {
            let s = pose.shadow_scale.unwrap_or(1.0).max(0.2);
            prepared.scene[shadow_id].position = Vec3::new(
                pose.device_position[0],
                pose.shadow_offset_y.unwrap_or(-0.105),
                pose.device_position[2] - 0.008,
            );
            prepared.scene[shadow_id].scale = Vec3::new(s, 1.0, s);
        }
        ShadowModeKind::None => {}
    }
}

fn serialize_pass1_result(frame: Pass1Frame) -> Result<WasmPass1Result, JsValue> {
    let meta = Pass1MetaDto {
        frame_width: frame.frame_width,
        frame_height: frame.frame_height,
        bbox_x: frame.bbox.x,
        bbox_y: frame.bbox.y,
        bbox_w: frame.bbox.w,
        bbox_h: frame.bbox.h,
        screens: frame.screens.clone(),
    };
    let meta_json = serde_json::to_string(&meta)
        .map_err(|e| JsValue::from_str(&format!("Failed to serialize Pass 1 meta: {e}")))?;
    Ok(WasmPass1Result { inner: frame, meta_json })
}

fn build_pass1_frame(meta: Pass1MetaIn, body_rgba: &[u8], screen_alpha: &[u8], glass_spec: &[u8]) -> Pass1Frame {
    Pass1Frame {
        frame_width: meta.frame_width,
        frame_height: meta.frame_height,
        bbox: vita_mockup_core::Bbox { x: meta.bbox_x, y: meta.bbox_y, w: meta.bbox_w, h: meta.bbox_h },
        body_rgba: body_rgba.to_vec(),
        screen_alpha: screen_alpha.to_vec(),
        glass_spec: glass_spec.to_vec(),
        screens: meta.screens,
    }
}

fn validate_screen_dim(raw: f32) -> Result<f32, JsValue> {
    if !raw.is_finite() {
        return Err(JsValue::from_str("Invalid screenDim: must be a finite number"));
    }
    Ok(raw.clamp(0.0, 1.0))
}

fn validate_screen_blur_px(raw: f32) -> Result<f32, JsValue> {
    if !raw.is_finite() {
        return Err(JsValue::from_str("Invalid screenBlurPx: must be a finite number"));
    }
    Ok(raw.max(0.0))
}

fn validate_screen_scrim_opacity(raw: f32) -> Result<f32, JsValue> {
    if !raw.is_finite() {
        return Err(JsValue::from_str("Invalid screenScrimOpacity: must be a finite number"));
    }
    Ok(raw.clamp(0.0, 1.0))
}

fn composite_pass2_common(
    meta_json: &str,
    body_rgba: &[u8],
    screen_alpha: &[u8],
    glass_spec: &[u8],
    screen_rgb: Option<Vec<u8>>,
    screen_width: u32,
    screen_height: u32,
    bg_rgb: Option<Vec<u8>>,
    params_json: &str,
) -> Result<Vec<u8>, JsValue> {
    let meta: Pass1MetaIn = serde_json::from_str(meta_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid Pass 1 meta JSON: {e}")))?;
    let params: Pass2ParamsDto = serde_json::from_str(params_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid Pass 2 params JSON: {e}")))?;
    let screen_dim = validate_screen_dim(params.screen_dim)?;
    let screen_blur_px = validate_screen_blur_px(params.screen_blur_px)?;
    let screen_scrim_opacity = validate_screen_scrim_opacity(params.screen_scrim_opacity)?;
    let pass1 = build_pass1_frame(meta, body_rgba, screen_alpha, glass_spec);
    let screen_tex = match screen_rgb {
        Some(rgb) if !rgb.is_empty() && screen_width > 0 && screen_height > 0 => {
            if screen_blur_px > 0.0 || !params.screen_redact_rects.is_empty() {
                let processed = apply_screen_fx_rgb24(
                    &rgb,
                    screen_width,
                    screen_height,
                    screen_blur_px,
                    &params.screen_redact_rects,
                );
                Some(Texture::from_rgb8_with_max_levels(
                    screen_width,
                    screen_height,
                    &processed,
                    true,
                    5,
                ))
            } else {
                Some(Texture::from_rgb8_with_max_levels(
                    screen_width,
                    screen_height,
                    &rgb,
                    true,
                    5,
                ))
            }
        }
        _ => None,
    };
    let cfg = Pass2Config {
        aniso_max_taps: params.aniso_max_taps,
        glass_reflection_intensity: params.glass_reflection_intensity,
        screen_dim,
        screen_blur_px,
        screen_scrim_opacity,
        screen_scrim_rgb: params.screen_scrim_rgb,
    };
    composite_pass2_with_bg(&pass1, screen_tex.as_ref(), &params.background, bg_rgb.as_deref(), &cfg, params.rgba_output)
        .map_err(|e| JsValue::from_str(&e))
}

/// Composites a cached Pass 1 frame with an optional RGB24 screen frame + non-image background.
#[wasm_bindgen]
pub fn composite_pass2_frame(
    meta_json: &str,
    body_rgba: &[u8],
    screen_alpha: &[u8],
    glass_spec: &[u8],
    screen_rgb: Option<Vec<u8>>,
    screen_width: u32,
    screen_height: u32,
    params_json: &str,
) -> Result<Vec<u8>, JsValue> {
    composite_pass2_common(
        meta_json,
        body_rgba,
        screen_alpha,
        glass_spec,
        screen_rgb,
        screen_width,
        screen_height,
        None,
        params_json,
    )
}

/// Stateful Pass 2 compositor caching the pre-rendered static background buffer, reusable
/// output buffer, and incremental screen Texture across frames of a shot.
#[wasm_bindgen]
pub struct VideoCompositor {
    cfg: Pass2Config,
    rgba_output: bool,
    is_transparent_bg: bool,
    bg_cache: Vec<u8>,
    out_buf: Vec<u8>,
    screen_tex: Option<Texture>,
    raw_screen_rgb: Option<Vec<u8>>,
    raw_screen_w: u32,
    raw_screen_h: u32,
    screen_blur_px: f32,
    redact_rects: Vec<ScreenRedactRect>,
    screen_fx_dirty: bool,
}

impl VideoCompositor {
    fn has_screen_tex_fx(&self) -> bool {
        self.screen_blur_px > 0.0 || !self.redact_rects.is_empty()
    }

    fn upload_screen_bytes(&mut self, rgb: &[u8], width: u32, height: u32) {
        if let Some(tex) = &mut self.screen_tex
            && tex.width == width
            && tex.height == height
        {
            tex.update_rgb_rows(0, rgb);
            return;
        }
        self.screen_tex = Some(Texture::from_rgb8_with_max_levels(width, height, rgb, true, 5));
    }

    fn refresh_screen_tex_if_dirty(&mut self) {
        if !self.screen_fx_dirty {
            return;
        }
        self.screen_fx_dirty = false;
        let (w, h) = (self.raw_screen_w, self.raw_screen_h);
        let Some(raw) = self.raw_screen_rgb.as_deref() else {
            self.screen_tex = None;
            return;
        };
        if raw.is_empty() || w == 0 || h == 0 {
            self.screen_tex = None;
            return;
        }
        if self.has_screen_tex_fx() {
            let processed = apply_screen_fx_rgb24(raw, w, h, self.screen_blur_px, &self.redact_rects);
            self.upload_screen_bytes(&processed, w, h);
        } else if let Some(tex) = &mut self.screen_tex
            && tex.width == w
            && tex.height == h
        {
            tex.update_rgb_rows(0, raw);
        } else {
            self.screen_tex = Some(Texture::from_rgb8_with_max_levels(w, h, raw, true, 5));
        }
    }
}

#[wasm_bindgen]
impl VideoCompositor {
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: u32,
        height: u32,
        params_json: &str,
        bg_rgb: Option<Vec<u8>>,
    ) -> Result<VideoCompositor, JsValue> {
        let params: Pass2ParamsDto = serde_json::from_str(params_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid Pass 2 params JSON: {e}")))?;
        let screen_dim = validate_screen_dim(params.screen_dim)?;
        let screen_blur_px = validate_screen_blur_px(params.screen_blur_px)?;
        let screen_scrim_opacity = validate_screen_scrim_opacity(params.screen_scrim_opacity)?;
        let bg_cache = build_background_buffer(
            width as usize,
            height as usize,
            &params.background,
            bg_rgb.as_deref(),
            params.rgba_output,
        )
        .map_err(|e| JsValue::from_str(&e))?;
        let is_transparent_bg = matches!(params.background, BackgroundSpec::Transparent);
        Ok(Self {
            cfg: Pass2Config {
                aniso_max_taps: params.aniso_max_taps,
                glass_reflection_intensity: params.glass_reflection_intensity,
                screen_dim,
                screen_blur_px,
                screen_scrim_opacity,
                screen_scrim_rgb: params.screen_scrim_rgb,
            },
            rgba_output: params.rgba_output,
            is_transparent_bg,
            out_buf: vec![0u8; bg_cache.len()],
            bg_cache,
            screen_tex: None,
            raw_screen_rgb: None,
            raw_screen_w: 0,
            raw_screen_h: 0,
            screen_blur_px,
            redact_rects: params.screen_redact_rects,
            screen_fx_dirty: false,
        })
    }

    /// Updates per-screen Pass 2 FX parameters without requiring screen byte re-upload.
    ///
    /// Changing only `screen_dim` avoids rebuilding the screen texture; changing `screen_blur_px`
    /// or `redact_rects_json` marks the screen texture dirty for lazy recomputation in
    /// [`composite_frame`]. Turning blur/redaction back off restores the exact original pixels.
    pub fn set_screen_fx(
        &mut self,
        screen_dim: f32,
        screen_blur_px: f32,
        redact_rects_json: Option<String>,
    ) -> Result<(), JsValue> {
        let next_dim = validate_screen_dim(screen_dim)?;
        let next_blur = validate_screen_blur_px(screen_blur_px)?;
        let next_rects: Vec<ScreenRedactRect> = match redact_rects_json {
            Some(ref json) if !json.trim().is_empty() => {
                serde_json::from_str::<Option<Vec<ScreenRedactRect>>>(json)
                    .map_err(|e| JsValue::from_str(&format!("Invalid redact rects JSON: {e}")))?
                    .unwrap_or_default()
            }
            _ => Vec::new(),
        };
        let tex_fx_changed = (self.screen_blur_px - next_blur).abs() > 1e-6
            || self.redact_rects != next_rects;
        self.cfg.screen_dim = next_dim;
        self.cfg.screen_blur_px = next_blur;
        self.screen_blur_px = next_blur;
        self.redact_rects = next_rects;
        if tex_fx_changed {
            self.screen_fx_dirty = true;
        }
        Ok(())
    }

    /// Updates the perceptual sRGB screen scrim opacity and RGB tint color in place
    /// with zero heap allocation and zero screen texture rebuild.
    pub fn set_screen_scrim(&mut self, opacity: f32, r: u8, g: u8, b: u8) {
        self.cfg.screen_scrim_opacity = if opacity.is_finite() {
            opacity.clamp(0.0, 1.0)
        } else {
            0.0
        };
        self.cfg.screen_scrim_rgb = [r, g, b];
    }

    /// Updates the screen texture in place (reusing mipmap allocations when dimensions match).
    pub fn update_screen(&mut self, rgb: &[u8], width: u32, height: u32) -> Result<(), JsValue> {
        if rgb.is_empty() || width == 0 || height == 0 {
            self.screen_tex = None;
            self.raw_screen_rgb = None;
            self.raw_screen_w = 0;
            self.raw_screen_h = 0;
            self.screen_fx_dirty = false;
            return Ok(());
        }
        match &mut self.raw_screen_rgb {
            Some(buf) => {
                buf.clear();
                buf.extend_from_slice(rgb);
            }
            None => {
                self.raw_screen_rgb = Some(rgb.to_vec());
            }
        }
        self.raw_screen_w = width;
        self.raw_screen_h = height;
        if self.has_screen_tex_fx() {
            self.screen_fx_dirty = true;
        } else {
            self.screen_fx_dirty = false;
            self.upload_screen_bytes(rgb, width, height);
        }
        Ok(())
    }

    /// Composites one Pass 1 frame using the cached background and current screen texture.
    pub fn composite_frame(
        &mut self,
        meta_json: &str,
        body_rgba: &[u8],
        screen_alpha: &[u8],
        glass_spec: &[u8],
    ) -> Result<Vec<u8>, JsValue> {
        self.refresh_screen_tex_if_dirty();
        let meta: Pass1MetaIn = serde_json::from_str(meta_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid Pass 1 meta JSON: {e}")))?;
        let pass1 = build_pass1_frame(meta, body_rgba, screen_alpha, glass_spec);
        composite_pass2_from_bg_cache(
            &mut self.out_buf,
            &self.bg_cache,
            &pass1,
            self.screen_tex.as_ref(),
            &self.cfg,
            self.rgba_output,
            self.is_transparent_bg,
        )
        .map_err(|e| JsValue::from_str(&e))?;
        Ok(self.out_buf.clone())
    }
}

/// Extended Pass 2 compositor accepting an optional pre-scaled RGB24 background image
/// (`frame_width * frame_height * 3` bytes) for `BackgroundSpec::Image`.
#[wasm_bindgen]
pub fn composite_pass2_frame_v2(
    meta_json: &str,
    body_rgba: &[u8],
    screen_alpha: &[u8],
    glass_spec: &[u8],
    screen_rgb: Option<Vec<u8>>,
    screen_width: u32,
    screen_height: u32,
    bg_rgb: Option<Vec<u8>>,
    params_json: &str,
) -> Result<Vec<u8>, JsValue> {
    composite_pass2_common(
        meta_json,
        body_rgba,
        screen_alpha,
        glass_spec,
        screen_rgb,
        screen_width,
        screen_height,
        bg_rgb,
        params_json,
    )
}

fn rgb_u8(rgb: [u8; 3]) -> Rgb {
    Rgb::hex(((rgb[0] as u32) << 16) | ((rgb[1] as u32) << 8) | (rgb[2] as u32))
}

fn spherical_to_vec3(azimuth_deg: f32, elevation_deg: f32, distance: f32) -> Vec3 {
    let az = azimuth_deg.to_radians();
    let el = elevation_deg.to_radians();
    let d = distance.max(0.05);
    Vec3::new(d * el.cos() * az.sin(), d * el.sin(), d * el.cos() * az.cos())
}

fn add_legacy_v1_lights(scene: &mut Scene, spot_intensity: f32, use_floor_shadow: bool) {
    if use_floor_shadow {
        scene.add(Node::light(Light::sun(Rgb::WHITE, 0.85, Vec3::new(1.8, 4.2, 2.4))));
        return;
    }
    if spot_intensity > 0.0 {
        let spot_pos = Vec3::new(-0.045, 0.065, 0.36);
        let spot_dir = (Vec3::new(0.0, 0.005, 0.0) - spot_pos).normalize();
        scene.add(
            Node::light(Light::spot(Rgb::hex(0xfafcff), spot_intensity, 15.0_f32.to_radians(), 0.96).pointing(spot_dir))
                .at(spot_pos.x, spot_pos.y, spot_pos.z),
        );
    }
    scene.add(Node::light(Light::directional(
        Rgb::hex(0xf2f5ff),
        0.07,
        Vec3::new(0.70, -0.30, 0.65).normalize(),
    )));
}

fn build_spherical_light_node(
    light: &SphericalLightDto,
    use_floor_shadow: bool,
    shadow_caster_added: &mut bool,
) -> Result<Node, JsValue> {
    let color = rgb_u8(light.color_rgb);
    let pos = spherical_to_vec3(light.azimuth_deg, light.elevation_deg, light.distance);
    let dir = (Vec3::new(0.0, 0.005, 0.0) - pos).normalize_or(Vec3::NEG_Z);
    match light.kind.to_lowercase().as_str() {
        "directional" => {
            if use_floor_shadow && !*shadow_caster_added && light.role.eq_ignore_ascii_case("key") {
                *shadow_caster_added = true;
                Ok(Node::light(Light::sun(color, light.intensity, pos)))
            } else {
                Ok(Node::light(Light::directional(color, light.intensity, pos)))
            }
        }
        "point" => Ok(Node::light(Light::point(color, light.intensity, 0.0)).at(pos.x, pos.y, pos.z)),
        "spot" => {
            let half_angle = light
                .angle_deg
                .unwrap_or(DEFAULT_SPOT_ANGLE_DEG)
                .clamp(3.0, 80.0)
                .to_radians();
            let penumbra = light.softness.unwrap_or(0.92).clamp(0.0, 1.0);
            Ok(Node::light(Light::spot(color, light.intensity, half_angle, penumbra).pointing(dir))
                .at(pos.x, pos.y, pos.z))
        }
        other => Err(JsValue::from_str(&format!(
            "Unsupported light kind '{other}'; expected 'spot', 'directional', or 'point'"
        ))),
    }
}

fn add_spherical_lights(
    scene: &mut Scene,
    lights: &[SphericalLightDto],
    use_floor_shadow: bool,
) -> Result<(), JsValue> {
    let mut shadow_caster_added = false;
    for light in lights {
        if light.intensity <= 0.0 {
            continue;
        }
        let node = build_spherical_light_node(light, use_floor_shadow, &mut shadow_caster_added)?;
        scene.add(node);
    }
    if use_floor_shadow && !shadow_caster_added {
        scene.add(Node::light(Light::sun(Rgb::WHITE, 0.65, Vec3::new(1.8, 4.2, 2.4))));
    }
    Ok(())
}

fn build_floating_shadow_texture() -> Texture {
    Texture::from_fn_data(64, 64, false, |u, v| {
        let dx = (u - 0.5) * 2.0;
        let dy = (v - 0.5) * 2.0;
        let r2 = dx * dx * 1.15 + dy * dy * 1.85;
        let a = (-r2 * 3.2).exp() * (1.0 - r2.min(1.0)).powi(2);
        [0, 0, 0, (a.clamp(0.0, 1.0) * 255.0 + 0.5) as u8]
    })
}

fn add_baked_soft_shadow_plane(scene: &mut Scene, shadow_tex: Texture, opacity: f32) -> NodeId {
    let mat = Material::unlit(Rgb::BLACK)
        .map(shadow_tex)
        .opacity(opacity)
        .transparent()
        .double_sided();
    let (hw, hd) = (0.07, 0.0475);
    let quad = Geometry::new(
        vec![
            Vec3::new(-hw, 0.0, -hd),
            Vec3::new(hw, 0.0, -hd),
            Vec3::new(hw, 0.0, hd),
            Vec3::new(-hw, 0.0, hd),
        ],
        vec![Vec3::Y; 4],
        vec![
            glam::Vec2::new(0.0, 0.0),
            glam::Vec2::new(1.0, 0.0),
            glam::Vec2::new(1.0, 1.0),
            glam::Vec2::new(0.0, 1.0),
        ],
        vec![0, 2, 1, 0, 3, 2],
    );
    scene.add(Node::mesh(quad, mat).shadows(false, false))
}
