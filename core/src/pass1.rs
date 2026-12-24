//! Pass 1: 3D device body, soft shadow, screen MSAA mask, glass specular, and planar 3x3 homography.
//!
//! Pass 1 depends ONLY on device geometry, material mode, camera/motion pose, lighting, and shadow.
//! It does NOT depend on the screen video clip or background, so its compact bbox outputs can be
//! cached and reused across clip swaps and background changes.

use glam::{Mat3, Mat4, Vec2, Vec3, Vec4};
use serde::{Deserialize, Serialize};

use crate::fold::Foldable;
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
    /// Tight bounding box of visible screen pixels in full-frame coordinates.
    pub screen_bbox: Bbox,
    /// Approximate projected width/height of the screen in pixels (for `MIN_SCREEN_PX` checks).
    pub projected_width_px: f32,
    pub projected_height_px: f32,
    /// Share of the display's width that this flat piece covers. A bent display has several pieces.
    #[serde(default = "full_range")]
    pub u_range: [f32; 2],
}

fn full_range() -> [f32; 2] {
    [0.0, 1.0]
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
        if matches!(mode, MaterialMode::Clay) {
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
    render_pass1_with(scene, camera, config, |view_proj, size, bbox| {
        screen_node.and_then(|id| compute_screen_projection(scene, id, view_proj, size.x, size.y, bbox)).into_iter().collect()
    })
}

/// Pass 1 of a foldable phone, already posed with [`Foldable::pose`] at the same `fold`.
pub fn render_pass1_folded(scene: &Scene, camera: &Camera, foldable: &Foldable, fold: f32, config: &Pass1Config) -> Pass1Frame {
    render_pass1_with(scene, camera, config, |view_proj, size, bbox| {
        foldable.projections(scene, fold, view_proj, size, camera.position, bbox)
    })
}

fn render_pass1_with(
    scene: &Scene,
    camera: &Camera,
    config: &Pass1Config,
    project: impl FnOnce(Mat4, Vec2, Bbox) -> Vec<ScreenProjection>,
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
    // Nearest first, so that tiles reject the hidden inner parts of the phone early.
    opaque.sort_by(|a, b| a.depth.total_cmp(&b.depth));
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

    // Compute tight bounding boxes for full Pass 1 content and for SCREEN_0 specifically.
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (width, height, 0usize, 0usize);
    let (mut s_min_x, mut s_min_y, mut s_max_x, mut s_max_y) = (width, height, 0usize, 0usize);
    for y in 0..height {
        for x in 0..width {
            let idx = y * width + x;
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

    // Pack tight bbox buffers.
    let bw = bbox.w as usize;
    let bh = bbox.h as usize;
    let mut body_rgba = Vec::with_capacity(bw * bh * 4);
    let mut screen_alpha = Vec::with_capacity(bw * bh);
    let mut glass_spec = Vec::with_capacity(bw * bh * 3);
    for y in bbox.y as usize..(bbox.y + bbox.h) as usize {
        let start = y * width + bbox.x as usize;
        let row = start..start + bw;
        body_rgba.extend_from_slice(raster_out.body_rgba[row.clone()].as_flattened());
        screen_alpha.extend_from_slice(&raster_out.screen_alpha[row.clone()]);
        glass_spec.extend_from_slice(raster_out.glass_spec[row].as_flattened());
    }

    let screens = project(view_proj, Vec2::new(width as f32, height as f32), screen_bbox);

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
    Some(project_plane(origin, u_vec, v_vec, view_proj, Vec2::new(width, height), screen_bbox, full_range()))
}

/// Homography of a flat piece of a display. `origin` is where (u, v) = (0, 0) would be on its plane.
pub(crate) fn project_plane(
    origin: Vec3,
    u_vec: Vec3,
    v_vec: Vec3,
    view_proj: Mat4,
    size: Vec2,
    screen_bbox: Bbox,
    u_range: [f32; 2],
) -> ScreenProjection {
    let (width, height) = (size.x, size.y);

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
        return ScreenProjection {
            screen_id: 0,
            visible: false,
            homography_px_to_uv: [0.0; 9],
            screen_bbox,
            projected_width_px: 0.0,
            projected_height_px: 0.0,
            u_range,
        };
    }
    let h = m.inverse();
    // Store row-major for direct dot-product evaluation in Pass 2 and JSON inspection.
    let homography_px_to_uv = [
        h.x_axis.x, h.y_axis.x, h.z_axis.x,
        h.x_axis.y, h.y_axis.y, h.z_axis.y,
        h.x_axis.z, h.y_axis.z, h.z_axis.z,
    ];

    let project_uv = |u: f32, v: f32| -> Option<Vec2> {
        let q = m * Vec3::new(u, v, 1.0);
        (q.z > 1e-5).then(|| Vec2::new(q.x / q.z, q.y / q.z))
    };
    let [u0, u1] = u_range;
    let (projected_width_px, projected_height_px) =
        match (project_uv(u0, 0.0), project_uv(u1, 0.0), project_uv(u0, 1.0), project_uv(u1, 1.0)) {
            (Some(c00), Some(c10), Some(c01), Some(c11)) => (
                0.5 * (c00.distance(c10) + c01.distance(c11)),
                0.5 * (c00.distance(c01) + c10.distance(c11)),
            ),
            _ => (screen_bbox.w as f32, screen_bbox.h as f32),
        };

    ScreenProjection {
        screen_id: 0,
        visible: screen_bbox.w > 0 && screen_bbox.h > 0,
        homography_px_to_uv,
        screen_bbox,
        projected_width_px,
        projected_height_px,
        u_range,
    }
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

    /// A flat rectangle made of triangles around its center, like the screens of the devices.
    fn fan() -> Geometry {
        let (w, h, n) = (0.0375_f32, 0.0795_f32, 16);
        let mut rim = Vec::new();
        for (from, to) in [([w, -h], [w, h]), ([w, h], [-w, h]), ([-w, h], [-w, -h]), ([-w, -h], [w, -h])] {
            for i in 0..n {
                let t = i as f32 / n as f32;
                rim.push(Vec3::new(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, 0.0));
            }
        }
        let mut positions = vec![Vec3::ZERO];
        positions.extend(&rim);
        let count = rim.len() as u32;
        let indices = (0..count).flat_map(|i| [0, 1 + i, 1 + (i + 1) % count]).collect();
        let uvs = positions.iter().map(|p| Vec2::new(0.5 + p.x / (2.0 * w), 0.5 - p.y / (2.0 * h))).collect();
        Geometry::new(positions.clone(), vec![Vec3::Z; positions.len()], uvs, indices)
    }

    #[test]
    fn shared_edges_leave_no_holes_in_the_screen() {
        let config = Pass1Config { width: 360, height: 640, ..Pass1Config::default() };
        let camera = Camera::perspective(34.0).at(0.0, 0.0, 0.3).look_at(Vec3::ZERO);
        let mut holes = Vec::new();
        for yaw in [0, 2, 6, 10, 11, 12] {
            let mut scene = Scene::new();
            let id = scene.add(Node::mesh(fan(), Material::unlit(Rgb::WHITE)));
            scene[id].name = Some("SCREEN_0".into());
            scene[id].rotation = Quat::from_euler(glam::EulerRot::YXZ, (yaw as f32 * 2.0).to_radians(), (yaw as f32).to_radians(), 0.0);
            let screen = apply_material_mode(&mut scene, MaterialMode::Realistic);
            let f = render_pass1(&scene, &camera, screen, &config);
            // The screen is convex, so every pixel between two full pixels of a row is full.
            for (y, row) in f.screen_alpha.chunks_exact(f.bbox.w as usize).enumerate() {
                let Some(first) = row.iter().position(|&a| a == 255) else { continue };
                let last = row.iter().rposition(|&a| a == 255).unwrap();
                holes.extend((first..last).filter(|&x| row[x] != 255).map(|x| (yaw, x, y)));
            }
        }
        assert!(holes.is_empty(), "{} holes (yaw, x, y): {holes:?}", holes.len());
    }
}
