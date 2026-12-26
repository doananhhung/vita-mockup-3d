//! Thin wasm-bindgen bridge exposing Vita Mockup Core Pass 1 & Pass 2 to Node.js.

mod studio;

use std::cell::RefCell;
use std::sync::Arc;

use glam::{Quat, Vec3};
use serde::{Deserialize, Serialize};
use vita_mockup_core::pass2::{composite_pass2_screens, composite_pass2_with_bg};
use vita_mockup_core::{
    BackgroundSpec, Camera, Environment, EnvironmentMap, FoldRig, Foldable, Geometry, Light, Material, MaterialMode,
    Model, Node, NodeId, Pass1Config, Pass1Frame, Pass2Config, Rgb, Scene, ScreenProjection,
    ScreenTextures, Texture, ToneMapping, apply_material_mode, render_pass1, render_pass1_folded,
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
    #[serde(default)]
    device_id: String,
    #[serde(default)]
    finish: bool,
    #[serde(default)]
    glass: bool,
    #[serde(default)]
    lens: bool,
    #[serde(default)]
    soft_shadow: bool,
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
    /// 0 is open and 1 is shut. Only for models with a hinge.
    #[serde(default)]
    fold: f32,
}

#[derive(Debug, Serialize, Deserialize)]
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
    studio_shadow: Option<(studio::ModelProfile, f32)>,
    setup_key: String,
    scene: Scene,
    root_node: NodeId,
    screen_node: Option<NodeId>,
    foldable: Option<Foldable>,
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
    fold_rig: Option<FoldRig>,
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
                self.fold_rig.as_ref(),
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
    /// Parses the `.glb` device model and optional `.hdr` studio environment once. `fold_rig_json`
    /// describes the hinge of a foldable phone.
    #[wasm_bindgen(constructor)]
    pub fn new(glb_bytes: &[u8], hdr_bytes: Option<Vec<u8>>, fold_rig_json: Option<String>) -> Result<MockupSession, JsValue> {
        let fold_rig = fold_rig_json
            .map(|json| serde_json::from_str::<FoldRig>(&json))
            .transpose()
            .map_err(|e| JsValue::from_str(&format!("Invalid fold rig JSON: {e}")))?;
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
            fold_rig,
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
        serialize_pass1_result(match &prepared.foldable {
            Some(foldable) => render_pass1_folded(&prepared.scene, &camera, foldable, pose.fold, &config),
            None => render_pass1(&prepared.scene, &camera, prepared.screen_node, &config),
        })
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
    fold_rig: Option<&FoldRig>,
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
    let foldable = fold_rig
        .map(|rig| Foldable::attach(&mut scene, rig))
        .transpose()
        .map_err(|e| JsValue::from_str(&e))?;
    let use_floor_shadow = shadow_mode == ShadowModeKind::Floor;

    if let Some(lights) = &setup.custom_lights {
        add_spherical_lights(&mut scene, lights, use_floor_shadow)?;
    } else {
        add_legacy_v1_lights(&mut scene, setup.spot_intensity, use_floor_shadow);
    }

    let profile = studio::ModelProfile::from_id(&setup.device_id);
    if let Some(profile) = profile {
        profile.apply(&mut scene, setup);
    }
    let studio_shadow = profile
        .filter(|_| setup.soft_shadow && matches!(shadow_mode, ShadowModeKind::Floating) && setup.shadow_opacity > 0.0)
        .map(|profile| (profile, setup.shadow_opacity.clamp(0.0, 1.0)));
    let soft = studio_shadow.map(|_| studio::soft_texture());
    let shadow_node = add_shadow_node(&mut scene, shadow_mode, setup.shadow_opacity, soft.as_ref().unwrap_or(floating_shadow_tex));
    Ok(CachedPreparedScene {
        studio_shadow,
        setup_key: setup_key.to_string(),
        scene,
        root_node: inst.root,
        screen_node,
        foldable,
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
    let (offset, turn) = match &prepared.foldable {
        Some(foldable) => foldable.pose(&mut prepared.scene, pose.fold),
        None => (Vec3::ZERO, Quat::IDENTITY),
    };
    prepared.scene[prepared.root_node].position = Vec3::from(pose.device_position) + rot * (offset * pose.device_scale);
    prepared.scene[prepared.root_node].rotation = rot * turn;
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
            if let Some((profile, opacity)) = prepared.studio_shadow {
                return studio::shadow(&mut prepared.scene[shadow_id], profile, opacity, pose, rot);
            }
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

fn screen_texture(rgb: Option<Vec<u8>>, width: u32, height: u32) -> Option<Texture> {
    rgb.filter(|rgb| !rgb.is_empty() && width > 0 && height > 0)
        .map(|rgb| Texture::from_rgb8_with_max_levels(width, height, &rgb, true, 5))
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
    cover: Option<Texture>,
) -> Result<Vec<u8>, JsValue> {
    let meta: Pass1MetaIn = serde_json::from_str(meta_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid Pass 1 meta JSON: {e}")))?;
    let params: Pass2ParamsDto = serde_json::from_str(params_json)
        .map_err(|e| JsValue::from_str(&format!("Invalid Pass 2 params JSON: {e}")))?;
    let pass1 = build_pass1_frame(meta, body_rgba, screen_alpha, glass_spec);
    let screen_tex = screen_texture(screen_rgb, screen_width, screen_height);
    let cfg = Pass2Config { aniso_max_taps: params.aniso_max_taps, glass_reflection_intensity: params.glass_reflection_intensity };
    let textures = ScreenTextures { main: screen_tex.as_ref(), cover: cover.as_ref() };
    composite_pass2_screens(&pass1, textures, &params.background, bg_rgb.as_deref(), &cfg, params.rgba_output)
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
        None,
    )
}

/// One instance per video. The JS caller owns the timeline and sends only changed inputs.
#[wasm_bindgen]
pub struct VideoCompositor {
    params: Pass2ParamsDto,
    body: Option<Pass1Frame>,
    screen: Option<Texture>,
}

#[wasm_bindgen]
impl VideoCompositor {
    #[wasm_bindgen(constructor)]
    pub fn new(params_json: &str) -> Result<VideoCompositor, JsValue> {
        let params = serde_json::from_str(params_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid Pass 2 params JSON: {e}")))?;
        Ok(Self { params, body: None, screen: None })
    }

    pub fn set_body(&mut self, meta_json: &str, body_rgba: Vec<u8>, screen_alpha: Vec<u8>, glass_spec: Vec<u8>) -> Result<(), JsValue> {
        let meta: Pass1MetaIn = serde_json::from_str(meta_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid Pass 1 meta JSON: {e}")))?;
        self.body = None;
        self.body = Some(Pass1Frame {
            frame_width: meta.frame_width,
            frame_height: meta.frame_height,
            bbox: vita_mockup_core::Bbox {
                x: meta.bbox_x,
                y: meta.bbox_y,
                w: meta.bbox_w,
                h: meta.bbox_h,
            },
            body_rgba,
            screen_alpha,
            glass_spec,
            screens: meta.screens,
        });
        Ok(())
    }

    pub fn update_screen(&mut self, rgb: &[u8], width: u32, height: u32, row: u32) -> Result<(), JsValue> {
        if width == 0 || height == 0 || width > 16384 || height > 16384 {
            return Err("Invalid texture dimensions".into());
        }
        let stride = width as usize * 3;
        if rgb.len() % stride != 0 || row >= height || rgb.len() / stride > (height-row) as usize {
            return Err("Invalid texture rows".into());
        }
        if let Some(tex) = &mut self.screen {
            if (tex.width, tex.height) == (width, height) {
                tex.update_rgb_rows(row, rgb);
                return Ok(());
            }
        }
        if row != 0 || rgb.len() != stride * height as usize {
            return Err("Missing initial texture".into());
        }
        self.screen = Some(Texture::from_rgb8_with_max_levels(width, height, rgb, true, 5));
        Ok(())
    }

    pub fn render(&self) -> Result<Vec<u8>, JsValue> {
        let params = &self.params;
        let cfg = Pass2Config {
            aniso_max_taps: params.aniso_max_taps,
            glass_reflection_intensity: params.glass_reflection_intensity,
        };
        composite_pass2_with_bg(
            self.body.as_ref().ok_or("Missing frame")?,
            self.screen.as_ref(),
            &params.background,
            None,
            &cfg,
            params.rgba_output,
        )
        .map_err(|e| JsValue::from_str(&e))
    }
}

/// Extended Pass 2 compositor accepting an optional pre-scaled RGB24 background image
/// (`frame_width * frame_height * 3` bytes) for `BackgroundSpec::Image`, and the picture on the
/// outer display of a foldable phone.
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
    cover_rgb: Option<Vec<u8>>,
    cover_width: Option<u32>,
    cover_height: Option<u32>,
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
        screen_texture(cover_rgb, cover_width.unwrap_or(0), cover_height.unwrap_or(0)),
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
