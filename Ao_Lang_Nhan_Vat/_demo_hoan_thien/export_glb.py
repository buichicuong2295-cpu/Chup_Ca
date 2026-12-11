import bpy, sys
argv = sys.argv[sys.argv.index("--") + 1:]; src, out = argv
bpy.ops.wm.open_mainfile(filepath=src)
for o in bpy.data.objects:
    if o.type in ("CAMERA", "LIGHT") or o.name.startswith(("Cá", "Hoa")) or o.name.startswith("Ca_Anim"):
        o.hide_viewport = True; o.hide_render = True
sc = bpy.context.scene; sc.frame_set(1)
if bpy.context.object and bpy.context.object.mode != "OBJECT": bpy.ops.object.mode_set(mode="OBJECT")
kw = dict(filepath=out, export_format="GLB", use_visible=True, export_cameras=False, export_lights=False, export_image_format="JPEG", export_jpeg_quality=88, export_animations=True)
try: bpy.ops.export_scene.gltf(**kw)
except TypeError as e:
    print("RETRY", e); kw.pop("export_jpeg_quality", None); bpy.ops.export_scene.gltf(**kw)
print("EXPORTED", out)
