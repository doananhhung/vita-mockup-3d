//! Pass 1: 3D device body, soft shadow, screen MSAA mask, glass specular, and planar 3x3 homography.
//!
//! Pass 1 depends ONLY on device geometry, material mode, camera/motion pose, lighting, and shadow.
//! It does NOT depend on the screen video clip or background, so its compact bbox outputs can be
//! cached and reused across clip swaps and background changes.

use glam::{Mat3, Mat4, Vec2, Vec3, Vec4};
use serde::{Deserialize, Serialize};

use crate::render::{prepare, raster, shade::ShadeContext, shadow::ShadowMap};
use crate::{Background, Camera, NodeId, Rgb, Scene, ToneMapping};

/// Maximum linear HDR radiance represented in `glass_spec` RGB8 (`255 -> GLASS_SPEC_MAX`).
pub const GLASS_SPEC_MAX: f32 = 2.0;

/// Rendering mode applied to the 3-tier material suffixes (`*_colorable`, `*_accent`, `*_nocolor`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MaterialMode {
    #[default]
    Realistic,
    Clay,
}

/// Configurable Pass 1 rendering parameters (no hardcoded quality/resource caps).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pass1Config {
    pub width: u32,
    pub height: u32,
    /// `4` for 4x RGSS MSAA, `1` for no MSAA.
    pub msaa_samples: u8,
    /// Tile edge length in pixels (e.g. `32`).
    pub tile_size: usize,
    pub exposure: f32,
    pub tone_mapping: ToneMapping,
}

impl Default for Pass1Config {
    fn default() -> Self {
        Self {
            width: 1080,
            height: 1920,
            msaa_samples: 4,
            tile_size: 32,
            exposure: 1.0,
            tone_mapping: ToneMapping::Aces,
        }
    }
}

/// Tight pixel bounding box `[x, x + w) x [y, y + h)` inside the full frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct Bbox {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// Planar 3x3 screen projection for one device display (`SCREEN_0`, extensible to multi-screen).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ScreenProjection {
    pub screen_id: u8,
    /// True when the screen faces the camera and has at least one visible pixel.
    pub visible: bool,
    /// Row-major 3x3 homography mapping full-frame pixel `(x + 0.5, y + 0.5, 1.0)` -> `(u*w, v*w, w)`.
    pub homography_px_to_uv: [f32; 9],
    /// Row-major 3x3 clip-projection matrix mapping `(u, v, 1.0)` -> `(x*w, y*w, w)`.
    #[serde(default)]
    pub screen_to_px_clip: [f32; 9],
    /// Clip-space delta for `+1.0` meter along the outward screen normal (scaled with device world scale).
    /// `q(u, v, z_m) = M * [u, v, 1] + z_m * normal_px_clip; px = (q.x / q.z, q.y / q.z)`.
    #[serde(default)]
    pub normal_px_clip: [f32; 3],
    /// Tight bounding box of visible screen pixels in full-frame coordinates.
    pub screen_bbox: Bbox,
    /// Approximate projected width/height of the screen in pixels (for `MIN_SCREEN_PX` checks).
    pub projected_width_px: f32,
    pub projected_height_px: f32,
}

/// Compact cacheable output of Pass 1 for a single frame.
#[derive(Debug, Clone)]
pub struct Pass1Frame {
    pub frame_width: u32,
    pub frame_height: u32,
    pub bbox: Bbox,
    /// Premultiplied sRGB RGBA8 of body + shadow inside `bbox` (`bbox.w * bbox.h * 4` bytes).
    pub body_rgba: Vec<u8>,
    /// Exact MSAA coverage (`0..=255`) of `SCREEN_0` inside `bbox` (`bbox.w * bbox.h` bytes).
    pub screen_alpha: Vec<u8>,
    /// Unscaled linear glass Fresnel specular RGB8 (`0..=255` -> `0..=GLASS_SPEC_MAX`) inside `bbox` (`bbox.w * bbox.h * 3` bytes).
    pub glass_spec: Vec<u8>,
    /// Planar projection entries (`screens[0]` for v1 single-screen phones).
    pub screens: Vec<ScreenProjection>,
}

/// Tags `SCREEN_0` mesh node(s) with `screen_id = Some(0)` and applies the material mode.
pub fn apply_material_mode(scene: &mut Scene, mode: MaterialMode) -> Option<NodeId> {
    let mut screen_node = None;
    let ids: Vec<NodeId> = scene.nodes().map(|(id, _)| id).collect();
    for id in ids {
        let is_screen_node = scene[id]
            .name
            .as_deref()
            .is_some_and(|n| n.eq_ignore_ascii_case("SCREEN_0") || n.starts_with("SCREEN_0"));
        if is_screen_node {
            screen_node = Some(id);
        }
        let Some(mesh) = scene[id].mesh_mut() else {
            continue;
        };
        let mat_name = mesh.material.name.clone().unwrap_or_default().to_lowercase();
        let is_screen_mat = is_screen_node || mat_name.starts_with("screen_0");
        if is_screen_mat {
            if screen_node.is_none() {
                screen_node = Some(id);
            }
            mesh.material.screen_id = Some(0);
            continue;
        }
        if matches!(mode, MaterialMode::Realistic) {
            if mat_name == "cutout_pill_nocolor" || mat_name == "ujsvqbwrmnqdwpx_nocolor" {
                // Unify Dynamic Island pill + internal sensor cutouts into one seamless obsidian glass block
                mesh.material.color = Rgb::hex(0x020203);
                mesh.material.metalness = 0.0;
                mesh.material.roughness = 0.045;
                mesh.material.clearcoat = 0.0;
                mesh.material.env_intensity = 0.12;
                mesh.material.map = None;
                mesh.material.metal_rough_map = None;
            } else if mat_name == "xnrofrcqoxxhvzt_nocolor" {
                // Darken translucent front camera lens cover so it reads as deep sapphire glass, not bright white
                mesh.material.color = Rgb::hex(0x0a1020);
                mesh.material.opacity = 0.08;
                mesh.material.roughness = 0.045;
                mesh.material.env_intensity = 0.15;
            } else if mat_name == "front_gasket_nocolor" {
                // Prevent high-roughness (0.65) bezel gasket from washing out grey/white under studio lights
                mesh.material.color = Rgb::hex(0x030305);
                mesh.material.metalness = 0.0;
                mesh.material.roughness = 0.10;
                mesh.material.env_intensity = 0.25;
            } else if mat_name == "frame_titanium_colorable" {
                // Keep Black Titanium deep black while letting edges catch crisp metallic rim highlights
                mesh.material.color = Rgb::linear(0.52, 0.52, 0.56);
                mesh.material.metalness = 0.78;
                mesh.material.roughness = 0.55;
                mesh.material.env_intensity = 0.55;
            }
        } else if matches!(mode, MaterialMode::Clay) {
            let clay_base = Rgb::hex(0xe8e4de);
            if mat_name.ends_with("_colorable") {
                mesh.material.color = clay_base;
                mesh.material.metalness = 0.0;
                mesh.material.roughness = 0.78;
                mesh.material.clearcoat = 0.0;
                mesh.material.map = None;
                mesh.material.metal_rough_map = None;
            } else if mat_name.ends_with("_accent") {
                mesh.material.color = Rgb::linear(
                    clay_base.0.x * 0.72,
                    clay_base.0.y * 0.72,
                    clay_base.0.z * 0.72,
                );
                mesh.material.metalness = 0.0;
                mesh.material.roughness = 0.65;
                mesh.material.clearcoat = 0.0;
                mesh.material.map = None;
                mesh.material.metal_rough_map = None;
            } else if mat_name.ends_with("_nocolor") {
                mesh.material.color = Rgb::hex(0x181a1f);
                mesh.material.metalness = 0.05;
                mesh.material.roughness = 0.28;
                mesh.material.clearcoat = 0.25;
            }
        }
    }
    screen_node
}

/// Executes Pass 1 on CPU and returns compact bbox-cropped buffers + planar screen homography.
pub fn render_pass1(
    scene: &Scene,
    camera: &Camera,
    screen_node: Option<NodeId>,
    config: &Pass1Config,
) -> Pass1Frame {
    let width = config.width.max(1) as usize;
    let height = config.height.max(1) as usize;

    let (mut world, lights) = prepare::build_world(scene);
    let shadows: Vec<Option<ShadowMap>> = lights
        .shadow_casters
        .iter()
        .map(|(direction, settings)| ShadowMap::build(*direction, settings, &world))
        .collect();
    let baked = scene.environment.baked();
    let ortho = camera.ortho_height.is_some();
    let view_proj = camera.view_projection(width as f32 / height as f32);
    let transparent_bg = Background::Transparent;
    let shade = ShadeContext {
        lights: &lights,
        shadows: &shadows,
        environment: &scene.environment,
        baked: baked.as_deref(),
        fog: scene.fog,
        background: &transparent_bg,
        camera_position: camera.position,
        ortho_forward: ortho.then(|| camera.forward()),
        reflection: None,
        viewport: Vec2::new(width as f32, height as f32),
    };
    let viewport = prepare::Viewport {
        size: Vec2::new(width as f32, height as f32),
        view_proj,
        ortho,
        mirrored: false,
        clip_plane: None,
    };

    let (mut opaque, blended_tris) = prepare::setup_triangles(&mut world, &viewport, |_| true);
    // Sort opaque triangles front-to-back (smallest view_depth first) so Pass 1 Hi-Z tile
    // culling rejects occluded internal/rear chassis geometry immediately.
    opaque.sort_unstable_by(|a, b| a.depth.total_cmp(&b.depth));
    let mut blended: Vec<raster::Blended> =
        blended_tris.iter().map(raster::Blended::Tri).collect();
    blended.sort_by(|a, b| b.depth().total_cmp(&a.depth()));

    let raster_out = raster::rasterize_pass1(
        &raster::Frame {
            width,
            height,
            streams: &world.streams,
            draws: &world.draws,
            opaque: &opaque,
            blended: &blended,
            shade: &shade,
            inverse_view_proj: view_proj.inverse(),
            multisample: config.msaa_samples >= 4,
        },
        config,
    );

    // Restrict tight bbox scan to the union of projected triangle bounds (skips empty sky/margins).
    let (mut scan_x0, mut scan_y0, mut scan_x1, mut scan_y1) = (width, height, 0usize, 0usize);
    for t in &opaque {
        scan_x0 = scan_x0.min(t.bounds.x0);
        scan_y0 = scan_y0.min(t.bounds.y0);
        scan_x1 = scan_x1.max(t.bounds.x1);
        scan_y1 = scan_y1.max(t.bounds.y1);
    }
    for t in &blended_tris {
        scan_x0 = scan_x0.min(t.bounds.x0);
        scan_y0 = scan_y0.min(t.bounds.y0);
        scan_x1 = scan_x1.max(t.bounds.x1);
        scan_y1 = scan_y1.max(t.bounds.y1);
    }
    let scan_x1 = scan_x1.min(width);
    let scan_y1 = scan_y1.min(height);

    // Compute tight bounding boxes for full Pass 1 content and for SCREEN_0 specifically.
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (width, height, 0usize, 0usize);
    let (mut s_min_x, mut s_min_y, mut s_max_x, mut s_max_y) = (width, height, 0usize, 0usize);
    if scan_x0 < scan_x1 && scan_y0 < scan_y1 {
        for y in scan_y0..scan_y1 {
            let row = y * width;
            for x in scan_x0..scan_x1 {
                let idx = row + x;
                let ba = raster_out.body_rgba[idx][3];
                let sa = raster_out.screen_alpha[idx];
                if ba > 0 || sa > 0 {
                    min_x = min_x.min(x);
                    min_y = min_y.min(y);
                    max_x = max_x.max(x + 1);
                    max_y = max_y.max(y + 1);
                }
                if sa > 0 {
                    s_min_x = s_min_x.min(x);
                    s_min_y = s_min_y.min(y);
                    s_max_x = s_max_x.max(x + 1);
                    s_max_y = s_max_y.max(y + 1);
                }
            }
        }
    }

    let bbox = if min_x < max_x && min_y < max_y {
        Bbox {
            x: min_x as u32,
            y: min_y as u32,
            w: (max_x - min_x) as u32,
            h: (max_y - min_y) as u32,
        }
    } else {
        Bbox::default()
    };

    let screen_bbox = if s_min_x < s_max_x && s_min_y < s_max_y {
        Bbox {
            x: s_min_x as u32,
            y: s_min_y as u32,
            w: (s_max_x - s_min_x) as u32,
            h: (s_max_y - s_min_y) as u32,
        }
    } else {
        Bbox::default()
    };

    // Pack tight bbox buffers directly from compact quantized tile outputs.
    let bw = bbox.w as usize;
    let bh = bbox.h as usize;
    let mut body_rgba = Vec::with_capacity(bw * bh * 4);
    let mut screen_alpha = Vec::with_capacity(bw * bh);
    let mut glass_spec = Vec::with_capacity(bw * bh * 3);

    for y in bbox.y as usize..(bbox.y + bbox.h) as usize {
        let row_start = y * width + bbox.x as usize;
        let row_end = row_start + bw;
        for px in &raster_out.body_rgba[row_start..row_end] {
            body_rgba.extend_from_slice(px);
        }
        screen_alpha.extend_from_slice(&raster_out.screen_alpha[row_start..row_end]);
        for sp in &raster_out.glass_spec[row_start..row_end] {
            glass_spec.extend_from_slice(sp);
        }
    }

    let mut screens = Vec::new();
    if let Some(node_id) = screen_node
        && let Some(proj) = compute_screen_projection(
            scene,
            node_id,
            view_proj,
            width as f32,
            height as f32,
            screen_bbox,
        )
    {
        screens.push(proj);
    }

    Pass1Frame {
        frame_width: width as u32,
        frame_height: height as u32,
        bbox,
        body_rgba,
        screen_alpha,
        glass_spec,
        screens,
    }
}

/// Solves exact planar 3x3 homography `H` from pixel `(x, y, 1)` to screen UV `(u, v, 1)`
/// using the world-space geometry and UV coordinates of `SCREEN_0`.
pub fn compute_screen_projection(
    scene: &Scene,
    screen_node: NodeId,
    view_proj: Mat4,
    width: f32,
    height: f32,
    screen_bbox: Bbox,
) -> Option<ScreenProjection> {
    let mesh = find_mesh_in_subtree(scene, screen_node)?;
    let (mesh_id, mesh) = mesh;
    let g = &mesh.geometry;
    if g.uvs.len() != g.positions.len() || g.indices.len() < 3 {
        return None;
    }
    let world = scene.world_matrix(mesh_id);

    // Find the triangle with the largest UV area for numerically stable affine plane basis.
    let mut best: Option<(f32, [usize; 3])> = None;
    for tri in g.indices.chunks_exact(3) {
        let idx = [tri[0] as usize, tri[1] as usize, tri[2] as usize];
        if idx.iter().any(|&i| i >= g.positions.len()) {
            continue;
        }
        let du1 = g.uvs[idx[1]] - g.uvs[idx[0]];
        let du2 = g.uvs[idx[2]] - g.uvs[idx[0]];
        let area = du1.perp_dot(du2).abs();
        if best.is_none_or(|(a, _)| area > a) {
            best = Some((area, idx));
        }
    }
    let (det_abs, [i0, i1, i2]) = best?;
    if det_abs < 1e-8 {
        return None;
    }

    let p0 = world.transform_point3(g.positions[i0]);
    let p1 = world.transform_point3(g.positions[i1]);
    let p2 = world.transform_point3(g.positions[i2]);
    let uv0 = g.uvs[i0];
    let uv1 = g.uvs[i1];
    let uv2 = g.uvs[i2];

    let du1 = uv1 - uv0;
    let du2 = uv2 - uv0;
    let det = du1.perp_dot(du2);
    let e1 = p1 - p0;
    let e2 = p2 - p0;

    let u_vec = (e1 * du2.y - e2 * du1.y) / det;
    let v_vec = (e2 * du1.x - e1 * du2.x) / det;
    let origin = p0 - u_vec * uv0.x - v_vec * uv0.y;

    let to_px_clip = |c: Vec4| {
        Vec3::new(
            (0.5 * c.x + 0.5 * c.w) * width,
            (0.5 * c.w - 0.5 * c.y) * height,
            c.w,
        )
    };
    let col_u = to_px_clip(view_proj * u_vec.extend(0.0));
    let col_v = to_px_clip(view_proj * v_vec.extend(0.0));
    let col_0 = to_px_clip(view_proj * origin.extend(1.0));

    let m = Mat3::from_cols(col_u, col_v, col_0);
    if m.determinant().abs() < 1e-12 {
        return Some(ScreenProjection {
            screen_id: 0,
            visible: false,
            homography_px_to_uv: [0.0; 9],
            screen_to_px_clip: [0.0; 9],
            normal_px_clip: [0.0; 3],
            screen_bbox,
            projected_width_px: 0.0,
            projected_height_px: 0.0,
        });
    }
    let h = m.inverse();
    // Store row-major for direct dot-product evaluation in Pass 2 and JSON inspection.
    let homography_px_to_uv = [
        h.x_axis.x, h.y_axis.x, h.z_axis.x,
        h.x_axis.y, h.y_axis.y, h.z_axis.y,
        h.x_axis.z, h.y_axis.z, h.z_axis.z,
    ];
    let screen_to_px_clip = [
        m.x_axis.x, m.y_axis.x, m.z_axis.x,
        m.x_axis.y, m.y_axis.y, m.z_axis.y,
        m.x_axis.z, m.y_axis.z, m.z_axis.z,
    ];

    // Outward unit normal in world space scaled consistently with the device world transform.
    let local_e1 = g.positions[i1] - g.positions[i0];
    let local_e2 = g.positions[i2] - g.positions[i0];
    let local_u = (local_e1 * du2.y - local_e2 * du1.y) / det;
    let world_scale = if local_u.length() > 1e-6 {
        u_vec.length() / local_u.length()
    } else {
        1.0
    };
    let mut n_unit = v_vec.cross(u_vec).normalize_or_zero();
    if g.normals.len() == g.positions.len() {
        let world_n = world.transform_vector3(g.normals[i0]).normalize_or_zero();
        if world_n.length_squared() > 0.25 && n_unit.dot(world_n) < 0.0 {
            n_unit = -n_unit;
        }
    }
    let col_n = to_px_clip(view_proj * (n_unit * world_scale).extend(0.0));
    let normal_px_clip = [col_n.x, col_n.y, col_n.z];

    let project_uv = |u: f32, v: f32| -> Option<Vec2> {
        let q = m * Vec3::new(u, v, 1.0);
        (q.z > 1e-5).then(|| Vec2::new(q.x / q.z, q.y / q.z))
    };
    let (projected_width_px, projected_height_px) =
        match (project_uv(0.0, 0.0), project_uv(1.0, 0.0), project_uv(0.0, 1.0), project_uv(1.0, 1.0)) {
            (Some(c00), Some(c10), Some(c01), Some(c11)) => (
                0.5 * (c00.distance(c10) + c01.distance(c11)),
                0.5 * (c00.distance(c01) + c10.distance(c11)),
            ),
            _ => (screen_bbox.w as f32, screen_bbox.h as f32),
        };

    Some(ScreenProjection {
        screen_id: 0,
        visible: screen_bbox.w > 0 && screen_bbox.h > 0,
        homography_px_to_uv,
        screen_to_px_clip,
        normal_px_clip,
        screen_bbox,
        projected_width_px,
        projected_height_px,
    })
}

fn find_mesh_in_subtree(scene: &Scene, root: NodeId) -> Option<(NodeId, &crate::Mesh)> {
    for id in scene.descendants(root) {
        if let Some(mesh) = scene[id].as_mesh() {
            return Some((id, mesh));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Geometry, Material, Node, Quat};

    fn make_screen_scene(yaw_deg: f32) -> (Scene, NodeId) {
        let mut scene = Scene::new();
        let geom = Geometry::new(
            vec![
                Vec3::new(-0.035, 0.075, 0.0),
                Vec3::new(0.035, 0.075, 0.0),
                Vec3::new(0.035, -0.075, 0.0),
                Vec3::new(-0.035, -0.075, 0.0),
            ],
            vec![Vec3::Z; 4],
            vec![
                Vec2::new(0.0, 0.0),
                Vec2::new(1.0, 0.0),
                Vec2::new(1.0, 1.0),
                Vec2::new(0.0, 1.0),
            ],
            vec![0, 2, 1, 0, 3, 2],
        );
        let mut node = Node::mesh(geom, Material::unlit(Rgb::WHITE));
        node.name = Some("SCREEN_0".into());
        node.rotation = Quat::from_rotation_y(yaw_deg.to_radians());
        let id = scene.add(node);
        (scene, id)
    }

    fn eval_uvz(proj: &ScreenProjection, u: f32, v: f32, z_m: f32) -> (f32, f32, f32) {
        let m = &proj.screen_to_px_clip;
        let n = &proj.normal_px_clip;
        let qx = m[0] * u + m[1] * v + m[2] + z_m * n[0];
        let qy = m[3] * u + m[4] * v + m[5] + z_m * n[1];
        let qw = m[6] * u + m[7] * v + m[8] + z_m * n[2];
        (qx / qw, qy / qw, qw)
    }

    #[test]
    fn screen_projection_exports_true_3d_normal_parallax() {
        let camera = Camera::perspective(36.0).at(0.0, 0.0, 0.38).look_at(Vec3::ZERO);
        let vp = camera.view_projection(1080.0 / 1920.0);
        let bbox = Bbox { x: 200, y: 200, w: 680, h: 1520 };

        let (s_pos, id_pos) = make_screen_scene(20.0);
        let p_pos = compute_screen_projection(&s_pos, id_pos, vp, 1080.0, 1920.0, bbox).unwrap();
        let (s_neg, id_neg) = make_screen_scene(-20.0);
        let p_neg = compute_screen_projection(&s_neg, id_neg, vp, 1080.0, 1920.0, bbox).unwrap();

        // Normal moves toward the camera, so clip w shrinks as +z grows.
        assert!(p_pos.normal_px_clip[2] < -0.5, "expected normal_px_clip.z < -0.5, got {:?}", p_pos.normal_px_clip);

        // At z=0, forward matrix M must invert homography_px_to_uv closely.
        let (cx0, cy0, _) = eval_uvz(&p_pos, 0.5, 0.5, 0.0);
        let h = &p_pos.homography_px_to_uv;
        let uw = h[0] * cx0 + h[1] * cy0 + h[2];
        let vw = h[3] * cx0 + h[4] * cy0 + h[5];
        let ww = h[6] * cx0 + h[7] * cy0 + h[8];
        assert!(((uw / ww) - 0.5).abs() < 1e-3);
        assert!(((vw / ww) - 0.5).abs() < 1e-3);

        // Card widens as it lifts closer to the camera along +Z.
        let (l0, _, _) = eval_uvz(&p_pos, 0.1, 0.5, 0.0);
        let (r0, _, _) = eval_uvz(&p_pos, 0.9, 0.5, 0.0);
        let (l1, _, _) = eval_uvz(&p_pos, 0.1, 0.5, 0.015);
        let (r1, _, _) = eval_uvz(&p_pos, 0.9, 0.5, 0.015);
        assert!((r1 - l1) > (r0 - l0) + 10.0, "expected lifted card wider than z=0");

        // Opposite yaw angles shift +Z centroid in opposite horizontal directions (true parallax).
        let (px_pos_lift, _, _) = eval_uvz(&p_pos, 0.5, 0.5, 0.015);
        let (px_neg_base, _, _) = eval_uvz(&p_neg, 0.5, 0.5, 0.0);
        let (px_neg_lift, _, _) = eval_uvz(&p_neg, 0.5, 0.5, 0.015);
        let dx_pos = px_pos_lift - cx0;
        let dx_neg = px_neg_lift - px_neg_base;
        assert!(dx_pos > 10.0 && dx_neg < -10.0, "expected opposite parallax dx_pos={dx_pos} dx_neg={dx_neg}");
    }
}
