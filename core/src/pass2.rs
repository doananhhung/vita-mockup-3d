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

/// Anti-aliased rounded rectangle redaction/skeleton block painted in screen UV space (`[0, 1]`).
///
/// `u`, `v`, `w`, `h` are normalized to `[0, 1]` with origin at top-left (`(0, 0)`).
/// `radius_uv` is measured relative to `min(width, height)` in pixels so rounded corners remain
/// circular across portrait and landscape screens, clamped to half the smaller rect side.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRedactRect {
    pub u: f32,
    pub v: f32,
    pub w: f32,
    pub h: f32,
    #[serde(default)]
    pub radius_uv: f32,
    pub rgb: [u8; 3],
}

/// Configurable Pass 2 compositing parameters.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Pass2Config {
    /// Configurable anisotropic tap cap (e.g. `8.0`, set to `1.0` for bilinear A/B comparison).
    pub aniso_max_taps: f32,
    /// Fresnel studio reflection strength added over linear screen pixels (default `0.04`).
    pub glass_reflection_intensity: f32,
    /// Linear-light screen dim factor in `[0.0, 1.0]` (`0.0` = untouched, `1.0` = black screen).
    /// Applied to sampled linear screen RGB before adding `glass_spec` so body & glass stay crisp.
    #[serde(default)]
    pub screen_dim: f32,
    /// Optical screen blur radius in screen-texture pixels (`0.0` = sharp), applied via
    /// [`apply_screen_fx_rgb24`] prior to texture upload so 3D body & glass remain sharp.
    #[serde(default)]
    pub screen_blur_px: f32,
    /// Perceptual sRGB screen scrim opacity in `[0.0, 1.0]` (`0.0` = exact no-op).
    /// Attenuates linear glass specular by `(1.0 - opacity * 0.75)` before sRGB encoding and
    /// blends the encoded sRGB screen pixel toward `screen_scrim_rgb`, leaving `body_rgba` untouched.
    #[serde(default)]
    pub screen_scrim_opacity: f32,
    /// Target sRGB tint color `[R, G, B]` for the perceptual screen scrim (default `[0, 0, 0]`).
    #[serde(default)]
    pub screen_scrim_rgb: [u8; 3],
}

impl Default for Pass2Config {
    fn default() -> Self {
        Self {
            aniso_max_taps: 8.0,
            glass_reflection_intensity: 0.04,
            screen_dim: 0.0,
            screen_blur_px: 0.0,
            screen_scrim_opacity: 0.0,
            screen_scrim_rgb: [0, 0, 0],
        }
    }
}

const MAX_SCREEN_BLUR_RADIUS: usize = 256;

fn paint_rounded_redact_rect(
    buf: &mut [u8],
    width: usize,
    height: usize,
    rect: &ScreenRedactRect,
) {
    if !rect.u.is_finite()
        || !rect.v.is_finite()
        || !rect.w.is_finite()
        || !rect.h.is_finite()
        || rect.w <= 0.0
        || rect.h <= 0.0
    {
        return;
    }
    let wf = width as f32;
    let hf = height as f32;
    let x0 = rect.u * wf;
    let y0 = rect.v * hf;
    let rw = rect.w * wf;
    let rh = rect.h * hf;
    let x1 = x0 + rw;
    let y1 = y0 + rh;
    let min_x = (x0 - 1.0).floor().max(0.0).min(wf) as usize;
    let max_x = (x1 + 1.0).ceil().max(0.0).min(wf) as usize;
    let min_y = (y0 - 1.0).floor().max(0.0).min(hf) as usize;
    let max_y = (y1 + 1.0).ceil().max(0.0).min(hf) as usize;
    if min_x >= max_x || min_y >= max_y {
        return;
    }

    let cx = x0 + rw * 0.5;
    let cy = y0 + rh * 0.5;
    let hx = rw * 0.5;
    let hy = rh * 0.5;
    let raw_r = if rect.radius_uv.is_finite() {
        rect.radius_uv.max(0.0) * wf.min(hf)
    } else {
        0.0
    };
    let r = raw_r.clamp(0.0, hx.min(hy));
    let inner_x = hx - r;
    let inner_y = hy - r;

    for py in min_y..max_y {
        let qy = (py as f32 + 0.5 - cy).abs() - inner_y;
        let qy_pos = qy.max(0.0);
        let row_off = py * width * 3;
        for px in min_x..max_x {
            let qx = (px as f32 + 0.5 - cx).abs() - inner_x;
            let outside = qx.max(0.0).hypot(qy_pos);
            let inside = qx.max(qy).min(0.0);
            let dist = outside + inside - r;
            let alpha = (0.5 - dist).clamp(0.0, 1.0);
            if alpha <= 0.0 {
                continue;
            }
            let idx = row_off + px * 3;
            if alpha >= 1.0 {
                buf[idx] = rect.rgb[0];
                buf[idx + 1] = rect.rgb[1];
                buf[idx + 2] = rect.rgb[2];
            } else {
                let inv = 1.0 - alpha;
                buf[idx] = (f32::from(buf[idx]) * inv + f32::from(rect.rgb[0]) * alpha + 0.5)
                    .clamp(0.0, 255.0) as u8;
                buf[idx + 1] = (f32::from(buf[idx + 1]) * inv
                    + f32::from(rect.rgb[1]) * alpha
                    + 0.5)
                    .clamp(0.0, 255.0) as u8;
                buf[idx + 2] = (f32::from(buf[idx + 2]) * inv
                    + f32::from(rect.rgb[2]) * alpha
                    + 0.5)
                    .clamp(0.0, 255.0) as u8;
            }
        }
    }
}

fn box_blur_horizontal_rgb24(
    src: &[u8],
    dst: &mut [u8],
    width: usize,
    height: usize,
    radius: usize,
) {
    let stride = width * 3;
    let win = radius * 2 + 1;
    let inv = 1.0 / win as f32;
    let r_plus_1 = (radius + 1) as i32;
    let last_x = width - 1;

    for y in 0..height {
        let row_off = y * stride;
        let src_row = &src[row_off..row_off + stride];
        let dst_row = &mut dst[row_off..row_off + stride];

        let mut sum_r = i32::from(src_row[0]) * r_plus_1;
        let mut sum_g = i32::from(src_row[1]) * r_plus_1;
        let mut sum_b = i32::from(src_row[2]) * r_plus_1;
        for dx in 1..=radius {
            let cx = dx.min(last_x) * 3;
            sum_r += i32::from(src_row[cx]);
            sum_g += i32::from(src_row[cx + 1]);
            sum_b += i32::from(src_row[cx + 2]);
        }

        for x in 0..width {
            let o = x * 3;
            dst_row[o] = (sum_r as f32 * inv + 0.5).clamp(0.0, 255.0) as u8;
            dst_row[o + 1] = (sum_g as f32 * inv + 0.5).clamp(0.0, 255.0) as u8;
            dst_row[o + 2] = (sum_b as f32 * inv + 0.5).clamp(0.0, 255.0) as u8;
            if x + 1 < width {
                let lx = x.saturating_sub(radius) * 3;
                let rx = (x + radius + 1).min(last_x) * 3;
                sum_r += i32::from(src_row[rx]) - i32::from(src_row[lx]);
                sum_g += i32::from(src_row[rx + 1]) - i32::from(src_row[lx + 1]);
                sum_b += i32::from(src_row[rx + 2]) - i32::from(src_row[lx + 2]);
            }
        }
    }
}

fn box_blur_vertical_rgb24(
    src: &[u8],
    dst: &mut [u8],
    width: usize,
    height: usize,
    radius: usize,
    col_sum: &mut [i32],
) {
    let stride = width * 3;
    let win = radius * 2 + 1;
    let inv = 1.0 / win as f32;
    let r_plus_1 = (radius + 1) as i32;
    let last_y = height - 1;

    let first_row = &src[0..stride];
    for i in 0..stride {
        col_sum[i] = i32::from(first_row[i]) * r_plus_1;
    }
    for dy in 1..=radius {
        let cy = dy.min(last_y);
        let row = &src[cy * stride..(cy + 1) * stride];
        for i in 0..stride {
            col_sum[i] += i32::from(row[i]);
        }
    }

    for y in 0..height {
        let dst_row = &mut dst[y * stride..(y + 1) * stride];
        for i in 0..stride {
            dst_row[i] = (col_sum[i] as f32 * inv + 0.5).clamp(0.0, 255.0) as u8;
        }
        if y + 1 < height {
            let top_y = y.saturating_sub(radius);
            let bot_y = (y + radius + 1).min(last_y);
            let top_row = &src[top_y * stride..(top_y + 1) * stride];
            let bot_row = &src[bot_y * stride..(bot_y + 1) * stride];
            for i in 0..stride {
                col_sum[i] += i32::from(bot_row[i]) - i32::from(top_row[i]);
            }
        }
    }
}

/// Applies per-screen Pass 2 FX to an RGB24 screen texture buffer in UV space:
/// 1. Anti-aliased rounded-rect skeleton redaction fills (`redact_rects`), where `u, v, w, h` are
///    in `[0, 1]` (origin top-left) and `radius_uv` is scaled by `min(width, height)` pixels.
/// 2. Fast 2-iteration separable box blur (approximating Gaussian optical blur) when `blur_px > 0`.
///
/// Running these effects in screen-texture space prior to Pass 2 homography compositing keeps the
/// 3D device body, bezel, cutout pill, and glass Fresnel specular 100% razor-sharp.
pub fn apply_screen_fx_rgb24(
    src_rgb: &[u8],
    width: u32,
    height: u32,
    blur_px: f32,
    redact_rects: &[ScreenRedactRect],
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let expected = w.saturating_mul(h).saturating_mul(3);
    if w == 0 || h == 0 || expected == 0 {
        return Vec::new();
    }
    let mut buf = if src_rgb.len() >= expected {
        src_rgb[..expected].to_vec()
    } else {
        let mut padded = vec![0u8; expected];
        padded[..src_rgb.len()].copy_from_slice(src_rgb);
        padded
    };

    for rect in redact_rects {
        paint_rounded_redact_rect(&mut buf, w, h, rect);
    }

    let r1 = if blur_px.is_finite() && blur_px > 0.0 {
        (blur_px.round() as usize).min(MAX_SCREEN_BLUR_RADIUS)
    } else {
        0
    };
    if r1 > 0 {
        let r2 = ((r1 as f32) * 0.7).round().max(1.0) as usize;
        let mut scratch = vec![0u8; expected];
        let mut col_sum = vec![0i32; w * 3];
        box_blur_horizontal_rgb24(&buf, &mut scratch, w, h, r1);
        box_blur_vertical_rgb24(&scratch, &mut buf, w, h, r1, &mut col_sum);
        box_blur_horizontal_rgb24(&buf, &mut scratch, w, h, r2);
        box_blur_vertical_rgb24(&scratch, &mut buf, w, h, r2, &mut col_sum);
    }

    buf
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

#[inline]
fn blend_scrim_u8(enc_c: u8, scrim_c: u8, scrim_op: f32) -> u8 {
    (f32::from(enc_c) * (1.0 - scrim_op) + f32::from(scrim_c) * scrim_op)
        .round()
        .clamp(0.0, 255.0) as u8
}

#[inline]
fn encode_screen_srgb_with_scrim(
    total_lin: Vec3,
    scrim_op: f32,
    scrim_rgb: [u8; 3],
    lut: &[u8],
) -> [u8; 3] {
    let r = encode_srgb_u8(total_lin.x, lut);
    let g = encode_srgb_u8(total_lin.y, lut);
    let b = encode_srgb_u8(total_lin.z, lut);
    if scrim_op > 0.0 {
        [
            blend_scrim_u8(r, scrim_rgb[0], scrim_op),
            blend_scrim_u8(g, scrim_rgb[1], scrim_op),
            blend_scrim_u8(b, scrim_rgb[2], scrim_op),
        ]
    } else {
        [r, g, b]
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
    screen_gain: f32,
    scrim_op: f32,
    scrim_rgb: [u8; 3],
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
    let screen_lin = sample_screen_linear(screen_tex, homography, fx, fy, aniso_taps, dec_lut) * screen_gain;
    let total_lin = screen_lin + spec_lin;
    let [sr, sg, sb] = encode_screen_srgb_with_scrim(total_lin, scrim_op, scrim_rgb, lut);
    fg[0] += f32::from(sr) / 255.0 * a_s;
    fg[1] += f32::from(sg) / 255.0 * a_s;
    fg[2] += f32::from(sb) / 255.0 * a_s;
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
    let scrim_op = if config.screen_scrim_opacity.is_finite() {
        config.screen_scrim_opacity.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let scrim_rgb = config.screen_scrim_rgb;
    let spec_scale_base = (GLASS_SPEC_MAX / 255.0) * config.glass_reflection_intensity.max(0.0);
    let spec_scale = if scrim_op > 0.0 {
        spec_scale_base * (1.0 - scrim_op * 0.75)
    } else {
        spec_scale_base
    };
    let screen_gain = 1.0 - if config.screen_dim.is_finite() { config.screen_dim.clamp(0.0, 1.0) } else { 0.0 };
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
                let screen_lin = sample_screen_linear(screen_tex, homography, (bx0 + lx) as f32 + 0.5, fy, aniso_taps, dec_lut) * screen_gain;
                let total_lin = screen_lin + spec_lin;
                let [sr, sg, sb] = encode_screen_srgb_with_scrim(total_lin, scrim_op, scrim_rgb, lut);
                out[dst] = sr;
                out[dst + 1] = sg;
                out[dst + 2] = sb;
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
                add_screen_pixel_contribution(
                    &mut fg,
                    pass1,
                    local_idx,
                    sa_u8,
                    screen_tex,
                    homography,
                    (bx0 + lx) as f32 + 0.5,
                    fy,
                    aniso_taps,
                    spec_scale,
                    screen_gain,
                    scrim_op,
                    scrim_rgb,
                    lut,
                    dec_lut,
                );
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
                screen_to_px_clip: [0.0; 9],
                normal_px_clip: [0.0; 3],
                screen_bbox: Bbox { x: 1, y: 1, w: 2, h: 2 },
                projected_width_px: 2.0,
                projected_height_px: 2.0,
            }],
        };
        let out = composite_pass2(
            &pass1,
            Some(&tex),
            &BackgroundSpec::Solid { rgb: [10, 10, 10] },
            &Pass2Config { aniso_max_taps: 8.0, glass_reflection_intensity: 0.0, ..Pass2Config::default() },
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

    #[test]
    fn pass2_screen_dim_preserves_body_and_glass_spec() {
        let tex = Texture::from_rgba8(2, 2, &[200, 160, 120, 255].repeat(4), true);
        // 3x1 bbox: pixel 0 = opaque body, pixel 1 = opaque screen + glass_spec, pixel 2 = blended bezel/screen + glass_spec.
        let pass1 = Pass1Frame {
            frame_width: 3,
            frame_height: 1,
            bbox: Bbox { x: 0, y: 0, w: 3, h: 1 },
            body_rgba: vec![
                90, 120, 150, 255, // opaque body
                0, 0, 0, 0,        // pure screen
                45, 60, 75, 128,   // premultiplied 50% body edge
            ],
            screen_alpha: vec![0, 255, 127],
            glass_spec: vec![
                0, 0, 0,
                64, 64, 64,
                64, 64, 64,
            ],
            screens: vec![ScreenProjection {
                screen_id: 0,
                visible: true,
                homography_px_to_uv: [1.0 / 3.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
                screen_to_px_clip: [0.0; 9],
                normal_px_clip: [0.0; 3],
                screen_bbox: Bbox { x: 1, y: 0, w: 2, h: 1 },
                projected_width_px: 2.0,
                projected_height_px: 1.0,
            }],
        };
        let bg = BackgroundSpec::Solid { rgb: [10, 10, 10] };

        let sharp = composite_pass2(
            &pass1,
            Some(&tex),
            &bg,
            &Pass2Config { aniso_max_taps: 8.0, glass_reflection_intensity: 0.0, screen_dim: 0.0, screen_blur_px: 0.0, ..Pass2Config::default() },
            false,
        );
        let dimmed = composite_pass2(
            &pass1,
            Some(&tex),
            &bg,
            &Pass2Config { aniso_max_taps: 8.0, glass_reflection_intensity: 0.0, screen_dim: 0.5, screen_blur_px: 0.0, ..Pass2Config::default() },
            false,
        );
        let black_with_spec = composite_pass2(
            &pass1,
            Some(&tex),
            &bg,
            &Pass2Config { aniso_max_taps: 8.0, glass_reflection_intensity: 0.5, screen_dim: 1.0, screen_blur_px: 0.0, ..Pass2Config::default() },
            false,
        );

        // Opaque body pixel must stay bit-for-bit identical under all screen_dim values.
        assert_eq!(&sharp[0..3], &[90, 120, 150]);
        assert_eq!(&dimmed[0..3], &[90, 120, 150]);
        assert_eq!(&black_with_spec[0..3], &[90, 120, 150]);

        // Pure screen pixel dims strictly in linear light (~0.5x linear => ~0.73x sRGB).
        assert!(dimmed[3] < sharp[3] && dimmed[3] > 100);
        assert!(dimmed[4] < sharp[4] && dimmed[4] > 80);
        assert!(dimmed[5] < sharp[5] && dimmed[5] > 60);

        // Blended edge pixel dims strictly compared to sharp while retaining body contribution.
        assert!(dimmed[6] < sharp[6] && dimmed[6] >= 45);
        assert!(dimmed[7] < sharp[7] && dimmed[7] >= 60);

        // With screen_dim = 1.0 and glass_reflection_intensity = 0.5, glass_spec remains visible!
        // spec_lin = 64 * (GLASS_SPEC_MAX / 255.0) * 0.5 ≈ 0.251 => sRGB ≈ 137.
        assert!(black_with_spec[3] > 125 && black_with_spec[3] < 150);
        assert_eq!(black_with_spec[3], black_with_spec[4]);
        assert_eq!(black_with_spec[4], black_with_spec[5]);
        // Blended pixel also retains body + glass specular contribution.
        assert!(black_with_spec[6] > 90);
    }

    #[test]
    fn apply_screen_fx_blurs_checkerboard_and_preserves_uniform_color() {
        let (w, h) = (64u32, 64u32);
        let mut checker = vec![0u8; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let v = if ((x / 4) + (y / 4)) % 2 == 0 { 255u8 } else { 0u8 };
                let idx = ((y * w + x) * 3) as usize;
                checker[idx] = v;
                checker[idx + 1] = v;
                checker[idx + 2] = v;
            }
        }
        let noop = apply_screen_fx_rgb24(&checker, w, h, 0.0, &[]);
        assert_eq!(noop, checker);

        let blurred = apply_screen_fx_rgb24(&checker, w, h, 8.0, &[]);
        assert_eq!(blurred.len(), checker.len());

        let variance = |buf: &[u8]| -> f64 {
            let n = (w * h) as f64;
            let mean: f64 = buf.chunks_exact(3).map(|c| f64::from(c[0])).sum::<f64>() / n;
            buf.chunks_exact(3).map(|c| {
                let d = f64::from(c[0]) - mean;
                d * d
            }).sum::<f64>() / n
        };
        let sharp_var = variance(&checker);
        let blur_var = variance(&blurred);
        assert!(blur_var < sharp_var * 0.05, "Expected >95% variance drop on 4px checkerboard, sharp={sharp_var:.1}, blur={blur_var:.1}");

        // Uniform solid color must survive blur with zero energy drift.
        let mut solid = Vec::with_capacity((w * h * 3) as usize);
        for _ in 0..(w * h) {
            solid.extend_from_slice(&[42, 137, 211]);
        }
        let blurred_solid = apply_screen_fx_rgb24(&solid, w, h, 10.0, &[]);
        assert_eq!(blurred_solid, solid);
    }

    #[test]
    fn apply_screen_fx_paints_rounded_redact_rects_in_uv_space() {
        let (w, h) = (100u32, 200u32);
        let bg = [20u8, 40, 60];
        let mut src = Vec::with_capacity((w * h * 3) as usize);
        for _ in 0..(w * h) {
            src.extend_from_slice(&bg);
        }
        let rect = ScreenRedactRect {
            u: 0.2,
            v: 0.25,
            w: 0.6,
            h: 0.2,
            radius_uv: 0.08, // 8px circular corner radius relative to min(100, 200)
            rgb: [210, 215, 225],
        };
        let out = apply_screen_fx_rgb24(&src, w, h, 0.0, &[rect]);
        let px = |x: u32, y: u32| -> [u8; 3] {
            let i = ((y * w + x) * 3) as usize;
            [out[i], out[i + 1], out[i + 2]]
        };
        // Center of rect: u=0.5 (x=50), v=0.35 (y=70) -> exact solid fill.
        assert_eq!(px(50, 70), [210, 215, 225]);
        // Well outside rect -> untouched background.
        assert_eq!(px(5, 5), bg);
        assert_eq!(px(50, 120), bg);
        // Bounding-box corner (x=20, y=50) is carved out by circular radius=8px -> untouched bg.
        assert_eq!(px(20, 50), bg);
        assert_eq!(px(79, 50), bg);
        assert_eq!(px(20, 89), bg);
        assert_eq!(px(79, 89), bg);
        // Just inside straight top edge past the corner radius (x=30, y=51) -> solid fill.
        assert_eq!(px(30, 51), [210, 215, 225]);
        // Just inside straight left edge past the corner radius (x=21, y=60) -> solid fill.
        assert_eq!(px(21, 60), [210, 215, 225]);
    }

    #[test]
    fn pass2_perceptual_scrim_dims_white_tints_and_preserves_body() {
        let white_tex = Texture::from_rgba8(2, 2, &[255, 255, 255, 255].repeat(4), true);
        let pass1 = Pass1Frame {
            frame_width: 3,
            frame_height: 1,
            bbox: Bbox { x: 0, y: 0, w: 3, h: 1 },
            body_rgba: vec![
                90, 120, 150, 255, // opaque body
                0, 0, 0, 0,        // pure opaque screen
                45, 60, 75, 128,   // premultiplied 50% body / 50% screen edge
            ],
            screen_alpha: vec![0, 255, 127],
            glass_spec: vec![0; 3 * 3],
            screens: vec![ScreenProjection {
                screen_id: 0,
                visible: true,
                homography_px_to_uv: [1.0 / 3.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
                screen_to_px_clip: [0.0; 9],
                normal_px_clip: [0.0; 3],
                screen_bbox: Bbox { x: 1, y: 0, w: 2, h: 1 },
                projected_width_px: 2.0,
                projected_height_px: 1.0,
            }],
        };
        let bg = BackgroundSpec::Solid { rgb: [10, 10, 10] };

        // Serde backward compatibility: omitted scrim fields default to exact no-op.
        let deser: Pass2Config = serde_json::from_str(
            r#"{"aniso_max_taps":8.0,"glass_reflection_intensity":0.0}"#,
        )
        .expect("legacy Pass2Config JSON should deserialize");
        assert_eq!(deser.screen_scrim_opacity, 0.0);
        assert_eq!(deser.screen_scrim_rgb, [0, 0, 0]);

        let base = composite_pass2(&pass1, Some(&white_tex), &bg, &deser, false);
        assert_eq!(&base[0..3], &[90, 120, 150]);
        assert_eq!(&base[3..6], &[255, 255, 255]);

        // Perceptual black scrim opacity 0.55 maps white 255 -> round(255 * 0.45) = 115.
        let black_scrim = composite_pass2(
            &pass1,
            Some(&white_tex),
            &bg,
            &Pass2Config {
                glass_reflection_intensity: 0.0,
                screen_scrim_opacity: 0.55,
                screen_scrim_rgb: [0, 0, 0],
                ..Pass2Config::default()
            },
            false,
        );
        assert_eq!(&black_scrim[0..3], &[90, 120, 150], "opaque body must remain bit-for-bit identical");
        assert_eq!(&black_scrim[3..6], &[115, 115, 115], "white screen with 0.55 black scrim must dim to 115");
        assert!(black_scrim[6] < base[6] && black_scrim[6] >= 45, "blended edge must dim while keeping body");
        assert!(black_scrim[7] < base[7] && black_scrim[7] >= 60);
        assert!(black_scrim[8] < base[8] && black_scrim[8] >= 75);

        // Non-black scrim tint [20, 40, 80] at opacity 0.6 blends white -> [114, 126, 150].
        let tinted = composite_pass2(
            &pass1,
            Some(&white_tex),
            &bg,
            &Pass2Config {
                glass_reflection_intensity: 0.0,
                screen_scrim_opacity: 0.6,
                screen_scrim_rgb: [20, 40, 80],
                ..Pass2Config::default()
            },
            false,
        );
        assert_eq!(&tinted[0..3], &[90, 120, 150], "opaque body must remain bit-for-bit identical under tinted scrim");
        assert_eq!(&tinted[3..6], &[114, 126, 150]);
        assert!(tinted[8] > tinted[7] && tinted[7] > tinted[6], "blended edge must preserve tint channel ordering");

        // Clamping & non-finite safety: NaN and negative opacity are exact no-ops; >1.0 clamps to 1.0.
        let nan_scrim = composite_pass2(
            &pass1,
            Some(&white_tex),
            &bg,
            &Pass2Config {
                glass_reflection_intensity: 0.0,
                screen_scrim_opacity: f32::NAN,
                screen_scrim_rgb: [20, 40, 80],
                ..Pass2Config::default()
            },
            false,
        );
        assert_eq!(nan_scrim, base);

        let full_scrim = composite_pass2(
            &pass1,
            Some(&white_tex),
            &bg,
            &Pass2Config {
                glass_reflection_intensity: 0.0,
                screen_scrim_opacity: 1.5,
                screen_scrim_rgb: [20, 40, 80],
                ..Pass2Config::default()
            },
            false,
        );
        assert_eq!(&full_scrim[0..3], &[90, 120, 150]);
        assert_eq!(&full_scrim[3..6], &[20, 40, 80]);
    }

    #[test]
    fn pass2_perceptual_scrim_attenuates_glass_spec_wash() {
        let black_tex = Texture::from_rgba8(2, 2, &[0, 0, 0, 255].repeat(4), true);
        let pass1 = Pass1Frame {
            frame_width: 3,
            frame_height: 1,
            bbox: Bbox { x: 0, y: 0, w: 3, h: 1 },
            body_rgba: vec![
                90, 120, 150, 255, // opaque body
                0, 0, 0, 0,        // pure screen with strong glass_spec
                45, 60, 75, 128,   // blended edge with strong glass_spec
            ],
            screen_alpha: vec![0, 255, 127],
            glass_spec: vec![
                0, 0, 0,
                128, 128, 128,
                128, 128, 128,
            ],
            screens: vec![ScreenProjection {
                screen_id: 0,
                visible: true,
                homography_px_to_uv: [1.0 / 3.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
                screen_to_px_clip: [0.0; 9],
                normal_px_clip: [0.0; 3],
                screen_bbox: Bbox { x: 1, y: 0, w: 2, h: 1 },
                projected_width_px: 2.0,
                projected_height_px: 1.0,
            }],
        };
        let bg = BackgroundSpec::Solid { rgb: [10, 10, 10] };

        let no_scrim = composite_pass2(
            &pass1,
            Some(&black_tex),
            &bg,
            &Pass2Config {
                glass_reflection_intensity: 0.5,
                screen_scrim_opacity: 0.0,
                screen_scrim_rgb: [0, 0, 0],
                ..Pass2Config::default()
            },
            false,
        );
        let scrim_op = 0.6_f32;
        let with_scrim = composite_pass2(
            &pass1,
            Some(&black_tex),
            &bg,
            &Pass2Config {
                glass_reflection_intensity: 0.5,
                screen_scrim_opacity: scrim_op,
                screen_scrim_rgb: [0, 0, 0],
                ..Pass2Config::default()
            },
            false,
        );

        // Body pixel stays bit-for-bit identical.
        assert_eq!(&no_scrim[0..3], &[90, 120, 150]);
        assert_eq!(&with_scrim[0..3], &[90, 120, 150]);

        // If glass_spec were NOT attenuated by (1 - scrim_op * 0.75) before encoding,
        // the result would be round(no_scrim * (1 - scrim_op)).
        let unattenuated_expected = (f32::from(no_scrim[3]) * (1.0 - scrim_op)).round() as u8;
        let lut = LINEAR_TO_SRGB_LUT.as_slice();
        let spec_lin = 128.0 * (GLASS_SPEC_MAX / 255.0) * 0.5 * (1.0 - scrim_op * 0.75);
        let attenuated_expected = blend_scrim_u8(encode_srgb_u8(spec_lin, lut), 0, scrim_op);

        assert!(
            with_scrim[3] + 10 < unattenuated_expected,
            "glass_spec must be strongly attenuated before sRGB scrim blend: got {}, unattenuated would be {}",
            with_scrim[3],
            unattenuated_expected
        );
        assert!(
            (i16::from(with_scrim[3]) - i16::from(attenuated_expected)).abs() <= 1,
            "expected attenuated specular pixel ~{}, got {}",
            attenuated_expected,
            with_scrim[3]
        );
        assert_eq!(with_scrim[3], with_scrim[4]);
        assert_eq!(with_scrim[4], with_scrim[5]);

        // Blended edge pixel also receives attenuated glass specular contribution.
        let unattenuated_edge = (45.0 + f32::from(unattenuated_expected) * (127.0 / 255.0)).round() as u8;
        assert!(
            with_scrim[6] + 5 < unattenuated_edge,
            "blended edge glass_spec must also be attenuated: got {}, unattenuated edge ~{}",
            with_scrim[6],
            unattenuated_edge
        );
    }
}
