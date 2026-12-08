"""Render aligned orthographic references without equipment for ZPS MultiView."""
from pathlib import Path

import bpy
from mathutils import Vector

root = Path(__file__).resolve().parent
for key in ("nu", "ong"):
    bpy.ops.wm.open_mainfile(filepath=str(root.parent/"Model_3D_Nu_Ong_ZPS"/key/"rig_nguon.blend"))
    scene = bpy.context.scene
    rig = next(o for o in scene.objects if o.type == "ARMATURE")
    rig.data.pose_position = "REST"
    meshes = [o for o in scene.objects if o.type == "MESH" and o.name.startswith("SM_")
              and any(m.type == "ARMATURE" and m.object == rig for m in o.modifiers)]
    assert meshes
    for obj in scene.objects:
        if obj.type == "MESH" and obj not in meshes:
            obj.hide_render = True
    bpy.context.view_layer.update()
    bounds = [o.matrix_world @ Vector(p) for o in meshes for p in o.bound_box]
    zs = [p.z for p in bounds]
    focus = Vector((0, 0, (min(zs)+max(zs))/2))
    scene.camera.data.ortho_scale = max(max(zs)-min(zs), max(p.x for p in bounds)-min(p.x for p in bounds))*1.12
    scene.cycles.samples = 10
    scene.render.resolution_percentage = 100
    scene.render.resolution_x = scene.render.resolution_y = 640
    folder = root.parent/"Model_3D_Nu_Ong_ZPS"/key/"refs"
    folder.mkdir(parents=True, exist_ok=True)
    for name, direction in (("front",(0,-1,0)), ("back",(0,1,0)), ("left",(-1,0,0)), ("right",(1,0,0))):
        scene.camera.location = focus + Vector(direction)*3
        scene.camera.rotation_euler = (-Vector(direction)).to_track_quat("-Z","Y").to_euler()
        scene.render.filepath = str(folder/(name+".png"))
        bpy.ops.render.render(write_still=True)
