//! Pass 2: Fast linear anisotropic screen compositing, Fresnel glass blend, and background fill.
//!
//! Pass 2 intentionally bypasses ACES/Neutral tone mapping on the screen UI layer so typography
//! and brand hex colors remain exact after H.264 encoding.

use std::sync::LazyLock;

use glam::{Vec2, Vec3};
use serde::{Deserialize, Serialize};

use crate::color::linear_to_srgb;
use crate::pass1::{GLASS_SPEC_MAX, Pass1Frame, ScreenProjection};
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
    if !rgba_output && out.len() >= 3 {
        out[..3].copy_from_slice(&rgb);
        let mut n = 3;
        while n < out.len() {
            let m = n.min(out.len() - n);
            out.copy_within(0..m, n);
            n += m;
        }
        return;
    }
    for px in out.chunks_exact_mut(ch) {
        write_opaque_pixel(px, 0, rgb, rgba_output);
    }
}

// Soft gradients rounded straight to bytes show as rings after encoding. The same 8x8 ordered dither as
// `src/render/blur.ts`; whole numbers come through unchanged.
const DITHER_8X8: [u8; 64] = [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
];

#[inline]
fn dithered(rgb: [f32; 3], x: usize, y: usize) -> [u8; 3] {
    let threshold = (f32::from(DITHER_8X8[(y & 7) * 8 + (x & 7)]) + 0.5) / 64.0;
    rgb.map(|value| (value + threshold).clamp(0.0, 255.0) as u8)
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
        let rgb = [0, 1, 2].map(|c| f32::from(top[c]) * (1.0 - t) + f32::from(bottom[c]) * t);
        // A row has one colour, so its pixels repeat every eight.
        let pattern: [[u8; 3]; 8] = std::array::from_fn(|x| dithered(rgb, x, y));
        let row = &mut out[y * w * ch..(y + 1) * w * ch];
        for (x, px) in row.chunks_exact_mut(ch).enumerate() {
            write_opaque_pixel(px, 0, pattern[x & 7], rgba_output);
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
            let rgb = [0, 1, 2].map(|c| f32::from(inner[c]) * inv_t + f32::from(outer[c]) * t);
            write_opaque_pixel(row, x * ch, dithered(rgb, x, y), rgba_output);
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
            let rgb = [0, 1, 2].map(|c| left[c] * inv_su + right[c] * su);
            write_opaque_pixel(row, x * ch, dithered(rgb, x, y), rgba_output);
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

/// The pictures on the displays of a device.
#[derive(Debug, Clone, Copy, Default)]
pub struct ScreenTextures<'a> {
    pub main: Option<&'a Texture>,
    /// The outer display of a foldable phone.
    pub cover: Option<&'a Texture>,
}

/// The piece of a display that a pixel shows.
#[derive(Debug, Clone, Copy)]
pub(crate) struct ScreenHit {
    pub index: usize,
    #[cfg_attr(not(test), allow(dead_code))]
    pub uv: Vec2,
    /// How far the pixel is outside of the piece, in shares of the display.
    pub outside: f32,
}

/// Finds the display piece at a pixel: the one that contains it, the nearest to the camera first.
/// A pixel on an edge can be just outside of every piece; then the closest piece wins.
pub(crate) fn locate_on_screen(screens: &[ScreenProjection], fx: f32, fy: f32) -> Option<ScreenHit> {
    let mut best: Option<(ScreenHit, f32)> = None;
    for (index, screen) in screens.iter().enumerate().filter(|(_, s)| s.visible) {
        let hm = &screen.homography_px_to_uv;
        // The third component is one over the distance from the camera.
        let near = hm[6] * fx + hm[7] * fy + hm[8];
        if near <= 1e-8 {
            continue;
        }
        let uv = Vec2::new(hm[0] * fx + hm[1] * fy + hm[2], hm[3] * fx + hm[4] * fy + hm[5]) / near;
        let [u0, u1] = screen.u_range;
        let outside = (u0 - uv.x).max(uv.x - u1).max(-uv.y).max(uv.y - 1.0).max(0.0);
        let better = best.is_none_or(|(b, b_near)| {
            if (outside - b.outside).abs() < 1e-4 { near > b_near } else { outside < b.outside }
        });
        if better {
            best = Some((ScreenHit { index, uv, outside }, near));
        }
    }
    best.map(|(hit, _)| hit)
}

/// The homography and picture at a pixel. Phones with one flat display always use the same one.
fn screen_at<'a>(
    screens: &[ScreenProjection],
    textures: ScreenTextures<'a>,
    fx: f32,
    fy: f32,
) -> (Option<&'a Texture>, Option<[f32; 9]>) {
    let screen = match screens {
        [only] => Some(only).filter(|s| s.visible),
        _ => locate_on_screen(screens, fx, fy).map(|hit| &screens[hit.index]),
    };
    let texture = if screen.is_some_and(|s| s.screen_id == 1) { textures.cover } else { textures.main };
    (texture, screen.map(|s| s.homography_px_to_uv))
}

fn sample_screen_linear(
    screen_tex: Option<&Texture>,
    homography: Option<[f32; 9]>,
    fx: f32,
    fy: f32,
    aniso_taps: f32,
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
    tex.sample_grad_clamped(Vec2::new(u, v), Vec2::new(du_dx, dv_dx), Vec2::new(du_dy, dv_dy), aniso_taps)
        .truncate()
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
    textures: ScreenTextures<'_>,
    fx: f32,
    fy: f32,
    aniso_taps: f32,
    spec_scale: f32,
    lut: &[u8],
) {
    let a_s = f32::from(sa_u8) / 255.0;
    let s3 = local_idx * 3;
    let spec_lin = Vec3::new(
        f32::from(pass1.glass_spec[s3]),
        f32::from(pass1.glass_spec[s3 + 1]),
        f32::from(pass1.glass_spec[s3 + 2]),
    ) * spec_scale;
    let (screen_tex, homography) = screen_at(&pass1.screens, textures, fx, fy);
    let total_lin = sample_screen_linear(screen_tex, homography, fx, fy, aniso_taps) + spec_lin;
    fg[0] += f32::from(encode_srgb_u8(total_lin.x, lut)) / 255.0 * a_s;
    fg[1] += f32::from(encode_srgb_u8(total_lin.y, lut)) / 255.0 * a_s;
    fg[2] += f32::from(encode_srgb_u8(total_lin.z, lut)) / 255.0 * a_s;
    fg[3] = (fg[3] + a_s).min(1.0);
}

fn composite_bbox_pixels(
    out: &mut [u8],
    pass1: &Pass1Frame,
    textures: ScreenTextures<'_>,
    config: &Pass2Config,
    rgba_output: bool,
    is_transparent_bg: bool,
) {
    let w = pass1.frame_width as usize;
    let ch = if rgba_output { 4 } else { 3 };
    let lut = LINEAR_TO_SRGB_LUT.as_slice();
    let spec_scale = (GLASS_SPEC_MAX / 255.0) * config.glass_reflection_intensity.max(0.0);
    let aniso_taps = config.aniso_max_taps.max(1.0);
    let (bx0, by0, bw, bh) = (pass1.bbox.x as usize, pass1.bbox.y as usize, pass1.bbox.w as usize, pass1.bbox.h as usize);

    for ly in 0..bh {
        let y = by0 + ly;
        let fy = y as f32 + 0.5;
        for lx in 0..bw {
            let local_idx = ly * bw + lx;
            let b4 = local_idx * 4;
            let sa_u8 = pass1.screen_alpha[local_idx];
            if pass1.body_rgba[b4 + 3] == 0 && sa_u8 == 0 {
                continue;
            }
            // Opaque screen interior, no body contribution or background blend.
            if sa_u8 == 255 && !rgba_output && pass1.body_rgba[b4..b4 + 4] == [0, 0, 0, 0] {
                let fx = (bx0 + lx) as f32 + 0.5;
                let (tex, hm) = screen_at(&pass1.screens, textures, fx, fy);
                let rgb = sample_screen_linear(tex, hm, fx, fy, aniso_taps);
                let dst = (y * w + bx0 + lx) * 3;
                for k in 0..3 {
                    out[dst + k] = encode_srgb_u8(rgb[k] + f32::from(pass1.glass_spec[local_idx * 3 + k]) * spec_scale, lut);
                }
                continue;
            }
            let mut fg = [
                f32::from(pass1.body_rgba[b4]) / 255.0,
                f32::from(pass1.body_rgba[b4 + 1]) / 255.0,
                f32::from(pass1.body_rgba[b4 + 2]) / 255.0,
                f32::from(pass1.body_rgba[b4 + 3]) / 255.0,
            ];
            if sa_u8 > 0 {
                add_screen_pixel_contribution(&mut fg, pass1, local_idx, sa_u8, textures, (bx0 + lx) as f32 + 0.5, fy, aniso_taps, spec_scale, lut);
            }
            blend_foreground_pixel(out, (y * w + bx0 + lx) * ch, fg, rgba_output, is_transparent_bg);
        }
    }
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
    composite_pass2_screens(pass1, ScreenTextures { main: screen_tex, cover: None }, background, bg_rgb24, config, rgba_output)
}

/// [`composite_pass2_with_bg`] with a picture for each display of a foldable phone.
pub fn composite_pass2_screens(
    pass1: &Pass1Frame,
    textures: ScreenTextures<'_>,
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
    composite_bbox_pixels(&mut out, pass1, textures, config, rgba_output, is_transparent_bg);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pass1::Bbox;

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
                u_range: [0.0, 1.0],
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
    fn pass2_dithers_a_soft_gradient_instead_of_banding_it() {
        let background = BackgroundSpec::LinearGradient { top_rgb: [10, 10, 10], bottom_rgb: [12, 12, 12] };
        let out = composite_pass2(&make_empty_frame(64, 256), None, &background, &Pass2Config::default(), false);
        for top in (0..256).step_by(8) {
            let sum: u32 = out[top * 64 * 3..(top + 8) * 64 * 3].iter().step_by(3).map(|&v| u32::from(v)).sum();
            let wanted = 10.0 + 2.0 * (top as f32 + 3.5) / 255.0;
            assert!((sum as f32 / 512.0 - wanted).abs() < 0.05, "rows from {top}: {}", sum as f32 / 512.0);
        }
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
