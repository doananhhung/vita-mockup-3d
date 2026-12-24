//! Thin wasm-bindgen bridge exposing Vita Mockup Core Pass 1 & Pass 2 to Node.js.

use std::sync::Arc;

use glam::{Quat, Vec3};
use serde::{Deserialize, Serialize};
use vita_mockup_core::{
    BackgroundSpec, Camera, Environment, EnvironmentMap, Geometry, Light, Material, MaterialMode,
    Model, Node, NodeId, Pass1Config, Pass1Frame, Pass2Config, Rgb, Scene, ScreenProjection,
    Texture, ToneMapping, apply_material_mode, composite_pass2, render_pass1,
};
use wasm_bindgen::prelude::*;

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
}

fn default_spot_intensity() -> f32 {
    0.32
}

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

/// Stateful renderer session holding the decoded `.glb` model and `.hdr` environment map
/// across frames so they are parsed once per video.
#[wasm_bindgen]
pub struct MockupSession {
    model: Model,
    env_map: Option<Arc<EnvironmentMap>>,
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
        Ok(Self { model, env_map })
    }

    /// Renders Pass 1 for a single frame pose and returns compact bbox buffers + homography.
    pub fn render_pass1_frame(
        &self,
        setup_json: &str,
        pose_json: &str,
    ) -> Result<WasmPass1Result, JsValue> {
        let setup: SceneSetupDto = serde_json::from_str(setup_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid setup JSON: {e}")))?;
        let pose: FramePoseDto = serde_json::from_str(pose_json)
            .map_err(|e| JsValue::from_str(&format!("Invalid pose JSON: {e}")))?;

        let env = match &self.env_map {
            Some(map) => Environment::Map {
                map: Arc::clone(map),
                intensity: setup.env_intensity,
                rotation: setup.env_rotation_deg.to_radians(),
            },
            None => Environment::studio(),
        };

        let mut scene = Scene::new().environment(env);
        let inst = self.model.add_to(&mut scene, None);
        let screen_node = apply_material_mode(&mut scene, setup.material_mode);

        // Apply device transform to instance root.
        let rot = Quat::from_euler(
            glam::EulerRot::YXZ,
            pose.device_rotation_deg[1].to_radians(),
            pose.device_rotation_deg[0].to_radians(),
            pose.device_rotation_deg[2].to_radians(),
        );
        scene[inst.root].position = Vec3::from(pose.device_position);
        scene[inst.root].rotation = rot;
        scene[inst.root].scale = Vec3::splat(pose.device_scale);

        // Low-key studio HDRI (slim linear tubes + subtle ambient) handles glossy glass reflections;
        // a finite-distance soft spotlight pool (Kiểu A) creates localized center-bright -> edge-dark
        // falloff across flat matte surfaces so the back glass glides smoothly when rotating instead
        // of shifting brightness uniformly as a single flat sheet.
        let use_floor_shadow = setup.shadow_mode.eq_ignore_ascii_case("floor");
        if use_floor_shadow {
            scene.add(Node::light(Light::sun(
                Rgb::WHITE,
                0.85,
                Vec3::new(1.8, 4.2, 2.4),
            )));
        } else {
            // Finite soft spotlight pool aimed at the center of the device (~0.37 m away,
            // 15 deg half-cone with 0.96 soft penumbra -> luminous center, moody dark perimeter).
            if setup.spot_intensity > 0.0 {
                let spot_pos = Vec3::new(-0.045, 0.065, 0.36);
                let spot_target = Vec3::new(0.0, 0.005, 0.0);
                let spot_dir = (spot_target - spot_pos).normalize();
                scene.add(
                    Node::light(
                        Light::spot(
                            Rgb::hex(0xfafcff),
                            setup.spot_intensity,
                            15.0_f32.to_radians(),
                            0.96,
                        )
                        .pointing(spot_dir),
                    )
                    .at(spot_pos.x, spot_pos.y, spot_pos.z),
                );
            }
            // Very subtle cool back-rim fill so dark edges never disappear completely.
            scene.add(Node::light(Light::directional(
                Rgb::hex(0xf2f5ff),
                0.07,
                Vec3::new(0.70, -0.30, 0.65).normalize(),
            )));
        }

        // Shadow mode: baked 2-triangle soft floating shadow plane vs floor ShadowCatcher.
        if setup.shadow_opacity > 0.0 {
            if use_floor_shadow {
                let floor_y = pose.shadow_offset_y.unwrap_or(-0.095);
                scene.add(
                    Node::mesh(
                        Geometry::floor(1.2, 1.2),
                        Material::shadow_catcher(setup.shadow_opacity.clamp(0.0, 1.0)),
                    )
                    .at(0.0, floor_y, 0.0),
                );
            } else if setup.shadow_mode.eq_ignore_ascii_case("floating") {
                add_baked_soft_shadow_plane(
                    &mut scene,
                    pose.device_position,
                    pose.shadow_offset_y.unwrap_or(-0.105),
                    pose.shadow_scale.unwrap_or(1.0),
                    setup.shadow_opacity.clamp(0.0, 1.0),
                );
            }
        }

        let camera = Camera::perspective(pose.camera_fov_deg)
            .at(
                pose.camera_position[0],
                pose.camera_position[1],
                pose.camera_position[2],
            )
            .look_at(Vec3::from(pose.camera_target));

        let tone_mapping = match setup.tone_mapping.to_lowercase().as_str() {
            "linear" => ToneMapping::Linear,
            "neutral" => ToneMapping::Neutral,
            _ => ToneMapping::Aces,
        };

        let config = Pass1Config {
            width: setup.width,
            height: setup.height,
            msaa_samples: setup.msaa_samples,
            tile_size: setup.tile_size,
            exposure: setup.exposure,
            tone_mapping,
        };

        let frame = render_pass1(&scene, &camera, screen_node, &config);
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

        Ok(WasmPass1Result {
            inner: frame,
            meta_json,
        })
    }
}

/// Composites a cached Pass 1 frame with an optional RGB24 screen frame + background.
/// Works directly from deserialized cache buffers so Pass 1 does NOT need to stay in WASM memory.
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
    let mut session = VideoCompositor::new(params_json)?;
    session.set_body(meta_json, body_rgba.to_vec(), screen_alpha.to_vec(), glass_spec.to_vec())?;
    if let Some(rgb) = screen_rgb.filter(|r| !r.is_empty() && screen_width > 0 && screen_height > 0) {
        session.update_screen(&rgb, screen_width, screen_height, 0)?;
    }
    session.render()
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
        let meta: Pass1MetaDto = serde_json::from_str(meta_json)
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
        Ok(composite_pass2(
            self.body.as_ref().ok_or("Missing frame")?,
            self.screen.as_ref(),
            &params.background,
            &cfg,
            params.rgba_output,
        ))
    }
}

/// Adds a 2-triangle baked soft elliptical floating shadow plane (near-zero CPU cost, zero flicker).
fn add_baked_soft_shadow_plane(
    scene: &mut Scene,
    device_pos: [f32; 3],
    offset_y: f32,
    scale: f32,
    opacity: f32,
) -> NodeId {
    // 64x64 procedural smooth Gaussian alpha mask baked once in ~0.05 ms.
    let shadow_tex = Texture::from_fn_data(64, 64, false, |u, v| {
        let dx = (u - 0.5) * 2.0;
        let dy = (v - 0.5) * 2.0;
        let r2 = dx * dx * 1.15 + dy * dy * 1.85;
        let a = (-r2 * 3.2).exp() * (1.0 - r2.min(1.0)).powi(2);
        let a8 = (a.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        [0, 0, 0, a8]
    });
    let mat = Material::unlit(Rgb::BLACK)
        .map(shadow_tex)
        .opacity(opacity)
        .transparent()
        .double_sided();
    let w = 0.14 * scale.max(0.2);
    let d = 0.095 * scale.max(0.2);
    let hw = w * 0.5;
    let hd = d * 0.5;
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
    scene.add(
        Node::mesh(quad, mat)
            .at(device_pos[0], offset_y, device_pos[2] - 0.008)
            .shadows(false, false),
    )
}
