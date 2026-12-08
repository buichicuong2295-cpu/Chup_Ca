"""Match Nam's iris and eyelid painting to the female model's style."""

import sys
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hoan_thien_chat_lieu import export_model, image_pixels, packed_image, ramp, shader, uv_positions


def paint_eyes(obj):
    tree = obj.data.materials[0]
    color_input = shader(tree).inputs["Base Color"]
    texture = color_input.links[0].from_node
    original = image_pixels(texture.image)[:, :, :3]
    height, width = original.shape[:2]
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    coords, valid = uv_positions(evaluated.data, width, height)
    x, depth, z = coords.transpose(2, 0, 1)
    # Coordinates in the 500px orthographic face reference.
    px = 250 + x * (500 / .42)
    py = 250 + (.78 - z) * (500 / .42)
    front = valid & (depth < -.065)
    red, green, blue = original.transpose(2, 0, 1)
    painted = original.copy()

    for eye_x, side in ((186, -1), (315, 1)):
        iris_dist = np.hypot((px - eye_x) / 25, (py - 293) / 26)
        iris = (1 - ramp(iris_dist, .92, 1.10)) * front
        amber = ramp(red - green, .035, .13) * ramp(green - blue, .015, .12)
        amber *= ramp(py, 278, 290)
        brown = np.stack((.07 + .31 * red, .039 + .19 * green, .025 + .10 * green), axis=2)
        tint = (iris * amber * .97)[:, :, None]
        painted += tint * (brown - painted)

        # Paint each reflected dot into the iris at a smaller, softer size.
        old_x = 176 if side < 0 else 307
        glint_dist = np.hypot((px - old_x) / 10, (py - 281) / 9)
        glint = 1 - ramp(glint_dist, .72, 1.14)
        white = ramp(np.minimum(np.minimum(red, green), blue), .20, .65)
        neutral = 1 - ramp(red - blue, .065, .16)
        secondary = 1 - ramp(np.hypot((px - (eye_x + 10)) / 8, (py - 280) / 7), .55, 1.15)
        glare = (np.maximum(glint, secondary) * white * neutral * iris)[:, :, None]
        painted += glare * (np.array((.145, .092, .062)) - painted)
        dot = (1 - ramp(np.hypot((px - old_x) / 4, (py - 280.5) / 3.6), .43, 1.08)) * front
        painted += dot[:, :, None] * (np.array((.89, .854, .80)) - painted)

        # Soften the triangular tail at the outer corner into the upper lid.
        outward = (px - eye_x) * side
        lid = ramp(outward, 29, 43) * ramp(py, 253, 273) * (1 - ramp(py, 288, 303)) * front
        sclera = ramp(blue, .57, .83) * neutral
        painted += (lid * (1 - sclera))[:, :, None] * (np.array((.976, .799, .585)) - painted)

    texture.image = packed_image("T_Nam_Mat_Nau", painted)


if __name__ == "__main__":
    source, target = map(Path, sys.argv[sys.argv.index("--") + 1:])
    bpy.ops.wm.open_mainfile(filepath=str(source))
    scene = bpy.context.scene
    scene.frame_set(1)
    body = bpy.data.objects["Nhan_Vat_Nam_Chup_Ca"]
    if not body.get("Mat_Nau"):
        paint_eyes(body)
        body["Mat_Nau"] = True
    target.mkdir(parents=True, exist_ok=True)
    export_model(scene, "nam", target)
