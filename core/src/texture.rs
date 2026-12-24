use std::sync::{Arc, OnceLock};

use glam::{Vec2, Vec4};

use crate::Rgb;
use crate::color::{linear_to_srgb, srgb_to_linear};

/// An RGBA8 image that materials sample. Sampling supports trilinear mipmaps and
/// anisotropic filtering in linear light. Clones share the mipmap levels.
#[derive(Clone)]
pub struct Texture {
    pub width: u32,
    pub height: u32,
    levels: Arc<Vec<Level>>,
    /// True for color data (sRGB decoded to linear on sample). False for linear maps.
    pub srgb: bool,
    /// UV scale applied before sampling: `uv * repeat + offset`.
    pub repeat: Vec2,
    /// UV offset applied before sampling, after `repeat`.
    pub offset: Vec2,
}

#[derive(Clone)]
struct Level {
    width: u32,
    height: u32,
    data: Vec<[u8; 4]>,
}

impl std::fmt::Debug for Texture {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Texture")
            .field("width", &self.width)
            .field("height", &self.height)
            .field("srgb", &self.srgb)
            .field("levels", &self.levels.len())
            .finish_non_exhaustive()
    }
}

impl Texture {
    /// Replace whole RGB scanlines and refresh only affected rows of each mip.
    /// The same downsampler is used for full builds and incremental updates.
    pub fn update_rgb_rows(&mut self, row: u32, rgb: &[u8]) {
        let width = self.width as usize;
        let mut start = row as usize;
        let mut end = start + rgb.len() / (3 * width);
        assert!(end <= self.height as usize && rgb.len() % (3 * width) == 0);
        let levels = Arc::make_mut(&mut self.levels);
        for (dst, src) in levels[0].data[start * width..end * width].iter_mut().zip(rgb.chunks_exact(3)) {
            *dst = [src[0], src[1], src[2], 255];
        }
        for i in 1..levels.len() {
            let (prev, rest) = levels.split_at_mut(i);
            let next = &mut rest[0];
            start /= 2;
            end = end.div_ceil(2).min(next.height as usize);
            if start >= end { break; }
            downsample_rows(&prev[i-1], self.srgb, start, end, &mut next.data);
        }
    }

    /// Makes a texture from tightly packed rows of straight (not premultiplied) RGBA8.
    pub fn from_rgba8(width: u32, height: u32, rgba: &[u8], srgb: bool) -> Self {
        let (width, height) = (width.max(1), height.max(1));
        let mut data = rgba.as_chunks::<4>().0.to_vec();
        data.resize((width * height) as usize, [0; 4]);
        Self::from_level(
            Level {
                width,
                height,
                data,
            },
            srgb,
        )
    }

    /// Makes a texture from tightly packed rows of RGB8 (alpha = 255).
    pub fn from_rgb8(width: u32, height: u32, rgb: &[u8], srgb: bool) -> Self {
        Self::from_rgb8_with_max_levels(width, height, rgb, srgb, usize::MAX)
    }

    /// Makes a texture from tightly packed rows of RGB8 (alpha = 255) with a capped mipmap depth.
    ///
    /// Used by Pass 2 per-frame video compositing where capping mipmaps to ~5 levels avoids
    /// building unused tiny levels while preserving full anisotropic quality down to 16x minification.
    pub fn from_rgb8_with_max_levels(
        width: u32,
        height: u32,
        rgb: &[u8],
        srgb: bool,
        max_levels: usize,
    ) -> Self {
        let (width, height) = (width.max(1), height.max(1));
        let pixel_count = (width * height) as usize;
        let mut data = Vec::with_capacity(pixel_count);
        for chunk in rgb.chunks_exact(3).take(pixel_count) {
            data.push([chunk[0], chunk[1], chunk[2], 255]);
        }
        data.resize(pixel_count, [0, 0, 0, 255]);
        Self::from_level_limited(
            Level {
                width,
                height,
                data,
            },
            srgb,
            max_levels.max(1),
        )
    }

    /// Decodes a PNG, JPEG or WebP image as a color texture.
    pub fn decode(bytes: &[u8]) -> Result<Self, image::ImageError> {
        let image = image::load_from_memory(bytes)?.to_rgba8();
        Ok(Self::from_rgba8(
            image.width(),
            image.height(),
            image.as_raw(),
            true,
        ))
    }

    /// Decodes a PNG, JPEG or WebP image of linear data (normal, roughness, metalness, AO).
    pub fn decode_linear(bytes: &[u8]) -> Result<Self, image::ImageError> {
        let image = image::load_from_memory(bytes)?.to_rgba8();
        Ok(Self::from_rgba8(
            image.width(),
            image.height(),
            image.as_raw(),
            false,
        ))
    }

    /// Makes an opaque color texture from `f(u, v)` for `u, v` in `0..1`.
    pub fn from_fn(width: u32, height: u32, f: impl Fn(f32, f32) -> Rgb) -> Self {
        Self::from_fn_data(width, height, true, |u, v| {
            let [r, g, b] = f(u, v).to_srgb8();
            [r, g, b, 255]
        })
    }

    /// Makes a texture from `f(u, v)` returning raw RGBA8 bytes.
    pub fn from_fn_data(
        width: u32,
        height: u32,
        srgb: bool,
        f: impl Fn(f32, f32) -> [u8; 4],
    ) -> Self {
        let (width, height) = (width.max(1), height.max(1));
        let mut data = Vec::with_capacity((width * height) as usize);
        for y in 0..height {
            let v = (y as f32 + 0.5) / height as f32;
            for x in 0..width {
                data.push(f((x as f32 + 0.5) / width as f32, v));
            }
        }
        Self::from_level(
            Level {
                width,
                height,
                data,
            },
            srgb,
        )
    }

    fn from_level(level: Level, srgb: bool) -> Self {
        Self::from_level_limited(level, srgb, usize::MAX)
    }

    fn from_level_limited(level: Level, srgb: bool, max_levels: usize) -> Self {
        let (width, height) = (level.width, level.height);
        Self {
            width,
            height,
            levels: Arc::new(mip_chain(level, srgb, max_levels)),
            srgb,
            repeat: Vec2::ONE,
            offset: Vec2::ZERO,
        }
    }

    /// Sets how many times the texture repeats along U and V.
    pub fn repeat(mut self, u: f32, v: f32) -> Self {
        self.repeat = Vec2::new(u, v);
        self
    }

    /// Bilinear sample of the full-size image with wrap repeat. Returns linear RGBA.
    pub fn sample(&self, uv: Vec2) -> Vec4 {
        self.sample_lod_mode(uv, 0.0, false)
    }

    fn sample_lod_mode(&self, uv: Vec2, lod: f32, clamp_edge: bool) -> Vec4 {
        let uv = uv * self.repeat + self.offset;
        let levels = self.levels.as_slice();
        let max = (levels.len() - 1) as f32;
        let lod = if lod.is_finite() {
            lod.clamp(0.0, max)
        } else {
            0.0
        };
        let l0 = lod.floor() as usize;
        let a = self.bilinear(&levels[l0], uv, clamp_edge);
        let f = lod - l0 as f32;
        if f < 1e-3 || l0 + 1 >= levels.len() {
            return a;
        }
        a.lerp(self.bilinear(&levels[l0 + 1], uv, clamp_edge), f)
    }

    /// Anisotropic sample (up to 8 taps, wrap repeat) for 3D body materials.
    pub(crate) fn sample_grad(&self, uv: Vec2, dx: Vec2, dy: Vec2) -> Vec4 {
        self.sample_grad_with(uv, dx, dy, 8.0, false)
    }

    /// Anisotropic sample with edge clamping and configurable max taps (used by Pass 2 screens).
    pub fn sample_grad_clamped(&self, uv: Vec2, dx: Vec2, dy: Vec2, max_anisotropy: f32) -> Vec4 {
        self.sample_grad_with(uv, dx, dy, max_anisotropy.max(1.0), true)
    }

    /// Fast RGB-only anisotropic sampler for opaque Pass 2 screen textures (avoids alpha decode
    /// and rounds anisotropy ratio to nearest integer like GPU hardware samplers).
    #[inline]
    pub fn sample_rgb_clamped(
        &self,
        uv: Vec2,
        dx: Vec2,
        dy: Vec2,
        max_anisotropy: f32,
        lut: &[f32; 256],
    ) -> glam::Vec3 {
        let levels = self.levels.as_slice();
        let texels = Vec2::new(self.width as f32, self.height as f32);
        let (x, y) = ((dx * texels).length(), (dy * texels).length());
        let (major, minor, axis) = if x >= y { (x, y, dx) } else { (y, x, dy) };
        let count = (major / minor.max(1e-6))
            .round()
            .clamp(1.0, max_anisotropy.max(1.0));
        let lod = (major / count).max(1e-6).log2();
        let max_lod = (levels.len() - 1) as f32;
        let lod = if lod.is_finite() { lod.clamp(0.0, max_lod) } else { 0.0 };
        let l0 = lod.floor() as usize;
        let frac = lod - l0 as f32;
        let has_l1 = frac >= 1e-3 && l0 + 1 < levels.len();
        if count <= 1.0 || !count.is_finite() {
            let a = bilinear_rgb_clamped(&levels[l0], uv, lut);
            return if has_l1 {
                a.lerp(bilinear_rgb_clamped(&levels[l0 + 1], uv, lut), frac)
            } else {
                a
            };
        }
        let n = count as usize;
        let inv_n = 1.0 / count;
        let mut sum = glam::Vec3::ZERO;
        for i in 0..n {
            let t = (i as f32 + 0.5) * inv_n - 0.5;
            let p = uv + axis * t;
            let a = bilinear_rgb_clamped(&levels[l0], p, lut);
            sum += if has_l1 {
                a.lerp(bilinear_rgb_clamped(&levels[l0 + 1], p, lut), frac)
            } else {
                a
            };
        }
        sum * inv_n
    }

    fn sample_grad_with(
        &self,
        uv: Vec2,
        dx: Vec2,
        dy: Vec2,
        max_anisotropy: f32,
        clamp_edge: bool,
    ) -> Vec4 {
        let levels = self.levels.as_slice();
        let texels = Vec2::new(self.width as f32, self.height as f32) * self.repeat;
        let (x, y) = ((dx * texels).length(), (dy * texels).length());
        let (major, minor, axis) = if x >= y { (x, y, dx) } else { (y, x, dy) };
        let count = (major / minor.max(1e-6))
            .round()
            .clamp(1.0, max_anisotropy);
        let max_lod = (levels.len() - 1) as f32;
        let raw_lod = (major / count).max(1e-6).log2();
        let lod = if raw_lod.is_finite() {
            raw_lod.clamp(0.0, max_lod)
        } else {
            0.0
        };
        let l0 = lod.floor() as usize;
        let f = lod - l0 as f32;
        let has_l1 = f >= 1e-3 && l0 + 1 < levels.len();
        let lut = self.srgb.then(srgb_lut);
        let base_uv = uv * self.repeat + self.offset;
        if count <= 1.0 || !count.is_finite() {
            let a = bilinear_with_lut(&levels[l0], base_uv, clamp_edge, lut);
            return if has_l1 {
                a.lerp(bilinear_with_lut(&levels[l0 + 1], base_uv, clamp_edge, lut), f)
            } else {
                a
            };
        }
        let n = count as usize;
        let inv_n = 1.0 / count;
        let axis_uv = axis * self.repeat;
        let mut sum = Vec4::ZERO;
        for i in 0..n {
            let t = (i as f32 + 0.5) * inv_n - 0.5;
            let p = base_uv + axis_uv * t;
            let a = bilinear_with_lut(&levels[l0], p, clamp_edge, lut);
            sum += if has_l1 {
                a.lerp(bilinear_with_lut(&levels[l0 + 1], p, clamp_edge, lut), f)
            } else {
                a
            };
        }
        sum * inv_n
    }

    fn bilinear(&self, level: &Level, uv: Vec2, clamp_edge: bool) -> Vec4 {
        bilinear_with_lut(level, uv, clamp_edge, self.srgb.then(srgb_lut))
    }
}

#[inline]
fn bilinear_with_lut(
    level: &Level,
    uv: Vec2,
    clamp_edge: bool,
    lut: Option<&[f32; 256]>,
) -> Vec4 {
    let (w, h) = (level.width as i32, level.height as i32);
    let x = uv.x * level.width as f32 - 0.5;
    let y = uv.y * level.height as f32 - 0.5;
    let (x, y) = if clamp_edge {
        (
            x.clamp(0.0, (w - 1).max(0) as f32),
            y.clamp(0.0, (h - 1).max(0) as f32),
        )
    } else {
        (x, y)
    };
    let (x0, y0) = (x.floor(), y.floor());
    let (fx, fy) = (x - x0, y - y0);
    let (xi, yi, xi1, yi1) = if clamp_edge {
        let xi = (x0 as i32).clamp(0, w - 1);
        let yi = (y0 as i32).clamp(0, h - 1);
        (xi, yi, (xi + 1).min(w - 1), (yi + 1).min(h - 1))
    } else {
        let xi = (x0 as i32).rem_euclid(w);
        let yi = (y0 as i32).rem_euclid(h);
        (xi, yi, (xi + 1) % w, (yi + 1) % h)
    };
    let stride = level.width as usize;
    let data = level.data.as_slice();
    let r0 = yi as usize * stride;
    let r1 = yi1 as usize * stride;
    let top = decode(data[r0 + xi as usize], lut).lerp(decode(data[r0 + xi1 as usize], lut), fx);
    let bottom =
        decode(data[r1 + xi as usize], lut).lerp(decode(data[r1 + xi1 as usize], lut), fx);
    top.lerp(bottom, fy)
}

/// Level 0 and up to `max_levels - 1` mipmap levels below it.
fn mip_chain(level: Level, srgb: bool, max_levels: usize) -> Vec<Level> {
    let mut levels = vec![level];
    while levels.len() < max_levels
        && let Some(last) = levels.last()
        && (last.width > 1 || last.height > 1)
    {
        let next = downsample(last, srgb);
        levels.push(next);
    }
    levels
}

#[inline]
fn decode(c: [u8; 4], lut: Option<&[f32; 256]>) -> Vec4 {
    match lut {
        Some(lut) => Vec4::new(
            lut[c[0] as usize],
            lut[c[1] as usize],
            lut[c[2] as usize],
            f32::from(c[3]) / 255.0,
        ),
        None => Vec4::from_array(c.map(f32::from)) / 255.0,
    }
}

const ENCODE_LUT_SIZE: usize = 4096;

fn linear_to_srgb_u8_lut() -> &'static [u8; ENCODE_LUT_SIZE] {
    static LUT: OnceLock<[u8; ENCODE_LUT_SIZE]> = OnceLock::new();
    LUT.get_or_init(|| {
        std::array::from_fn(|i| {
            (linear_to_srgb(i as f32 / (ENCODE_LUT_SIZE - 1) as f32) * 255.0 + 0.5)
                .clamp(0.0, 255.0) as u8
        })
    })
}

#[inline]
fn bilinear_rgb_clamped(level: &Level, uv: Vec2, lut: &[f32; 256]) -> glam::Vec3 {
    let w = level.width as i32;
    let h = level.height as i32;
    let x = (uv.x * level.width as f32 - 0.5).clamp(0.0, (w - 1).max(0) as f32);
    let y = (uv.y * level.height as f32 - 0.5).clamp(0.0, (h - 1).max(0) as f32);
    let x0 = x.floor();
    let y0 = y.floor();
    let fx = x - x0;
    let fy = y - y0;
    let xi = (x0 as i32).clamp(0, w - 1) as usize;
    let yi = (y0 as i32).clamp(0, h - 1) as usize;
    let xi1 = (xi + 1).min((w - 1).max(0) as usize);
    let yi1 = (yi + 1).min((h - 1).max(0) as usize);
    let stride = level.width as usize;
    let data = level.data.as_slice();
    let p00 = data[yi * stride + xi];
    let p10 = data[yi * stride + xi1];
    let p01 = data[yi1 * stride + xi];
    let p11 = data[yi1 * stride + xi1];
    let c00 = glam::Vec3::new(lut[p00[0] as usize], lut[p00[1] as usize], lut[p00[2] as usize]);
    let c10 = glam::Vec3::new(lut[p10[0] as usize], lut[p10[1] as usize], lut[p10[2] as usize]);
    let c01 = glam::Vec3::new(lut[p01[0] as usize], lut[p01[1] as usize], lut[p01[2] as usize]);
    let c11 = glam::Vec3::new(lut[p11[0] as usize], lut[p11[1] as usize], lut[p11[2] as usize]);
    c00.lerp(c10, fx).lerp(c01.lerp(c11, fx), fy)
}

fn downsample(level: &Level, srgb: bool) -> Level {
    let width = (level.width / 2).max(1);
    let height = (level.height / 2).max(1);
    let mut data = vec![[0; 4]; (width * height) as usize];
    downsample_rows(level, srgb, 0, height as usize, &mut data);
    Level { width, height, data }
}

fn downsample_rows(level: &Level, srgb: bool, start: usize, end: usize, data: &mut [[u8; 4]]) {
    let width = (level.width / 2).max(1) as usize;
    let src_w = level.width as usize;
    let src_h = level.height as usize;
    let src = level.data.as_slice();

    if srgb {
        let dec = srgb_lut();
        let enc = linear_to_srgb_u8_lut();
        let max_idx = (ENCODE_LUT_SIZE - 1) as f32;
        for y in start..end {
            let sy0 = y * 2;
            let sy1 = (sy0 + 1).min(src_h - 1);
            let row0 = sy0 * src_w;
            let row1 = sy1 * src_w;
            for x in 0..width {
                let sx0 = x * 2;
                let sx1 = (sx0 + 1).min(src_w - 1);
                let p00 = src[row0 + sx0];
                let p10 = src[row0 + sx1];
                let p01 = src[row1 + sx0];
                let p11 = src[row1 + sx1];
                let r = (dec[p00[0] as usize] + dec[p10[0] as usize] + dec[p01[0] as usize] + dec[p11[0] as usize]) * 0.25;
                let g = (dec[p00[1] as usize] + dec[p10[1] as usize] + dec[p01[1] as usize] + dec[p11[1] as usize]) * 0.25;
                let b = (dec[p00[2] as usize] + dec[p10[2] as usize] + dec[p01[2] as usize] + dec[p11[2] as usize]) * 0.25;
                let a = ((u16::from(p00[3]) + u16::from(p10[3]) + u16::from(p01[3]) + u16::from(p11[3]) + 2) >> 2) as u8;
                data[y * width + x] = [
                    enc[((r * max_idx) as usize).min(ENCODE_LUT_SIZE - 1)],
                    enc[((g * max_idx) as usize).min(ENCODE_LUT_SIZE - 1)],
                    enc[((b * max_idx) as usize).min(ENCODE_LUT_SIZE - 1)],
                    a,
                ];
            }
        }
    } else {
        for y in start..end {
            let sy0 = y * 2;
            let sy1 = (sy0 + 1).min(src_h - 1);
            let row0 = sy0 * src_w;
            let row1 = sy1 * src_w;
            for x in 0..width {
                let sx0 = x * 2;
                let sx1 = (sx0 + 1).min(src_w - 1);
                let p00 = src[row0 + sx0];
                let p10 = src[row0 + sx1];
                let p01 = src[row1 + sx0];
                let p11 = src[row1 + sx1];
                data[y * width + x] = [
                    ((u16::from(p00[0]) + u16::from(p10[0]) + u16::from(p01[0]) + u16::from(p11[0]) + 2) >> 2) as u8,
                    ((u16::from(p00[1]) + u16::from(p10[1]) + u16::from(p01[1]) + u16::from(p11[1]) + 2) >> 2) as u8,
                    ((u16::from(p00[2]) + u16::from(p10[2]) + u16::from(p01[2]) + u16::from(p11[2]) + 2) >> 2) as u8,
                    ((u16::from(p00[3]) + u16::from(p10[3]) + u16::from(p01[3]) + u16::from(p11[3]) + 2) >> 2) as u8,
                ];
            }
        }
    }
}

pub(crate) fn srgb_lut() -> &'static [f32; 256] {
    static LUT: OnceLock<[f32; 256]> = OnceLock::new();
    LUT.get_or_init(|| std::array::from_fn(|i| srgb_to_linear(i as f32 / 255.0)))
}

#[cfg(test)]
mod incremental_tests {
    use super::*;

    #[test]
    fn incremental_rows_match_full_rebuild_at_every_level() {
        for (width, height) in [(17, 33), (32, 64), (1, 17), (31, 1)] {
            let stride = width as usize * 3;
            let mut rgb = vec![0; stride * height as usize];
            let mut texture = Texture::from_rgb8_with_max_levels(width, height, &rgb, true, 5);
            for row in 0..height {
                let start = row as usize * stride;
                let strip = &mut rgb[start..start + stride];
                for (i, byte) in strip.iter_mut().enumerate() {
                    *byte = (i + 17 * row as usize) as u8;
                }
                texture.update_rgb_rows(row, strip);
                let full = Texture::from_rgb8_with_max_levels(width, height, &rgb, true, 5);
                for (a, b) in texture.levels.iter().zip(full.levels.iter()) {
                    assert_eq!(a.data, b.data);
                }
            }
        }
    }
}
