"""Polish the Ao Làng skinned meshes and bake game-ready surfaces in Blender."""

import math
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector


def positions(mesh):
    data = np.empty(3 * len(mesh.vertices), dtype=np.float32)
    mesh.vertices.foreach_get("co", data)
    return data.reshape(-1, 3)


def soften_body(mesh):
    original = positions(mesh)
    _, representatives, groups = np.unique(
        np.round(original, 5), axis=0, return_index=True, return_inverse=True
    )
    edges = np.array([edge.vertices[:] for edge in mesh.edges])
    edges = groups[edges]
    edges = np.unique(np.sort(edges, axis=1), axis=0)
    edges = edges[edges[:, 0] != edges[:, 1]]
    start, end = np.concatenate((edges, edges[:, ::-1])).T
    base = original[representatives]
    smooth = base.copy()
    count = np.maximum(np.bincount(start, minlength=len(base)), 1)
    for factor in (.46, -.34, .40, -.32, .42):
        neighbor_sum = np.zeros_like(smooth)
        np.add.at(neighbor_sum, start, smooth[end])
        smooth += factor * (neighbor_sum / count[:, None] - smooth) * (count > 1)[:, None]
    delta = smooth - base
    limits = np.where(base[:, 2] > .66, .003, .005)
    delta *= np.minimum(1, limits / np.maximum(np.linalg.norm(delta, axis=1), 1e-9))[:, None]
    moved = original + delta[groups]
    update_shape(mesh, moved, groups)


def update_shape(mesh, coords, groups):
    mesh.vertices.foreach_set("co", coords.reshape(-1))
    mesh.polygons.foreach_set("use_smooth", np.ones(len(mesh.polygons), dtype=bool))
    mesh.update()
    mesh.calc_loop_triangles()
    triangles = np.array([tri.vertices[:] for tri in mesh.loop_triangles])
    p0, p1, p2 = coords[triangles].transpose(1, 0, 2)
    face_normals = np.cross(p1 - p0, p2 - p0)
    normals = np.zeros((groups.max() + 1, 3), dtype=np.float32)
    for corner in triangles.T:
        np.add.at(normals, groups[corner], face_normals)
    normals /= np.maximum(np.linalg.norm(normals, axis=1)[:, None], 1e-9)
    mesh.normals_split_custom_set_from_vertices(normals[groups].tolist())


def image_pixels(image):
    width, height = image.size
    data = np.empty(width * height * 4, dtype=np.float32)
    image.pixels.foreach_get(data)
    return data.reshape(height, width, 4)


def packed_image(name, data, color_space="sRGB"):
    height, width = data.shape[:2]
    image = bpy.data.images.new(name, width, height, alpha=False)
    image.colorspace_settings.name = color_space
    rgba = np.ones((height, width, 4), dtype=np.float32)
    rgba[:, :, :3] = np.clip(data, 0, 1)
    image.pixels.foreach_set(rgba.reshape(-1))
    image.update()
    image.pack()
    return image


def shader(material):
    return next(node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED")


def unlink(tree, socket):
    for link in list(socket.links):
        tree.links.remove(link)


def uv_positions(mesh, width, height):
    uv = mesh.uv_layers.active.data
    coords = positions(mesh)
    result = np.full((height, width, 3), np.nan, np.float32)
    mesh.calc_loop_triangles()
    for tri in mesh.loop_triangles:
        points = np.array([uv[index].uv[:] for index in tri.loops]) * (width, height) - .5
        low = np.maximum(np.floor(points.min(axis=0)).astype(int), 0)
        high = np.minimum(np.ceil(points.max(axis=0)).astype(int) + 1, (width, height))
        start, edge_u, edge_v = points[0], points[1] - points[0], points[2] - points[0]
        det = edge_u[0] * edge_v[1] - edge_u[1] * edge_v[0]
        if abs(det) < 1e-6 or np.any(low >= high):
            continue
        x, y = np.meshgrid(np.arange(low[0], high[0]) - start[0], np.arange(low[1], high[1]) - start[1])
        u = (x * edge_v[1] - y * edge_v[0]) / det
        v = (y * edge_u[0] - x * edge_u[1]) / det
        inside = (u >= -.0001) & (v >= -.0001) & (u + v <= 1.0001)
        a, b, c = coords[list(tri.vertices)]
        region = result[low[1]:high[1], low[0]:high[0]]
        region[inside] = a + u[inside, None] * (b - a) + v[inside, None] * (c - a)

    # Fill four texels around UV islands to prevent visible seams at mip levels.
    valid = np.isfinite(result[:, :, 0])
    for _ in range(4):
        previous = valid.copy()
        for axis in (0, 1):
            for direction in (-1, 1):
                nearby = np.roll(previous, direction, axis=axis)
                border = [slice(None), slice(None)]
                border[axis] = 0 if direction == 1 else -1
                nearby[tuple(border)] = False
                fill = ~valid & nearby
                result[fill] = np.roll(result, direction, axis=axis)[fill]
                valid |= fill
    return np.nan_to_num(result), valid


def ramp(value, low, high):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def balance_female_proportions(body):
    mesh = body.data
    coords = positions(mesh)
    _, groups = np.unique(np.round(coords, 5), axis=0, return_inverse=True)
    x, y, z = coords.T.copy()
    # The hat shares the head mesh. Fade the edit at the crown and outside
    # the central head envelope, plus down into the collar.
    radius = np.hypot(x, (y - .015) * .88)
    head = ramp(z, .632, .711) * (1 - ramp(z, .82, .915))
    head *= 1 - ramp(radius, .174, .221)
    coords -= head[:, None] * (coords - (0, .01, .753)) * (.12, .09, .06)

    # Pivot each foot around the ankle in plan and keep the sole on its plane.
    foot = 1 - ramp(z, .047, .108)
    ankles = np.column_stack((np.where(x < 0, -.078, .078), np.full_like(x, .004), np.full_like(x, .004)))
    coords -= foot[:, None] * (coords - ankles) * (.11, .13, .07)
    update_shape(mesh, coords, groups)


def cloth_and_straw(obj, key):
    material = obj.data.materials[0]
    tree = material.node_tree
    bsdf = shader(material)
    source = bsdf.inputs["Base Color"].links[0].from_node
    base = image_pixels(source.image)[:, :, :3]
    height, width = base.shape[:2]
    coords, valid = uv_positions(obj.data, width, height)
    x, y, z = coords.transpose(2, 0, 1)
    red, green, blue = base.transpose(2, 0, 1)
    skin = ramp(red, .48, .75) * ramp(red - blue, .20, .37) * ramp(red - green, .08, .20)
    pants = ramp(z, .13, .21) * (1 - ramp(z, .35, .41)) * (1 - skin)
    top = {"nam": .69, "nu_toc_bui": .66, "ong": .64}[key if key != "nu" else "nu_toc_bui"]
    shirt = ramp(z, .31, .39) * (1 - ramp(z, top - .055, top))
    shirt *= 1 - ramp(np.abs(x), .25, .39) * skin
    cloth = np.maximum(pants, shirt) * valid
    theta = np.arctan2(y, x)
    radius = np.hypot(x, y)
    straw = np.zeros_like(red)
    if key in ("nu_toc_bui", "ong"):
        straw = ramp(z + .20 * y, .79 if key == "ong" else .84, .92)
        straw *= ramp(red - blue, .12, .26) * ramp(green / np.maximum(red, .01), .62, .77) * valid
    weave = np.sin(344 * x + 87 * y) * np.sin(350 * z + 110 * y)
    cloth_tone = .99 + .045 * weave + .035 * np.sin(55 * x + 69 * z + 20 * y)
    straw_tone = .97 + .054 * np.sin(theta * 60 + 8 * radius) + .027 * np.cos(290 * radius)
    color = base * (1 + cloth * (cloth_tone - 1) + straw * (straw_tone - 1))[:, :, None]
    color += straw[:, :, None] * np.array([.036, .014, -.025])
    source.image = packed_image(f"T_{key}_Da_Vai_Non", color)
    roughness = .63 + .16 * cloth + .13 * straw + .025 * cloth * weave
    rough_image = tree.nodes.new("ShaderNodeTexImage")
    rough_image.image = packed_image(f"T_{key}_Do_Nham", roughness[:, :, None], "Non-Color")
    rough_channels = tree.nodes.new("ShaderNodeSeparateColor")
    tree.links.new(rough_image.outputs["Color"], rough_channels.inputs["Color"])
    tree.links.new(rough_channels.outputs["Green"], bsdf.inputs["Roughness"])
    unlink(tree, bsdf.inputs["Metallic"])
    bsdf.inputs["Metallic"].default_value = 0
    bsdf.inputs["Specular IOR Level"].default_value = .31
    normal = bsdf.inputs["Normal"]
    if normal.is_linked:
        normal.links[0].from_node.inputs["Strength"].default_value = .54


def prepare_accessory(obj, kind, textures):
    mesh = obj.data
    uv = mesh.uv_layers.active or mesh.uv_layers.new(name="UV_Van_Soi")
    for polygon in mesh.polygons:
        points = [mesh.vertices[index].co for index in polygon.vertices]
        if kind == "hat":
            texcoords = [(p.x * 1.6 + .5, p.y * 1.6 + .5) for p in points]
        else:
            angles = [math.atan2(p.y, p.x) / math.tau for p in points]
            origin = angles[0]
            texcoords = [(origin + (angle - origin + .5) % 1 - .5, p.z * 2) for p, angle in zip(points, angles)]
        for li, value in zip(polygon.loop_indices, texcoords):
            uv.data[li].uv = value

    for material in mesh.materials:
        if material in textures:
            continue
        textures.add(material)
        tree = material.node_tree
        bsdf = shader(material)
        base = np.array(bsdf.inputs["Base Color"].default_value[:3])
        srgb = np.where(base < .00313, base * 12.92, 1.055 * base**(1/2.4) - .055)
        y, x = np.mgrid[:256, :256] / 256
        if kind == "hat":
            angle = np.arctan2(y - .5, x - .5)
            radius = np.hypot(x - .5, y - .5)
            grain = 1 + .065 * np.sin(angle * 180 + 18 * radius) + .035 * np.sin(radius * math.tau * 30)
            roughness = .79
        else:
            grain = 1 + .075 * np.sin(math.tau * 67 * x + .32 * np.sin(math.tau * 5 * y))
            grain += .043 * np.cos(math.tau * 26 * x) + .03 * np.cos(math.tau * 8 * y)
            roughness = .84 if "buong" in material.name else .64
        node = tree.nodes.new("ShaderNodeTexImage")
        node.image = packed_image("T_" + material.name, grain[:, :, None] * srgb)
        tree.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = roughness
        bsdf.inputs["Specular IOR Level"].default_value = .25


def review_render(scene, key, destination, view, frame=1):
    scene.frame_set(frame)
    camera = scene.camera
    camera.constraints.clear()
    center = Vector((-.06, -.026, .56))
    direction = Vector((.35, -1, 1.30) if view == "ao" else (.50, -1, .26))
    camera.location = center + direction.normalized() * 3
    camera.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
    camera.data.type = "ORTHO"
    camera.data.ortho_scale = 1.42
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = 440
    scene.render.resolution_percentage = 100
    scene.render.filepath = str(destination / f"{key}_{view}.png")
    bpy.ops.render.render(write_still=True)


def export_model(scene, key, output):
    scene.frame_set(1)
    drivers = []
    for obj in scene.objects:
        if obj.animation_data:
            for driver in obj.animation_data.drivers:
                if driver.data_path in {"hide_render", "hide_viewport"}:
                    drivers.append((driver, driver.mute))
                    driver.mute = True
                    setattr(obj, driver.data_path, False)
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")
    for obj in scene.objects:
        if obj.type in {"ARMATURE", "MESH", "EMPTY"} and not obj.hide_get():
            obj.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=str(output / f"{key}.glb"), export_format="GLB", use_selection=True,
        use_active_scene=True, export_apply=True, export_animations=True,
        export_animation_mode="NLA_TRACKS", export_anim_slide_to_zero=True, export_force_sampling=True,
    )
    for driver, muted in drivers:
        driver.mute = muted
    scene.frame_set(2)
    scene.frame_set(1)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output / f"{key}.blend"), relative_remap=False)


def polish(key, original, output, review):
    bpy.ops.wm.open_mainfile(filepath=str(original))
    scene = bpy.context.scene
    if review == "before":
        review_render(scene, key, output, "ao")
        review_render(scene, key, output, "gan")
        return
    body = next(
        obj for obj in scene.objects
        if obj.type == "MESH" and any(m.type == "ARMATURE" for m in obj.modifiers)
    )
    if review == "proportions":
        if key != "nu_toc_bui":
            raise ValueError("This proportion edit targets the default female model.")
        if not body.get("Ti_le_Dau_Va_Chan"):
            balance_female_proportions(body)
            body["Ti_le_Dau_Va_Chan"] = True
    else:
        assert body.data.uv_layers.active and len(body.data.materials) == 1
        soften_body(body.data)
        cloth_and_straw(body, key)
        textures = set()
        for obj in scene.objects:
            if obj.type != "MESH" or not obj.data.materials:
                continue
            name = obj.name
            if name.startswith(("Non_La", "Vien_Va_Gan_Non", "SM_Non_La", "SM_Vong_Lat", "SM_Gan_La", "SM_Vien_Non")):
                prepare_accessory(obj, "hat", textures)
            elif name.startswith(("Nom_Tre", "SM_Can_Cam_Nom", "Gio_Tre", "Giỏ tre", "SM_Quai_Gio_Tre", "Dây đeo", "Dây tre")):
                prepare_accessory(obj, "bamboo", textures)
    export_model(scene, key, output)
    if review in {"after", "proportions"}:
        review_render(scene, key, output, "ao")
        review_render(scene, key, output, "gan")


if __name__ == "__main__":
    source, target, review, *keys = sys.argv[sys.argv.index("--") + 1:]
    target = Path(target)
    target.mkdir(parents=True, exist_ok=True)
    for key in keys:
        polish(key, Path(source) / f"{key}.blend", target, review)
