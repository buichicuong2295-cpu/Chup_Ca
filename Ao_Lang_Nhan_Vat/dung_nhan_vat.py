import math
import json
import os
import sys
import tempfile
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector, Quaternion
from mathutils.bvhtree import BVHTree


OUT = Path(__file__).resolve().parent
sys.path.insert(0, str(OUT))
from hoat_anh_nhan_vat import EVENTS, LABELS, SOURCE_CLIPS, add_elder_posture, with_animation

ROOT = OUT.parent
BASE = ROOT / "Model_3D_Nhan_Vat_Nam_ZPS/Hoat_Anh_Chup_Ca_V2/Chup_Ca_Nhan_Vat_Nam_5_Hoat_Anh.glb"
PROPS = ROOT / "Model_3D_Nhan_Vat_Nam_Up_Nom/Chup_Ca_Nhan_Vat_Nam_Up_Nom.blend"
VARIANTS = {
    "nam": ("Nam", None, 1.0),
    "nu": ("Nữ", (0.73, 0.39, 0.33), 0.96),
    "ong": ("Ông già", (0.49, 0.55, 0.30), 0.95),
}
for folder in ("models", "portraits", "t_pose"):
    (OUT / folder).mkdir(exist_ok=True)


def material(name, color, roughness=.66):
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*color, 1)
    result.use_nodes = True
    shader = result.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Roughness"].default_value = roughness
    return result


def attach(obj, rig, bone):
    world = obj.matrix_world.copy()
    obj.parent = rig
    obj.parent_type = "BONE"
    obj.parent_bone = bone
    bpy.context.view_layer.update()
    obj.matrix_world = world
    return obj


def tube(name, points, radii, mat, sides=10, aspect=1.0):
    points = [Vector(point) for point in points]
    vertices = []
    for i, (point, radius) in enumerate(zip(points, radii)):
        direction = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
        tangent = direction.cross(Vector((0, 1, 0)))
        if tangent.length < .05:
            tangent = direction.cross(Vector((1, 0, 0)))
        tangent.normalize()
        bitangent = direction.cross(tangent)
        for j in range(sides):
            angle = math.tau * j / sides
            vertices.append(point + radius * (math.cos(angle) * tangent + aspect * math.sin(angle) * bitangent))
    faces = [tuple(range(sides - 1, -1, -1))]
    for i in range(len(points) - 1):
        for j in range(sides):
            a, b = i * sides + j, i * sides + (j + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    faces.append(tuple(range(len(vertices) - sides, len(vertices))))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mesh.materials.append(mat)
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    return obj


def oval(name, location, size, mat, angle=0):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, location=location)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    obj.rotation_euler[1] = angle
    obj.data.materials.append(mat)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    bpy.context.view_layer.update()
    return obj


def reduce_mesh(obj, ratio):
    bpy.context.view_layer.objects.active = obj
    modifier = obj.modifiers.new("Rút gọn lưới", "DECIMATE")
    modifier.ratio = ratio
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def recolor(body, rgb, key):
    for mat in body.data.materials:
        shader = next((node for node in mat.node_tree.nodes if node.type == "BSDF_PRINCIPLED"), None)
        if shader is None or not shader.inputs["Base Color"].is_linked:
            continue
        node = shader.inputs["Base Color"].links[0].from_node
        old = getattr(node, "image", None)
        if old is None:
            continue
        width, height = old.size
        values = np.empty(width * height * 4, dtype=np.float32)
        old.pixels.foreach_get(values)
        rgba = values.reshape(-1, 4)
        red, green, blue = rgba[:, :3].T
        fabric = np.clip((blue - red - .012) * 15, 0, 1) * np.clip((blue - green - .007) * 26, 0, 1)
        shade = np.clip(blue / .46, .14, 1.48)
        palette = np.array(rgb, dtype=np.float32)
        rgba[:, :3] = (1 - fabric[:, None]) * rgba[:, :3] + fabric[:, None] * np.clip(shade[:, None] * palette, 0, 1)
        img = bpy.data.images.new(f"Màu áo · {key}", width, height, alpha=True)
        img.colorspace_settings.name = old.colorspace_settings.name
        img.pixels.foreach_set(values)
        img.update()
        with tempfile.TemporaryDirectory() as cache:
            img.filepath_raw = str(Path(cache) / f"ao_{key}.png")
            img.file_format = "PNG"
            img.save()
            img.pack()
        node.image = img


def shift_basket_back(basket, strap, rig, rear_offset=.69):
    """Fit the basket and both strap ends behind the free hand in Idle."""
    bpy.context.view_layer.update()
    center_x = rig.matrix_world.translation.x
    hip_offset = basket.matrix_world.translation.x - center_x
    shift = Vector((-.12 * hip_offset, rear_offset * hip_offset, 0))
    strap_world = strap.matrix_world.copy()
    local_shift = strap_world.to_3x3().inverted() @ shift
    for vertex in strap.data.vertices:
        relative_x = (strap_world @ vertex.co).x - center_x
        # Carry the two lower ends with the basket while the shoulder stays in place.
        t = min(1.0, max(0.0, (relative_x / hip_offset - .66) / .24))
        vertex.co += local_shift * (t * t * (3 - 2 * t))
    strap.data.update()
    transform = basket.matrix_world.copy()
    transform.translation += shift
    basket.matrix_world = transform
    bpy.context.view_layer.update()


def basket_model(rig):
    with bpy.data.libraries.load(str(PROPS), link=False) as (source, dest):
        choice = next((name for name in source.objects if name.startswith("Gio tre - than dan")), None)
        dest.objects = [choice] if choice else []
    if not dest.objects:
        raise RuntimeError("Không tìm thấy mesh giỏ đeo.")
    reference = dest.objects[0]
    mesh = reference.data.copy()
    original = [vert.co.copy() for vert in mesh.vertices]
    centers = Vector([(min(v[i] for v in original) + max(v[i] for v in original)) * .5 for i in range(3)])
    spans = Vector([max(v[i] for v in original) - min(v[i] for v in original) for i in range(3)])
    for vert in mesh.vertices:
        vert.co = Vector([(vert.co[i] - centers[i]) * (.207, .190, .175)[i] / spans[i] for i in range(3)])
    bpy.data.objects.remove(reference, do_unlink=True)
    obj = bpy.data.objects.new("Giỏ tre đeo hông", mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = (.205, .030, .390)
    obj.rotation_euler[1] = -.12
    bpy.context.view_layer.update()
    reduce_mesh(obj, .12)
    attach(obj, rig, "Body")
    cane = material("Tre vàng · dây đeo", (.61, .35, .115))
    path = [(.205, -.031, .447), (.149, -.090, .458), (.091, -.107, .476), (.003, -.110, .521),
            (-.085, -.081, .577), (-.106, -.015, .614), (-.103, .051, .606), (-.074, .094, .571),
            (.013, .113, .526), (.104, .106, .474), (.189, .086, .456), (.219, .072, .448)]
    strap = attach(tube("Dây đeo giỏ", path, [.009] * len(path), cane), rig, "Body")
    shift_basket_back(obj, strap, rig)


def action_props(rig, left_offset=(0,0,0)):
    def origin(name):
        empty = bpy.data.objects.new(name, None)
        bpy.context.collection.objects.link(empty)
        return empty

    def parent(parts, socket, display_range, pivot, factor, lift):
        for obj in parts:
            world = (Matrix.Translation(Vector(pivot) + Vector(left_offset) + Vector(lift))
                     @ Matrix.Scale(factor, 4) @ Matrix.Translation(-Vector(pivot))
                     @ obj.matrix_world)
            obj.parent = socket
            obj.matrix_world = world
        attach(socket, rig, "Grip.L")
        return parts, display_range

    def fin(name, vertices, mat):
        data = bpy.data.meshes.new(name)
        data.from_pydata(vertices, [], [(0,1,2),(0,2,3),(0,3,1),(1,3,2)])
        data.update()
        mesh = bpy.data.objects.new(name, data)
        bpy.context.collection.objects.link(mesh)
        data.materials.append(mat)
        return mesh

    fish = origin("Ca_Anim")
    orange = material("Cá vàng · thân", (.92,.23,.042), .48)
    gold = material("Cá vàng · vây", (.87,.083,.018), .55)
    white = material("Cá vàng · trắng mắt", (.93,.73,.42))
    black = material("Cá vàng · đồng tử", (.018,.010,.008))
    fish_parts = [
        oval("Cá · thân", (.385,-.040,.617), (.053,.025,.029), orange, .29),
        fin("Cá · đuôi", [(.437,-.039,.603),(.478,-.047,.606),(.474,-.035,.574),(.447,-.021,.592)], gold),
        fin("Cá · vây", [(.383,-.039,.642),(.399,-.035,.673),(.433,-.039,.627),(.394,-.026,.644)], gold),
        oval("Cá · mắt", (.351,-.060,.632), (.010,.004,.010), white),
        oval("Cá · đồng tử", (.349,-.064,.633), (.005,.002,.005), black),
    ]
    flower = origin("Hoa_Anim")
    stem = material("Hoa · thân xanh", (.073,.26,.042))
    pink = material("Hoa · hồng", (.86,.12,.30))
    center = material("Hoa · nhụy vàng", (.94,.52,.06))
    flower_parts = [tube("Hoa · cành", [(.351,-.011,.557),(.360,-.012,.596),(.373,-.017,.660),(.371,-.027,.698)],
                         [.006,.005,.004,.005], stem),
                    oval("Hoa · lá", (.386,-.019,.643), (.028,.008,.012), stem, -.45)]
    for i in range(5):
        angle = math.tau*i/5
        flower_parts.append(oval("Hoa · cánh", (.371+.018*math.cos(angle),-.028,.698+.018*math.sin(angle)),
                                 (.015,.008,.017), pink, -angle))
    flower_parts.append(oval("Hoa · nhụy", (.371,-.036,.698), (.011,.005,.011), center))
    bpy.context.view_layer.update()
    return {
        "LiftFish": parent(fish_parts, fish, (13,39), (.352,-.025,.591), 1.33, (.009,-.010,.014)),
        "GiveFlower": parent(flower_parts, flower, (8,42), (.354,-.010,.582), 1.32, (.004,-.014,.009)),
    }


def female_braid(rig, base_material):
    def spine(t):
        return Vector((
            .043 - .089 * t + .021 * math.sin(math.pi * t),
            .159 + .043 * math.sin(math.pi * t * .87) + .036 * t,
            .782 - .367 * t,
        ))

    def weight_to_head(obj):
        obj.parent = rig
        bpy.context.view_layer.update()
        head_group = obj.vertex_groups.new(name="Head")
        body_group = obj.vertex_groups.new(name="Body")
        for vert in obj.data.vertices:
            height = (obj.matrix_world @ vert.co).z
            blend = min(1, max(0, (height - .58) / .145))
            strength = blend * blend * (3 - 2 * blend)
            head_group.add([vert.index], strength, "REPLACE")
            body_group.add([vert.index], 1 - strength, "REPLACE")
        skin = obj.modifiers.new("Theo đầu và vai", "ARMATURE")
        skin.object = rig

    nape = oval("Tóc gom sau gáy", (.042, .150, .764), (.080, .050, .061), base_material, -.12)
    attach(nape, rig, "Head")
    braid_materials = [
        base_material,
        material("Bím tóc · nâu hạt dẻ", (.066, .032, .020)),
        material("Bím tóc · nâu ấm", (.087, .042, .024)),
    ]
    samples = [index * .87 / 32 for index in range(33)]
    for strand, strand_material in enumerate(braid_materials):
        path, widths = [], []
        for t in samples:
            angle = math.tau * (2.70 * t + strand / 3)
            taper = 1 - .42 * t
            orbit = .025 * taper * min(1, t / .10, (.92 - t) / .11)
            path.append(spine(t) + Vector((math.cos(angle) * orbit, math.sin(angle) * orbit * .82, 0)))
            widths.append(.029 * taper)
        weight_to_head(tube(f"Bím tóc dài · lọn {strand + 1}", path, widths, strand_material))

    # Tie and a short tapered tail below the last turn of the braid.
    tie_material = material("Dây buộc tóc · đỏ gạch", (.38, .092, .065))
    tie = oval("Dây buộc ở đuôi bím", spine(.867), (.027, .025, .008), tie_material, -.12)
    weight_to_head(tie)
    tail = tube("Đuôi bím tóc", [spine(t) for t in (.86, .89, .928, .967, 1)],
                [.015, .022, .022, .015, .001], braid_materials[1], aspect=.86)
    weight_to_head(tail)


def character_details(body, rig, key):
    bpy.context.view_layer.update()
    if key == "nam":
        return
    matrix = body.matrix_world.copy()
    inverse = matrix.inverted()
    for vert in body.data.vertices:
        p = matrix @ vert.co
        band = max(0, 1 - abs(p.z - .53) / .20)
        core = min(1, max(0, (.32 - abs(p.x)) / .14))
        p.x *= 1 + (-.075 if key == "nu" else .07) * band * core
        if p.z > .76:
            p.x *= .966 if key == "nu" else 1.029
        if key == "nu" and p.z > .89:
            p.z = .89 + (p.z - .89) * .78
        vert.co = inverse @ p
    body.data.update()
    coords = [matrix @ v.co for v in body.data.vertices]
    surface = BVHTree.FromPolygons(coords, [p.vertices[:] for p in body.data.polygons])

    def face(x, z, offset=.008, fallback=-.139):
        hit = surface.ray_cast(Vector((x, -1, z)), Vector((0, 1, 0)), 2)[0]
        return (x, (hit.y if hit is not None and hit.y < -.045 else fallback) - offset, z)

    if key == "nu":
        brown = material("Tóc · nâu sẫm", (.048, .023, .015))
        female_braid(rig, brown)
        bang = [face(x, z, .008) for x, z in [(-.062, .921), (-.022, .902), (.025, .880),
                                              (.069, .855), (.110, .841), (.132, .846)]]
        attach(tube("Mái tóc rẽ lệch", bang, [.002, .019, .020, .017, .013, .002],
                    brown, aspect=.57), rig, "Head")
        return

    silver = material("Râu bạc · trắng ngà", (.73, .71, .62))
    gray = material("Tóc mai · bạc", (.45, .47, .47))
    pale = material("Râu bạc · sáng", (.90, .87, .76))

    for sign in (-1, 1):
        brow = [face(sign*x, z, -.002) for x, z in [(.035,.787),(.047,.797),(.069,.800),(.088,.794),(.104,.785)]]
        attach(tube("Lông mày bạc", brow, [.003,.011,.013,.010,.002], gray, aspect=.65), rig, "Head")
        lip = [face(sign*x, z, -.002) for x, z in [(.003,.723),(.019,.721),(.039,.713),(.058,.702),(.075,.706)]]
        attach(tube("Ria bạc", lip, [.004,.012,.013,.009,.002], pale, aspect=.76), rig, "Head")
        temple = [face(sign*x, z, -.004) for x, z in [(.145,.857),(.153,.838),(.151,.819),(.142,.795),(.132,.778)]]
        attach(tube("Tóc mai bạc", temple, [.003,.010,.013,.012,.002], gray, aspect=.67), rig, "Head")
    for shift, mat in [(-.019, silver), (.018, silver), (0, pale)]:
        upper = face(shift, .707, -.008)
        middle = face(shift * .83, .688, .006)
        tip_x = shift * .23
        points = [upper, middle, (tip_x, middle[1] + .014, .667),
                  (tip_x * .4, middle[1] + .027, .641 + abs(shift) * .55)]
        attach(tube("Chòm râu cằm", points, [.005,.022,.014,.001], mat, aspect=.69), rig, "Head")


def set_view(camera, target, pos, scale):
    camera.location = pos
    camera.rotation_euler = (Vector(target) - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera.data.ortho_scale = scale


def setup_studio(scene):
    scene.world = bpy.data.worlds.new("Ambiance")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (.38, .47, .52, 1)
    scene.world.node_tree.nodes["Background"].inputs[1].default_value = .54
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 10
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "AgX"
    bpy.ops.object.camera_add()
    scene.camera = bpy.context.object
    scene.camera.name = "Camera · nhân vật"
    scene.camera.data.type = "ORTHO"
    for name, target, loc, energy, color, size in [
        ("Key", (0, 0, .55), (-1.4, -2.5, 2.7), 155, (1, .82, .64), 2),
        ("Fill", (0, 0, .56), (1.3, -1.45, 1.45), 55, (.74, .86, 1), 1.6),
        ("Rim", (0, 0, .56), (.5, 1.35, 2), 115, (1, .9, .7), 1.35),
    ]:
        bpy.ops.object.light_add(type="AREA", location=loc)
        lamp = bpy.context.object
        lamp.name = name
        lamp.rotation_euler = (Vector(target) - lamp.location).to_track_quat("-Z", "Y").to_euler()
        lamp.data.energy, lamp.data.color, lamp.data.size = energy, color, size


def add_run_cycle(scene, rig, tracks, key):
    """Bake a water run in place. Foot contacts fall at frames 1 and 1 + half."""
    motion = {
        "nam": (20, 1.00, 1.00, 14),
        "nu": (20, .94, 1.02, 12),
        "ong": (22, .84, .80, 11),
    }
    frames, reach, lift, lean = motion[key]
    anim = rig.animation_data
    bones = rig.pose.bones
    walk = tracks["Walk"][1]
    walk_frames = walk.frame_end - walk.frame_start
    source_poses = []
    for index in range(frames):
        source = walk.frame_start + min(walk_frames - .01, index * walk_frames / frames)
        scene.frame_set(int(source), subframe=source % 1)
        source_poses.append((
            {bone.name: bone.matrix_basis.copy() for bone in bones},
            bones["Hand.R"].matrix.inverted() @ bones["Prop_Nom"].matrix,
        ))

    for track, _ in tracks.values():
        track.mute = True
    action = bpy.data.actions.new(f"AN_{key}_Run")
    anim.action = action
    rest = {bone.name: bone.bone.matrix_local.copy() for bone in bones}
    for bone in bones:
        bone.rotation_mode = "QUATERNION"

    # Y is depth, with negative Y toward the direction of travel.
    # Contact, compression, push, flight and recovery are authored as separate poses.
    foot_poses = [
        (0.00, -.130, .066, -8),
        (0.10, -.070, .064, 0),
        (0.24,  .031, .064, 0),
        (0.35,  .108, .076, 12),
        (0.46,  .151, .122, 30),
        (0.57,  .105, .180, 37),
        (0.70, -.003, .215, 18),
        (0.82, -.101, .169, -10),
        (0.93, -.149, .104, -15),
        (1.00, -.130, .066, -8),
    ]

    def foot_target(phase, sign):
        for first, last in zip(foot_poses, foot_poses[1:]):
            if phase <= last[0]:
                blend = (phase - first[0]) / (last[0] - first[0])
                y, z, pitch = [a + (b - a) * blend for a, b in zip(first[1:], last[1:])]
                return Vector((sign * .086, y * reach, .064 + (z - .064) * lift)), math.radians(pitch)
        raise ValueError(f"Foot phase out of range: {phase:g}")

    def pose_matrix(position, rotation):
        return Matrix.Translation(position) @ rotation.to_matrix().to_4x4()

    def aim(segment, position, end):
        axis = rest[segment].to_quaternion() @ Vector((0, 1, 0))
        turn = axis.rotation_difference((end - position).normalized())
        bones[segment].matrix = pose_matrix(position, turn @ rest[segment].to_quaternion())
        bpy.context.view_layer.update()

    def leg(side, target, pitch):
        thigh, shin, foot = (f"{part}.{side}" for part in ("Thigh", "Shin", "Foot"))
        hip = bones[thigh].head.copy()
        upper, lower = bones[thigh].bone.length, bones[shin].bone.length
        path = target - hip
        distance = min(path.length, upper + lower - .001)
        along = path.normalized()
        outward = 1 if side == "L" else -1
        forward = Vector((.20 * outward, -1, 0))
        pole = (forward - along * forward.dot(along)).normalized()
        knee_along = (upper**2 - lower**2 + distance**2) / (2 * distance)
        knee_offset = math.sqrt(max(0, upper**2 - knee_along**2))
        knee = hip + along * knee_along + pole * knee_offset
        ankle = hip + along * distance
        aim(thigh, hip, knee)
        aim(shin, knee, ankle)
        orient = Quaternion((1, 0, 0), pitch) @ rest[foot].to_quaternion()
        bones[foot].matrix = pose_matrix(ankle, orient)

    previous = {}
    for index in range(frames + 1):
        phase = (index % frames) / frames
        bases, prop_grip = source_poses[index % frames]
        scene.frame_set(index + 1)
        for bone in bones:
            lower = bone.name.startswith(("Thigh.", "Shin.", "Foot."))
            bone.matrix_basis = Matrix.Identity(4) if lower else bases[bone.name]
        sway = math.sin(math.tau * phase)
        pitch = math.radians(lean + 2 * math.cos(2 * math.tau * phase))
        height = .350 - .024 * lift * math.cos(2 * math.tau * (phase - .125))
        hip_pos = Vector((.010 * sway, .014, height))
        hip_rot = Quaternion((1, 0, 0), pitch) @ Quaternion((0, 0, 1), .053 * sway) @ rest["Body"].to_quaternion()
        bones["Body"].matrix = pose_matrix(hip_pos, hip_rot)
        bpy.context.view_layer.update()
        for side, swing in (("L", -.27 * sway), ("R", -.08 + .105 * sway)):
            arm = bones[f"UpperArm.{side}"]
            swing_rotation = Quaternion((1, 0, 0), swing) @ arm.matrix.to_quaternion()
            arm.matrix = pose_matrix(arm.head, swing_rotation)
        bpy.context.view_layer.update()
        head = bones["Head"]
        head.matrix = pose_matrix(head.head, Quaternion((1, 0, 0), -.10) @ head.matrix.to_quaternion())
        leg("R", *foot_target(phase, -1))
        leg("L", *foot_target((phase + .5) % 1, 1))
        bones["Prop_Nom"].matrix = bones["Hand.R"].matrix @ prop_grip
        for bone in bones:
            rotation = bone.rotation_quaternion.copy()
            if bone.name in previous:
                rotation.make_compatible(previous[bone.name])
            bone.rotation_quaternion = rotation
            previous[bone.name] = rotation
            bone.keyframe_insert(data_path="rotation_quaternion", frame=index + 1, group=bone.name)
            if bone.name in {"Body", "Prop_Nom"}:
                bone.keyframe_insert(data_path="location", frame=index + 1, group=bone.name)

    anim.action = None
    run_track = anim.nla_tracks.new()
    run_track.name = "Run"
    run_strip = run_track.strips.new("Run", 144, action)
    run_strip.extrapolation = "NOTHING"
    for track, _ in tracks.values():
        track.mute = False
    scene.frame_set(144)
    first = {bone.name: bone.matrix.copy() for bone in bones}
    scene.frame_set(144 + frames)
    for bone in bones:
        start = first[bone.name]
        if (bone.matrix.translation - start.translation).length > .0002:
            raise ValueError(f"Run loop position mismatch on {bone.name}")
        if abs(bone.matrix.to_quaternion().dot(start.to_quaternion())) < .9999:
            raise ValueError(f"Run loop rotation mismatch on {bone.name}")
    print("CLIP", key, "Run", run_strip.frame_start, run_strip.frame_end, flush=True)
    return run_strip


def build(key, label, rgb, scale, output, refresh_renders):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.name = f"Ao Làng · {label}"
    bpy.ops.import_scene.gltf(filepath=str(BASE))
    rig = next(obj for obj in scene.objects if obj.type == "ARMATURE")
    body = next(obj for obj in scene.objects if obj.type == "MESH" and any(mod.type == "ARMATURE" for mod in obj.modifiers))
    bpy.context.view_layer.update()
    anim = rig.animation_data
    anim.action = None
    tracks = {}
    for track in list(anim.nla_tracks):
        strip = track.strips[0]
        names = track.name + " " + strip.action.name
        clip = next((name for source, name in SOURCE_CLIPS.items() if source in names), None)
        if clip is None:
            anim.nla_tracks.remove(track)
            continue
        track.name = strip.name = strip.action.name = clip
        track.mute = True
        tracks[clip] = (track, strip)
    if set(tracks) != set(SOURCE_CLIPS.values()):
        raise ValueError(f"Unexpected animation tracks: {tracks.keys()}")
    scene.render.fps = 24
    rig.data.pose_position = "REST"
    scene.frame_set(1)
    for obj in list(scene.objects):
        if obj.type == "MESH" and "Icosphere" in obj.name:
            bpy.data.objects.remove(obj, do_unlink=True)
        elif obj.type == "MESH" and obj.name in {"Non_La", "Vien_Va_Gan_Non", "Nom_Tre"}:
            reduce_mesh(obj, {"Non_La": .48, "Vien_Va_Gan_Non": .44, "Nom_Tre": .52}[obj.name])
    if rgb:
        recolor(body, rgb, key)
    character_details(body, rig, key)
    basket_model(rig)
    extras = action_props(rig)
    top = rig
    while top.parent:
        top = top.parent
    top.scale *= scale
    supports = list(scene.objects)
    rig.data.pose_position = "POSE"
    start_frames = {"Idle":1, "Walk":72, "Run":144, "RaiseTrap":192, "SlamTrap":238, "SearchFish":274}
    for clip, (track, strip) in tracks.items():
        strip.frame_start_ui = start_frames[clip]
        if key == "ong" and clip == "Walk":
            strip.scale *= 1.12
        strip.extrapolation = "NOTHING"
        track.mute = False
        print("CLIP", key, clip, strip.frame_start, strip.frame_end, strip.scale, flush=True)
    run = add_run_cycle(scene, rig, tracks, key)
    new_clips = with_animation(rig, tracks, scene, key, open_frame=348)
    if key == "ong":
        add_elder_posture(scene, rig, body)
    scene.frame_start, scene.frame_end = 1, max(end for _,end in new_clips.values())
    scene.frame_set(1)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in supports:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.export_scene.gltf(filepath=str(output / f"{key}.glb"), export_format="GLB",
                             use_selection=True, export_apply=True, export_animations=True,
                             export_animation_mode="NLA_TRACKS", export_anim_slide_to_zero=True,
                             export_force_sampling=True)
    setup_studio(scene)
    camera = scene.camera
    set_view(camera, (0, 0, .55), (1.00, -2.7, 1.63), 1.40)
    scene.render.resolution_x = scene.render.resolution_y = 660
    markers = scene.timeline_markers
    for clip, frame in start_frames.items():
        markers.new(f"{clip} · {LABELS[clip]}", frame=frame)
    for clip, (frame, end) in new_clips.items():
        markers.new(f"{clip} · {LABELS[clip]}", frame=frame)
    for clip, (objects, span) in extras.items():
        first = new_clips[clip][0]
        for obj in objects:
            for prop in ("hide_render", "hide_viewport"):
                obj.driver_add(prop).driver.expression = f"frame < {first+span[0]} or frame > {first+span[1]}"
    scene.frame_set(1)
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            view = area.spaces.active.region_3d
            view.view_location = (0, 0, .56)
            view.view_rotation = camera.rotation_euler.to_quaternion()
            view.view_distance = 1.7
            area.spaces.active.shading.color_type = "MATERIAL"
    scene.render.filepath = "//" + key + "_render.png"
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output / f"{key}.blend"), relative_remap=False)
    if not refresh_renders:
        return
    set_view(camera, (0, -.014, .77 * scale), (.48, -2.1, 1.30), .71)
    scene.render.resolution_x = scene.render.resolution_y = 240
    scene.render.filepath = str(OUT / "portraits" / f"{key}.png")
    bpy.ops.render.render(write_still=True)
    rig.data.pose_position = "REST"
    for obj in supports:
        if obj.type == "MESH" and (obj.name in {"Non_La", "Vien_Va_Gan_Non", "Nom_Tre"} or obj.name.startswith(("Giỏ tre", "Dây đeo"))):
            obj.hide_render = True
    scene.render.resolution_x = scene.render.resolution_y = 380
    for name, position in [
        ("truoc", (0,-3,.55)), ("nghieng", (3,0,.55)), ("sau", (0,3,.55)),
    ]:
        set_view(camera, (0, 0, .55), position, 1.38)
        scene.render.filepath = str(OUT / "t_pose" / f"{key}_{name}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == "__main__":
    requested = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else VARIANTS
    staging = os.environ.get("CHUP_CA_ASSET_OUT")
    output = Path(staging) if staging else OUT / "models"
    output.mkdir(exist_ok=True)
    if "nam" in requested:
        build("nam", *VARIANTS["nam"], output, refresh_renders=not staging)
    rebuilt = [identifier for identifier in requested if identifier != "nam"]
    if rebuilt:
        from gan_mesh_zps import bind_character
        for key in rebuilt:
            source = ROOT / "Model_3D_Nu_Ong_ZPS" / key
            if key == "ong":
                mesh = ROOT / "Model_3D_Ong_Cu_Tu_Tranh_ZPS/Ong_Cu_12k.glb"
            else:
                mesh, = source.glob("*-f12000.glb")
            bind_character(key, mesh, source / "rig_nguon.blend", output, None if staging else OUT / "portraits", worn_hat=key=="ong")
    manifest = {
        "fps": 24, "labels": LABELS, "frames": EVENTS,
        "capturePreview": {"radius": 0.50, "trapScale": 1.12},
        "visibility": {"LiftFish": ["Ca_Anim",13,39], "GiveFlower": ["Hoa_Anim",8,42]},
        "after": {"KnockBack": "Dizzy"},
    }
    (output / "actions-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
