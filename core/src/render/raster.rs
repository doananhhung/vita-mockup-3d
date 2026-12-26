//! Tiled rasterization with 4x multisampling.
//!
//! The screen is split into tiles of 32x32 pixels that render in parallel. Each tile first
//! rasterizes the opaque triangles into a visibility buffer: the nearest triangle of each
//! sample. Then it shades each visible triangle once per pixel, at the centroid of the
//! samples that the triangle covers. Last, the blended triangles and particles blend into
//! the samples from back to front, with a depth test against the opaque samples.

use glam::{Mat4, Vec2, Vec3, Vec4};
use rayon::prelude::*;

use super::prepare::{Draw, Rect, ScreenSprite, ScreenTri, Streams};
use super::shade::{ShadeContext, Surface, shade, uv_directions};
use crate::Blending;
use crate::scene::Background;

/// The width and height of a tile in pixels.
pub(crate) const TILE: usize = 32;
/// The triangle of a sample that no opaque triangle covers.
const NO_TRI: u32 = u32::MAX;

/// Sample offsets from the pixel center: the standard D3D 4x rotated grid.
const SAMPLES_4X: [Vec2; 4] = [
    Vec2::new(-2.0 / 16.0, -6.0 / 16.0),
    Vec2::new(6.0 / 16.0, -2.0 / 16.0),
    Vec2::new(-6.0 / 16.0, 2.0 / 16.0),
    Vec2::new(2.0 / 16.0, 6.0 / 16.0),
];
const SAMPLES_1X: [Vec2; 1] = [Vec2::ZERO];

/// A blended triangle or particle.
#[derive(Clone, Copy)]
pub(crate) enum Blended<'a> {
    Tri(&'a ScreenTri),
    Sprite(&'a ScreenSprite),
}

impl Blended<'_> {
    /// The view depth, for the order from back to front.
    pub fn depth(self) -> f32 {
        match self {
            Blended::Tri(t) => t.depth,
            Blended::Sprite(s) => s.depth,
        }
    }

    fn bounds(self) -> Rect {
        match self {
            Blended::Tri(t) => t.bounds,
            Blended::Sprite(s) => s.bounds,
        }
    }
}

/// A view that is ready to rasterize.
pub(crate) struct Frame<'a> {
    pub width: usize,
    pub height: usize,
    pub streams: &'a Streams,
    pub draws: &'a [Draw<'a>],
    pub opaque: &'a [ScreenTri],
    /// The blended triangles and particles, from back to front.
    pub blended: &'a [Blended<'a>],
    pub shade: &'a ShadeContext<'a>,
    /// Clip space to world space, for the rays of the environment background.
    pub inverse_view_proj: Mat4,
    pub multisample: bool,
}

/// Renders the frame into premultiplied linear HDR, `width * height` pixels. Also returns
/// the depth key of the nearest opaque surface of each pixel, 0 where there is none.
pub(crate) fn rasterize(frame: &Frame) -> (Vec<Vec4>, Vec<f32>) {
    let (w, h) = (frame.width, frame.height);
    let tiles_x = w.div_ceil(TILE);
    let tiles = tiles_x * h.div_ceil(TILE);
    let opaque_bins = bin(frame.opaque.iter().map(|t| t.bounds), tiles_x, tiles);
    let blended_bins = bin(frame.blended.iter().map(|b| b.bounds()), tiles_x, tiles);

    let mut out = vec![Vec4::ZERO; w * h];
    let mut depth_out = vec![0.0f32; w * h];
    let target = SharedMut::new(&mut out);
    let depth_target = SharedMut::new(&mut depth_out);
    (0..tiles).into_par_iter().for_each(|tile| {
        let (x0, y0) = (tile % tiles_x * TILE, tile / tiles_x * TILE);
        let rect = Rect {
            x0,
            y0,
            x1: (x0 + TILE).min(w),
            y1: (y0 + TILE).min(h),
        };
        render_tile(
            frame,
            &opaque_bins[tile],
            &blended_bins[tile],
            rect,
            |x, y, color, depth| {
                // SAFETY: the tiles do not overlap, so only one tile writes each pixel
                unsafe {
                    target.write(y * w + x, color);
                    depth_target.write(y * w + x, depth);
                }
            },
        );
    });
    (out, depth_out)
}

/// The indices of the items that touch each tile, from the pixel bounds of the items.
fn bin(bounds: impl Iterator<Item = Rect>, tiles_x: usize, tiles: usize) -> Vec<Vec<u32>> {
    bin_with_tile(bounds, tiles_x, tiles, TILE)
}

fn bin_with_tile(
    bounds: impl Iterator<Item = Rect>,
    tiles_x: usize,
    tiles: usize,
    tile_size: usize,
) -> Vec<Vec<u32>> {
    let mut bins = vec![Vec::new(); tiles];
    for (i, r) in bounds.enumerate() {
        for ty in r.y0 / tile_size..r.y1.div_ceil(tile_size) {
            for tx in r.x0 / tile_size..r.x1.div_ceil(tile_size) {
                bins[ty * tiles_x + tx].push(i as u32);
            }
        }
    }
    bins
}

/// An upper bound of the rounding error of the edge planes of `t` up to `x`, `y`.
fn rounding_slack(t: &ScreenTri, x: usize, y: usize) -> Vec3 {
    (t.a.abs() * x as f32 + t.b.abs() * y as f32 + t.c.abs()) * (4.0 * f32::EPSILON)
}

/// Bins opaque triangles into tiles while rejecting empty tiles inside diagonal AABBs.
fn bin_opaque_with_tile(
    tris: &[ScreenTri],
    width: usize,
    height: usize,
    tiles_x: usize,
    tiles: usize,
    tile_size: usize,
    multisample: bool,
) -> Vec<Vec<u32>> {
    let mut bins = vec![Vec::new(); tiles];
    let pad = if multisample { 0.375f32 } else { 0.0f32 };
    for (i, t) in tris.iter().enumerate() {
        let r = t.bounds;
        let tx0 = r.x0 / tile_size;
        let tx1 = r.x1.div_ceil(tile_size);
        let ty0 = r.y0 / tile_size;
        let ty1 = r.y1.div_ceil(tile_size);
        // Fast path: single-tile triangle always belongs to that tile.
        if tx0 + 1 == tx1 && ty0 + 1 == ty1 {
            bins[ty0 * tiles_x + tx0].push(i as u32);
            continue;
        }
        // Slack for the samples around a pixel center and for rounding. The planes are not normalized,
        // so the rounding part grows with their size.
        let eps = (t.a.abs() + t.b.abs()) * pad + rounding_slack(t, width, height);
        for ty in ty0..ty1 {
            let y0 = (ty * tile_size).max(r.y0);
            let y1 = ((ty + 1) * tile_size).min(r.y1).min(height);
            if y0 >= y1 {
                continue;
            }
            let y_lo = y0 as f32 + 0.5;
            let y_hi = (y1 - 1) as f32 + 0.5;
            let by_max = Vec3::new(
                t.b.x * if t.b.x >= 0.0 { y_hi } else { y_lo },
                t.b.y * if t.b.y >= 0.0 { y_hi } else { y_lo },
                t.b.z * if t.b.z >= 0.0 { y_hi } else { y_lo },
            ) + t.c
                + eps;
            let row_base = ty * tiles_x;
            for tx in tx0..tx1 {
                let x0 = (tx * tile_size).max(r.x0);
                let x1 = ((tx + 1) * tile_size).min(r.x1).min(width);
                if x0 >= x1 {
                    continue;
                }
                let x_lo = x0 as f32 + 0.5;
                let x_hi = (x1 - 1) as f32 + 0.5;
                let ax_max = Vec3::new(
                    t.a.x * if t.a.x >= 0.0 { x_hi } else { x_lo },
                    t.a.y * if t.a.y >= 0.0 { x_hi } else { x_lo },
                    t.a.z * if t.a.z >= 0.0 { x_hi } else { x_lo },
                );
                let l_max = ax_max + by_max;
                if l_max.x >= 0.0 && l_max.y >= 0.0 && l_max.z >= 0.0 {
                    bins[row_base + tx].push(i as u32);
                }
            }
        }
    }
    bins
}

/// Compact quantized output of Pass 1 rasterization before bounding-box cropping.
pub(crate) struct Pass1RasterOutput {
    /// Premultiplied sRGB RGBA8 of body + shadows (screen samples contribute zero).
    pub body_rgba: Vec<[u8; 4]>,
    /// Exact MSAA coverage of `SCREEN_0` (`0..=255`).
    pub screen_alpha: Vec<u8>,
    /// Quantized Fresnel glass specular RGB8 (`0..=255` -> `0..=GLASS_SPEC_MAX`).
    pub glass_spec: Vec<[u8; 3]>,
}

/// Reusable per-worker scratch buffers eliminating ~6,000 tile heap allocations per frame.
#[derive(Default)]
struct Pass1TileScratch {
    depth: Vec<f32>,
    ids: Vec<u32>,
    body_colors: Vec<Vec4>,
    screen_hits_px: Vec<u8>,
    glass_spec_px: Vec<Vec3>,
    uniform_screen: Vec<u8>,
}

impl Pass1TileScratch {
    fn reset(&mut self, pixels: usize, ns: usize) {
        let total = pixels * ns;
        self.depth.clear();
        self.depth.resize(total, 0.0);
        self.ids.clear();
        self.ids.resize(total, NO_TRI);
        self.body_colors.clear();
        self.body_colors.resize(total, Vec4::ZERO);
        self.screen_hits_px.clear();
        self.screen_hits_px.resize(pixels, 0);
        self.glass_spec_px.clear();
        self.glass_spec_px.resize(pixels, Vec3::ZERO);
        self.uniform_screen.clear();
        self.uniform_screen.resize(pixels, 0);
    }
}

/// Renders Pass 1 with compact in-tile sRGB encoding, empty-tile skipping, and zero-alloc scratch reuse.
pub(crate) fn rasterize_pass1(frame: &Frame, config: &crate::pass1::Pass1Config) -> Pass1RasterOutput {
    let tile_size = config.tile_size.clamp(8, 128);
    let (w, h) = (frame.width, frame.height);
    let tiles_x = w.div_ceil(tile_size);
    let tiles = tiles_x * h.div_ceil(tile_size);
    let opaque_bins = bin_opaque_with_tile(
        frame.opaque,
        w,
        h,
        tiles_x,
        tiles,
        tile_size,
        frame.multisample,
    );
    let blended_bins = bin_with_tile(
        frame.blended.iter().map(|b| b.bounds()),
        tiles_x,
        tiles,
        tile_size,
    );
    let mut body_rgba = vec![[0u8; 4]; w * h];
    let mut screen_alpha = vec![0u8; w * h];
    let mut glass_spec = vec![[0u8; 3]; w * h];
    let body_target = SharedMut::new(&mut body_rgba);
    let mask_target = SharedMut::new(&mut screen_alpha);
    let spec_target = SharedMut::new(&mut glass_spec);
    let spec_scale = 255.0 / crate::pass1::GLASS_SPEC_MAX;

    (0..tiles)
        .into_par_iter()
        .for_each_init(Pass1TileScratch::default, |scratch, tile| {
            if opaque_bins[tile].is_empty() && blended_bins[tile].is_empty() {
                return;
            }
            let (x0, y0) = (tile % tiles_x * tile_size, tile / tiles_x * tile_size);
            let rect = Rect {
                x0,
                y0,
                x1: (x0 + tile_size).min(w),
                y1: (y0 + tile_size).min(h),
            };
            render_tile_pass1(
                frame,
                &opaque_bins[tile],
                &blended_bins[tile],
                rect,
                scratch,
                |x, y, body, sa, spec| {
                    let idx = y * w + x;
                    // SAFETY: tiles are disjoint so each pixel index is written by at most one thread.
                    // Buffers start zero-initialized, so skip zero writes on pure-screen / pure-body pixels.
                    unsafe {
                        if body != Vec4::ZERO {
                            body_target.write(
                                idx,
                                super::post::encode_pixel(
                                    body,
                                    x,
                                    y,
                                    config.exposure,
                                    config.tone_mapping,
                                ),
                            );
                        }
                        if sa != 0 {
                            mask_target.write(idx, sa);
                            if spec.x > 0.0 || spec.y > 0.0 || spec.z > 0.0 {
                                spec_target.write(
                                    idx,
                                    [
                                        (spec.x * spec_scale + 0.5).min(255.0) as u8,
                                        (spec.y * spec_scale + 0.5).min(255.0) as u8,
                                        (spec.z * spec_scale + 0.5).min(255.0) as u8,
                                    ],
                                );
                            }
                        }
                    }
                },
            );
        });

    Pass1RasterOutput {
        body_rgba,
        screen_alpha,
        glass_spec,
    }
}

fn render_tile_pass1(
    frame: &Frame,
    opaque: &[u32],
    blended: &[u32],
    tile: Rect,
    scratch: &mut Pass1TileScratch,
    mut write: impl FnMut(usize, usize, Vec4, u8, Vec3),
) {
    let samples: &[Vec2] = if frame.multisample {
        &SAMPLES_4X
    } else {
        &SAMPLES_1X
    };
    let ns = samples.len();
    let tw = tile.x1 - tile.x0;
    let th = tile.y1 - tile.y0;
    scratch.reset(tw * th, ns);
    let depth = scratch.depth.as_mut_slice();
    let ids = scratch.ids.as_mut_slice();
    let mut tile_min_depth = 0.0f32;
    let mut tile_max_depth = 0.0f32;
    let probe_indices = [
        0usize,
        (tw - 1) * ns,
        ((th - 1) * tw) * ns,
        (tw * th - 1) * ns,
        ((th / 2) * tw + tw / 2) * ns,
    ];

    // Visibility pass with Tile Hi-Z early reject, trivial-accept fast path, and scanline stepping.
    for &ti in opaque {
        let t = &frame.opaque[ti as usize];
        let r = t.bounds.intersect(tile);
        if r.x0 >= r.x1 || r.y0 >= r.y1 {
            continue;
        }
        let mut dl = [Vec3::ZERO; 4];
        let mut dz = [0.0f32; 4];
        let mut dl_min = Vec3::splat(f32::INFINITY);
        let mut dl_max = Vec3::splat(f32::NEG_INFINITY);
        let mut dz_min = f32::INFINITY;
        let mut dz_max = f32::NEG_INFINITY;
        for (s, o) in samples.iter().enumerate() {
            let d = t.a * o.x + t.b * o.y;
            let z_off = t.kx * o.x + t.ky * o.y;
            dl[s] = d;
            dz[s] = z_off;
            dl_min = dl_min.min(d);
            dl_max = dl_max.max(d);
            dz_min = dz_min.min(z_off);
            dz_max = dz_max.max(z_off);
        }
        let x_lo = r.x0 as f32 + 0.5;
        let x_hi = (r.x1 - 1) as f32 + 0.5;
        let y_lo = r.y0 as f32 + 0.5;
        let y_hi = (r.y1 - 1) as f32 + 0.5;
        let z_max = t.key(
            if t.kx >= 0.0 { x_hi } else { x_lo },
            if t.ky >= 0.0 { y_hi } else { y_lo },
        ) + dz_max;
        if z_max <= tile_min_depth {
            continue;
        }

        let ax_hi = Vec3::new(
            t.a.x * if t.a.x >= 0.0 { x_hi } else { x_lo },
            t.a.y * if t.a.y >= 0.0 { x_hi } else { x_lo },
            t.a.z * if t.a.z >= 0.0 { x_hi } else { x_lo },
        );
        let by_hi = Vec3::new(
            t.b.x * if t.b.x >= 0.0 { y_hi } else { y_lo },
            t.b.y * if t.b.y >= 0.0 { y_hi } else { y_lo },
            t.b.z * if t.b.z >= 0.0 { y_hi } else { y_lo },
        );
        let l_max = ax_hi + by_hi + t.c + dl_max + rounding_slack(t, tile.x1, tile.y1);
        if l_max.x < 0.0 || l_max.y < 0.0 || l_max.z < 0.0 {
            continue;
        }

        let r_pixels = (r.x1 - r.x0) * (r.y1 - r.y0);
        let has_clip = t.clip.is_some();
        let ax_lo = Vec3::new(
            t.a.x * if t.a.x >= 0.0 { x_lo } else { x_hi },
            t.a.y * if t.a.y >= 0.0 { x_lo } else { x_hi },
            t.a.z * if t.a.z >= 0.0 { x_lo } else { x_hi },
        );
        let by_lo = Vec3::new(
            t.b.x * if t.b.x >= 0.0 { y_lo } else { y_hi },
            t.b.y * if t.b.y >= 0.0 { y_lo } else { y_hi },
            t.b.z * if t.b.z >= 0.0 { y_lo } else { y_hi },
        );
        let l_min = ax_lo + by_lo + t.c + dl_min;
        let trivial_accept = !has_clip && l_min.x >= 0.0 && l_min.y >= 0.0 && l_min.z >= 0.0;
        let covers_full_tile =
            r.x0 == tile.x0 && r.x1 == tile.x1 && r.y0 == tile.y0 && r.y1 == tile.y1;

        if trivial_accept {
            let z_min = t.key(
                if t.kx >= 0.0 { x_lo } else { x_hi },
                if t.ky >= 0.0 { y_lo } else { y_hi },
            ) + dz_min;
            if z_min > tile_max_depth {
                // Strictly nearer than all previous geometry in tile: unconditional write!
                for y in r.y0..r.y1 {
                    let cy = y as f32 + 0.5;
                    let mut base = ((y - tile.y0) * tw + (r.x0 - tile.x0)) * ns;
                    for x in r.x0..r.x1 {
                        let z = t.key(x as f32 + 0.5, cy);
                        if ns == 4 {
                            depth[base] = z + dz[0];
                            ids[base] = ti;
                            depth[base + 1] = z + dz[1];
                            ids[base + 1] = ti;
                            depth[base + 2] = z + dz[2];
                            ids[base + 2] = ti;
                            depth[base + 3] = z + dz[3];
                            ids[base + 3] = ti;
                        } else {
                            depth[base] = z + dz[0];
                            ids[base] = ti;
                        }
                        base += ns;
                    }
                }
                if covers_full_tile {
                    tile_min_depth = z_min;
                    tile_max_depth = z_max;
                } else {
                    tile_max_depth = tile_max_depth.max(z_max);
                }
            } else {
                // Every sample is inside triangle: skip all 12 edge tests, depth-test only.
                for y in r.y0..r.y1 {
                    let cy = y as f32 + 0.5;
                    let mut base = ((y - tile.y0) * tw + (r.x0 - tile.x0)) * ns;
                    for x in r.x0..r.x1 {
                        let z = t.key(x as f32 + 0.5, cy);
                        if ns == 4 {
                            let z0 = z + dz[0];
                            if z0 > depth[base] {
                                depth[base] = z0;
                                ids[base] = ti;
                            }
                            let z1 = z + dz[1];
                            if z1 > depth[base + 1] {
                                depth[base + 1] = z1;
                                ids[base + 1] = ti;
                            }
                            let z2 = z + dz[2];
                            if z2 > depth[base + 2] {
                                depth[base + 2] = z2;
                                ids[base + 2] = ti;
                            }
                            let z3 = z + dz[3];
                            if z3 > depth[base + 3] {
                                depth[base + 3] = z3;
                                ids[base + 3] = ti;
                            }
                        } else {
                            let z0 = z + dz[0];
                            if z0 > depth[base] {
                                depth[base] = z0;
                                ids[base] = ti;
                            }
                        }
                        base += ns;
                    }
                }
                tile_max_depth = tile_max_depth.max(z_max);
                if covers_full_tile {
                    tile_min_depth = tile_min_depth.max(z_min);
                }
            }
        } else {
            for y in r.y0..r.y1 {
                let cy = y as f32 + 0.5;
                let mut base = ((y - tile.y0) * tw + (r.x0 - tile.x0)) * ns;
                for x in r.x0..r.x1 {
                    let cx = x as f32 + 0.5;
                    if !has_clip || !t.clipped(cx, cy) {
                        // Not stepped along the row: triangles that share an edge must get exactly
                        // opposite values on it, wherever each one's row starts.
                        let l = t.bary(cx, cy);
                        let z = t.key(cx, cy);
                        if ns == 4 {
                            if inside(l + dl[0]) {
                                let zs = z + dz[0];
                                if zs > depth[base] {
                                    depth[base] = zs;
                                    ids[base] = ti;
                                }
                            }
                            if inside(l + dl[1]) {
                                let zs = z + dz[1];
                                if zs > depth[base + 1] {
                                    depth[base + 1] = zs;
                                    ids[base + 1] = ti;
                                }
                            }
                            if inside(l + dl[2]) {
                                let zs = z + dz[2];
                                if zs > depth[base + 2] {
                                    depth[base + 2] = zs;
                                    ids[base + 2] = ti;
                                }
                            }
                            if inside(l + dl[3]) {
                                let zs = z + dz[3];
                                if zs > depth[base + 3] {
                                    depth[base + 3] = zs;
                                    ids[base + 3] = ti;
                                }
                            }
                        } else if inside(l + dl[0]) {
                            let zs = z + dz[0];
                            if zs > depth[base] {
                                depth[base] = zs;
                                ids[base] = ti;
                            }
                        }
                    }
                    base += ns;
                }
            }
            tile_max_depth = tile_max_depth.max(z_max);
        }

        // Lock in tile Hi-Z min depth once a tile covered by multiple front triangles fills up.
        if tile_min_depth == 0.0
            && r_pixels >= 64
            && depth[probe_indices[0]] > 0.0
            && depth[probe_indices[1]] > 0.0
            && depth[probe_indices[2]] > 0.0
            && depth[probe_indices[3]] > 0.0
            && depth[probe_indices[4]] > 0.0
        {
            tile_min_depth = depth.iter().copied().fold(f32::INFINITY, f32::min);
        }
    }

    let body_colors = scratch.body_colors.as_mut_slice();
    let screen_hits_px = scratch.screen_hits_px.as_mut_slice();
    let glass_spec_px = scratch.glass_spec_px.as_mut_slice();
    let uniform_screen = scratch.uniform_screen.as_mut_slice();
    let has_blended = !blended.is_empty();
    let mut has_deferred_screen = false;

    for y in tile.y0..tile.y1 {
        let ly = y - tile.y0;
        let cy = y as f32 + 0.5;
        let row_px = ly * tw;
        let y_anchor = (ly & 1) == 0 || ly + 1 == th;
        for x in tile.x0..tile.x1 {
            let lx = x - tile.x0;
            let px_idx = row_px + lx;
            let base = px_idx * ns;
            let id0 = ids[base];
            // Fast path: uniform pixel (all samples share 1 triangle ID or empty background).
            let uniform = ns == 1 || (ids[base + 1] == id0 && ids[base + 2] == id0 && ids[base + 3] == id0);
            if uniform {
                if id0 == NO_TRI {
                    continue;
                }
                let tri = &frame.opaque[id0 as usize];
                let draw = &frame.draws[tri.draw as usize];
                if draw.material.screen_id.is_some() {
                    screen_hits_px[px_idx] = ns as u8;
                    if y_anchor && ((lx & 1) == 0 || lx + 1 == tw) {
                        uniform_screen[px_idx] = 1;
                        glass_spec_px[px_idx] =
                            shade_screen_glass_spec(frame, tri, Vec2::new(x as f32 + 0.5, cy));
                    } else {
                        uniform_screen[px_idx] = 2;
                        has_deferred_screen = true;
                    }
                } else {
                    let color = shade_tri(frame, tri, Vec2::new(x as f32 + 0.5, cy));
                    if has_blended && ns == 4 {
                        body_colors[base] = color;
                        body_colors[base + 1] = color;
                        body_colors[base + 2] = color;
                        body_colors[base + 3] = color;
                    } else {
                        body_colors[base] = color * ns as f32;
                    }
                }
                continue;
            }

            let px = &ids[base..base + ns];
            let mut s_hits = 0u8;
            let mut s_spec_sum = Vec3::ZERO;
            for (s, &id) in px.iter().enumerate() {
                if id == NO_TRI || px[..s].contains(&id) {
                    continue;
                }
                let tri = &frame.opaque[id as usize];
                let draw = &frame.draws[tri.draw as usize];
                let mut centroid = Vec2::ZERO;
                let mut count = 0u8;
                for (k, &other) in px.iter().enumerate().skip(s) {
                    if other == id {
                        centroid += samples[k];
                        count += 1;
                    }
                }
                let at = Vec2::new(x as f32 + 0.5, cy) + centroid / f32::from(count);
                if draw.material.screen_id.is_some() {
                    let spec = shade_screen_glass_spec(frame, tri, at);
                    s_hits += count;
                    s_spec_sum += spec * f32::from(count);
                } else {
                    let color = shade_tri(frame, tri, at);
                    for (k, &other) in px.iter().enumerate().skip(s) {
                        if other == id {
                            body_colors[base + k] = color;
                        }
                    }
                }
            }
            screen_hits_px[px_idx] = s_hits;
            if s_hits > 0 {
                glass_spec_px[px_idx] = s_spec_sum / f32::from(s_hits);
            }
        }
    }

    // Separable 2x2 bilinear fill for uniform interior screen glass specular (boundary/edge
    // pixels without valid neighbors fall back to exact per-pixel shading).
    if has_deferred_screen {
        // A phone can have two displays, and a bent one is several pieces: only blend within one.
        let same_draw = |a: usize, b: usize| {
            frame.opaque[ids[a * ns] as usize].draw == frame.opaque[ids[b * ns] as usize].draw
        };
        // Pass A: fill horizontal midpoints on anchor rows (even ly or bottom row).
        for ly in 0..th {
            if (ly & 1) != 0 && ly + 1 != th {
                continue;
            }
            let row_px = ly * tw;
            let cy = (tile.y0 + ly) as f32 + 0.5;
            for lx in (1..tw).step_by(2) {
                let px_idx = row_px + lx;
                if uniform_screen[px_idx] != 2 {
                    continue;
                }
                if lx + 1 < tw && uniform_screen[px_idx - 1] == 1 && uniform_screen[px_idx + 1] == 1
                    && same_draw(px_idx, px_idx - 1) && same_draw(px_idx, px_idx + 1)
                {
                    glass_spec_px[px_idx] = (glass_spec_px[px_idx - 1] + glass_spec_px[px_idx + 1]) * 0.5;
                } else {
                    let tri = &frame.opaque[ids[px_idx * ns] as usize];
                    glass_spec_px[px_idx] =
                        shade_screen_glass_spec(frame, tri, Vec2::new((tile.x0 + lx) as f32 + 0.5, cy));
                }
                uniform_screen[px_idx] = 1;
            }
        }
        // Pass B: fill odd rows vertically using the now-complete anchor rows above & below.
        for ly in (1..th).step_by(2) {
            if ly + 1 == th {
                continue;
            }
            let row_px = ly * tw;
            let cy = (tile.y0 + ly) as f32 + 0.5;
            for lx in 0..tw {
                let px_idx = row_px + lx;
                if uniform_screen[px_idx] != 2 {
                    continue;
                }
                if uniform_screen[px_idx - tw] == 1 && uniform_screen[px_idx + tw] == 1
                    && same_draw(px_idx, px_idx - tw) && same_draw(px_idx, px_idx + tw)
                {
                    glass_spec_px[px_idx] = (glass_spec_px[px_idx - tw] + glass_spec_px[px_idx + tw]) * 0.5;
                } else {
                    let tri = &frame.opaque[ids[px_idx * ns] as usize];
                    glass_spec_px[px_idx] =
                        shade_screen_glass_spec(frame, tri, Vec2::new((tile.x0 + lx) as f32 + 0.5, cy));
                }
            }
        }
    }

    // Blended triangles (soft shadow plane, shadow catcher) depth-test against opaque body & screen.
    if has_blended {
        for &bi in blended {
            if let Blended::Tri(t) = frame.blended[bi as usize] {
                let additive = frame.draws[t.draw as usize].material.blending == Blending::Additive;
                let r = t.bounds.intersect(tile);
                for y in r.y0..r.y1 {
                    for x in r.x0..r.x1 {
                        let base = ((y - tile.y0) * tw + (x - tile.x0)) * ns;
                        let center = Vec2::new(x as f32 + 0.5, y as f32 + 0.5);
                        if t.clipped(center.x, center.y) {
                            continue;
                        }
                        let mut centroid = Vec2::ZERO;
                        let mut mask = 0u8;
                        for (s, o) in samples.iter().enumerate() {
                            let q = center + *o;
                            if inside(t.bary(q.x, q.y)) && t.key(q.x, q.y) > depth[base + s] {
                                centroid += *o;
                                mask |= 1 << s;
                            }
                        }
                        if mask == 0 {
                            continue;
                        }
                        let src = shade_tri(frame, t, center + centroid / mask.count_ones() as f32);
                        for s in 0..ns {
                            if mask & (1 << s) != 0 {
                                body_colors[base + s] = blend(body_colors[base + s], src, additive);
                            }
                        }
                    }
                }
            }
        }
    }

    let weight = 1.0 / ns as f32;
    for y in tile.y0..tile.y1 {
        let row_px = (y - tile.y0) * tw;
        for x in tile.x0..tile.x1 {
            let px_idx = row_px + (x - tile.x0);
            let base = px_idx * ns;
            let hits = usize::from(screen_hits_px[px_idx]);
            let sum: Vec4 = if ns == 4 {
                body_colors[base] + body_colors[base + 1] + body_colors[base + 2] + body_colors[base + 3]
            } else {
                body_colors[base]
            };
            if hits == 0 && sum == Vec4::ZERO {
                continue;
            }
            let sa = ((hits * 255 + ns / 2) / ns).min(255) as u8;
            write(x, y, sum * weight, sa, glass_spec_px[px_idx]);
        }
    }
}

/// Computes unscaled Fresnel specular reflection of the environment on clear optical screen glass.
///
/// Uses LOD 0 (`roughness = 0.0`) for razor-sharp clear-glass reflections (never frosted/blurry),
/// physical dielectric Schlick Fresnel (`F0 = 0.04`), and subtracts broad studio ambient fill
/// panels (`<= 1.20`) so OLED blacks stay deep black even at steep grazing angles (`60-70 deg`),
/// while crisp reflections from slim linear studio light tubes (`1.45-3.80`) still gleam cleanly.
fn shade_screen_glass_spec(frame: &Frame, t: &ScreenTri, at: Vec2) -> Vec3 {
    let b = t.perspective_bary(at.x, at.y);
    let s = frame.streams;
    let [i0, i1, i2] = t.v.map(|v| v as usize);
    let pos = s.pos[i0] * b.x + s.pos[i1] * b.y + s.pos[i2] * b.z;
    let mut n = (s.nrm[i0] * b.x + s.nrm[i1] * b.y + s.nrm[i2] * b.z).normalize_or(Vec3::Z);
    let v = match frame.shade.ortho_forward {
        Some(forward) => -forward,
        None => (frame.shade.camera_position - pos).normalize_or(Vec3::Z),
    };
    if n.dot(v) < 0.0 {
        n = -n;
    }
    let n_dot_v = n.dot(v).clamp(0.0, 1.0);
    // True optical dielectric glass Schlick Fresnel (F0 = 0.04, steep grazing boost).
    let fresnel = 0.04 + 0.96 * (1.0 - n_dot_v).powi(5);
    let refl = (-v).reflect(n);
    let draw = &frame.draws[t.draw as usize];
    // Sample LOD 0 (mirror-sharp clear glass, zero mipmap blur).
    let env = frame.shade.env_radiance(refl, 0.0) * draw.material.env_intensity;
    // Suppress dark studio walls and broad ambient fill panels (<= 1.18 in studio & studio_bright)
    // so only slim linear studio light tubes reflect onto clear OLED screen glass.
    const STUDIO_BLACK_FLOOR: f32 = 1.20;
    let env_highlights = (env - Vec3::splat(STUDIO_BLACK_FLOOR)).max(Vec3::ZERO);
    // Pre-gain by 3.0x (calibrated for anti-reflective Ceramic Shield sheen without washing out
    // dark OLED UIs even when a slim studio tube reflects directly across the screen at ~64 deg).
    if draw.material.edge_glass && draw.has_uv {
        // Interpolate display-space coordinates before attenuating the central 62%.
        let uv = s.uv[i0] * b.x + s.uv[i1] * b.y + s.uv[i2] * b.z;
        let u = (2.0 * uv.x - 1.0).abs();
        let w = ((u - 0.62) / 0.38).clamp(0.0, 1.0);
        let edge = w * w * (3.0 - 2.0 * w);
        let beam = (1.0 - ((refl.x + 0.44 + 0.26 * refl.y) * 3.0).abs()).max(0.0);
        let sheen = beam * beam * (3.0 - 2.0 * beam);
        let highlight = env_highlights * 0.84 + Vec3::new(0.50, 0.57, 0.64) * sheen;
        return (highlight * (fresnel * (0.12 + 2.15 * edge))).min(Vec3::splat(0.39));
    }
    (env_highlights * (fresnel * 3.0)).max(Vec3::ZERO)
}

/// Whether the barycentrics `l` are in the triangle, edges included.
#[inline]
fn inside(l: Vec3) -> bool {
    l.cmpge(Vec3::ZERO).all()
}

/// Renders the pixels of `tile`. `opaque` and `blended` hold the indices of the items that
/// touch the tile. `write` stores the color and the depth key of a pixel.
fn render_tile(
    frame: &Frame,
    opaque: &[u32],
    blended: &[u32],
    tile: Rect,
    mut write: impl FnMut(usize, usize, Vec4, f32),
) {
    let samples: &[Vec2] = if frame.multisample {
        &SAMPLES_4X
    } else {
        &SAMPLES_1X
    };
    let ns = samples.len();
    let tw = tile.x1 - tile.x0;
    let th = tile.y1 - tile.y0;
    // the index of the first sample of a pixel
    let first_sample = |x: usize, y: usize| ((y - tile.y0) * tw + x - tile.x0) * ns;
    // The depth key (larger is nearer, 0 is the far plane) and the triangle of each sample.
    let mut depth = vec![0.0f32; tw * th * ns];
    let mut ids = vec![NO_TRI; tw * th * ns];

    // Visibility: the nearest opaque triangle of each sample.
    for &ti in opaque {
        let t = &frame.opaque[ti as usize];
        let r = t.bounds.intersect(tile);
        // the steps of the barycentrics and the depth key from the pixel center to the samples
        let mut dl = [Vec3::ZERO; 4];
        let mut dz = [0.0f32; 4];
        for (s, o) in samples.iter().enumerate() {
            dl[s] = t.a * o.x + t.b * o.y;
            dz[s] = t.kx * o.x + t.ky * o.y;
        }
        for y in r.y0..r.y1 {
            let cy = y as f32 + 0.5;
            for x in r.x0..r.x1 {
                let cx = x as f32 + 0.5;
                if t.clipped(cx, cy) {
                    continue;
                }
                let l = t.bary(cx, cy);
                let z = t.key(cx, cy);
                let base = first_sample(x, y);
                for s in 0..ns {
                    if inside(l + dl[s]) {
                        let zs = z + dz[s];
                        if zs > depth[base + s] {
                            depth[base + s] = zs;
                            ids[base + s] = ti;
                        }
                    }
                }
            }
        }
    }

    // Resolve: shade each triangle of a pixel once and give its color to its samples.
    let mut colors = vec![Vec4::ZERO; tw * th * ns];
    for y in tile.y0..tile.y1 {
        for x in tile.x0..tile.x1 {
            let base = first_sample(x, y);
            let px = &ids[base..base + ns];
            let mut background_color = None;
            for (s, &id) in px.iter().enumerate() {
                if id == NO_TRI {
                    colors[base + s] =
                        *background_color.get_or_insert_with(|| background(frame, x, y));
                    continue;
                }
                // an earlier sample of the same triangle shaded it already
                if px[..s].contains(&id) {
                    continue;
                }
                let mut centroid = Vec2::ZERO;
                let mut count = 0;
                for (k, &other) in px.iter().enumerate().skip(s) {
                    if other == id {
                        centroid += samples[k];
                        count += 1;
                    }
                }
                let at = Vec2::new(x as f32 + 0.5, y as f32 + 0.5) + centroid / count as f32;
                let color = shade_tri(frame, &frame.opaque[id as usize], at);
                for (k, &other) in px.iter().enumerate().skip(s) {
                    if other == id {
                        colors[base + k] = color;
                    }
                }
            }
        }
    }

    // Blended triangles and particles, from back to front, blended into each sample.
    for &bi in blended {
        match frame.blended[bi as usize] {
            Blended::Tri(t) => {
                let additive = frame.draws[t.draw as usize].material.blending == Blending::Additive;
                let r = t.bounds.intersect(tile);
                for y in r.y0..r.y1 {
                    for x in r.x0..r.x1 {
                        let base = first_sample(x, y);
                        let center = Vec2::new(x as f32 + 0.5, y as f32 + 0.5);
                        if t.clipped(center.x, center.y) {
                            continue;
                        }
                        let mut centroid = Vec2::ZERO;
                        let mut mask = 0u8;
                        for (s, o) in samples.iter().enumerate() {
                            let q = center + *o;
                            if inside(t.bary(q.x, q.y)) && t.key(q.x, q.y) > depth[base + s] {
                                centroid += *o;
                                mask |= 1 << s;
                            }
                        }
                        if mask == 0 {
                            continue;
                        }
                        let src = shade_tri(frame, t, center + centroid / mask.count_ones() as f32);
                        for s in 0..ns {
                            if mask & (1 << s) != 0 {
                                colors[base + s] = blend(colors[base + s], src, additive);
                            }
                        }
                    }
                }
            }
            Blended::Sprite(s) => {
                let r = s.bounds.intersect(tile);
                for y in r.y0..r.y1 {
                    for x in r.x0..r.x1 {
                        let base = first_sample(x, y);
                        let d = Vec2::new(x as f32 + 0.5, y as f32 + 0.5).distance(s.center);
                        if d >= s.radius + 0.5 {
                            continue;
                        }
                        // a soft core with an antialiased edge
                        let r = s.radius;
                        let falloff = 1.0 - ((d - r * 0.3) / (r * 0.7 + 0.5)).clamp(0.0, 1.0);
                        let a = falloff * falloff;
                        let src =
                            (s.color * a).extend(if s.additive { 0.0 } else { a * s.opacity });
                        for k in 0..ns {
                            if s.z > depth[base + k] {
                                colors[base + k] = blend(colors[base + k], src, s.additive);
                            }
                        }
                    }
                }
            }
        }
    }

    let weight = 1.0 / ns as f32;
    for y in tile.y0..tile.y1 {
        for x in tile.x0..tile.x1 {
            let base = first_sample(x, y);
            let sum: Vec4 = colors[base..base + ns].iter().copied().sum();
            let nearest = depth[base..base + ns].iter().copied().fold(0.0, f32::max);
            write(x, y, sum * weight, nearest);
        }
    }
}

/// Blends `src` over `dst`. Additive light adds its color and leaves the coverage.
#[inline]
fn blend(dst: Vec4, src: Vec4, additive: bool) -> Vec4 {
    if additive {
        (dst.truncate() + src.truncate()).extend(dst.w)
    } else {
        src + dst * (1.0 - src.w)
    }
}

/// Shades the triangle `t` at the screen point `at`.
fn shade_tri(frame: &Frame, t: &ScreenTri, at: Vec2) -> Vec4 {
    let bary0 = t.bary(at.x, at.y);
    let persp = |bary: Vec3| -> Vec3 {
        let p = bary * t.inv_w;
        let sum = p.element_sum();
        if sum.abs() < 1e-20 {
            Vec3::splat(1.0 / 3.0)
        } else {
            p / sum
        }
    };
    let b = persp(bary0);
    let b_right = persp(bary0 + t.a);
    let b_down = persp(bary0 + t.b);
    let s = frame.streams;
    let [i0, i1, i2] = t.v.map(|v| v as usize);
    let draw = &frame.draws[t.draw as usize];
    let uv_at = |b: Vec3| s.uv[i0] * b.x + s.uv[i1] * b.y + s.uv[i2] * b.z;
    let (uv, uv_dx, uv_dy) = if draw.has_uv {
        let uv = uv_at(b);
        (uv, uv_at(b_right) - uv, uv_at(b_down) - uv)
    } else {
        (Vec2::ZERO, Vec2::ZERO, Vec2::ZERO)
    };
    if matches!(draw.material.shading, crate::material::Shading::Unlit)
        && draw.material.normal_map.is_none()
        && !draw.material.fog
    {
        let surface = Surface {
            position: Vec3::ZERO,
            normal: Vec3::Y,
            face_normal: Vec3::Y,
            uv,
            color: if draw.has_color {
                s.col[i0] * b.x + s.col[i1] * b.y + s.col[i2] * b.z
            } else {
                Vec4::ONE
            },
            uv_dx,
            uv_dy,
            dpdu: Vec3::ZERO,
            dpdv: Vec3::ZERO,
            normal_variation: 0.0,
            screen: Vec2::new(at.x.floor() + 0.5, at.y.floor() + 0.5),
        };
        return shade(frame.shade, draw, &surface);
    }
    let position = s.pos[i0] * b.x + s.pos[i1] * b.y + s.pos[i2] * b.z;
    let normal_at =
        |b: Vec3| (s.nrm[i0] * b.x + s.nrm[i1] * b.y + s.nrm[i2] * b.z).normalize_or(Vec3::Y);
    let normal = normal_at(b);
    let right = normal_at(b_right) - normal;
    let down = normal_at(b_down) - normal;
    let cross = (s.pos[i1] - s.pos[i0]).cross(s.pos[i2] - s.pos[i0]);
    let (dpdu, dpdv) = if draw.has_uv
        && let Some(normal_map) = &draw.material.normal_map
    {
        // the directions on the normal map, which a negative repeat mirrors
        uv_directions(
            s.pos[i1] - s.pos[i0],
            s.pos[i2] - s.pos[i0],
            (s.uv[i1] - s.uv[i0]) * normal_map.repeat,
            (s.uv[i2] - s.uv[i0]) * normal_map.repeat,
        )
    } else {
        (Vec3::ZERO, Vec3::ZERO)
    };
    let surface = Surface {
        position,
        normal,
        face_normal: cross.normalize_or(normal),
        uv,
        color: if draw.has_color {
            s.col[i0] * b.x + s.col[i1] * b.y + s.col[i2] * b.z
        } else {
            Vec4::ONE
        },
        uv_dx,
        uv_dy,
        dpdu,
        dpdv,
        normal_variation: right.length_squared() + down.length_squared(),
        screen: Vec2::new(at.x.floor() + 0.5, at.y.floor() + 0.5),
    };
    shade(frame.shade, draw, &surface)
}

/// The background of the pixel `x`, `y`.
fn background(frame: &Frame, x: usize, y: usize) -> Vec4 {
    match frame.shade.background {
        Background::Transparent => Vec4::ZERO,
        Background::Color(c) => c.0.extend(1.0),
        Background::Environment { blur } => {
            let dir = ray(frame, x as f32 + 0.5, y as f32 + 0.5);
            frame.shade.env_radiance(dir, *blur).extend(1.0)
        }
    }
}

/// The world direction of the ray through the screen point `x`, `y`.
///
/// Do not inline it. When it is inlined, the compiler computes the ray for every pixel, also
/// for the other backgrounds. With a transparent background, the tiles then executed 17%
/// more instructions.
#[inline(never)]
fn ray(frame: &Frame, x: f32, y: f32) -> Vec3 {
    let ndc_x = x / frame.width as f32 * 2.0 - 1.0;
    let ndc_y = 1.0 - y / frame.height as f32 * 2.0;
    let inverse = frame.inverse_view_proj;
    let near = inverse.project_point3(Vec3::new(ndc_x, ndc_y, 0.0));
    let far = inverse.project_point3(Vec3::new(ndc_x, ndc_y, 1.0));
    (far - near).normalize_or(Vec3::NEG_Z)
}

/// A pointer into a buffer that several threads write at the same time. Each thread must
/// write a different set of indices.
#[derive(Clone, Copy)]
pub(crate) struct SharedMut<T>(*mut T);

unsafe impl<T: Send> Send for SharedMut<T> {}
unsafe impl<T: Send> Sync for SharedMut<T> {}

impl<T> SharedMut<T> {
    pub(crate) fn new(data: &mut [T]) -> Self {
        Self(data.as_mut_ptr())
    }

    /// # Safety
    /// `index` must be in bounds. No other thread may access `index` at the same time.
    #[inline]
    pub(crate) unsafe fn write(self, index: usize, value: T) {
        unsafe { self.0.add(index).write(value) }
    }
}
