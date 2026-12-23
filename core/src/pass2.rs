//! Pass 2: Fast linear anisotropic screen compositing, Fresnel glass blend, and background fill.
//!
//! Pass 2 intentionally bypasses ACES/Neutral tone mapping on the screen UI layer so typography
//! and brand hex colors remain exact after H.264 encoding.

use std::sync::LazyLock;

use glam::{Vec2, Vec3};
use serde::{Deserialize, Serialize};

use crate::color::linear_to_srgb;
use crate::pass1::{GLASS_SPEC_MAX, Pass1Frame};
use crate::Texture;

const SRGB_LUT_SIZE: usize = 16384;

static LINEAR_TO_SRGB_LUT: LazyLock<Vec<u8>> = LazyLock::new(|| {
    (0..SRGB_LUT_SIZE)
        .map(|i| {
            (linear_to_srgb(i as f32 / (SRGB_LUT_SIZE - 1) as f32) * 255.0)
                .round()
                .clamp(0.0, 255.0) as u8
        })
        .collect()
});

#[inline]
fn encode_srgb_u8(linear: f32, lut: &[u8]) -> u8 {
    let idx = ((linear.clamp(0.0, 1.0) * (SRGB_LUT_SIZE - 1) as f32) as usize)
        .min(SRGB_LUT_SIZE - 1);
    lut[idx]
}

/// Supported v1 background modes composited in Pass 2 without invalidating Pass 1 cache.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BackgroundSpec {
    Transparent,
    Solid { rgb: [u8; 3] },
    LinearGradient { top_rgb: [u8; 3], bottom_rgb: [u8; 3] },
}

/// Configurable Pass 2 compositing parameters.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pass2Config {
    /// Configurable anisotropic tap cap (e.g. `8.0`, set to `1.0` for bilinear A/B comparison).
    pub aniso_max_taps: f32,
    /// Fresnel studio reflection strength added over linear screen pixels (default `0.04`).
    pub glass_reflection_intensity: f32,
}

impl Default for Pass2Config {
    fn default() -> Self {
        Self {
            aniso_max_taps: 8.0,
            glass_reflection_intensity: 0.04,
        }
    }
}

/// Composites Pass 1 buffers, optional screen texture, and background into either:
/// - `rgba_output = true`: straight RGBA8 (`width * height * 4`), suitable for transparent PNGs.
/// - `rgba_output = false`: opaque RGB24 (`width * height * 3`), optimal for FFmpeg rawvideo pipe.
pub fn composite_pass2(
    pass1: &Pass1Frame,
    screen_tex: Option<&Texture>,
    background: &BackgroundSpec,
    config: &Pass2Config,
    rgba_output: bool,
) -> Vec<u8> {
    let w = pass1.frame_width as usize;
    let h = pass1.frame_height as usize;
    let channels = if rgba_output { 4 } else { 3 };
    let mut out = vec![0u8; w * h * channels];

    // Step 1: Fill background across the full canvas.
    match background {
        BackgroundSpec::Transparent => {
            // Buffer is already zeroed (alpha = 0 for RGBA, black for RGB).
        }
        BackgroundSpec::Solid { rgb } => {
            if rgba_output {
                for px in out.chunks_exact_mut(4) {
                    px[0] = rgb[0];
                    px[1] = rgb[1];
                    px[2] = rgb[2];
                    px[3] = 255;
                }
            } else {
                for px in out.chunks_exact_mut(3) {
                    px[0] = rgb[0];
                    px[1] = rgb[1];
                    px[2] = rgb[2];
                }
            }
        }
        BackgroundSpec::LinearGradient { top_rgb, bottom_rgb } => {
            let denom = (h.saturating_sub(1)).max(1) as f32;
            for y in 0..h {
                let t = y as f32 / denom;
                let r = (f32::from(top_rgb[0]) * (1.0 - t) + f32::from(bottom_rgb[0]) * t).round() as u8;
                let g = (f32::from(top_rgb[1]) * (1.0 - t) + f32::from(bottom_rgb[1]) * t).round() as u8;
                let b = (f32::from(top_rgb[2]) * (1.0 - t) + f32::from(bottom_rgb[2]) * t).round() as u8;
                let row = &mut out[y * w * channels..(y + 1) * w * channels];
                if rgba_output {
                    for px in row.chunks_exact_mut(4) {
                        px[0] = r;
                        px[1] = g;
                        px[2] = b;
                        px[3] = 255;
                    }
                } else {
                    for px in row.chunks_exact_mut(3) {
                        px[0] = r;
                        px[1] = g;
                        px[2] = b;
                    }
                }
            }
        }
    }

    let bbox = pass1.bbox;
    if bbox.w == 0 || bbox.h == 0 {
        return out;
    }

    let lut = LINEAR_TO_SRGB_LUT.as_slice();
    let screen0 = pass1.screens.first().filter(|s| s.visible);
    let h_mat = screen0.map(|s| s.homography_px_to_uv);
    let spec_scale = (GLASS_SPEC_MAX / 255.0) * config.glass_reflection_intensity.max(0.0);
    let aniso_taps = config.aniso_max_taps.max(1.0);
    let is_transparent_bg = matches!(background, BackgroundSpec::Transparent);

    let bx0 = bbox.x as usize;
    let by0 = bbox.y as usize;
    let bw = bbox.w as usize;
    let bh = bbox.h as usize;

    // Step 2: Composite ONLY inside Pass 1's tight bounding box.
    for ly in 0..bh {
        let y = by0 + ly;
        let fy = y as f32 + 0.5;
        for lx in 0..bw {
            let x = bx0 + lx;
            let local_idx = ly * bw + lx;
            let b4 = local_idx * 4;
            let body_r = f32::from(pass1.body_rgba[b4]) / 255.0;
            let body_g = f32::from(pass1.body_rgba[b4 + 1]) / 255.0;
            let body_b = f32::from(pass1.body_rgba[b4 + 2]) / 255.0;
            let body_a = f32::from(pass1.body_rgba[b4 + 3]) / 255.0;
            let sa_u8 = pass1.screen_alpha[local_idx];

            if pass1.body_rgba[b4 + 3] == 0 && sa_u8 == 0 {
                continue;
            }

            let mut fg_r = body_r;
            let mut fg_g = body_g;
            let mut fg_b = body_b;
            let mut fg_a = body_a;

            if sa_u8 > 0 {
                let a_s = f32::from(sa_u8) / 255.0;
                let s3 = local_idx * 3;
                let spec_lin = Vec3::new(
                    f32::from(pass1.glass_spec[s3]),
                    f32::from(pass1.glass_spec[s3 + 1]),
                    f32::from(pass1.glass_spec[s3 + 2]),
                ) * spec_scale;

                let screen_lin = if let (Some(tex), Some(hm)) = (screen_tex, h_mat) {
                    let fx = x as f32 + 0.5;
                    let qx = hm[0] * fx + hm[1] * fy + hm[2];
                    let qy = hm[3] * fx + hm[4] * fy + hm[5];
                    let qz = hm[6] * fx + hm[7] * fy + hm[8];
                    if qz.abs() > 1e-8 {
                        let inv_z = 1.0 / qz;
                        let u = qx * inv_z;
                        let v = qy * inv_z;
                        // Exact analytical Jacobian of planar homography via quotient rule.
                        let du_dx = (hm[0] - u * hm[6]) * inv_z;
                        let dv_dx = (hm[3] - v * hm[6]) * inv_z;
                        let du_dy = (hm[1] - u * hm[7]) * inv_z;
                        let dv_dy = (hm[4] - v * hm[7]) * inv_z;
                        tex.sample_grad_clamped(
                            Vec2::new(u, v),
                            Vec2::new(du_dx, dv_dx),
                            Vec2::new(du_dy, dv_dy),
                            aniso_taps,
                        )
                        .truncate()
                    } else {
                        Vec3::ZERO
                    }
                } else {
                    // Fallback dark OLED glass when no clip is provided.
                    Vec3::splat(0.015)
                };

                // Direct linear -> sRGB (no tone mapping on UI pixels).
                let total_lin = screen_lin + spec_lin;
                let sr = f32::from(encode_srgb_u8(total_lin.x, lut)) / 255.0;
                let sg = f32::from(encode_srgb_u8(total_lin.y, lut)) / 255.0;
                let sb = f32::from(encode_srgb_u8(total_lin.z, lut)) / 255.0;

                fg_r += sr * a_s;
                fg_g += sg * a_s;
                fg_b += sb * a_s;
                fg_a = (fg_a + a_s).min(1.0);
            }

            let dst = (y * w + x) * channels;
            if rgba_output && is_transparent_bg {
                if fg_a > 1e-5 {
                    let inv_a = 1.0 / fg_a;
                    out[dst] = ((fg_r * inv_a).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                    out[dst + 1] = ((fg_g * inv_a).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                    out[dst + 2] = ((fg_b * inv_a).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                    out[dst + 3] = (fg_a.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                }
            } else {
                let bg_r = f32::from(out[dst]) / 255.0;
                let bg_g = f32::from(out[dst + 1]) / 255.0;
                let bg_b = f32::from(out[dst + 2]) / 255.0;
                let inv = 1.0 - fg_a;
                out[dst] = ((fg_r + bg_r * inv).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                out[dst + 1] = ((fg_g + bg_g * inv).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                out[dst + 2] = ((fg_b + bg_b * inv).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                if rgba_output {
                    out[dst + 3] = 255;
                }
            }
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pass1::{Bbox, ScreenProjection};

    #[test]
    fn pass2_preserves_exact_ui_color_without_tonemapping() {
        // Pure brand green sRGB (24, 200, 110) must survive Pass 2 with glass reflection = 0.
        let tex = Texture::from_rgba8(2, 2, &[24, 200, 110, 255].repeat(4), true);
        let pass1 = Pass1Frame {
            frame_width: 4,
            frame_height: 4,
            bbox: Bbox { x: 1, y: 1, w: 2, h: 2 },
            body_rgba: vec![0; 2 * 2 * 4],
            screen_alpha: vec![255; 4],
            glass_spec: vec![0; 2 * 2 * 3],
            screens: vec![ScreenProjection {
                screen_id: 0,
                visible: true,
                // Maps (x, y) in [1..3] -> UV [0..1]
                homography_px_to_uv: [0.5, 0.0, -0.5, 0.0, 0.5, -0.5, 0.0, 0.0, 1.0],
                screen_bbox: Bbox { x: 1, y: 1, w: 2, h: 2 },
                projected_width_px: 2.0,
                projected_height_px: 2.0,
            }],
        };
        let out = composite_pass2(
            &pass1,
            Some(&tex),
            &BackgroundSpec::Solid { rgb: [10, 10, 10] },
            &Pass2Config {
                aniso_max_taps: 8.0,
                glass_reflection_intensity: 0.0,
            },
            false,
        );
        // Pixel (1, 1) must match input brand color within +/-1 LSB.
        let p = (1 * 4 + 1) * 3;
        assert!((i16::from(out[p]) - 24).abs() <= 1, "r={}", out[p]);
        assert!((i16::from(out[p + 1]) - 200).abs() <= 1, "g={}", out[p + 1]);
        assert!((i16::from(out[p + 2]) - 110).abs() <= 1, "b={}", out[p + 2]);
        // Pixel (0, 0) outside bbox keeps solid background.
        assert_eq!(&out[0..3], &[10, 10, 10]);
    }
}
