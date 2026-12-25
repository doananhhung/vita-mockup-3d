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

fn default_center() -> f32 {
    0.5
}

fn default_radius() -> f32 {
    0.85
}

/// Supported v1/v2 background modes composited in Pass 2 without invalidating Pass 1 cache.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BackgroundSpec {
    Transparent,
    Solid { rgb: [u8; 3] },
    LinearGradient { top_rgb: [u8; 3], bottom_rgb: [u8; 3] },
    RadialGradient {
        inner_rgb: [u8; 3],
        outer_rgb: [u8; 3],
        #[serde(default = "default_center")]
        center_x: f32,
        #[serde(default = "default_center")]
        center_y: f32,
        #[serde(default = "default_radius")]
        radius: f32,
    },
    MeshGradient {
        top_left_rgb: [u8; 3],
        top_right_rgb: [u8; 3],
        bottom_left_rgb: [u8; 3],
        bottom_right_rgb: [u8; 3],
    },
    Image {
        #[serde(default)]
        dim: f32,
        #[serde(default)]
        vignette: f32,
    },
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

fn validate_pass1_buffers(pass1: &Pass1Frame) -> Result<(), String> {
    let fw = pass1.frame_width as usize;
    let fh = pass1.frame_height as usize;
    let bx1 = (pass1.bbox.x as usize).saturating_add(pass1.bbox.w as usize);
    let by1 = (pass1.bbox.y as usize).saturating_add(pass1.bbox.h as usize);
    if bx1 > fw || by1 > fh {
        return Err(format!(
            "Pass 1 bbox ({},{} + {}x{}) exceeds frame {}x{}",
            pass1.bbox.x, pass1.bbox.y, pass1.bbox.w, pass1.bbox.h, fw, fh
        ));
    }
    let pixels = (pass1.bbox.w as usize).saturating_mul(pass1.bbox.h as usize);
    if pass1.body_rgba.len() != pixels * 4 {
        return Err(format!(
            "Pass 1 body_rgba length {} != expected {}",
            pass1.body_rgba.len(),
            pixels * 4
        ));
    }
    if pass1.screen_alpha.len() != pixels {
        return Err(format!(
            "Pass 1 screen_alpha length {} != expected {}",
            pass1.screen_alpha.len(),
            pixels
        ));
    }
    if pass1.glass_spec.len() != pixels * 3 {
        return Err(format!(
            "Pass 1 glass_spec length {} != expected {}",
            pass1.glass_spec.len(),
            pixels * 3
        ));
    }
    Ok(())
}

#[inline]
fn write_opaque_pixel(buf: &mut [u8], dst: usize, rgb: [u8; 3], rgba_output: bool) {
    buf[dst] = rgb[0];
    buf[dst + 1] = rgb[1];
    buf[dst + 2] = rgb[2];
    if rgba_output {
        buf[dst + 3] = 255;
    }
}

fn fill_solid(out: &mut [u8], rgb: [u8; 3], rgba_output: bool) {
    let ch = if rgba_output { 4 } else { 3 };
    for px in out.chunks_exact_mut(ch) {
        write_opaque_pixel(px, 0, rgb, rgba_output);
    }
}

fn fill_linear_gradient(
    out: &mut [u8],
    w: usize,
    h: usize,
    top: [u8; 3],
    bottom: [u8; 3],
    rgba_output: bool,
) {
    let ch = if rgba_output { 4 } else { 3 };
    let denom = h.saturating_sub(1).max(1) as f32;
    for y in 0..h {
        let t = y as f32 / denom;
        let rgb = [
            (f32::from(top[0]) * (1.0 - t) + f32::from(bottom[0]) * t).round() as u8,
            (f32::from(top[1]) * (1.0 - t) + f32::from(bottom[1]) * t).round() as u8,
            (f32::from(top[2]) * (1.0 - t) + f32::from(bottom[2]) * t).round() as u8,
        ];
        let row = &mut out[y * w * ch..(y + 1) * w * ch];
        for px in row.chunks_exact_mut(ch) {
            write_opaque_pixel(px, 0, rgb, rgba_output);
        }
    }
}

fn fill_radial_gradient(
    out: &mut [u8],
    w: usize,
    h: usize,
    inner: [u8; 3],
    outer: [u8; 3],
    center: (f32, f32),
    radius: f32,
    rgba_output: bool,
) {
    let ch = if rgba_output { 4 } else { 3 };
    let denom_x = w.saturating_sub(1).max(1) as f32;
    let denom_y = h.saturating_sub(1).max(1) as f32;
    let aspect = w as f32 / h.max(1) as f32;
    let inv_r = 1.0 / radius.max(1e-4);
    for y in 0..h {
        let dy = y as f32 / denom_y - center.1;
        let row = &mut out[y * w * ch..(y + 1) * w * ch];
        for x in 0..w {
            let dx = (x as f32 / denom_x - center.0) * aspect;
            let d = ((dx * dx + dy * dy).sqrt() * inv_r).clamp(0.0, 1.0);
            let t = d * d * (3.0 - 2.0 * d);
            let inv_t = 1.0 - t;
            let rgb = [
                (f32::from(inner[0]) * inv_t + f32::from(outer[0]) * t).round().clamp(0.0, 255.0) as u8,
                (f32::from(inner[1]) * inv_t + f32::from(outer[1]) * t).round().clamp(0.0, 255.0) as u8,
                (f32::from(inner[2]) * inv_t + f32::from(outer[2]) * t).round().clamp(0.0, 255.0) as u8,
            ];
            write_opaque_pixel(row, x * ch, rgb, rgba_output);
        }
    }
}

fn fill_mesh_gradient(
    out: &mut [u8],
    w: usize,
    h: usize,
    corners: [[u8; 3]; 4],
    rgba_output: bool,
) {
    let ch = if rgba_output { 4 } else { 3 };
    let denom_x = w.saturating_sub(1).max(1) as f32;
    let denom_y = h.saturating_sub(1).max(1) as f32;
    let [tl, tr, bl, br] = corners;
    for y in 0..h {
        let v = y as f32 / denom_y;
        let sv = v * v * (3.0 - 2.0 * v);
        let inv_sv = 1.0 - sv;
        let left = [
            f32::from(tl[0]) * inv_sv + f32::from(bl[0]) * sv,
            f32::from(tl[1]) * inv_sv + f32::from(bl[1]) * sv,
            f32::from(tl[2]) * inv_sv + f32::from(bl[2]) * sv,
        ];
        let right = [
            f32::from(tr[0]) * inv_sv + f32::from(br[0]) * sv,
            f32::from(tr[1]) * inv_sv + f32::from(br[1]) * sv,
            f32::from(tr[2]) * inv_sv + f32::from(br[2]) * sv,
        ];
        let row = &mut out[y * w * ch..(y + 1) * w * ch];
        for x in 0..w {
            let u = x as f32 / denom_x;
            let su = u * u * (3.0 - 2.0 * u);
            let inv_su = 1.0 - su;
            let rgb = [
                (left[0] * inv_su + right[0] * su).round().clamp(0.0, 255.0) as u8,
                (left[1] * inv_su + right[1] * su).round().clamp(0.0, 255.0) as u8,
                (left[2] * inv_su + right[2] * su).round().clamp(0.0, 255.0) as u8,
            ];
            write_opaque_pixel(row, x * ch, rgb, rgba_output);
        }
    }
}

fn apply_image_row(
    row: &mut [u8],
    src_row: &[u8],
    w: usize,
    denom_x: f32,
    dy2: f32,
    dim_gain: f32,
    vig_strength: f32,
    rgba_output: bool,
) {
    let ch = if rgba_output { 4 } else { 3 };
    for x in 0..w {
        let dx = (x as f32 / denom_x - 0.5) * 2.0;
        let r2 = ((dx * dx + dy2) * 0.5).clamp(0.0, 1.0);
        let gain = dim_gain * (1.0 - vig_strength * r2).clamp(0.0, 1.0);
        let s3 = x * 3;
        let rgb = [
            (f32::from(src_row[s3]) * gain).round().clamp(0.0, 255.0) as u8,
            (f32::from(src_row[s3 + 1]) * gain).round().clamp(0.0, 255.0) as u8,
            (f32::from(src_row[s3 + 2]) * gain).round().clamp(0.0, 255.0) as u8,
        ];
        write_opaque_pixel(row, x * ch, rgb, rgba_output);
    }
}

fn fill_image_background(
    out: &mut [u8],
    w: usize,
    h: usize,
    bg_rgb24: Option<&[u8]>,
    dim: f32,
    vignette: f32,
    rgba_output: bool,
) -> Result<(), String> {
    let expected = w * h * 3;
    let src = bg_rgb24.ok_or_else(|| "BackgroundSpec::Image requires bg_rgb24 buffer".to_string())?;
    if src.len() != expected {
        return Err(format!("BackgroundSpec::Image bg_rgb24 length {} != expected {}", src.len(), expected));
    }
    if dim <= 1e-6 && vignette <= 1e-6 && !rgba_output {
        out.copy_from_slice(src);
        return Ok(());
    }
    let ch = if rgba_output { 4 } else { 3 };
    let dim_gain = (1.0 - dim.clamp(0.0, 1.0)).clamp(0.0, 1.0);
    let vig_strength = vignette.clamp(0.0, 1.0);
    let denom_x = w.saturating_sub(1).max(1) as f32;
    let denom_y = h.saturating_sub(1).max(1) as f32;
    for y in 0..h {
        let dy = (y as f32 / denom_y - 0.5) * 2.0;
        apply_image_row(&mut out[y * w * ch..(y + 1) * w * ch], &src[y * w * 3..(y + 1) * w * 3], w, denom_x, dy * dy, dim_gain, vig_strength, rgba_output);
    }
    Ok(())
}

fn fill_background(
    out: &mut [u8],
    w: usize,
    h: usize,
    background: &BackgroundSpec,
    bg_rgb24: Option<&[u8]>,
    rgba_output: bool,
) -> Result<(), String> {
    match background {
        BackgroundSpec::Transparent => Ok(()),
        BackgroundSpec::Solid { rgb } => {
            fill_solid(out, *rgb, rgba_output);
            Ok(())
        }
        BackgroundSpec::LinearGradient { top_rgb, bottom_rgb } => {
            fill_linear_gradient(out, w, h, *top_rgb, *bottom_rgb, rgba_output);
            Ok(())
        }
        BackgroundSpec::RadialGradient { inner_rgb, outer_rgb, center_x, center_y, radius } => {
            fill_radial_gradient(out, w, h, *inner_rgb, *outer_rgb, (*center_x, *center_y), *radius, rgba_output);
            Ok(())
        }
        BackgroundSpec::MeshGradient { top_left_rgb, top_right_rgb, bottom_left_rgb, bottom_right_rgb } => {
            fill_mesh_gradient(out, w, h, [*top_left_rgb, *top_right_rgb, *bottom_left_rgb, *bottom_right_rgb], rgba_output);
            Ok(())
        }
        BackgroundSpec::Image { dim, vignette } => {
            fill_image_background(out, w, h, bg_rgb24, *dim, *vignette, rgba_output)
        }
    }
}

#[inline]
fn sample_screen_linear(
    screen_tex: Option<&Texture>,
    homography: Option<[f32; 9]>,
    fx: f32,
    fy: f32,
    aniso_taps: f32,
    dec_lut: &[f32; 256],
) -> Vec3 {
    let (Some(tex), Some(hm)) = (screen_tex, homography) else {
        return Vec3::splat(0.015);
    };
    let qx = hm[0] * fx + hm[1] * fy + hm[2];
    let qy = hm[3] * fx + hm[4] * fy + hm[5];
    let qz = hm[6] * fx + hm[7] * fy + hm[8];
    if qz.abs() <= 1e-8 {
        return Vec3::ZERO;
    }
    let inv_z = 1.0 / qz;
    let u = qx * inv_z;
    let v = qy * inv_z;
    let du_dx = (hm[0] - u * hm[6]) * inv_z;
    let dv_dx = (hm[3] - v * hm[6]) * inv_z;
    let du_dy = (hm[1] - u * hm[7]) * inv_z;
    let dv_dy = (hm[4] - v * hm[7]) * inv_z;
    tex.sample_rgb_clamped(Vec2::new(u, v), Vec2::new(du_dx, dv_dx), Vec2::new(du_dy, dv_dy), aniso_taps, dec_lut)
}

fn blend_foreground_pixel(
    out: &mut [u8],
    dst: usize,
    fg: [f32; 4],
    rgba_output: bool,
    is_transparent_bg: bool,
) {
    if rgba_output && is_transparent_bg {
        if fg[3] > 1e-5 {
            let inv_a = 1.0 / fg[3];
            out[dst] = ((fg[0] * inv_a).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            out[dst + 1] = ((fg[1] * inv_a).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            out[dst + 2] = ((fg[2] * inv_a).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            out[dst + 3] = (fg[3].clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        }
        return;
    }
    let inv = 1.0 - fg[3];
    out[dst] = ((fg[0] + f32::from(out[dst]) / 255.0 * inv).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
    out[dst + 1] = ((fg[1] + f32::from(out[dst + 1]) / 255.0 * inv).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
    out[dst + 2] = ((fg[2] + f32::from(out[dst + 2]) / 255.0 * inv).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
    if rgba_output {
        out[dst + 3] = 255;
    }
}

fn add_screen_pixel_contribution(
    fg: &mut [f32; 4],
    pass1: &Pass1Frame,
    local_idx: usize,
    sa_u8: u8,
    screen_tex: Option<&Texture>,
    homography: Option<[f32; 9]>,
    fx: f32,
    fy: f32,
    aniso_taps: f32,
    spec_scale: f32,
    lut: &[u8],
    dec_lut: &[f32; 256],
) {
    let a_s = f32::from(sa_u8) / 255.0;
    let s3 = local_idx * 3;
    let spec_lin = Vec3::new(
        f32::from(pass1.glass_spec[s3]),
        f32::from(pass1.glass_spec[s3 + 1]),
        f32::from(pass1.glass_spec[s3 + 2]),
    ) * spec_scale;
    let total_lin = sample_screen_linear(screen_tex, homography, fx, fy, aniso_taps, dec_lut) + spec_lin;
    fg[0] += f32::from(encode_srgb_u8(total_lin.x, lut)) / 255.0 * a_s;
    fg[1] += f32::from(encode_srgb_u8(total_lin.y, lut)) / 255.0 * a_s;
    fg[2] += f32::from(encode_srgb_u8(total_lin.z, lut)) / 255.0 * a_s;
    fg[3] = (fg[3] + a_s).min(1.0);
}

fn composite_bbox_pixels(
    out: &mut [u8],
    pass1: &Pass1Frame,
    screen_tex: Option<&Texture>,
    config: &Pass2Config,
    rgba_output: bool,
    is_transparent_bg: bool,
) {
    let w = pass1.frame_width as usize;
    let ch = if rgba_output { 4 } else { 3 };
    let lut = LINEAR_TO_SRGB_LUT.as_slice();
    let dec_lut = crate::texture::srgb_lut();
    let homography = pass1.screens.first().filter(|s| s.visible).map(|s| s.homography_px_to_uv);
    let spec_scale = (GLASS_SPEC_MAX / 255.0) * config.glass_reflection_intensity.max(0.0);
    let aniso_taps = config.aniso_max_taps.max(1.0);
    let (bx0, by0, bw, bh) = (pass1.bbox.x as usize, pass1.bbox.y as usize, pass1.bbox.w as usize, pass1.bbox.h as usize);

    for ly in 0..bh {
        let y = by0 + ly;
        let fy = y as f32 + 0.5;
        let row_dst = (y * w + bx0) * ch;
        let row_local = ly * bw;
        for lx in 0..bw {
            let local_idx = row_local + lx;
            let b4 = local_idx * 4;
            let body_a = pass1.body_rgba[b4 + 3];
            let sa_u8 = pass1.screen_alpha[local_idx];
            if body_a == 0 && sa_u8 == 0 {
                continue;
            }
            let dst = row_dst + lx * ch;
            // Fast path for ~95% interior opaque screen pixels (zero body alpha, full screen coverage).
            if sa_u8 == 255 && body_a == 0 {
                let s3 = local_idx * 3;
                let spec_lin = Vec3::new(
                    f32::from(pass1.glass_spec[s3]),
                    f32::from(pass1.glass_spec[s3 + 1]),
                    f32::from(pass1.glass_spec[s3 + 2]),
                ) * spec_scale;
                let total_lin = sample_screen_linear(screen_tex, homography, (bx0 + lx) as f32 + 0.5, fy, aniso_taps, dec_lut) + spec_lin;
                out[dst] = encode_srgb_u8(total_lin.x, lut);
                out[dst + 1] = encode_srgb_u8(total_lin.y, lut);
                out[dst + 2] = encode_srgb_u8(total_lin.z, lut);
                if rgba_output {
                    out[dst + 3] = 255;
                }
                continue;
            }
            // Fast path for opaque body-only pixels (no screen coverage).
            if sa_u8 == 0 && body_a == 255 {
                out[dst] = pass1.body_rgba[b4];
                out[dst + 1] = pass1.body_rgba[b4 + 1];
                out[dst + 2] = pass1.body_rgba[b4 + 2];
                if rgba_output {
                    out[dst + 3] = 255;
                }
                continue;
            }
            let mut fg = [
                f32::from(pass1.body_rgba[b4]) / 255.0,
                f32::from(pass1.body_rgba[b4 + 1]) / 255.0,
                f32::from(pass1.body_rgba[b4 + 2]) / 255.0,
                f32::from(body_a) / 255.0,
            ];
            if sa_u8 > 0 {
                add_screen_pixel_contribution(&mut fg, pass1, local_idx, sa_u8, screen_tex, homography, (bx0 + lx) as f32 + 0.5, fy, aniso_taps, spec_scale, lut, dec_lut);
            }
            blend_foreground_pixel(out, dst, fg, rgba_output, is_transparent_bg);
        }
    }
}

/// Pre-renders a static Pass 2 background into an RGB24/RGBA8 buffer once per shot.
pub fn build_background_buffer(
    w: usize,
    h: usize,
    background: &BackgroundSpec,
    bg_rgb24: Option<&[u8]>,
    rgba_output: bool,
) -> Result<Vec<u8>, String> {
    let channels = if rgba_output { 4 } else { 3 };
    let mut out = vec![0u8; w * h * channels];
    fill_background(&mut out, w, h, background, bg_rgb24, rgba_output)?;
    Ok(out)
}

/// Composites a Pass 1 frame into a reusable output buffer starting from a pre-rendered background buffer.
pub fn composite_pass2_from_bg_cache(
    out: &mut Vec<u8>,
    bg_cache: &[u8],
    pass1: &Pass1Frame,
    screen_tex: Option<&Texture>,
    config: &Pass2Config,
    rgba_output: bool,
    is_transparent_bg: bool,
) -> Result<(), String> {
    validate_pass1_buffers(pass1)?;
    let expected = (pass1.frame_width as usize) * (pass1.frame_height as usize) * (if rgba_output { 4 } else { 3 });
    if bg_cache.len() != expected {
        return Err(format!("Pass 2 bg_cache length {} != expected {}", bg_cache.len(), expected));
    }
    out.resize(expected, 0);
    out.copy_from_slice(bg_cache);
    if pass1.bbox.w == 0 || pass1.bbox.h == 0 {
        return Ok(());
    }
    composite_bbox_pixels(out, pass1, screen_tex, config, rgba_output, is_transparent_bg);
    Ok(())
}

/// Backwards-compatible v1 compositor wrapper for non-image backgrounds.
pub fn composite_pass2(
    pass1: &Pass1Frame,
    screen_tex: Option<&Texture>,
    background: &BackgroundSpec,
    config: &Pass2Config,
    rgba_output: bool,
) -> Vec<u8> {
    composite_pass2_with_bg(pass1, screen_tex, background, None, config, rgba_output)
        .expect("composite_pass2 requires valid non-image buffers; use composite_pass2_with_bg for fallible inputs")
}

/// Fallible Pass 2 compositor validating all Pass 1 and optional RGB24 background image buffers.
pub fn composite_pass2_with_bg(
    pass1: &Pass1Frame,
    screen_tex: Option<&Texture>,
    background: &BackgroundSpec,
    bg_rgb24: Option<&[u8]>,
    config: &Pass2Config,
    rgba_output: bool,
) -> Result<Vec<u8>, String> {
    validate_pass1_buffers(pass1)?;
    let w = pass1.frame_width as usize;
    let h = pass1.frame_height as usize;
    let channels = if rgba_output { 4 } else { 3 };
    let mut out = vec![0u8; w * h * channels];
    fill_background(&mut out, w, h, background, bg_rgb24, rgba_output)?;
    if pass1.bbox.w == 0 || pass1.bbox.h == 0 {
        return Ok(out);
    }
    let is_transparent_bg = matches!(background, BackgroundSpec::Transparent);
    composite_bbox_pixels(&mut out, pass1, screen_tex, config, rgba_output, is_transparent_bg);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pass1::{Bbox, ScreenProjection};

    #[test]
    fn pass2_preserves_exact_ui_color_without_tonemapping() {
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
            &Pass2Config { aniso_max_taps: 8.0, glass_reflection_intensity: 0.0 },
            false,
        );
        let p = (1 * 4 + 1) * 3;
        assert!((i16::from(out[p]) - 24).abs() <= 1);
        assert!((i16::from(out[p + 1]) - 200).abs() <= 1);
        assert!((i16::from(out[p + 2]) - 110).abs() <= 1);
        assert_eq!(&out[0..3], &[10, 10, 10]);
    }

    fn make_empty_frame(w: u32, h: u32) -> Pass1Frame {
        Pass1Frame { frame_width: w, frame_height: h, bbox: Bbox::default(), body_rgba: vec![], screen_alpha: vec![], glass_spec: vec![], screens: vec![] }
    }

    #[test]
    fn pass2_renders_radial_and_mesh_gradients() {
        let empty = make_empty_frame(5, 5);
        let radial = composite_pass2(
            &empty,
            None,
            &BackgroundSpec::RadialGradient { inner_rgb: [200, 100, 50], outer_rgb: [10, 20, 30], center_x: 0.5, center_y: 0.5, radius: 0.5 },
            &Pass2Config::default(),
            false,
        );
        let center = (2 * 5 + 2) * 3;
        assert_eq!(&radial[center..center + 3], &[200, 100, 50]);
        assert_eq!(&radial[0..3], &[10, 20, 30]);
        let mesh = composite_pass2(
            &empty,
            None,
            &BackgroundSpec::MeshGradient { top_left_rgb: [255, 0, 0], top_right_rgb: [0, 255, 0], bottom_left_rgb: [0, 0, 255], bottom_right_rgb: [255, 255, 255] },
            &Pass2Config::default(),
            false,
        );
        assert_eq!(&mesh[0..3], &[255, 0, 0]);
        assert_eq!(&mesh[4 * 3..4 * 3 + 3], &[0, 255, 0]);
        assert_eq!(&mesh[4 * 5 * 3..4 * 5 * 3 + 3], &[0, 0, 255]);
        assert_eq!(&mesh[(4 * 5 + 4) * 3..(4 * 5 + 4) * 3 + 3], &[255, 255, 255]);
    }

    #[test]
    fn pass2_renders_image_and_rejects_invalid_buffers() {
        let empty = make_empty_frame(4, 4);
        let bg = vec![200u8; 4 * 4 * 3];
        let out = composite_pass2_with_bg(&empty, None, &BackgroundSpec::Image { dim: 0.5, vignette: 0.5 }, Some(&bg), &Pass2Config::default(), false)
            .expect("valid image background should succeed");
        assert_eq!(&out[0..3], &[50, 50, 50]);
        assert!(composite_pass2_with_bg(&empty, None, &BackgroundSpec::Image { dim: 0.0, vignette: 0.0 }, None, &Pass2Config::default(), false).is_err());
        let bad_bbox = Pass1Frame { bbox: Bbox { x: 3, y: 3, w: 2, h: 2 }, ..empty };
        assert!(composite_pass2_with_bg(&bad_bbox, None, &BackgroundSpec::Transparent, None, &Pass2Config::default(), true).is_err());
    }
}
