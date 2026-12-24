//! Foldable phones: turns the two housings about the hinge and bends the inner display between them.
//!
//! At fold 0 the phone lies open. At fold 1 it is shut, and the cover display faces the way the inner
//! display did. The housing without the cover display stays in place, so the phone opens like a book.
//! The bend is a small fillet, so the display is a row of flat strips, each with its own homography.

use std::f32::consts::FRAC_PI_2;
use std::sync::Arc;

use glam::{Mat4, Quat, Vec2, Vec3};
use serde::Deserialize;

use crate::pass1::{Bbox, ScreenProjection, project_plane};
use crate::{Geometry, Node, NodeId, Scene};

/// Flat strips that stand in for the bend.
const BEND_STRIPS: usize = 8;

/// Names and sizes of the moving parts, from the device's `.meta.json`. Lengths are in metres.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FoldRig {
    /// The inner display. It and everything below it bends.
    pub screen_node: String,
    pub panel_nodes: Vec<String>,
    pub hinge_node: Option<String>,
    /// The housing part with the outer display, and the material of that display.
    pub cover_node: String,
    pub cover_material: String,
    /// Height of the hinge axis above the model's back.
    pub pivot_z: f32,
    /// Half the width of display that bends when the phone is shut.
    pub bend_half_width: f32,
    /// How far the hinge part moves towards the display when the phone is shut.
    pub hinge_rise: f32,
    /// The round back of the hinge, which shows between the housings of a folded phone.
    pub spine: Option<Spine>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spine {
    pub radius: f32,
    pub half_length: f32,
    /// It takes this material from the first housing.
    pub material: String,
}

struct Panel {
    id: NodeId,
    position: Vec3,
    rotation: Quat,
}

struct Sheet {
    id: NodeId,
    positions: Vec<Vec3>,
    normals: Vec<Vec3>,
}

struct Rect {
    min: Vec3,
    max: Vec3,
}

/// A foldable model in a scene, with its open shape.
pub struct Foldable {
    rig: FoldRig,
    panels: Vec<Panel>,
    sheets: Vec<Sheet>,
    hinge: Option<(NodeId, Vec3)>,
    spine: Option<NodeId>,
    screen: NodeId,
    screen_rect: Rect,
    cover: NodeId,
    cover_rect: Rect,
    /// Middle of the housing that stays in place.
    still_centre_x: f32,
}

/// Where a point of the open sheet goes, and how far the sheet has turned there.
fn bend(rig: &FoldRig, angle: f32, p: Vec3) -> (Vec3, f32) {
    let (s, c) = angle.sin_cos();
    let side = if p.x < 0.0 { -1.0 } else { 1.0 };
    let (d, up, edge) = (p.x.abs(), p.z - rig.pivot_z, rig.bend_half_width * s);
    if d >= edge {
        return (Vec3::new(side * (d * c - up * s), p.y, rig.pivot_z + d * s + up * c), side * angle);
    }
    // A round fillet that meets both housings without a kink.
    let a = angle * d / edge;
    let r = rig.bend_half_width * c - up;
    (Vec3::new(side * r * a.sin(), p.y, rig.pivot_z + edge * s + up * c + r * (c - a.cos())), side * a)
}

/// The part of the spine that the housings leave open: an arc of `angle` to both sides of the back.
fn spine_geometry(rig: &FoldRig, spine: &Spine, angle: f32) -> Geometry {
    const ARC: u32 = 32;
    let (l, r, chamfer) = (spine.half_length, spine.radius, spine.radius * 0.15);
    // Along the hinge: end, chamfer, barrel, chamfer, end. (y, radius, tilt of the normal along y)
    let rings = [
        (-l, 0.0, -1.0), (-l, r - chamfer, -1.0),
        (-l, r - chamfer, -0.7), (-l + chamfer, r, -0.7),
        (-l + chamfer, r, 0.0), (l - chamfer, r, 0.0),
        (l - chamfer, r, 0.7), (l, r - chamfer, 0.7),
        (l, r - chamfer, 1.0), (l, 0.0, 1.0),
    ];
    let mut positions = Vec::new();
    let mut normals = Vec::new();
    let mut indices = Vec::new();
    for (k, (y, radius, tilt)) in rings.into_iter().enumerate() {
        for i in 0..=ARC {
            let a = angle * (2.0 * i as f32 / ARC as f32 - 1.0);
            let out = Vec3::new(a.sin(), 0.0, -a.cos());
            positions.push(Vec3::new(0.0, y, rig.pivot_z) + out * radius);
            normals.push(out * (1.0_f32 - tilt * tilt).max(0.0).sqrt() + Vec3::Y * tilt);
        }
        if k % 2 == 1 {
            let (above, below) = (k as u32 * (ARC + 1), (k as u32 - 1) * (ARC + 1));
            for i in 0..ARC {
                indices.extend([below + i, above + i, above + i + 1, below + i, above + i + 1, below + i + 1]);
            }
        }
    }
    Geometry::new(positions, normals, Vec::new(), indices)
}

fn mesh_rect(scene: &Scene, id: NodeId) -> Option<Rect> {
    let mesh = scene[id].as_mesh()?;
    let positions = &mesh.geometry.positions;
    let first = *positions.first()?;
    let (min, max) = positions.iter().fold((first, first), |(lo, hi), p| (lo.min(*p), hi.max(*p)));
    Some(Rect { min, max })
}

impl Foldable {
    /// Finds the parts of `rig` in `scene` and marks the cover display as a screen.
    pub fn attach(scene: &mut Scene, rig: &FoldRig) -> Result<Self, String> {
        let find = |name: &str| scene.find(name).ok_or_else(|| format!("fold: the model has no node \"{name}\""));
        let screen = find(&rig.screen_node)?;
        let screen_rect = mesh_rect(scene, screen).ok_or("fold: the inner display has no surface")?;
        let cover = scene
            .descendants(find(&rig.cover_node)?)
            .into_iter()
            .find(|&id| scene[id].as_mesh().is_some_and(|m| m.material.name.as_deref() == Some(&rig.cover_material)))
            .ok_or("fold: the cover display has no surface")?;
        let cover_rect = mesh_rect(scene, cover).ok_or("fold: the cover display has no surface")?;
        let mut panels = Vec::new();
        for name in &rig.panel_nodes {
            let id = find(name)?;
            panels.push(Panel { id, position: scene[id].position, rotation: scene[id].rotation });
        }
        let hinge = match &rig.hinge_node {
            Some(name) => { let id = find(name)?; Some((id, scene[id].position)) }
            None => None,
        };
        let sheets = scene
            .descendants(screen)
            .into_iter()
            .filter_map(|id| {
                let g = &scene[id].as_mesh()?.geometry;
                Some(Sheet { id, positions: g.positions.clone(), normals: g.normals.clone() })
            })
            .collect();
        let cover_x = scene.world_matrix(cover).transform_point3((cover_rect.min + cover_rect.max) * 0.5).x;
        if let Some(mesh) = scene[cover].mesh_mut() {
            mesh.material.screen_id = Some(1);
        }
        let spine = match &rig.spine {
            Some(spine) => {
                let material = panels
                    .iter()
                    .flat_map(|panel| scene.descendants(panel.id))
                    .filter_map(|id| scene[id].as_mesh())
                    .find(|mesh| mesh.material.name.as_deref() == Some(&spine.material))
                    .map(|mesh| mesh.material.clone())
                    .ok_or_else(|| format!("fold: no housing has the material \"{}\"", spine.material))?;
                let node = Node::mesh(spine_geometry(rig, spine, 0.0), material);
                Some(match scene[screen].parent() {
                    Some(parent) => scene.add_to(parent, node),
                    None => scene.add(node),
                })
            }
            None => None,
        };
        let still_centre_x = -cover_x.signum() * (screen_rect.max.x - screen_rect.min.x) * 0.25;
        Ok(Self { rig: rig.clone(), panels, sheets, hinge, spine, screen, screen_rect, cover, cover_rect, still_centre_x })
    }

    /// Folds the parts and returns the extra placement of the whole model: `(offset, turn)`.
    pub fn pose(&self, scene: &mut Scene, fold: f32) -> (Vec3, Quat) {
        let angle = fold.clamp(0.0, 1.0) * FRAC_PI_2;
        let s = angle.sin();
        let pivot = Vec3::new(0.0, 0.0, self.rig.pivot_z);
        for panel in &self.panels {
            let side = if panel.position.x < 0.0 { -1.0 } else { 1.0 };
            let turn = Quat::from_rotation_y(-side * angle);
            scene[panel.id].position = pivot + turn * (panel.position - pivot);
            scene[panel.id].rotation = turn * panel.rotation;
        }
        for sheet in &self.sheets {
            let Some(mesh) = scene[sheet.id].mesh_mut() else { continue };
            let geometry = Arc::make_mut(&mut mesh.geometry);
            for (i, (&p, &n)) in sheet.positions.iter().zip(&sheet.normals).enumerate() {
                let (position, turned) = bend(&self.rig, angle, p);
                geometry.positions[i] = position;
                geometry.normals[i] = Quat::from_rotation_y(-turned) * n;
            }
            geometry.update_bounds();
        }
        if let Some((id, rest)) = self.hinge {
            scene[id].position = rest + Vec3::Z * self.rig.hinge_rise * s.powi(4);
        }
        if let (Some(id), Some(spine)) = (self.spine, &self.rig.spine)
            && let Some(mesh) = scene[id].mesh_mut()
        {
            mesh.geometry = Arc::new(spine_geometry(&self.rig, spine, angle));
        }
        // Turn the model back by the same angle, so that one housing stays where it was.
        let side = self.still_centre_x.signum();
        let turn = Quat::from_rotation_y(side * angle);
        let offset = pivot - turn * pivot - Vec3::X * self.still_centre_x * (1.0 - (2.0 * angle).cos()) * 0.5;
        (offset, turn)
    }

    /// The flat pieces of both displays, as seen by the camera. Call after [`Foldable::pose`].
    pub fn projections(&self, scene: &Scene, fold: f32, view_proj: Mat4, size: Vec2, eye: Vec3, bbox: Bbox) -> Vec<ScreenProjection> {
        let strip = |id, corners, range| project_strip(id, corners, range, view_proj, size, eye, bbox);
        let angle = fold.clamp(0.0, 1.0) * FRAC_PI_2;
        let mut out = Vec::new();
        let r = &self.screen_rect;
        let width = r.max.x - r.min.x;
        let edge = self.rig.bend_half_width * angle.sin();
        let mut cuts = vec![r.min.x];
        if edge > 1e-6 {
            cuts.extend((0..=BEND_STRIPS).map(|i| edge * (2.0 * i as f32 / BEND_STRIPS as f32 - 1.0)));
        }
        cuts.push(r.max.x);
        let world = scene.world_matrix(self.screen);
        for pair in cuts.windows(2) {
            let at = |x: f32, y: f32| world.transform_point3(bend(&self.rig, angle, Vec3::new(x, y, r.max.z)).0);
            let range = [(pair[0] - r.min.x) / width, (pair[1] - r.min.x) / width];
            let corners = [at(pair[0], r.max.y), at(pair[1], r.max.y), at(pair[0], r.min.y)];
            out.push(strip(0, corners, range));
        }
        let total: f32 = out.iter().map(|p| p.projected_width_px).sum();
        for p in &mut out {
            p.projected_width_px = total;
        }
        let r = &self.cover_rect;
        let world = scene.world_matrix(self.cover);
        let at = |x: f32, y: f32| world.transform_point3(Vec3::new(x, y, r.min.z));
        let corners = [at(r.min.x, r.max.y), at(r.max.x, r.max.y), at(r.min.x, r.min.y)];
        let cover = strip(1, corners, [0.0, 1.0]);
        // The first entry stands for the device in size checks, so it is a display that faces the camera.
        if cover.visible && !(out[0].visible && out[out.len() - 1].visible) {
            out.insert(0, cover);
        } else {
            out.push(cover);
        }
        out
    }
}

/// A flat piece from its top left, top right and bottom left corners. It covers `range` of the display's width.
fn project_strip(
    screen_id: u8,
    [top_left, top_right, bottom_left]: [Vec3; 3],
    range: [f32; 2],
    view_proj: Mat4,
    size: Vec2,
    eye: Vec3,
    bbox: Bbox,
) -> ScreenProjection {
    let u_vec = (top_right - top_left) / (range[1] - range[0]);
    let v_vec = bottom_left - top_left;
    let facing = v_vec.cross(u_vec).dot(eye - top_left) > 0.0;
    let mut p = project_plane(top_left - u_vec * range[0], u_vec, v_vec, view_proj, size, bbox, range);
    p.screen_id = screen_id;
    p.visible &= facing;
    p
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pass2::locate_on_screen;
    use crate::{Camera, Material, MaterialMode, Node, Pass1Config, Pass1Frame, Rgb, apply_material_mode, render_pass1_folded};

    fn sheet(x0: f32, x1: f32, z: f32) -> Geometry {
        let n = 80;
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        for i in 0..=n {
            let x = x0 + (x1 - x0) * i as f32 / n as f32;
            positions.extend([Vec3::new(x, -0.05, z), Vec3::new(x, 0.05, z)]);
            if i > 0 {
                let k = 2 * i as u32;
                indices.extend([k - 2, k, k + 1, k - 2, k + 1, k - 1]);
            }
        }
        let normals = vec![Vec3::Z; positions.len()];
        Geometry::new(positions, normals, Vec::new(), indices)
    }

    /// A phone made of two displays only, seen from the front.
    fn render(fold: f32, eye: Vec3) -> Pass1Frame {
        let rig = FoldRig {
            screen_node: "SCREEN_0".into(), panel_nodes: vec!["left".into(), "right".into()], hinge_node: None,
            cover_node: "left".into(), cover_material: "cover".into(), pivot_z: 0.006, bend_half_width: 0.003, hinge_rise: 0.0, spine: None,
        };
        let mut scene = Scene::new();
        let root = scene.add(Node::group());
        let named = |mut node: Node, name: &str| { node.name = Some(name.into()); node };
        scene.add_to(root, named(Node::mesh(sheet(-0.08, 0.08, 0.004), Material::unlit(Rgb::WHITE)), "SCREEN_0"));
        // Like in the real model, a housing is turned half round: its outside is +z of its own space.
        let left = scene.add_to(root, named(Node::group().at(-0.001, 0.0, 0.0), "left"));
        scene[left].rotation = Quat::from_rotation_y(std::f32::consts::PI);
        let mut material = Material::unlit(Rgb::WHITE);
        material.name = Some("cover".into());
        scene.add_to(left, Node::mesh(sheet(0.004, 0.08, 0.001), material));
        scene.add_to(root, named(Node::group().at(0.001, 0.0, 0.0), "right"));
        apply_material_mode(&mut scene, MaterialMode::Realistic);
        let foldable = Foldable::attach(&mut scene, &rig).unwrap();
        let (offset, turn) = foldable.pose(&mut scene, fold);
        scene[root].position = offset;
        scene[root].rotation = turn;
        let camera = Camera::perspective(34.0).at(eye.x, eye.y, eye.z).look_at(Vec3::ZERO);
        render_pass1_folded(&scene, &camera, &foldable, fold, &Pass1Config { width: 480, height: 320, ..Pass1Config::default() })
    }

    #[test]
    fn every_display_pixel_has_a_place_on_a_display_at_every_angle() {
        for step in 0..=10 {
            for eye in [Vec3::new(0.0, 0.03, 0.35), Vec3::new(0.15, 0.0, 0.32), Vec3::new(-0.12, -0.05, 0.33)] {
                let fold = step as f32 / 10.0;
                let f = render(fold, eye);
                let full: Vec<usize> = (0..f.screen_alpha.len()).filter(|&i| f.screen_alpha[i] == 255).collect();
                assert!(full.len() > 5000, "fold {fold}: only {} display pixels", full.len());
                let lost = full.iter().filter(|&&i| {
                    let x = (f.bbox.x as usize + i % f.bbox.w as usize) as f32 + 0.5;
                    let y = (f.bbox.y as usize + i / f.bbox.w as usize) as f32 + 0.5;
                    locate_on_screen(&f.screens, x, y).is_none_or(|hit| hit.outside > 0.01)
                });
                assert_eq!(lost.count(), 0, "fold {fold}, camera {eye}");
            }
        }
    }

    #[test]
    fn shut_phone_shows_the_cover_and_open_phone_the_inner_display() {
        for (fold, wanted) in [(0.0, 0), (1.0, 1)] {
            let f = render(fold, Vec3::new(0.0, 0.0, 0.35));
            let hit = locate_on_screen(&f.screens, 240.0, 160.0).expect("a display in the middle");
            assert_eq!((f.screens[hit.index].screen_id, f.screens[0].screen_id), (wanted, wanted), "fold {fold}");
            assert!((hit.uv - 0.5).abs().max_element() < 0.06, "fold {fold}: {:?}", hit.uv);
            // Not mirrored and not upside down.
            let next = locate_on_screen(&f.screens, 280.0, 190.0).unwrap();
            assert!(next.uv.x > hit.uv.x && next.uv.y > hit.uv.y);
        }
    }

    #[test]
    fn the_spine_is_solid_and_faces_out() {
        let spine = Spine { radius: 0.006, half_length: 0.06, material: String::new() };
        let rig = FoldRig {
            screen_node: String::new(), panel_nodes: vec![], hinge_node: None, cover_node: String::new(),
            cover_material: String::new(), pivot_z: 0.006, bend_half_width: 0.003, hinge_rise: 0.0, spine: None,
        };
        let g = spine_geometry(&rig, &spine, FRAC_PI_2);
        for tri in g.indices.chunks_exact(3) {
            let [a, b, c] = [0, 1, 2].map(|i| g.positions[tri[i] as usize]);
            let face = (b - a).cross(c - a);
            if face.length() > 1e-12 {
                assert!(face.dot(g.normals[tri[0] as usize]) > 0.0, "{a} {b} {c}");
            }
        }
    }

    #[test]
    fn the_bend_has_no_gap_or_kink() {
        let rig = FoldRig {
            screen_node: String::new(), panel_nodes: vec![], hinge_node: None, cover_node: String::new(),
            cover_material: String::new(), pivot_z: 0.006, bend_half_width: 0.003, hinge_rise: 0.0, spine: None,
        };
        for angle in [0.2_f32, 0.8, 1.3, FRAC_PI_2] {
            let edge = rig.bend_half_width * angle.sin();
            let (a, turn_a) = bend(&rig, angle, Vec3::new(edge * 0.9999, 0.0, 0.0043));
            let (b, turn_b) = bend(&rig, angle, Vec3::new(edge * 1.0001, 0.0, 0.0043));
            assert!(a.distance(b) < 2e-6 && (turn_a - turn_b).abs() < 1e-3, "angle {angle}: {a} {b}");
        }
    }
}
