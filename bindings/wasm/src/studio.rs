//! Calibrations for the bundled GLBs only. All distances are in metres.
use super::{FramePoseDto, SceneSetupDto};
use glam::{Quat, Vec3};
use vita_mockup_core::{Material, Node, Rgb, Scene, Texture};

#[derive(Clone, Copy)]
pub(super) enum ModelProfile {
    Pro,
    Galaxy,
    Duo,
}

impl ModelProfile {
    pub(super) fn from_id(id: &str) -> Option<Self> {
        match id {
            "iphone-18-pro-max" => Some(Self::Pro),
            "galaxy-s26-ultra" => Some(Self::Galaxy),
            "iphone-duo" => Some(Self::Duo),
            _ => None,
        }
    }

    pub(super) fn apply(self, scene: &mut Scene, setup: &SceneSetupDto) {
        let ids: Vec<_> = scene.nodes().map(|(id, _)| id).collect();
        for id in ids {
            let Some(mesh) = scene[id].mesh_mut() else {
                continue;
            };
            let m = &mut mesh.material;
            if m.screen_id.is_some() {
                m.edge_glass = setup.glass;
                continue;
            }
            let Some(name) = m.name.clone() else { continue };
            if setup.finish {
                self.body(&name, m);
            }
            if setup.lens {
                self.optics(&name, m);
            }
        }
    }

    fn body(self, name: &str, m: &mut Material) {
        let (metal, rough, rgb) = match (self, name) {
            (Self::Pro, "Anodized aluminum") => (0.80, 0.32, [0.204, 0.039, 0.052]),
            (Self::Pro, "Metal tint") => (0.87, 0.21, [0.22, 0.04, 0.048]),
            (Self::Pro, "Frosted glass") => (0.035, 0.52, [0.08, 0.014, 0.023]),
            (Self::Duo, "LED") => (0.03, 0.38, [0.58, 0.49, 0.30]),
            (Self::Pro, "LED") => (0.0, 0.42, [0.72, 0.66, 0.48]),
            (Self::Duo, "Titanium") => (0.89, 0.26, [0.48, 0.51, 0.55]),
            (Self::Duo, "Frosted glass") => (0.05, 0.49, [0.61, 0.63, 0.66]),
            (Self::Duo, "Metal tint") => (0.80, 0.24, [0.42, 0.45, 0.50]),
            (Self::Galaxy, "Material_169") => (0.20, 0.46, [0.30, 0.38, 0.47]),
            (Self::Galaxy, "Material_195") => (0.89, 0.26, [0.48, 0.56, 0.66]),
            (Self::Galaxy, "Material_164") => (0.88, 0.22, [0.32, 0.41, 0.52]),
            _ => return,
        };
        m.color = Rgb::linear(rgb[0], rgb[1], rgb[2]);
        m.metalness = metal;
        m.roughness = rough;
    }

    fn optics(self, name: &str, m: &mut Material) {
        if matches!(self, Self::Galaxy) {
            // These numeric names are specific to the bundled Galaxy asset.
            match name {
                "Material_187" | "Material_184" | "Material_180" | "Material_179" => {
                    m.metalness = 0.13;
                    m.roughness = 0.11;
                    m.env_intensity = 0.60;
                    m.color = Rgb::linear(0.007, 0.016, 0.038);
                    m.clearcoat = 0.19;
                    m.clearcoat_roughness = 0.09;
                }
                "Material_188" => {
                    m.roughness = 0.32;
                    m.metalness = 0.72;
                    m.color = Rgb::linear(0.026, 0.032, 0.049);
                }
                "Material_178" => {
                    m.roughness = 0.16;
                    m.env_intensity = 0.55;
                }
                _ => {}
            }
            return;
        }
        match name {
            "LED lens" | "LED lens int" if matches!(self, Self::Duo) => {
                m.opacity = 0.18;
                m.color = Rgb::linear(0.66, 0.60, 0.49);
                m.env_intensity = 0.54;
            }
            "Camera sapphire miror" => {
                m.opacity = 0.22;
                m.roughness = 0.095;
                m.metalness = 0.07;
                m.color = Rgb::linear(0.008, 0.019, 0.039);
                m.env_intensity = 0.56;
                m.clearcoat = 0.22;
                m.clearcoat_roughness = 0.075;
            }
            "Camera Lens" => {
                m.opacity = 0.33;
                m.metalness = 0.09;
                m.roughness = 0.095;
                m.color = Rgb::linear(0.004, 0.010, 0.026);
                m.env_intensity = 0.46;
            }
            "Camera mirror filter" => {
                m.roughness = 0.17;
                m.env_intensity = 0.38;
            }
            "Lens frame" => {
                m.roughness = 0.20;
                m.metalness = 0.83;
                m.color = Rgb::linear(0.046, 0.055, 0.072);
            }
            "Lens Blades" | "Camera filter" => {
                m.env_intensity = 0.36;
                m.roughness = 0.36;
            }
            _ => {}
        }
    }
}

pub(super) fn soft_texture() -> Texture {
    Texture::from_fn_data(128, 96, false, |u, v| {
        let x = 2.0 * u - 1.0;
        let z = 2.0 * v - 1.0;
        let wide = (-3.9 * x * x - 5.6 * z * z).exp();
        let core = (-8.0 * (x + 0.05).powi(2) - 16.0 * z * z).exp();
        let a = (0.49 * wide + 0.36 * core) * (1.0 - x * x) * (1.0 - z * z);
        [6, 10, 24, (255.0 * a).round() as u8]
    })
}

pub(super) fn shadow(
    node: &mut Node,
    profile: ModelProfile,
    opacity: f32,
    pose: &FramePoseDto,
    rot: Quat,
) {
    let (height, width) = match profile {
        ModelProfile::Pro => (0.1634, 1.0),
        ModelProfile::Galaxy => (0.1636, 0.99),
        ModelProfile::Duo => (0.12118, 2.04 - 1.02 * pose.fold.clamp(0.0, 1.0)),
    };
    let up = rot * Vec3::Y;
    let half = 0.5 * height * pose.device_scale;
    let plane = pose.shadow_offset_y.unwrap_or(-half - 0.0123);
    let gap = (pose.device_position[1] - plane - half * up.y.abs()).max(0.0);
    let t = (gap / 0.065).clamp(0.0, 1.0);
    let s = 0.90 * pose.shadow_scale.unwrap_or(1.0).max(0.2) * pose.device_scale;
    node.position = Vec3::new(
        pose.device_position[0] + 0.006 - up.x * half * 0.60,
        plane,
        pose.device_position[2] - 0.008 - up.z * half * 0.50,
    );
    node.scale = Vec3::new(s * width * (1.16 + 0.38 * t), 1.0, s * (1.10 + 0.48 * t));
    node.rotation = Quat::from_rotation_y(pose.device_rotation_deg[1].to_radians());
    if let Some(mesh) = node.mesh_mut() {
        mesh.material.opacity = opacity * (0.92 - 0.44 * t);
    }
}
