"""Fit the new ZPS character to its own rest pose and transfer skin weights."""
import sys
from math import radians
from pathlib import Path

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.interpolate import poly_3d_calc

root = Path(__file__).resolve().parent


def limits(points):
    return [Vector([fn(p[i] for p in points) for i in range(3)]) for fn in (min, max)]


def match_fishing_props(scene):
    # The trap origin is its hand grip. The basket origin is its bottom;
    # keep the upper rim in place where the shoulder strap meets it.
    trap = next(o for o in scene.objects if o.name.split(".")[0] == "Nom_Tre")
    trap.scale *= 1.19
    basket = scene.objects["Gio_Tre"]
    rim = Vector((0,0,max(p[2] for p in basket.bound_box)))
    basket.location += basket.matrix_basis.to_3x3() @ (rim * (1-1.16))
    basket.scale *= 1.16


def bind_elder_rear_brim(obj):
    """Keep the low rear brim rigid with the head above the shoulder line."""
    head = obj.vertex_groups["Head"]
    changed = 0
    # Local rest coordinates of the combined elder mesh after brim fitting.
    # This part of the brim sits behind and above the jacket, even where
    # the bottom of the brim falls below the general head-weight cutoff.
    for vertex in obj.data.vertices:
        if vertex.co.y <= .12 or vertex.co.z <= .635:
            continue
        if len(vertex.groups) == 1 and vertex.groups[0].group == head.index and vertex.groups[0].weight == 1:
            continue
        for index in [group.group for group in vertex.groups]:
            obj.vertex_groups[index].remove([vertex.index])
        head.add([vertex.index], 1, "REPLACE")
        changed += 1
    return changed


def bind_character(key, source, donor, output, portraits=None, worn_hat=False):
    bpy.ops.wm.open_mainfile(filepath=str(donor))
    scene = bpy.context.scene
    rig = next(obj for obj in scene.objects if obj.type == "ARMATURE")
    rig.data.pose_position = "REST"
    bpy.context.view_layer.update()
    old = [obj for obj in scene.objects if obj.type == "MESH" and obj.name.startswith("SM_")
           and any(m.type == "ARMATURE" and m.object == rig for m in obj.modifiers)]
    points, triangles, weights = [], [], []
    for obj in old:
        offset = len(points)
        obj.data.calc_loop_triangles()
        for vertex in obj.data.vertices:
            points.append(obj.matrix_world @ vertex.co)
            weights.append({obj.vertex_groups[g.group].name:g.weight for g in vertex.groups
                            if obj.vertex_groups[g.group].name in rig.data.bones})
        triangles.extend(tuple(i+offset for i in tri.vertices) for tri in obj.data.loop_triangles)
    surface = BVHTree.FromPolygons(points, triangles, all_triangles=True)
    low, high = limits(points)
    existing = set(scene.objects)
    bpy.ops.import_scene.gltf(filepath=str(source))
    added = set(scene.objects)-existing
    meshes = [obj for obj in added if obj.type == "MESH"]
    assert meshes
    src_low, src_high = limits([obj.matrix_world @ v.co for obj in meshes for v in obj.data.vertices])
    print("FIT",key,list(src_low),list(src_high),list(low),list(high),flush=True)
    factors = [(high[i]-low[i])/(src_high[i]-src_low[i]) for i in range(3)]
    transform = Matrix.Translation(low) @ Matrix.Diagonal((*factors,1)) @ Matrix.Translation(-src_low)
    if worn_hat:
        # The painted hat changes the crown height and depth. Align the feet
        # and outstretched hands to the rest skeleton instead of the crown.
        src_points = [o.matrix_world @ v.co for o in meshes for v in o.data.vertices]
        def hand_center(vertices, edge):
            fingers = [p for p in vertices if abs(p.x) > edge*.94]
            return sum(fingers,Vector()) / len(fingers)
        src_hand = hand_center(src_points,max(abs(src_low.x),abs(src_high.x)))
        dst_hand = hand_center(points,max(abs(low.x),abs(high.x)))
        scale_z = (dst_hand.z-low.z)/(src_hand.z-src_low.z)
        offset = Vector(((low.x+high.x-(src_low.x+src_high.x)*factors[0])/2,
                         dst_hand.y-src_hand.y*factors[0],low.z-src_low.z*scale_z))
        transform = Matrix.Translation(offset) @ Matrix.Diagonal((factors[0],factors[0],scale_z,1))
        hat = bpy.data.objects["Non_La"]
        for obj in [*hat.children_recursive,hat]:
            bpy.data.objects.remove(obj,do_unlink=True)
        match_fishing_props(scene)
    for obj in meshes:
        obj.data.transform(transform @ obj.matrix_world)
        obj.parent = rig
        obj.matrix_parent_inverse = rig.matrix_world.inverted()
        obj.matrix_basis = Matrix.Identity(4)
        obj.name = "ZPS_Body_"+key
        groups = {}
        brim_pivot = Vector((0, .015, .88))
        brim_tilt = Matrix.Rotation(radians(16), 3, "X")
        for v in obj.data.vertices:
            on_head = worn_hat and v.co.z > dst_hand.z+.12
            if on_head:
                # Match the male character's brim width without scaling the face.
                radial = (v.co.x**2 + v.co.y**2)**.5
                t = min(1,max(0,(radial-.19)/.09))
                brim_adjustment = .065 if key == "ong" else -.08
                factor = 1+brim_adjustment*t*t*(3-2*t)
                v.co.x *= factor
                v.co.y *= factor
                # The hat and hair share a surface. Blend at the slanted
                # hairline so the brim can lean forward without a seam.
                t = min(1,max(0,(v.co.z + .30*v.co.y - .79)/.063))
                target = brim_pivot + brim_tilt @ (v.co-brim_pivot)
                target.y -= .045
                v.co = v.co.lerp(target,t*t*(3-2*t))
            hit, _, index, _ = surface.find_nearest(v.co)
            indices = triangles[index]
            bary = poly_3d_calc([points[i] for i in indices],hit)
            mix = {}
            for i, amount in zip(indices,bary):
                for bone,w in weights[i].items():
                    mix[bone] = mix.get(bone,0)+max(0,amount)*w
            strongest = sorted(((b,w) for b,w in mix.items() if w>.00001),key=lambda item:-item[1])[:4]
            if on_head:
                strongest = [("Head",1)]
            assert strongest, (key,v.index)
            total = sum(w for _,w in strongest)
            for bone,w in strongest:
                if bone not in groups:
                    groups[bone] = obj.vertex_groups.new(name=bone)
                groups[bone].add([v.index],w/total,"REPLACE")
        if worn_hat and key == "ong":
            bind_elder_rear_brim(obj)
        mod = obj.modifiers.new("Skin","ARMATURE")
        mod.object = rig
    for obj in [*old,*(o for o in added if o.type != "MESH")]:
        bpy.data.objects.remove(obj,do_unlink=True)
    rig.data.pose_position = "POSE"
    scene.frame_set(1)
    visibility = []
    for obj in scene.objects:
        if obj.animation_data:
            for driver in obj.animation_data.drivers:
                if driver.data_path in {"hide_render", "hide_viewport"}:
                    visibility.append((driver,driver.mute))
                    driver.mute = True
                    setattr(obj,driver.data_path,False)
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")
    for obj in scene.objects:
        if obj.type in {"ARMATURE","MESH","EMPTY"}:
            obj.select_set(True)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.file.pack_all()
    output.mkdir(parents=True,exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(output/(key+".glb")),export_format="GLB",use_selection=True,
        use_active_scene=True,export_apply=True,export_animations=True,export_animation_mode="NLA_TRACKS",
        export_anim_slide_to_zero=True,export_force_sampling=True)
    for driver, muted in visibility:
        driver.mute = muted
    scene.frame_set(1)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(output/(key+".blend")),relative_remap=False)
    if portraits is not None:
        sys.path.insert(0,str(root))
        from dung_lai_nu_va_ong import render_portrait
        portraits.mkdir(parents=True,exist_ok=True)
        render_portrait(scene,portraits/(key+".png"))


if __name__ == "__main__":
    key, source, donor, output, *options = sys.argv[sys.argv.index("--")+1:]
    bind_character(key,Path(source),Path(donor),Path(output),Path(output),worn_hat="--worn-hat" in options)
