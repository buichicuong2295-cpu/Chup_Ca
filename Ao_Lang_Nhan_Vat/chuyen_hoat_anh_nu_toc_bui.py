"""Chuyển bộ clip Ao Làng sang rig của model Nữ tóc búi."""

import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from dung_nhan_vat import action_props, attach, material, reduce_mesh, shift_basket_back, tube
from hoat_anh_nhan_vat import LABELS


def add_sockets(target, source):
    bpy.context.view_layer.objects.active = target
    target.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bones = target.data.edit_bones
    prop = bones.new("Prop_Nom")
    prop.head = source.data.bones["Prop_Nom"].head_local
    prop.tail = source.data.bones["Prop_Nom"].tail_local
    prop.parent = bones["Root"]
    prop.use_deform = False
    for side in ("L","R"):
        hand = bones["Hand."+side]
        grip = bones.new("Grip."+side)
        grip.head = hand.tail
        grip.tail = hand.tail + (hand.tail-hand.head).normalized()*.04
        grip.parent = hand
        grip.use_deform = False
    bpy.ops.object.mode_set(mode="OBJECT")


def attach_bamboo(target, basket_position=(.194,.028,.275), rear_offset=.50):
    scene = bpy.context.scene
    trap = next(obj for obj in scene.objects if obj.type=="MESH" and obj.name.split(".",1)[0]=="Nom_Tre")
    bag = next(obj for obj in scene.objects if obj.type=="MESH" and obj.name.split(".",1)[0]=="Gio_Tre")
    trap.location = (0,0,0)
    trap.scale = (.91,.91,.91)
    bag.location = basket_position
    bag.scale = (.63,.63,.63)
    bpy.context.view_layer.update()
    attach(trap,target,"Prop_Nom")
    attach(bag,target,"Body")
    path = [(.195,-.025,.389),(.128,-.079,.409),(.042,-.092,.443),
            (-.046,-.097,.491),(-.112,-.057,.553),(-.128,.003,.581),
            (-.104,.058,.557),(-.047,.080,.484),(.064,.081,.428),(.178,.064,.380)]
    basket_height = basket_position[2] - .275
    path = [(x, y, z + basket_height * max(0, x/.195)) for x,y,z in path]
    strap = tube("Dây đeo giỏ", path,
                 [.008]*10, material("Tre · dây đeo",(.54,.27,.083)))
    attach(strap,target,"Body")
    shift_basket_back(bag, strap, target, rear_offset=rear_offset)
    return trap


def pose_matrix(location, rotation):
    return Matrix.Translation(location) @ rotation.to_matrix().to_4x4()


def retarget(source, target, scene, trap):
    donor = source.pose.bones
    recipient = target.pose.bones
    rest_a = {b.name:b.bone.matrix_local.copy() for b in donor}
    rest_b = {b.name:b.bone.matrix_local.copy() for b in recipient}
    trap_local = rest_b["Prop_Nom"].inverted() @ target.matrix_world.inverted() @ trap.matrix_world
    anim = target.animation_data_create()
    for bone in recipient:
        bone.rotation_mode = "QUATERNION"
    for mark in list(scene.timeline_markers):
        scene.timeline_markers.remove(mark)

    exports = {}
    src_tracks = list(source.animation_data.nla_tracks)
    for track in src_tracks:
        strip = track.strips[0]
        name = track.name
        start = int(round(strip.frame_start))
        end = int(round(strip.frame_end))
        entries = max(1,end-start)
        action = bpy.data.actions.new(f"AN_{target.name}_{name}")
        anim.action = action
        previous = {}
        for n in range(entries+1):
            scene.frame_set(start+n)
            for b in recipient:
                b.matrix_basis = Matrix.Identity(4)
            bpy.context.view_layer.update()
            for b in recipient:
                if b.name.startswith("Grip.") or b.name == "Prop_Nom":
                    continue
                src = donor[b.name]
                delta = src.matrix.to_quaternion() @ rest_a[b.name].to_quaternion().inverted()
                rot = delta @ rest_b[b.name].to_quaternion()
                loc = b.head.copy()
                if b.name in {"Root","Body"}:
                    loc = rest_b[b.name].translation + (src.matrix.translation - rest_a[b.name].translation)
                b.matrix = pose_matrix(loc,rot)
                bpy.context.view_layer.update()
            prop_src = donor["Prop_Nom"].matrix
            nearest = min(("Hand.L","Hand.R"),key=lambda k:(donor[k].head-prop_src.translation).length)
            gap = (donor[nearest].head-prop_src.translation).length
            influence = min(1,max(0,(.21-gap)/.10))
            wrist_delta = recipient[nearest].head-donor[nearest].head
            if wrist_delta.length > .10:
                wrist_delta.length = .10
            transform = pose_matrix(prop_src.translation+wrist_delta*influence,prop_src.to_quaternion())
            if influence < .98:
                lowest = min((transform @ trap_local @ Vector(corner)).z for corner in trap.bound_box)
                transform.translation.z += max(0,.008-lowest) * (1-influence)
            recipient["Prop_Nom"].matrix = transform
            for b in recipient:
                q = b.rotation_quaternion.copy()
                if b.name in previous:
                    q.make_compatible(previous[b.name])
                b.rotation_quaternion = q
                previous[b.name] = q.copy()
                b.keyframe_insert(data_path="rotation_quaternion",frame=n+1,group=b.name)
                if b.name in ("Root","Body","Prop_Nom"):
                    b.keyframe_insert(data_path="location",frame=n+1,group=b.name)
        anim.action = None
        out_track = anim.nla_tracks.new()
        out_track.name = name
        out_strip = out_track.strips.new(name,start,action)
        out_strip.extrapolation = "NOTHING"
        out_track.mute = True
        scene.timeline_markers.new(f"{name} · {LABELS[name]}",frame=start)
        exports[name]=(start, end)
    for track in anim.nla_tracks:
        track.mute=False
    scene.frame_start = 1
    scene.frame_end = max(end for _,end in exports.values())
    scene.frame_set(1)
    return exports


def main(donor_file, output, name="nu_toc_bui", basket_position=(.194,.028,.275), rear_offset=.50):
    scene = bpy.context.scene
    labels = {"nu_toc_bui": "Nữ tóc búi", "nu": "Nữ tóc bím", "ong": "Ông già"}
    scene.name = f"Ao Làng · {labels[name]} · Bộ hoạt ảnh"
    target = next(obj for obj in scene.objects if obj.type=="ARMATURE")
    with bpy.data.libraries.load(str(donor_file),link=False) as (old,new):
        new.objects = [next(name for name in old.objects if name.startswith("Rig | Nhan vat Chup Ca"))]
    source = new.objects[0]
    scene.collection.objects.link(source)
    add_sockets(target,source)
    trap = attach_bamboo(target, basket_position, rear_offset)
    extras = action_props(target, left_offset=(.075,0,0))
    if name != "nu_toc_bui":
        for objects, _ in extras.values():
            for obj in objects:
                obj.data.calc_loop_triangles()
                if len(obj.data.loop_triangles) > 360:
                    reduce_mesh(obj, .42)
    clip_ranges = retarget(source,target,scene,trap)
    bpy.data.objects.remove(source,do_unlink=True)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in scene.objects:
        if obj.type in {"ARMATURE","MESH","EMPTY"}:
            obj.select_set(True)
    bpy.context.view_layer.objects.active = target
    bpy.ops.export_scene.gltf(filepath=str(output/f"{name}.glb"),export_format="GLB",
            use_selection=True, use_active_scene=True, export_apply=True, export_animations=True,
            export_animation_mode="NLA_TRACKS", export_anim_slide_to_zero=True, export_force_sampling=True)
    for clip_name,(objects, span) in extras.items():
        first = clip_ranges[clip_name][0]
        for obj in objects:
            for prop in ("hide_render","hide_viewport"):
                obj.driver_add(prop).driver.expression = f"frame < {first+span[0]} or frame > {first+span[1]}"
    scene.frame_set(1)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output/f"{name}.blend"),relative_remap=False)
    print("CHUYEN_XONG",clip_ranges,flush=True)


if __name__=="__main__":
    args = sys.argv[sys.argv.index("--")+1:]
    main(Path(args[0]),Path(args[1]))
