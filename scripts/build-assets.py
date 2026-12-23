"""Procedural Blender 4/5 studio asset builder for Vita Dream Mockup 3D (iPhone 16 Pro Max class, v3.0).

Look-dev calibrated against 4-angle reference comparisons:
  - Neutral satin-brushed Black Titanium rails (no harsh mirror-chrome striping)
  - Velvety frosted matte charcoal back glass vs slightly darker glossy sculpted camera plateau
  - Flared curved glass skirt on camera plateau transitioning smoothly from back glass
  - Generous hollow rounded-bevel Pro triple camera rings + deep dark satin barrels + soft coated optics
  - Procedural 256x256 embedded dual-tone concentric Fresnel True-Tone Flash LED texture
  - Recessed Camera Control sapphire pill, Power/Action/Volume buttons, antenna bands, earpiece slit, USB-C
  - Neutral softbox studio tent HDRI (1024x512 RGBE)

Run via:
  blender --background --python scripts/build-assets.py
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT_DIR = Path(__file__).resolve().parent.parent
MODEL_PATH = ROOT_DIR / "assets" / "models" / "iphone-pro.glb"
META_PATH = ROOT_DIR / "assets" / "models" / "iphone-pro.meta.json"
HDR_PATH = ROOT_DIR / "assets" / "env" / "studio.hdr"

# Official iPhone 16 Pro Max dimensions in meters (Blender: X=width, Z=height, -Y=front -> glTF +Y up, +Z front).
BODY_W = 0.07758
BODY_H = 0.16303
BODY_D = 0.00825
CORNER_R = 0.0124
EDGE_BEVEL = 0.00165

# Ultra-thin uniform BRS display bezel.
SCREEN_MARGIN_X = 0.00215
SCREEN_MARGIN_Y = 0.00215
SCREEN_W = BODY_W - 2.0 * SCREEN_MARGIN_X
SCREEN_H = BODY_H - 2.0 * SCREEN_MARGIN_Y
SCREEN_R = CORNER_R - 0.0018
SCREEN_Y = -BODY_D * 0.5 - 0.00022


def reset_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_pbr_material(
    name: str,
    base_color: tuple[float, float, float, float],
    metallic: float,
    roughness: float,
    coat_weight: float = 0.0,
    coat_roughness: float = 0.08,
    base_color_image: bpy.types.Image | None = None,
) -> bpy.types.Material:
    mat = bpy.data.materials.new(name=name)
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    bsdf = nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = base_color
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat_weight
    if "Coat Roughness" in bsdf.inputs:
        bsdf.inputs["Coat Roughness"].default_value = coat_roughness
    if base_color_image is not None:
        tex_node = nodes.new("ShaderNodeTexImage")
        tex_node.image = base_color_image
        links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def create_flash_fresnel_image(size: int = 256) -> bpy.types.Image:
    """Generates a packed 256x256 dual-tone concentric Fresnel True-Tone Flash diffuser texture."""
    img = bpy.data.images.new("flash_fresnel_tex", width=size, height=size, alpha=True)
    pixels = [0.0] * (size * size * 4)
    for y in range(size):
        ny = (y + 0.5) / size * 2.0 - 1.0
        for x in range(size):
            nx = (x + 0.5) / size * 2.0 - 1.0
            r = math.hypot(nx, ny)
            # Stronger dual-zone warm amber (bottom-right) and cool pearl-ivory (top-left) LED phosphor
            diag = (nx * 0.65 - ny * 0.75) * 0.5 + 0.5
            warm_t = max(0.0, min(1.0, diag))
            # Cool pearl (0.80, 0.79, 0.77) -> Warm amber (0.78, 0.61, 0.42)
            cr = 0.80 * (1.0 - warm_t) + 0.78 * warm_t
            cg = 0.79 * (1.0 - warm_t) + 0.61 * warm_t
            cb = 0.77 * (1.0 - warm_t) + 0.42 * warm_t

            # Crisp concentric Fresnel lens micro-rings
            ring_wave = 0.5 + 0.5 * math.sin(r * 32.0 * math.pi)
            ring_mod = 0.78 + 0.22 * ring_wave

            # Subtle twin LED emitter domes behind the Fresnel diffuser
            d_cool = math.hypot(nx + 0.24, ny - 0.22)
            d_warm = math.hypot(nx - 0.24, ny + 0.22)
            glow = 0.16 * math.exp(-d_cool * d_cool * 7.0) + 0.16 * math.exp(-d_warm * d_warm * 7.0)

            # Deep recessed shadow vignette near outer glass edge
            edge = 1.0 - max(0.0, (r - 0.70) / 0.30) ** 2 * 0.74
            edge = max(0.18, min(1.0, edge))

            rr = min(1.0, (cr * ring_mod + glow) * edge)
            gg = min(1.0, (cg * ring_mod + glow * 0.92) * edge)
            bb = min(1.0, (cb * ring_mod + glow * 0.80) * edge)

            idx = (y * size + x) * 4
            pixels[idx] = rr
            pixels[idx + 1] = gg
            pixels[idx + 2] = bb
            pixels[idx + 3] = 1.0
    img.pixels = pixels
    img.pack()
    return img


def squircle_rect_points_2d(
    w: float,
    h: float,
    r: float,
    segs_per_corner: int = 12,
    squircle_exp: float = 2.65,
) -> list[tuple[float, float]]:
    r = min(r, w * 0.49, h * 0.49)
    hx = w * 0.5 - r
    hz = h * 0.5 - r
    corners = [
        (hx, hz, 0.0, math.pi * 0.5),
        (-hx, hz, math.pi * 0.5, math.pi),
        (-hx, -hz, math.pi, math.pi * 1.5),
        (hx, -hz, math.pi * 1.5, math.pi * 2.0),
    ]
    pts: list[tuple[float, float]] = []
    p = 2.0 / squircle_exp
    for cx, cz, a0, a1 in corners:
        for i in range(segs_per_corner):
            t = i / segs_per_corner
            ang = a0 + (a1 - a0) * t
            ca = math.cos(ang)
            sa = math.sin(ang)
            sx = math.copysign(abs(ca) ** p, ca)
            sz = math.copysign(abs(sa) ** p, sa)
            pts.append((cx + sx * r, cz + sz * r))
    return pts


def link_mesh_object(
    name: str,
    bm: bmesh.types.BMesh,
    material: bpy.types.Material,
    parent=None,
    flat_cap_threshold: float = 0.96,
) -> bpy.types.Object:
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    for poly in mesh.polygons:
        poly.use_smooth = abs(poly.normal.y) < flat_cap_threshold
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(material)
    if parent is not None:
        obj.parent = parent
    return obj


def build_rounded_slab(
    name: str,
    w: float,
    h: float,
    d: float,
    corner_r: float,
    edge_bevel: float,
    y_center: float,
    material: bpy.types.Material,
    parent=None,
    corner_segs: int = 12,
    bevel_segs: int = 4,
    back_bevel: float | None = None,
) -> bpy.types.Object:
    bm = bmesh.new()
    front_b = edge_bevel
    back_b = edge_bevel if back_bevel is None else back_bevel
    half_d = d * 0.5

    rings: list[tuple[float, float]] = []
    if front_b > 0.0 and bevel_segs > 0:
        for i in range(bevel_segs + 1):
            ang = (math.pi * 0.5) * (i / bevel_segs)
            inset = front_b * (1.0 - math.sin(ang))
            y_off = -half_d + front_b * (1.0 - math.cos(ang))
            rings.append((y_off, inset))
    else:
        rings.append((-half_d, 0.0))

    if back_b > 0.0 and bevel_segs > 0:
        for i in range(bevel_segs, -1, -1):
            ang = (math.pi * 0.5) * (i / bevel_segs)
            inset = back_b * (1.0 - math.sin(ang))
            y_off = half_d - back_b * (1.0 - math.cos(ang))
            rings.append((y_off, inset))
    else:
        rings.append((half_d, 0.0))

    base_pts = squircle_rect_points_2d(w, h, corner_r, corner_segs)
    n = len(base_pts)
    ring_verts: list[list[bmesh.types.BMVert]] = []
    for y_off, inset in rings:
        r_pts = squircle_rect_points_2d(
            max(w - 2.0 * inset, 0.0008),
            max(h - 2.0 * inset, 0.0008),
            max(corner_r - inset, 0.0004),
            corner_segs,
        )
        verts = [bm.verts.new((px, y_center + y_off, pz)) for (px, pz) in r_pts]
        ring_verts.append(verts)

    for r_idx in range(len(ring_verts) - 1):
        v0 = ring_verts[r_idx]
        v1 = ring_verts[r_idx + 1]
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((v0[i], v0[j], v1[j], v1[i]))

    front_center = bm.verts.new((0.0, y_center - half_d, 0.0))
    back_center = bm.verts.new((0.0, y_center + half_d, 0.0))
    front_ring = ring_verts[0]
    back_ring = ring_verts[-1]
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((front_center, front_ring[j], front_ring[i]))
        bm.faces.new((back_center, back_ring[i], back_ring[j]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return link_mesh_object(name, bm, material, parent)


def build_sculpted_camera_plateau(
    name: str,
    w: float,
    h: float,
    height_y: float,
    corner_r: float,
    y_base: float,
    center_xz: tuple[float, float],
    material: bpy.types.Material,
    parent=None,
    corner_segs: int = 12,
) -> bpy.types.Object:
    """Builds Apple's signature sculpted single-piece glass camera plateau with a flared S-curve skirt."""
    bm = bmesh.new()
    cx, cz = center_xz
    # Smooth S-curve profile: wider sculpted fillet skirt rising smoothly out of frosted back glass.
    profile = [
        (-0.00006, +0.00185),
        (0.00018, +0.00138),
        (0.00050, +0.00080),
        (0.00092, +0.00028),
        (0.00135, 0.00000),
        (height_y - 0.00068, -0.00014),
        (height_y - 0.00032, -0.00048),
        (height_y - 0.00008, -0.00090),
        (height_y, -0.00135),
    ]

    n = len(squircle_rect_points_2d(w, h, corner_r, corner_segs))
    ring_verts: list[list[bmesh.types.BMVert]] = []
    for y_off, delta in profile:
        rw = max(w + 2.0 * delta, 0.004)
        rh = max(h + 2.0 * delta, 0.004)
        rr = max(corner_r + delta, 0.002)
        pts = squircle_rect_points_2d(rw, rh, rr, corner_segs)
        verts = [bm.verts.new((cx + px, y_base + y_off, cz + pz)) for (px, pz) in pts]
        ring_verts.append(verts)

    for r_idx in range(len(ring_verts) - 1):
        v0 = ring_verts[r_idx]
        v1 = ring_verts[r_idx + 1]
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((v0[i], v0[j], v1[j], v1[i]))

    # Flat top cap on +Y side
    top_center = bm.verts.new((cx, y_base + height_y, cz))
    top_ring = ring_verts[-1]
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((top_center, top_ring[i], top_ring[j]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return link_mesh_object(name, bm, material, parent, flat_cap_threshold=0.985)


def build_revolved_profile(
    name: str,
    profile_ry: list[tuple[float, float]],
    center_xz: tuple[float, float],
    y_base: float,
    material: bpy.types.Material,
    parent=None,
    segments: int = 40,
    cap_end_center_y: float | None = None,
    planar_uv_radius: float | None = None,
) -> bpy.types.Object:
    """Revolves a 2D (radius, y_offset) profile around the +Y axis with optional planar disc UVs."""
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap") if planar_uv_radius is not None else None
    cx, cz = center_xz
    rings: list[list[bmesh.types.BMVert]] = []
    for rad, y_off in profile_ry:
        ring = []
        for s in range(segments):
            ang = (2.0 * math.pi * s) / segments
            vx = cx + math.cos(ang) * rad
            vz = cz + math.sin(ang) * rad
            ring.append(bm.verts.new((vx, y_base + y_off, vz)))
        rings.append(ring)

    for r_idx in range(len(rings) - 1):
        v0 = rings[r_idx]
        v1 = rings[r_idx + 1]
        for s in range(segments):
            sn = (s + 1) % segments
            bm.faces.new((v0[s], v0[sn], v1[sn], v1[s]))

    if cap_end_center_y is not None and rings:
        tip = bm.verts.new((cx, y_base + cap_end_center_y, cz))
        last_ring = rings[-1]
        for s in range(segments):
            sn = (s + 1) % segments
            bm.faces.new((last_ring[s], last_ring[sn], tip))

    if uv_layer is not None and planar_uv_radius is not None:
        inv_d = 0.5 / max(planar_uv_radius, 1e-6)
        for face in bm.faces:
            for loop in face.loops:
                co = loop.vert.co
                u = 0.5 + (co.x - cx) * inv_d
                v = 0.5 + (co.z - cz) * inv_d
                loop[uv_layer].uv = (u, v)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return link_mesh_object(name, bm, material, parent, flat_cap_threshold=0.985)


def build_screen_mesh(name: str, material: bpy.types.Material, parent=None) -> bpy.types.Object:
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    pts = squircle_rect_points_2d(SCREEN_W, SCREEN_H, SCREEN_R, segs_per_corner=12)
    center = bm.verts.new((0.0, SCREEN_Y, 0.0))
    ring = [bm.verts.new((px, SCREEN_Y, pz)) for (px, pz) in pts]

    n = len(ring)
    for i in range(n):
        j = (i + 1) % n
        face = bm.faces.new((center, ring[j], ring[i]))
        for loop in face.loops:
            co = loop.vert.co
            u = (co.x + SCREEN_W * 0.5) / SCREEN_W
            v = (co.z + SCREEN_H * 0.5) / SCREEN_H
            loop[uv_layer].uv = (u, v)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for face in bm.faces:
        if face.normal.y > 0.0:
            face.normal_flip()
    return link_mesh_object(name, bm, material, parent)


def build_cutout_pill(name: str, material: bpy.types.Material, parent=None) -> bpy.types.Object:
    pill_w = 0.0196
    pill_h = 0.0056
    pill_r = pill_h * 0.49
    pill_z = SCREEN_H * 0.5 - 0.0064
    pill_y = SCREEN_Y - 0.00018

    bm = bmesh.new()
    pts = squircle_rect_points_2d(pill_w, pill_h, pill_r, segs_per_corner=6, squircle_exp=2.0)
    center = bm.verts.new((0.0, pill_y, pill_z))
    ring = [bm.verts.new((px, pill_y, pill_z + pz)) for (px, pz) in pts]
    n = len(ring)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((center, ring[j], ring[i]))
    for face in bm.faces:
        if face.normal.y > 0.0:
            face.normal_flip()
    return link_mesh_object(name, bm, material, parent)


def build_front_earpiece(material: bpy.types.Material, parent=None) -> bpy.types.Object:
    """Subtle top earpiece speaker slit tucked cleanly between top rail and display bezel."""
    bm = bmesh.new()
    bmesh.ops.create_cube(
        bm,
        size=1.0,
        matrix=Matrix.Translation((0.0, -BODY_D * 0.5 - 0.00005, BODY_H * 0.5 - 0.00145))
        @ Matrix.Diagonal((0.0115, 0.00035, 0.00070, 1.0)),
    )
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return link_mesh_object("FRONT_EARPIECE", bm, material, parent)


def build_side_button(
    name: str,
    x_pos: float,
    z_pos: float,
    length_z: float,
    protrusion_x: float,
    width_y: float,
    material: bpy.types.Material,
    parent=None,
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cube(
        bm,
        size=1.0,
        matrix=Matrix.Translation((x_pos, 0.0, z_pos))
        @ Matrix.Diagonal((protrusion_x, width_y, length_z, 1.0)),
    )
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=min(0.00042, protrusion_x * 0.30), segments=3, affect="EDGES")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    # Keep the outer +/-X flat cap face flat-shaded so button faces stay uniform satin like Rotato Shot 2.
    for poly in mesh.polygons:
        poly.use_smooth = abs(poly.normal.x) < 0.95
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(material)
    if parent is not None:
        obj.parent = parent
    return obj


def build_antenna_band(
    name: str,
    x_pos: float,
    z_pos: float,
    material: bpy.types.Material,
    parent=None,
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cube(
        bm,
        size=1.0,
        matrix=Matrix.Translation((x_pos, 0.0, z_pos))
        @ Matrix.Diagonal((0.00032, BODY_D - 0.0022, 0.0013, 1.0)),
    )
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return link_mesh_object(name, bm, material, parent)


def build_bottom_ports(mat_cavity: bpy.types.Material, mat_ring: bpy.types.Material, parent=None) -> None:
    """Adds USB-C port recess + subtle speaker perforations on bottom titanium rail."""
    z_bot = -BODY_H * 0.5 + 0.00005
    # USB-C outer chamfer ring + dark recess
    bm = bmesh.new()
    bmesh.ops.create_cube(
        bm,
        size=1.0,
        matrix=Matrix.Translation((0.0, 0.0, z_bot))
        @ Matrix.Diagonal((0.0088, 0.0028, 0.00055, 1.0)),
    )
    bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.00045, segments=2, affect="EDGES")
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    link_mesh_object("PORT_USBC_RECESS", bm, mat_cavity, parent)

    # Speaker grille holes left & right of USB-C
    for side_sign, count in [(-1, 3), (1, 5)]:
        for k in range(count):
            hx = side_sign * (0.0115 + k * 0.0023)
            bm_h = bmesh.new()
            bmesh.ops.create_cone(
                bm_h,
                cap_ends=True,
                cap_tris=False,
                segments=10,
                radius1=0.00052,
                radius2=0.00052,
                depth=0.00045,
                matrix=Matrix.Translation((hx, 0.0, z_bot)),
            )
            bmesh.ops.recalc_face_normals(bm_h, faces=bm_h.faces)
            link_mesh_object(f"SPEAKER_HOLE_{side_sign}_{k}", bm_h, mat_cavity, parent)


def build_pro_camera_lens(
    idx: int,
    center_xz: tuple[float, float],
    plateau_top_y: float,
    mat_ring: bpy.types.Material,
    mat_barrel: bpy.types.Material,
    mat_cavity: bpy.types.Material,
    mat_glass_bezel: bpy.types.Material,
    mat_optic: bpy.types.Material,
    parent=None,
) -> None:
    """Builds Apple's sleek single-ring dark sapphire Pro lens housing matching Rotato Shot 4."""
    # 1. Sleek thin satin-charcoal machined titanium outer ring (~1.0 mm rim width, smooth rounded lip).
    r_outer = 0.00865
    ring_h = 0.00190
    ring_profile = [
        (r_outer + 0.00042, -0.00018),
        (r_outer + 0.00010, 0.00025),
        (r_outer, 0.00075),
        (r_outer - 0.00005, ring_h - 0.00048),
        (r_outer - 0.00024, ring_h - 0.00014),
        (r_outer - 0.00052, ring_h),
        (r_outer - 0.00085, ring_h),
        (r_outer - 0.00105, ring_h - 0.00018),
        (r_outer - 0.00112, ring_h - 0.00048),
    ]
    build_revolved_profile(
        f"CAMERA_RING_{idx}",
        ring_profile,
        center_xz,
        plateau_top_y,
        mat_ring,
        parent=parent,
        segments=44,
    )

    # 2. Wide, smooth, dark glossy sapphire glass ring covering 85% of lens diameter (NO busy bright steps!).
    r_glass = r_outer - 0.00110  # ~0.00755 m
    glass_y = ring_h - 0.00038
    glass_profile = [
        (r_glass, glass_y),
        (r_glass - 0.00045, glass_y - 0.00006),
        (0.0042, glass_y - 0.00012),
        (0.0038, glass_y - 0.00038),
    ]
    build_revolved_profile(
        f"CAMERA_BARREL_{idx}",
        glass_profile,
        center_xz,
        plateau_top_y,
        mat_barrel,
        parent=parent,
        segments=40,
    )

    # 3. Recessed deep dark inner aperture collar around the central optical element.
    build_revolved_profile(
        f"CAMERA_CAVITY_{idx}",
        [(0.0038, glass_y - 0.00038), (0.0035, glass_y - 0.00062)],
        center_xz,
        plateau_top_y,
        mat_cavity,
        parent=parent,
        segments=32,
        cap_end_center_y=glass_y - 0.00062,
    )

    # 4. Subtle, soft-curved coated optical glass dome inside center aperture (soft dark slate-blue sheen).
    dome_r = 0.0035
    dome_h = 0.00036
    dome_base_y = glass_y - 0.00044
    dome_profile = []
    for k in range(6):
        ang = (math.pi * 0.40) * (k / 5.0)
        rr = dome_r * math.cos(ang)
        yy = dome_base_y + dome_h * math.sin(ang)
        dome_profile.append((max(rr, 0.00025), yy))
    build_revolved_profile(
        f"CAMERA_OPTIC_{idx}",
        dome_profile,
        center_xz,
        plateau_top_y,
        mat_optic,
        parent=parent,
        segments=32,
        cap_end_center_y=dome_base_y + dome_h * 1.02,
    )

    # 5. Subtle ultra-thin dark bezel chamfer between titanium outer ring and dark sapphire cover.
    build_revolved_profile(
        f"CAMERA_SEAL_{idx}",
        [
            (r_glass + 0.00006, glass_y + 0.00008),
            (r_glass - 0.00018, glass_y + 0.00002),
        ],
        center_xz,
        plateau_top_y,
        mat_glass_bezel,
        parent=parent,
        segments=40,
    )


def build_flagship_phone() -> dict:
    reset_scene()

    flash_tex = create_flash_fresnel_image(256)

    # Deep Neutral Black Titanium studio PBR materials calibrated directly against Rotato Shots 1-4:
    # Matches Rotato's exact sRGB charcoal density (#3A3B3D back glass, #484A4D satin titanium rail,
    # #2C2D30 glossy sculpted plateau, sleek single-ring dark sapphire optics).
    mat_frame = make_pbr_material(
        "frame_titanium_colorable",
        (0.078, 0.079, 0.081, 1.0),
        metallic=0.72,
        roughness=0.45,
    )
    mat_back = make_pbr_material(
        "back_glass_colorable",
        (0.048, 0.049, 0.051, 1.0),
        metallic=0.0,
        roughness=0.68,
        coat_weight=0.0,
    )
    mat_plateau = make_pbr_material(
        "camera_plateau_colorable",
        (0.032, 0.033, 0.035, 1.0),
        metallic=0.05,
        roughness=0.26,
        coat_weight=0.75,
        coat_roughness=0.08,
    )
    mat_ring = make_pbr_material(
        "camera_ring_accent",
        (0.066, 0.067, 0.070, 1.0),
        metallic=0.72,
        roughness=0.38,
    )
    mat_buttons = make_pbr_material(
        "buttons_metal_accent",
        (0.078, 0.079, 0.081, 1.0),
        metallic=0.72,
        roughness=0.45,
    )
    mat_antenna = make_pbr_material(
        "antenna_band_accent",
        (0.034, 0.035, 0.037, 1.0),
        metallic=0.04,
        roughness=0.58,
    )
    mat_cam_control = make_pbr_material(
        "camera_control_nocolor",
        (0.015, 0.016, 0.018, 1.0),
        metallic=0.04,
        roughness=0.36,
    )
    mat_bezel = make_pbr_material(
        "bezel_glass_nocolor",
        (0.008, 0.008, 0.010, 1.0),
        metallic=0.02,
        roughness=0.16,
    )
    mat_barrel = make_pbr_material(
        "camera_barrel_nocolor",
        (0.008, 0.0085, 0.0095, 1.0),
        metallic=0.06,
        roughness=0.22,
    )
    mat_cavity = make_pbr_material(
        "camera_cavity_nocolor",
        (0.004, 0.004, 0.005, 1.0),
        metallic=0.0,
        roughness=0.78,
    )
    mat_lens_seal = make_pbr_material(
        "camera_lens_nocolor",
        (0.012, 0.012, 0.014, 1.0),
        metallic=0.10,
        roughness=0.28,
    )
    mat_optic = make_pbr_material(
        "camera_pupil_nocolor",
        (0.004, 0.009, 0.017, 1.0),
        metallic=0.05,
        roughness=0.22,
    )
    mat_flash = make_pbr_material(
        "camera_flash_nocolor",
        (1.0, 1.0, 1.0, 1.0),
        metallic=0.02,
        roughness=0.44,
        base_color_image=flash_tex,
    )
    mat_lidar = make_pbr_material(
        "camera_lidar_nocolor",
        (0.016, 0.017, 0.019, 1.0),
        metallic=0.04,
        roughness=0.30,
    )
    mat_cutout = make_pbr_material(
        "cutout_pill_nocolor",
        (0.010, 0.010, 0.012, 1.0),
        metallic=0.0,
        roughness=0.18,
    )
    mat_screen = make_pbr_material(
        "SCREEN_0_display",
        (0.012, 0.012, 0.014, 1.0),
        metallic=0.0,
        roughness=0.06,
    )

    root = bpy.data.objects.new("PHONE_ROOT", None)
    bpy.context.scene.collection.objects.link(root)

    # 1. Main titanium chassis (squircle corners + smooth 5-segment rounded edge bevels).
    build_rounded_slab(
        "BODY_FRAME",
        BODY_W,
        BODY_H,
        BODY_D,
        CORNER_R,
        EDGE_BEVEL,
        y_center=0.0,
        material=mat_frame,
        parent=root,
        corner_segs=14,
        bevel_segs=5,
    )
    # Frosted matte back glass inset neatly within titanium rail chamfer.
    build_rounded_slab(
        "BODY_BACK_GLASS",
        BODY_W - 0.0028,
        BODY_H - 0.0028,
        0.0005,
        CORNER_R - 0.0013,
        0.00025,
        y_center=BODY_D * 0.5 + 0.00004,
        material=mat_back,
        parent=root,
        corner_segs=12,
        bevel_segs=2,
    )
    # 2. Glossy black front bezel border inset cleanly inside the visible titanium outer rim.
    build_rounded_slab(
        "BODY_FRONT_BEZEL",
        BODY_W - 0.0022,
        BODY_H - 0.0022,
        0.00045,
        CORNER_R - 0.0011,
        0.00018,
        y_center=-BODY_D * 0.5 + 0.00012,
        material=mat_bezel,
        parent=root,
        corner_segs=14,
        bevel_segs=2,
    )

    # 3. Replaceable screen quad, Dynamic Island cutout, and top earpiece slit.
    build_screen_mesh("SCREEN_0", mat_screen, parent=root)
    build_cutout_pill("CUTOUT_0", mat_cutout, parent=root)
    build_front_earpiece(mat_cavity, parent=root)

    # 4. Sculpted glossy raised camera plateau on top-left when viewed from back (+X in Blender, +Y back).
    cam_w = 0.0398
    cam_h = 0.0412
    cam_cx = BODY_W * 0.5 - 0.0044 - cam_w * 0.5
    cam_cz = BODY_H * 0.5 - 0.0044 - cam_h * 0.5
    plateau_h = 0.00205
    y_back_surface = BODY_D * 0.5 + 0.00028
    plateau_top_y = y_back_surface + plateau_h
    build_sculpted_camera_plateau(
        "CAMERA_PLATEAU",
        w=cam_w,
        h=cam_h,
        height_y=plateau_h,
        corner_r=0.0102,
        y_base=y_back_surface,
        center_xz=(cam_cx, cam_cz),
        material=mat_plateau,
        parent=root,
        corner_segs=12,
    )

    # Triple Pro camera hollow assemblies filling the plateau cleanly (matching Rotato Shot 4).
    lens_offsets = [
        (0.0096, 0.0100),
        (0.0096, -0.0100),
        (-0.0092, 0.0),
    ]
    for idx, (lx, lz) in enumerate(lens_offsets):
        build_pro_camera_lens(
            idx=idx,
            center_xz=(cam_cx + lx, cam_cz + lz),
            plateau_top_y=plateau_top_y,
            mat_ring=mat_ring,
            mat_barrel=mat_barrel,
            mat_cavity=mat_cavity,
            mat_glass_bezel=mat_lens_seal,
            mat_optic=mat_optic,
            parent=root,
        )

    # Flush dark recessed bezel around True-Tone Flash LED (matches Rotato Shot 4 — no bright silver collar!).
    flash_pos = (cam_cx - 0.0092, cam_cz + 0.0124)
    build_revolved_profile(
        "CAMERA_FLASH_RING",
        [(0.0040, -0.00004), (0.00385, 0.00010), (0.0035, 0.00010), (0.00342, 0.00002)],
        flash_pos,
        plateau_top_y,
        mat_plateau,
        parent=root,
        segments=28,
    )
    build_revolved_profile(
        "CAMERA_FLASH",
        [(0.00348, 0.00002), (0.00338, 0.00012)],
        flash_pos,
        plateau_top_y,
        mat_flash,
        parent=root,
        segments=28,
        cap_end_center_y=0.00015,
        planar_uv_radius=0.00348,
    )

    # Subtle recessed dark-charcoal LiDAR disc (blends cleanly into plateau like real iPhone 16 Pro Max).
    lidar_pos = (cam_cx - 0.0092, cam_cz - 0.0124)
    build_revolved_profile(
        "CAMERA_LIDAR_RING",
        [(0.0035, -0.00004), (0.0034, 0.00016), (0.0031, 0.00016), (0.00305, 0.00004)],
        lidar_pos,
        plateau_top_y,
        mat_barrel,
        parent=root,
        segments=24,
    )
    build_revolved_profile(
        "CAMERA_LIDAR",
        [(0.00308, 0.00004), (0.00295, 0.00012)],
        lidar_pos,
        plateau_top_y,
        mat_lidar,
        parent=root,
        segments=24,
        cap_end_center_y=0.00013,
    )

    # Angled pill-shaped rear microphone slot (matching Rotato Shot 4).
    bm_mic = bmesh.new()
    bmesh.ops.create_cube(
        bm_mic,
        size=1.0,
        matrix=Matrix.Translation((cam_cx - 0.0148, plateau_top_y + 0.00006, cam_cz - 0.0076))
        @ Matrix.Rotation(math.radians(-42.0), 4, "Y")
        @ Matrix.Diagonal((0.0024, 0.00022, 0.00075, 1.0)),
    )
    bmesh.ops.bevel(bm_mic, geom=list(bm_mic.edges), offset=0.00015, segments=2, affect="EDGES")
    bmesh.ops.recalc_face_normals(bm_mic, faces=bm_mic.faces)
    link_mesh_object("CAMERA_MIC", bm_mic, mat_cavity, parent=root)

    # 5. Hardware buttons on left & right rails + bottom USB-C & speaker grille.
    build_side_button(
        "BUTTON_POWER",
        x_pos=BODY_W * 0.5 + 0.00030,
        z_pos=0.015,
        length_z=0.0205,
        protrusion_x=0.00135,
        width_y=0.0024,
        material=mat_buttons,
        parent=root,
    )
    build_side_button(
        "BUTTON_CAMERA_CONTROL",
        x_pos=BODY_W * 0.5 - 0.00005,
        z_pos=-BODY_H * 0.5 + 0.048,
        length_z=0.0172,
        protrusion_x=0.00045,
        width_y=0.0026,
        material=mat_cam_control,
        parent=root,
    )
    build_side_button(
        "BUTTON_ACTION",
        x_pos=-BODY_W * 0.5 - 0.00030,
        z_pos=0.041,
        length_z=0.0080,
        protrusion_x=0.00135,
        width_y=0.0024,
        material=mat_buttons,
        parent=root,
    )
    build_side_button(
        "BUTTON_VOL_UP",
        x_pos=-BODY_W * 0.5 - 0.00030,
        z_pos=0.024,
        length_z=0.0128,
        protrusion_x=0.00135,
        width_y=0.0024,
        material=mat_buttons,
        parent=root,
    )
    build_side_button(
        "BUTTON_VOL_DN",
        x_pos=-BODY_W * 0.5 - 0.00030,
        z_pos=0.007,
        length_z=0.0128,
        protrusion_x=0.00135,
        width_y=0.0024,
        material=mat_buttons,
        parent=root,
    )
    build_antenna_band("ANTENNA_TOP_L", -BODY_W * 0.5 + 0.00004, BODY_H * 0.5 - 0.0165, mat_antenna, parent=root)
    build_antenna_band("ANTENNA_TOP_R", BODY_W * 0.5 - 0.00004, BODY_H * 0.5 - 0.0165, mat_antenna, parent=root)
    build_antenna_band("ANTENNA_BOT_L", -BODY_W * 0.5 + 0.00004, -BODY_H * 0.5 + 0.0165, mat_antenna, parent=root)
    build_antenna_band("ANTENNA_BOT_R", BODY_W * 0.5 - 0.00004, -BODY_H * 0.5 + 0.0165, mat_antenna, parent=root)
    build_bottom_ports(mat_cavity, mat_ring, parent=root)

    depsgraph = bpy.context.evaluated_depsgraph_get()
    total_tris = 0
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            eval_mesh = obj.evaluated_get(depsgraph).to_mesh()
            eval_mesh.calc_loop_triangles()
            total_tris += len(eval_mesh.loop_triangles)
            obj.evaluated_get(depsgraph).to_mesh_clear()

    MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(MODEL_PATH),
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
        export_draco_mesh_compression_enable=False,
    )

    meta = {
        "deviceId": "iphone-pro",
        "displayName": "Flagship 16 Pro Max Class (Logo-Free)",
        "version": "3.2.0",
        "dimensionsMeters": {"width": BODY_W, "height": BODY_H, "depth": BODY_D},
        "triangleCount": total_tris,
        "glbSizeBytes": MODEL_PATH.stat().st_size,
        "dracoCompressed": False,
        "screens": [
            {
                "id": 0,
                "nodeName": "SCREEN_0",
                "materialName": "SCREEN_0_display",
                "widthMeters": round(SCREEN_W, 6),
                "heightMeters": round(SCREEN_H, 6),
                "aspectRatio": round(SCREEN_W / SCREEN_H, 6),
                "recommendedResolutionPx": [1320, 2868],
                "cutoutNode": "CUTOUT_0",
            }
        ],
        "materialSuffixes": {
            "colorable": ["frame_titanium_colorable", "back_glass_colorable", "camera_plateau_colorable"],
            "accent": ["camera_ring_accent", "buttons_metal_accent", "antenna_band_accent"],
            "nocolor": [
                "bezel_glass_nocolor",
                "camera_control_nocolor",
                "camera_barrel_nocolor",
                "camera_cavity_nocolor",
                "camera_lens_nocolor",
                "camera_pupil_nocolor",
                "camera_flash_nocolor",
                "camera_lidar_nocolor",
                "cutout_pill_nocolor",
            ],
        },
    }
    META_PATH.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return meta


def float_to_rgbe(r: float, g: float, b: float) -> bytes:
    v = max(r, g, b)
    if v < 1e-32:
        return b"\x00\x00\x00\x00"
    m, e = math.frexp(v)
    scale = m * 256.0 / v
    return bytes(
        (
            min(255, max(0, int(r * scale))),
            min(255, max(0, int(g * scale))),
            min(255, max(0, int(b * scale))),
            min(255, max(0, e + 128)),
        )
    )


def rect_strip_factor(az: float, el: float, az0: float, az1: float, el0: float, el1: float, feather: float) -> float:
    def smooth_band(val: float, lo: float, hi: float, f: float) -> float:
        a = min(1.0, max(0.0, (val - (lo - f)) / max(1e-5, f)))
        b = min(1.0, max(0.0, ((hi + f) - val) / max(1e-5, f)))
        sa = a * a * (3.0 - 2.0 * a)
        sb = b * b * (3.0 - 2.0 * b)
        return sa * sb

    center = 0.5 * (az0 + az1)
    half_w = 0.5 * (az1 - az0)
    d_az = (az - center + math.pi) % (2.0 * math.pi) - math.pi
    return smooth_band(d_az, -half_w, half_w, feather) * smooth_band(el, el0, el1, feather)


def write_hdr_from_panels(
    out_path: Path,
    panels: list[tuple[float, float, float, float, float, tuple[float, float, float]]],
    base_horizon: float,
    base_sky_delta: float,
    base_floor_delta: float,
    width: int = 1024,
    height: int = 512,
) -> int:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    panels_rad = [
        (math.radians(a0), math.radians(a1), math.radians(e0), math.radians(e1), math.radians(f), rgb)
        for (a0, a1, e0, e1, f, rgb) in panels
    ]
    header = f"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y {height} +X {width}\n".encode("ascii")
    out = bytearray(header)
    for y in range(height):
        v = (y + 0.5) / height
        el = (0.5 - v) * math.pi
        if el >= 0.0:
            base = base_horizon + base_sky_delta * math.sin(el)
        else:
            base = base_horizon - base_floor_delta * math.sin(-el)

        row_rgbe = bytearray(width * 4)
        for x in range(width):
            u = (x + 0.5) / width
            az = (u - 0.5) * 2.0 * math.pi
            r = base
            g = base
            b = base
            for a0, a1, e0, e1, f, (lr, lg, lb) in panels_rad:
                w_p = rect_strip_factor(az, el, a0, a1, e0, e1, f)
                if w_p > 1e-4:
                    r += lr * w_p
                    g += lg * w_p
                    b += lb * w_p
            off = x * 4
            row_rgbe[off : off + 4] = float_to_rgbe(r, g, b)
        out.extend(row_rgbe)

    out_path.write_bytes(bytes(out))
    return len(out)


def generate_studio_hdr(width: int = 1024, height: int = 512) -> int:
    """Generates a moody, low-key Apple studio HDRI combining:
      - Whisper-soft broad diffused fill (paired with Kiểu A finite soft spotlight pool)
      - Slim long linear studio light tubes (crisp optical reflections on 2.5D curved front glass
        bevel, glossy camera plateau glass, sapphire lenses, and tilted clear screen glass)
    """
    panels = [
        # --- A. Very low ambient diffused fill ---
        (-158.0, -92.0, -8.0, 58.0, 20.0, (0.20, 0.21, 0.23)),
        (-28.0, 28.0, -32.0, 50.0, 18.0, (0.42, 0.43, 0.46)),
        (154.0, 180.0, -28.0, 38.0, 18.0, (0.34, 0.35, 0.38)),
        (-180.0, -154.0, -28.0, 38.0, 18.0, (0.34, 0.35, 0.38)),
        # --- B. Slim long linear studio light tubes ---
        (26.0, 166.0, 34.0, 43.0, 1.6, (3.40, 3.45, 3.55)),
        (136.0, 147.0, -38.0, 58.0, 1.8, (3.30, 3.35, 3.45)),
        (24.0, 34.0, -34.0, 52.0, 1.8, (2.85, 2.90, 3.00)),
        (-158.0, -52.0, 22.0, 31.0, 1.6, (3.65, 3.70, 3.80)),
        (-44.0, -34.0, -24.0, 50.0, 1.8, (2.55, 2.60, 2.70)),
        (-180.0, 180.0, 72.0, 82.0, 3.0, (1.45, 1.47, 1.52)),
    ]
    return write_hdr_from_panels(HDR_PATH, panels, 0.022, 0.028, 0.008, width, height)


def generate_studio_bright_hdr(width: int = 1024, height: int = 512) -> int:
    """Generates a balanced bright product studio HDRI tailored for light backgrounds and Clay mode.

    Keeps room ambient below the 0.14 clear-screen black floor so OLED blacks remain deep while
    giving clean, luminous softboxes on matte/clay shells and crisp glass tubes on bevels & lenses.
    """
    bright_path = HDR_PATH.parent / "studio_bright.hdr"
    panels = [
        # Broad neutral diffusion panels (clean light-studio look for Clay & light backgrounds)
        (-162.0, -78.0, -12.0, 62.0, 20.0, (0.95, 0.96, 0.98)),
        (-34.0, 32.0, -30.0, 54.0, 18.0, (1.15, 1.16, 1.18)),
        (148.0, 180.0, -28.0, 48.0, 18.0, (0.95, 0.96, 0.98)),
        (-180.0, -148.0, -28.0, 48.0, 18.0, (0.95, 0.96, 0.98)),
        (-180.0, 180.0, 56.0, 88.0, 14.0, (1.10, 1.10, 1.12)),
        # Crisp slim tubes for 2.5D front bevel & camera plateau glass
        (26.0, 166.0, 34.0, 43.0, 1.8, (3.10, 3.12, 3.18)),
        (136.0, 147.0, -36.0, 56.0, 1.8, (2.95, 2.98, 3.05)),
        (-158.0, -52.0, 22.0, 31.0, 1.8, (3.20, 3.22, 3.28)),
    ]
    return write_hdr_from_panels(bright_path, panels, 0.085, 0.045, 0.025, width, height)


def main() -> None:
    import sys

    hdr_bytes = generate_studio_hdr(1024, 512)
    bright_bytes = generate_studio_bright_hdr(1024, 512)
    if "--hdr-only" in sys.argv:
        print(
            json.dumps(
                {
                    "status": "ok",
                    "hdrs": {
                        "studio": {"path": str(HDR_PATH), "bytes": hdr_bytes},
                        "studio_bright": {
                            "path": str(HDR_PATH.parent / "studio_bright.hdr"),
                            "bytes": bright_bytes,
                        },
                    },
                },
                indent=2,
            )
        )
        return
    meta = build_flagship_phone()
    print(
        json.dumps(
            {
                "status": "ok",
                "model": str(MODEL_PATH),
                "triangles": meta["triangleCount"],
                "glbBytes": meta["glbSizeBytes"],
                "hdr": str(HDR_PATH),
                "hdrBytes": hdr_bytes,
                "hdrBrightBytes": bright_bytes,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
