"""Bake SlamTrap with a forward step, a planted rear foot, and a hip hinge."""

import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from hoan_thien_chat_lieu import export_model


# frame, lean (degrees), hip drop, trap forward, height above impact, hand engagement
POSES = (
    (0, 0, 0, 0, 0, 0),
    (4, 8, .005, .48, .10, .78),
    (6, 15, .008, .54, .137, .92),
    (8, 25, .012, .84, .079, 1),
    (10, 36, .010, 1, 0, 1),
    (12, 36, .009, 1, .001, 1),
    (15, 32, .008, .93, .012, .91),
    (19, 13, .005, .50, .057, .58),
    (23, 0, 0, 0, 0, 0),
)


def pose_at(frame):
    for left, right in zip(POSES, POSES[1:]):
        if frame <= right[0]:
            t = (frame - left[0]) / (right[0] - left[0])
            eased = t * t * (3 - 2 * t)
            return tuple(a + eased * (b - a) for a, b in zip(left[1:], right[1:]))
    return POSES[-1][1:]


def transform(point, rotation):
    return Matrix.Translation(point) @ rotation.to_matrix().to_4x4()


def interpolate(first, second, amount):
    return transform(
        first.translation.lerp(second.translation, amount),
        first.to_quaternion().slerp(second.to_quaternion(), amount),
    )


def lead_foot_pose(idle, frame):
    # Lift into the step before contact. Hold the footprint until the
    # nơm starts rising, then pick the foot back up for the return.
    plant = 7
    release = 16
    if frame < plant:
        phase = frame / plant
    elif frame > release:
        phase = (POSES[-1][0] - frame) / (POSES[-1][0] - release)
    else:
        phase = 1
    extension = phase**2 * (3 - 2 * phase)
    lift = .017 * math.sin(math.pi * phase)**2
    return transform(idle.translation + Vector((.044 * extension, -.096 * extension, lift)),
                     idle.to_quaternion())


def solve_chain(bones, names, target, pole, reference):
    upper, lower, end = [bones[name] for name in names]
    start = upper.head.copy()
    delta = target.translation - start
    first, second = upper.bone.length, lower.bone.length
    distance = min(max(delta.length, abs(first - second) + .0002), first + second - .0004)
    axis = delta.normalized()
    bend = pole - axis * pole.dot(axis)
    along = (first**2 - second**2 + distance**2) / (2 * distance)
    elbow = start + axis * along + bend.normalized() * math.sqrt(max(0, first**2 - along**2))
    end_position = start + axis * distance
    for bone, head, tail in ((upper, start, elbow), (lower, elbow, end_position)):
        base = reference[bone.name].to_quaternion()
        alignment = (base @ Vector((0, 1, 0))).rotation_difference((tail - head).normalized())
        bone.matrix = transform(head, alignment @ base)
        bpy.context.view_layer.update()
    end.matrix = transform(end_position, target.to_quaternion())
    bpy.context.view_layer.update()
    return (target.translation - end.head).length


def replace_slam(scene, rig, trap, trap_scale, extra_clearance):
    bones = rig.pose.bones
    animation = rig.animation_data
    track = animation.nla_tracks["SlamTrap"]
    strip = track.strips[0]
    start = int(strip.frame_start)
    duration = round(strip.frame_end - strip.frame_start)
    assert duration == POSES[-1][0]

    scene.frame_set(1)
    idle = {b.name: b.matrix.copy() for b in bones}
    idle_basis = {b.name: b.matrix_basis.copy() for b in bones}
    prop_space = idle["Prop_Nom"].inverted() @ rig.matrix_world.inverted() @ trap.matrix_world
    idle_grip = idle["Prop_Nom"].inverted() @ idle["Hand.R"]
    scene.frame_set(start + 10)
    impact = bones["Prop_Nom"].matrix.copy()
    grip = {side: impact.inverted() @ bones[f"Hand.{side}"].matrix for side in ("L", "R")}
    # Account for the in-game nơm pulse and the typical submerged actor offset.
    position = impact.translation.copy()
    tip_forward = Quaternion((1, 0, 0), math.radians(-11))
    impact = transform(position, tip_forward @ impact.to_quaternion())
    impact_mesh = impact @ prop_space
    rim_height = min((impact_mesh @ (v.co * trap_scale)).z for v in trap.data.vertices)
    impact.translation.z += .078 - rim_height
    impact.translation.x = -.061
    impact.translation.y = -.359

    mute_states = [item.mute for item in animation.nla_tracks]
    for item in animation.nla_tracks:
        item.mute = True
    action = bpy.data.actions.new("Úp nơm chân trước chân sau · " + rig.name)
    animation.action = action
    previous = {}
    feet_error = arm_error = knee_max = 0
    for frame in range(duration + 1):
        lean, drop, travel, lift, engagement = pose_at(frame)
        scene.frame_set(frame + 1)
        for b in bones:
            b.matrix_basis = idle_basis[b.name]
        bpy.context.view_layer.update()
        if engagement:
            forward = Vector((1, 0, 0))
            pitch = Quaternion(forward, math.radians(lean))
            pelvis = idle["Body"]
            lead = lead_foot_pose(idle["Foot.L"], frame)
            weight_shift = .22 * (lead.translation.y - idle["Foot.L"].translation.y)
            body_position = pelvis.translation + Vector((.012 * travel, -.021 * travel + weight_shift, -1.18 * drop))
            bones["Body"].matrix = transform(body_position, pitch @ pelvis.to_quaternion())
            bpy.context.view_layer.update()
            upper = bones.get("UpperBack")
            if upper:
                bend = Quaternion(forward, math.radians(lean * .26))
                upper.matrix = transform(upper.head, bend @ upper.matrix.to_quaternion())
                bpy.context.view_layer.update()
            head = bones["Head"]
            neck = Quaternion(forward, math.radians(-.29 * lean))
            head.matrix = transform(head.head, neck @ head.matrix.to_quaternion())
            bpy.context.view_layer.update()
            prop = interpolate(idle["Prop_Nom"], impact, travel)
            prop.translation.z += lift
            if extra_clearance and 5 < frame < 10:
                clearance = math.sin(math.pi * (frame - 5) / 5) ** 2
                prop.translation += Vector((0, -.024 * clearance, .018 * clearance))
            bones["Prop_Nom"].matrix = prop
            bpy.context.view_layer.update()

            for side, sign in (("L", 1), ("R", -1)):
                leg = [f"{name}.{side}" for name in ("Thigh", "Shin", "Foot")]
                foot = idle[leg[-1]]
                if side == "L":
                    foot = lead
                gap = solve_chain(bones, leg, foot, Vector((.65 * sign, -1, 0)), idle)
                feet_error = max(feet_error, gap)
                thigh = bones[leg[1]].head - bones[leg[0]].head
                shin = bones[leg[2]].head - bones[leg[1]].head
                knee = math.degrees(thigh.angle(shin))
                knee_max = max(knee_max, knee)
                arm = [f"{name}.{side}" for name in ("UpperArm", "Forearm", "Hand")]
                approach = prop @ idle_grip if side == "R" else idle[arm[-1]]
                target = interpolate(approach, prop @ grip[side], engagement)
                hand_gap = solve_chain(bones, arm, target, Vector((.7 * sign, .32, -1)), idle)
                arm_error = max(arm_error, hand_gap)

        for b in bones:
            q = b.rotation_quaternion.copy()
            if b.name in previous:
                q.make_compatible(previous[b.name])
            b.rotation_quaternion = q
            previous[b.name] = q.copy()
            b.keyframe_insert(data_path="rotation_quaternion", frame=frame + 1, group=b.name)
            if b.name in {"Root", "Body", "Prop_Nom"}:
                b.keyframe_insert(data_path="location", frame=frame + 1, group=b.name)

    animation.action = None
    track.strips.remove(strip)
    replacement = track.strips.new("SlamTrap", start, action)
    replacement.extrapolation = "NOTHING"
    for item, mute in zip(animation.nla_tracks, mute_states):
        item.mute = mute
    assert replacement.frame_end == start + duration
    scene.frame_set(start + 10)
    contact = min((trap.matrix_world @ (v.co * trap_scale)).z for v in trap.data.vertices)
    assert abs(contact - .078) < .002, contact
    stride = bones["Foot.R"].head.y - bones["Foot.L"].head.y
    assert stride > .09, stride
    assert feet_error < .001 and arm_error < .01 and knee_max < 50, (feet_error, arm_error, knee_max)
    print("SlamTrap", "knee", round(knee_max, 1), "foot error", round(feet_error, 4),
          "hand error", round(arm_error, 4), "contact", round(contact, 4),
          "front-to-back stance", round(stride, 3), flush=True)
    return start


if __name__ == "__main__":
    source, target, *characters = sys.argv[sys.argv.index("--") + 1:]
    source, target = Path(source), Path(target)
    manifest = json.loads((source / "actions-manifest.json").read_text(encoding="utf-8"))
    target.mkdir(parents=True, exist_ok=True)
    for key in characters:
        bpy.ops.wm.open_mainfile(filepath=str(source / f"{key}.blend"))
        scene = bpy.context.scene
        rig = next(obj for obj in scene.objects if obj.type == "ARMATURE")
        trap = next(obj for obj in scene.objects if obj.type == "MESH" and obj.name.split(".")[0] == "Nom_Tre")
        replace_slam(scene, rig, trap, manifest["capturePreview"]["trapScale"], key == "nu_toc_bui")
        export_model(scene, key, target)
