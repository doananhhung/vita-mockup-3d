"""Blender 5.3 normalization pipeline for third-party CC-BY-4.0 iPhone GLB models.

Imports the 3 raw iPhone GLBs from quentin-pla/phone-mockup-studio, normalizes:
  - Upright orientation: +Z up, -Y front in Blender -> +Y up, +Z front in glTF
  - Centered at world origin (0, 0, 0), real-world height (~0.160 m)
  - Exact planar [0..1]^2 UV mapping and outward normals on SCREEN_0 (zero mirroring/upside-down)
  - Removes/fixes transmissive front glass overlays that would occlude SCREEN_0 in CPU rasterizer
  - Downscales oversized textures to <= 1024px so GLBs stay lean without Draco
  - Exports clean uncompressed GLB + .meta.json into assets/models/

Run via:
  blender --background --python-exit-code 1 --python scripts/prepare-quentin-models.py
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path

import bpy
from mathutils import Euler, Matrix, Vector

ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_OUT = ROOT_DIR / "assets" / "models"
RAW_DIR = Path(os.environ.get("QUENTIN_RAW_DIR", str(ROOT_DIR / "raw_models")))

SPECS = [
    {
        "device_id": "iphone-15-pro-max",
        "display_name": "iPhone 15 Pro Max (Polyman_3D, CC-BY-4.0)",
        "raw_file": "iphone-15-pro-max.glb",
        "target_height": 0.1599,
        "rot_z_deg": 180.0,  # screen faces +Y -> rotate 180 deg to face -Y (glTF +Z)
        "screen_obj_names": ["xXDHkMplTIDAXLN"],
        "screen_mat_names": ["pIJKfZsazmcpEiU"],
        "cutout_obj_names": ["SysBlPspVQNIcce"],
        # Drop wLfSXtbwRlBrwof (redundant BLEND back shell causing bottom rectangle UV artifact)
        # and TakBsdEjEytCAMK (coplanar alpha overlay over glossy Apple logo IykfmVvLplTsTEW).
        "drop_obj_names": ["wLfSXtbwRlBrwof", "TakBsdEjEytCAMK"],
        "drop_mat_names": [],
        "max_tex_dim": 512,
        "recommended_px": [1290, 2796],
        "post_clean": "iphone15_promax",
    },
    {
        "device_id": "iphone-17-pro-max",
        "display_name": "iPhone 17 Pro Max (MajdyModels, CC-BY-4.0)",
        "raw_file": "iphone-17-pro-max.glb",
        "target_height": 0.1630,
        "rot_z_deg": 90.0,  # screen faces -X -> rotate +90 deg around Z to face -Y (glTF +Z)
        "screen_obj_names": ["Cube.010_screen.001_0"],
        "screen_mat_names": ["screen.001"],
        "cutout_obj_names": [],
        "drop_obj_names": [],
        "drop_mat_names": [],
        "max_tex_dim": 1024,
        "recommended_px": [1320, 2868],
    },
    {
        "device_id": "iphone-17-pro",
        "display_name": "iPhone 17 Pro (Ranguel, CC-BY-4.0)",
        "raw_file": "iphone-17-pro.glb",
        "target_height": 0.1500,
        "rot_z_deg": 180.0,  # OLED is at +Y, camera plateau at -Y -> rotate 180 deg around Z
        "screen_obj_names": ["Object_23"],
        "screen_mat_names": ["OLED"],
        "cutout_obj_names": ["Object_22"],
        "drop_obj_names": ["Object_21"],  # transmissive front cover glass sheet covering OLED
        "drop_mat_names": [],
        "max_tex_dim": 512,
        "recommended_px": [1206, 2622],
    },
]


def bake_world_transforms_to_meshes() -> None:
    """Applies all parent/node transforms directly into mesh vertices so coordinates are canonical."""
    bpy.context.view_layer.update()
    mesh_objs = [o for o in list(bpy.context.scene.objects) if o.type == "MESH"]
    # First snapshot world matrices and unparent cleanly
    world_mats = {o.name: o.matrix_world.copy() for o in mesh_objs}
    for o in mesh_objs:
        o.parent = None
        o.matrix_world = Matrix.Identity(4)
        # Ensure unique mesh data per object before transforming vertices
        if o.data.users > 1:
            o.data = o.data.copy()
        o.data.transform(world_mats[o.name])
        o.data.update()
    # Remove empty parent empties
    for o in list(bpy.context.scene.objects):
        if o.type != "MESH":
            bpy.data.objects.remove(o, do_unlink=True)


def compute_scene_bounds() -> tuple[Vector, Vector]:
    mn = Vector((1e9, 1e9, 1e9))
    mx = Vector((-1e9, -1e9, -1e9))
    for o in bpy.context.scene.objects:
        if o.type != "MESH" or not o.data.vertices:
            continue
        for v in o.data.vertices:
            co = v.co
            mn.x = min(mn.x, co.x)
            mn.y = min(mn.y, co.y)
            mn.z = min(mn.z, co.z)
            mx.x = max(mx.x, co.x)
            mx.y = max(mx.y, co.y)
            mx.z = max(mx.z, co.z)
    return mn, mx


def fix_transmission_materials() -> None:
    """Strips KHR_texture_transform (Mapping nodes) and fixes transmission glass for CPU rasterizer."""
    for mat in bpy.data.materials:
        if not mat.node_tree:
            continue
        nodes = mat.node_tree.nodes
        links = mat.node_tree.links
        # Remove ShaderNodeMapping so Blender glTF exporter does NOT emit extensionsRequired: KHR_texture_transform
        for node in list(nodes):
            if node.type == "MAPPING":
                nodes.remove(node)
            elif node.type == "NORMAL_MAP":
                # Tone down overly bumpy baked normal maps (e.g. frosted glass / anodized aluminum)
                strength = node.inputs.get("Strength")
                if strength is not None and not strength.is_linked:
                    strength.default_value = min(strength.default_value, 0.16)
        bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        trans_inp = bsdf.inputs.get("Transmission Weight") or bsdf.inputs.get("Transmission")
        if trans_inp is not None and not trans_inp.is_linked and trans_inp.default_value > 0.3:
            trans_inp.default_value = 0.0
            name_l = mat.name.lower()
            if "glass" in name_l or "lens" in name_l or "sapphire" in name_l or "tint" in name_l:
                bsdf.inputs["Base Color"].default_value = (0.015, 0.020, 0.032, 1.0)
                bsdf.inputs["Roughness"].default_value = 0.08
                alpha_inp = bsdf.inputs.get("Alpha")
                if alpha_inp is not None and not alpha_inp.is_linked:
                    alpha_inp.default_value = 0.35
                mat.blend_method = "BLEND"


def downscale_packed_images(max_dim: int) -> None:
    for img in bpy.data.images:
        w, h = img.size[0], img.size[1]
        if w <= 0 or h <= 0:
            continue
        longest = max(w, h)
        if longest > max_dim:
            scale = max_dim / longest
            nw = max(2, int(round(w * scale)))
            nh = max(2, int(round(h * scale)))
            img.scale(nw, nh)
            img.pack()


def remap_metallic_roughness_image(
    img: bpy.types.Image,
    rough_min: float,
    rough_max: float,
    metal_scale: float,
) -> None:
    """Remaps a glTF metallic-roughness image (G=roughness, B=metallic) into target satin range.

    Preserves the artist's directional brushed micro-variation while shifting mirror-chrome
    values (~0.16) into authentic satin brushed Grade-5 Titanium (~0.36-0.44).
    """
    n_px = img.size[0] * img.size[1]
    if n_px <= 0:
        return
    px = list(img.pixels)
    g_vals = px[1::4]
    g_lo = min(g_vals)
    g_hi = max(g_vals)
    span = max(1e-4, g_hi - g_lo)
    for i in range(0, len(px), 4):
        g_norm = (px[i + 1] - g_lo) / span
        px[i + 1] = rough_min + g_norm * (rough_max - rough_min)
        px[i + 2] = max(0.0, min(1.0, px[i + 2] * metal_scale))
    img.pixels = px
    img.pack()


def scale_image_brightness(img: bpy.types.Image, factor: float) -> None:
    """Scales RGB channels of a base-color image (preserving alpha) for authentic Black Titanium."""
    n_px = img.size[0] * img.size[1]
    if n_px <= 0:
        return
    px = list(img.pixels)
    for i in range(0, len(px), 4):
        px[i] = max(0.0, min(1.0, px[i] * factor))
        px[i + 1] = max(0.0, min(1.0, px[i + 1] * factor))
        px[i + 2] = max(0.0, min(1.0, px[i + 2] * factor))
    img.pixels = px
    img.pack()


def polish_iphone15_pro_max() -> None:
    """Polishes iPhone 15 Pro Max against real Apple product photography:
    - Authentic Black Titanium velvety acid-etched frosted matte back glass (no white blowout)
    - Authentic dark brushed satin Grade-5 Black Titanium rails & camera rings
    - Keeps glossy camera plateau glass intact
    - Flush tone-on-tone glossy Apple logo + 3-tier material suffixes
    """
    # 1. Velvety acid-etched frosted matte Black Titanium back glass (deep charcoal, zero clearcoat).
    back_obj = bpy.data.objects.get("WJwwVjsahIXbJpU")
    back_center_y = None
    if back_obj and back_obj.type == "MESH":
        back_obj.name = "BACK_GLASS"
        mat_back = bpy.data.materials.new(name="back_glass_colorable")
        mat_back.blend_method = "OPAQUE"
        bsdf = mat_back.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            bsdf.inputs["Base Color"].default_value = (0.020, 0.021, 0.024, 1.0)
            bsdf.inputs["Metallic"].default_value = 0.0
            bsdf.inputs["Roughness"].default_value = 0.54
            if "Specular IOR Level" in bsdf.inputs:
                bsdf.inputs["Specular IOR Level"].default_value = 0.38
            if "Coat Weight" in bsdf.inputs:
                bsdf.inputs["Coat Weight"].default_value = 0.0
            if "Coat Roughness" in bsdf.inputs:
                bsdf.inputs["Coat Roughness"].default_value = 0.50
        back_obj.data.materials.clear()
        back_obj.data.materials.append(mat_back)
        center_ys = [
            v.co.y for v in back_obj.data.vertices if abs(v.co.x) < 0.018 and abs(v.co.z) < 0.018
        ]
        if center_ys:
            back_center_y = max(center_ys)

    # 2. Seat the glossy tone-on-tone Apple logo cleanly flush (0.08 mm proud along +Y rear).
    logo_obj = bpy.data.objects.get("IykfmVvLplTsTEW")
    if logo_obj and logo_obj.type == "MESH":
        logo_obj.name = "APPLE_LOGO"
        if back_center_y is not None:
            logo_max_y = max(v.co.y for v in logo_obj.data.vertices)
            dy = (back_center_y + 0.00008) - logo_max_y
            for v in logo_obj.data.vertices:
                v.co.y += dy
            logo_obj.data.update()
        mat_logo = bpy.data.materials.new(name="apple_logo_accent")
        mat_logo.blend_method = "OPAQUE"
        bsdf = mat_logo.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            # Real Black Titanium logo is smooth un-etched glossy dark glass over deep obsidian pigment.
            bsdf.inputs["Base Color"].default_value = (0.018, 0.019, 0.021, 1.0)
            bsdf.inputs["Metallic"].default_value = 0.12
            bsdf.inputs["Roughness"].default_value = 0.11
        logo_obj.data.materials.clear()
        logo_obj.data.materials.append(mat_logo)

    # 2b. Keep Dynamic Island cutout (CUTOUT_0) pure pitch-black OLED (zero diffuse albedo).
    cutout_obj = bpy.data.objects.get("CUTOUT_0")
    if cutout_obj and cutout_obj.type == "MESH":
        mat_cutout = bpy.data.materials.new(name="cutout_pill_nocolor")
        mat_cutout.blend_method = "OPAQUE"
        bsdf = mat_cutout.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            bsdf.inputs["Base Color"].default_value = (0.0, 0.0, 0.0, 1.0)
            bsdf.inputs["Metallic"].default_value = 0.0
            bsdf.inputs["Roughness"].default_value = 0.90
        cutout_obj.data.materials.clear()
        cutout_obj.data.materials.append(mat_cutout)

    # 2c. Bring the 2.5D curved Ceramic Shield front glass bevel (IZbjANwSMLfgcvD) and front glass
    #     perimeter bezel (vELORlCJixqPHsZ) to life! In the raw GLB their materials had metallic=1,
    #     base=0, roughness=1 (zero specular!). Giving them true dielectric optical glass (F0=0.04,
    #     low roughness + clearcoat + smooth bevel normals) produces the thin curved glass rim gleam
    #     around the corners when the phone rotates.
    mat_front_glass = bpy.data.materials.new(name="front_glass_bevel_nocolor")
    mat_front_glass.blend_method = "OPAQUE"
    bsdf_fg = mat_front_glass.node_tree.nodes.get("Principled BSDF")
    if bsdf_fg:
        bsdf_fg.inputs["Base Color"].default_value = (0.003, 0.003, 0.004, 1.0)
        bsdf_fg.inputs["Metallic"].default_value = 0.0
        bsdf_fg.inputs["Roughness"].default_value = 0.05
        if "Coat Weight" in bsdf_fg.inputs:
            bsdf_fg.inputs["Coat Weight"].default_value = 0.72
        if "Coat Roughness" in bsdf_fg.inputs:
            bsdf_fg.inputs["Coat Roughness"].default_value = 0.035
    for glass_name in ("IZbjANwSMLfgcvD", "vELORlCJixqPHsZ"):
        g_obj = bpy.data.objects.get(glass_name)
        if g_obj and g_obj.type == "MESH":
            for p in g_obj.data.polygons:
                p.use_smooth = True
            g_obj.data.materials.clear()
            g_obj.data.materials.append(mat_front_glass)
            g_obj.data.update()

    # Keep the thin perimeter gasket (buRWvyqhBBgcJFo) dark matte polymer so it forms a crisp
    # micro-groove separating the gleaming 2.5D front glass bevel from the satin titanium rail.
    gasket_obj = bpy.data.objects.get("buRWvyqhBBgcJFo")
    if gasket_obj and gasket_obj.type == "MESH":
        mat_gasket = bpy.data.materials.new(name="front_gasket_nocolor")
        mat_gasket.blend_method = "OPAQUE"
        bsdf_gk = mat_gasket.node_tree.nodes.get("Principled BSDF")
        if bsdf_gk:
            bsdf_gk.inputs["Base Color"].default_value = (0.012, 0.012, 0.014, 1.0)
            bsdf_gk.inputs["Metallic"].default_value = 0.0
            bsdf_gk.inputs["Roughness"].default_value = 0.65
        gasket_obj.data.materials.clear()
        gasket_obj.data.materials.append(mat_gasket)

    # 3. Give the glossy camera plateau glass crisp optical clearcoat so slim studio tubes clearly
    #    read as liquid glass reflections contrasting with the dark velvety matte back glass.
    plateau_mat = bpy.data.materials.get("ZQfGMLaFcpPaLMU")
    if plateau_mat and plateau_mat.node_tree:
        bsdf = plateau_mat.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            bsdf.inputs["Base Color"].default_value = (0.012, 0.013, 0.015, 1.0)
            bsdf.inputs["Metallic"].default_value = 0.04
            bsdf.inputs["Roughness"].default_value = 0.035
            if "Coat Weight" in bsdf.inputs:
                bsdf.inputs["Coat Weight"].default_value = 1.0
            if "Coat Roughness" in bsdf.inputs:
                bsdf.inputs["Coat Roughness"].default_value = 0.025
            alpha_inp = bsdf.inputs.get("Alpha")
            if alpha_inp is not None and not alpha_inp.is_linked:
                alpha_inp.default_value = 0.68

    # 4. Convert rail/ring maps into authentic matte anodized dark-grey Black Titanium so curved
    #    frame corners stay refined dark graphite grey under tube lights (never blowing out white),
    #    while the 2.5D glass bevel inside stays crisp glossy glass.
    remapped_mr_images: set[str] = set()
    darkened_bc_images: set[str] = set()
    rename_map = {
        # (new_name, rough_lo, rough_hi, metal_scale, nrm_cap, base_color_scale)
        "eShKpuMNVJTRrgg": ("frame_titanium_colorable", 0.62, 0.70, 0.48, 0.06, 0.56),
        "PpwUTnTFZJXxCoE": ("camera_ring_lip_accent", 0.44, 0.52, 0.68, 0.06, 0.48),
        "dxCVrUCvYhjVxqy": ("antenna_buttons_accent", 0.58, 0.66, 0.20, 0.05, 0.58),
        "kUhjpatHUvkBwfM": ("bottom_ports_accent", 0.54, 0.62, 0.55, 0.06, 0.50),
    }
    for mat in list(bpy.data.materials):
        if mat.name in rename_map:
            new_name, r_lo, r_hi, m_scale, nrm_cap, bc_scale = rename_map[mat.name]
            mat.name = new_name
            if mat.node_tree:
                bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
                if bsdf:
                    # Darken base color (linked image or solid factor) to true Black Titanium
                    bc_inp = bsdf.inputs.get("Base Color")
                    if bc_inp:
                        if bc_inp.is_linked:
                            bc_node = bc_inp.links[0].from_node
                            if bc_node.type == "TEX_IMAGE" and bc_node.image:
                                if bc_node.image.name not in darkened_bc_images:
                                    scale_image_brightness(bc_node.image, bc_scale)
                                    darkened_bc_images.add(bc_node.image.name)
                        else:
                            c = bc_inp.default_value
                            bc_inp.default_value = (c[0] * bc_scale, c[1] * bc_scale, c[2] * bc_scale, c[3])
                    # Remap the linked metallic-roughness texture (G=roughness, B=metallic)
                    for inp_name in ("Roughness", "Metallic"):
                        inp = bsdf.inputs.get(inp_name)
                        if inp and inp.is_linked:
                            src = inp.links[0].from_node
                            tex_node = src
                            if src.type == "SEPARATE_COLOR" and src.inputs[0].is_linked:
                                tex_node = src.inputs[0].links[0].from_node
                            if tex_node.type == "TEX_IMAGE" and tex_node.image:
                                if tex_node.image.name not in remapped_mr_images:
                                    remap_metallic_roughness_image(tex_node.image, r_lo, r_hi, m_scale)
                                    remapped_mr_images.add(tex_node.image.name)
                for node in mat.node_tree.nodes:
                    if node.type == "NORMAL_MAP":
                        strength = node.inputs.get("Strength")
                        if strength is not None and not strength.is_linked:
                            strength.default_value = min(strength.default_value, nrm_cap)
        elif mat.name.startswith("SCREEN_0"):
            continue
        elif not mat.name.endswith(("_colorable", "_accent", "_nocolor")):
            mat.name = f"{mat.name}_nocolor"


def normalize_model(spec: dict) -> dict:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    raw_path = RAW_DIR / spec["raw_file"]
    bpy.ops.import_scene.gltf(filepath=str(raw_path))
    bake_world_transforms_to_meshes()

    # Drop unwanted front cover glass sheets that would block SCREEN_0
    for o in list(bpy.context.scene.objects):
        if o.type != "MESH":
            continue
        mat_names = [m.name for m in o.data.materials if m]
        if o.name in spec["drop_obj_names"] or any(m in spec["drop_mat_names"] for m in mat_names):
            bpy.data.objects.remove(o, do_unlink=True)

    # Rotate around Z so front screen faces -Y (glTF +Z), then center & scale to real-world height
    rot_m = Euler((0.0, 0.0, math.radians(spec["rot_z_deg"])), "XYZ").to_matrix().to_4x4()
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            o.data.transform(rot_m)

    mn, mx = compute_scene_bounds()
    center = (mn + mx) * 0.5
    cur_h = max(1e-6, mx.z - mn.z)
    scale = spec["target_height"] / cur_h
    norm_m = Matrix.Scale(scale, 4) @ Matrix.Translation(-center)
    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            o.data.transform(norm_m)
            o.data.update()

    mn, mx = compute_scene_bounds()
    size = mx - mn

    # Identify SCREEN_0 mesh, make planar linear [0..1]^2 UV, face -Y outward, and seat cleanly
    screen_obj = None
    for o in bpy.context.scene.objects:
        if o.type != "MESH":
            continue
        mat_names = [m.name for m in o.data.materials if m]
        if o.name in spec["screen_obj_names"] or any(m in spec["screen_mat_names"] for m in mat_names):
            screen_obj = o
            break
    if screen_obj is None:
        raise RuntimeError(f"Could not find screen mesh for {spec['device_id']}")

    screen_obj.name = "SCREEN_0"
    # Replace material with clean SCREEN_0_display PBR glass so Pass 1 recognizes screen_id=0
    mat_screen = bpy.data.materials.new(name="SCREEN_0_display")
    bsdf = mat_screen.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (0.01, 0.01, 0.01, 1.0)
        bsdf.inputs["Metallic"].default_value = 0.0
        bsdf.inputs["Roughness"].default_value = 0.0
    screen_obj.data.materials.clear()
    screen_obj.data.materials.append(mat_screen)

    # Compute screen bounds, flatten slightly proud along -Y to prevent coplanar bezel z-fighting,
    # ensure outward -Y normals, and assign exact [0..1]^2 planar UVs.
    s_verts = screen_obj.data.vertices
    sx_min = min(v.co.x for v in s_verts)
    sx_max = max(v.co.x for v in s_verts)
    sz_min = min(v.co.z for v in s_verts)
    sz_max = max(v.co.z for v in s_verts)
    sy_min = min(v.co.y for v in s_verts)
    sw = max(1e-6, sx_max - sx_min)
    sh = max(1e-6, sz_max - sz_min)

    # Check if any non-cutout mesh sits directly in front of SCREEN_0 in the center of the display
    # (e.g. a front glass sheet in iphone-17-pro-max) and nudge SCREEN_0 slightly proud of the glass plane.
    front_most_y = sy_min
    for o in bpy.context.scene.objects:
        if o == screen_obj or o.type != "MESH":
            continue
        if o.name in spec["cutout_obj_names"]:
            continue
        # Only check polygons overlapping central screen interior (avoid bezel/frame edges)
        for p in o.data.polygons:
            c = p.center
            if abs(c.x) < sw * 0.35 and abs(c.z) < sh * 0.35 and c.y < sy_min + 0.0005:
                if c.y < front_most_y:
                    front_most_y = c.y

    screen_y = front_most_y - 0.00012
    for v in s_verts:
        v.co.y = screen_y

    # Ensure every screen polygon faces -Y (glTF +Z)
    screen_obj.data.update()
    for p in screen_obj.data.polygons:
        if p.normal.y > 0.0:
            p.flip()

    # Write clean planar UV layer: u=0 left (-X) -> u=1 right (+X); v=1 top (+Z) -> v=0 bottom (-Z)
    # (glTF exporter flips v_gltf = 1 - v_blender so top of screen is v=0 in video!)
    if not screen_obj.data.uv_layers:
        screen_obj.data.uv_layers.new(name="UVMap")
    uv_layer = screen_obj.data.uv_layers.active.data
    for poly in screen_obj.data.polygons:
        for loop_idx in poly.loop_indices:
            v_idx = screen_obj.data.loops[loop_idx].vertex_index
            co = s_verts[v_idx].co
            u = (co.x - sx_min) / sw
            v = (co.z - sz_min) / sh
            uv_layer[loop_idx].uv = (u, v)
    screen_obj.data.update()

    # Keep cutout (Dynamic Island) cleanly 0.14 mm in front of SCREEN_0 so it occludes screen
    for cname in spec["cutout_obj_names"]:
        cobj = bpy.data.objects.get(cname)
        if cobj and cobj.type == "MESH":
            cobj.name = "CUTOUT_0"
            c_min_y = min(v.co.y for v in cobj.data.vertices)
            dy = (screen_y - 0.00014) - c_min_y
            for v in cobj.data.vertices:
                v.co.y += dy
            cobj.data.update()

    fix_transmission_materials()
    if spec.get("post_clean") == "iphone15_promax":
        polish_iphone15_pro_max()
    downscale_packed_images(spec["max_tex_dim"])

    # Count exported triangles
    depsgraph = bpy.context.evaluated_depsgraph_get()
    total_tris = 0
    for obj in bpy.context.scene.objects:
        if obj.type == "MESH":
            em = obj.evaluated_get(depsgraph).to_mesh()
            em.calc_loop_triangles()
            total_tris += len(em.loop_triangles)
            obj.evaluated_get(depsgraph).to_mesh_clear()

    MODELS_OUT.mkdir(parents=True, exist_ok=True)
    glb_out = MODELS_OUT / f"{spec['device_id']}.glb"
    meta_out = MODELS_OUT / f"{spec['device_id']}.meta.json"

    bpy.ops.export_scene.gltf(
        filepath=str(glb_out),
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
        "deviceId": spec["device_id"],
        "displayName": spec["display_name"],
        "version": "1.0.0",
        "dimensionsMeters": {
            "width": round(size.x, 5),
            "height": round(size.z, 5),
            "depth": round(size.y, 5),
        },
        "triangleCount": total_tris,
        "glbSizeBytes": glb_out.stat().st_size,
        "dracoCompressed": False,
        "screens": [
            {
                "id": 0,
                "nodeName": "SCREEN_0",
                "materialName": "SCREEN_0_display",
                "widthMeters": round(sw, 6),
                "heightMeters": round(sh, 6),
                "aspectRatio": round(sw / sh, 6),
                "recommendedResolutionPx": spec["recommended_px"],
            }
        ],
    }
    meta_out.write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    return meta


def main() -> None:
    import sys

    only_ids: set[str] = set()
    if "--only" in sys.argv:
        idx = sys.argv.index("--only")
        if idx + 1 < len(sys.argv):
            only_ids = {s.strip() for s in sys.argv[idx + 1].split(",") if s.strip()}

    results = []
    for spec in SPECS:
        if only_ids and spec["device_id"] not in only_ids:
            continue
        results.append(normalize_model(spec))
    print(json.dumps({"status": "ok", "models": results}, indent=2))


if __name__ == "__main__":
    main()
