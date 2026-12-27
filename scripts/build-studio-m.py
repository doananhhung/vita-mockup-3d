"""Generate the 1024 x 512 linear RGBE studio environment with NumPy."""
from pathlib import Path

import numpy as np


def environment(width=1024):
    azimuth = (np.arange(width) + 0.5) / width * 2 * np.pi - np.pi
    height = width // 2
    elevation = np.pi * (0.5 - (np.arange(height) + 0.5) / height)[:, None]
    rays = np.stack([
        np.cos(elevation) * np.cos(azimuth),
        np.sin(elevation) + np.zeros_like(azimuth),
        np.cos(elevation) * np.sin(azimuth),
    ], -1).astype("f")
    rgb = (0.075 + 0.15 * (rays[:, :, 1] + 1)**2)[..., None] * np.array([1, 1, 1.025])

    def panel(direction, w, h, power, color):
        normal = np.array(direction) / np.linalg.norm(direction)
        right = np.cross([0, 1, 0], normal)
        right /= np.linalg.norm(right)
        up = np.cross(normal, right)
        front = rays @ normal
        distance = np.maximum(0.001, front)
        edge = (abs(rays @ right) / distance / w)**4 + (abs(rays @ up) / distance / h)**6
        mask = np.exp(-np.minimum(60, edge)) * (front > 0)
        rgb[:] += mask[..., None] * power * np.array(color)

    panel([-0.85, 0.55, 1], 0.36, 0.81, 2.45, [1, 0.974, 0.96])
    panel([1, 0.22, 0.29], 0.145, 1.8, 3.2, [0.9, 0.96, 1])
    panel([-1, 0.1, -0.42], 0.19, 2, 3.15, [1, 0.93, 0.85])
    panel([0.32, 1, -0.35], 1.1, 0.23, 4, [1, 1, 1])
    panel([0.05, 0.36, -1], 0.54, 0.75, 1.4, [0.95, 0.98, 1])
    panel([0.6, -0.85, 0.15], 0.63, 0.065, 2, [0.85, 0.92, 1])
    _, exponent = np.frexp(rgb.max(-1))
    mantissa = np.floor(rgb * np.exp2(8 - exponent[..., None])).astype("uint8")
    header = f"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {height} +X {width}\n"
    return header.encode("ascii") + np.dstack([mantissa, (128 + exponent).astype("uint8")]).tobytes()


if __name__ == "__main__":
    target = Path(__file__).resolve().parents[1] / "assets/env/studio_m.hdr"
    target.write_bytes(environment())
