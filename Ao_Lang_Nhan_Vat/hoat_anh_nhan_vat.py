"""Pose ba nhân vật Chụp Cá ở 24 fps. -Y là hướng trước trong Blender."""

import math

import bpy
from mathutils import Matrix, Quaternion, Vector


SOURCE_CLIPS = {
    "Dung_Cam_Nom": "Idle", "Loi_Nuoc": "Walk",
    "Gio_Nom": "RaiseTrap", "Up_Nom": "SlamTrap", "Mo_Ca": "SearchFish",
}

LABELS = {
    "Idle": "Đứng", "Walk": "Lội", "Run": "Chạy nhanh",
    "RaiseTrap": "Giơ nơm", "SlamTrap": "Úp nơm", "SearchFish": "Mò cá",
    "LiftFish": "Nhấc cá", "Kick": "Đá", "KnockBack": "Bị đá bay", "Dizzy": "Nằm choáng",
    "Kiss": "Hôn gió", "HighFive": "Đập tay", "Hug": "Ôm",
    "Jump": "Nhảy", "Like": "Thả like", "GiveFlower": "Tặng hoa",
}

# Contact cues in frame offsets, measured from the start of each exported action.
EVENTS = {
    "SlamTrap": [(10, "trapImpact", "Prop_Nom")],
    "SearchFish": [(24, "searchBubbles", "Grip.L"), (32, "searchBubbles", "Grip.L"),
                   (40, "searchBubbles", "Grip.L")],
    "LiftFish": [(8, "searchBubbles", "Grip.L"), (13, "fishVisible", "Grip.L")],
    "Kick": [(10, "kickSplash", "Foot.R")],
    "KnockBack": [(16, "landingSplash", "Body")],
    "Dizzy": [(5, "dizzyStars", "Head")],
    "Kiss": [(17, "heart", "Grip.L")],
    "HighFive": [(13, "highFive", "Grip.L")],
    "Hug": [(18, "heart", "Head")],
    "Jump": [(21, "landingSplash", "Foot.R")],
    "Like": [(13, "like", "Grip.L")],
    "GiveFlower": [(8, "flowerVisible", "Grip.L"), (21, "heart", "Grip.L")],
}

# Each marker is a pose. B represents hip displacement and rotation, H is the
# independent head tilt, L/R are wrist targets, FL/FR are ankle targets.
FALLEN = dict(B=(0,.174,-.251,-80,5,-5), H=(4,0,-4),
              L=(.211,.283,.107), R=(-.224,.271,.100),
              FL=(.108,-.289,.064), FR=(-.108,-.258,.064), LR=(-9,10), P=1)
CROUCH = dict(B=(0,-.020,-.16,24,0,0), H=(19,0,0),
              L=(.104,-.213,.283), R=(-.070,-.183,.343),
              FL=(.141,-.122,.066), FR=(-.140,-.114,.066))

POSES = {
    "LiftFish": [
        (0, {}), (6, CROUCH),
        (9, dict(CROUCH, L=(.103,-.236,.205), H=(28,0,0))),
        (15, dict(B=(.008,-.016,-.067,13,-4,-7), H=(-7,4,9), L=(.144,-.145,.528))),
        (23, dict(B=(-.012,.011,.027,-8,-8,-10), H=(-15,3,13), L=(.224,-.093,.738))),
        (35, dict(B=(-.007,.003,.012,-5,-4,-6), H=(-12,0,11), L=(.205,-.095,.706))),
        (46, {}),
    ],
    "Kick": [
        (0, {}),
        (5, dict(B=(.039,.028,-.025,-9,-11,13), H=(4,4,-10), L=(.277,.049,.571),
                 FL=(.093,-.018,.066), FR=(-.075,.143,.130), LR=(0,24), P=.63)),
        (8, dict(B=(.046,.018,-.016,-8,-11,16), H=(3,6,-12), L=(.280,.051,.586),
                 FL=(.093,-.018,.066), FR=(-.093,.045,.224), LR=(0,22), P=1)),
        (10, dict(B=(.052,-.020,.012,-18,-15,8), H=(10,10,-7), L=(.273,.025,.591),
                  FL=(.093,-.018,.066), FR=(-.138,-.276,.214), LR=(0,-23), P=1)),
        (14, dict(B=(.047,-.010,-.006,-6,-8,2), H=(5,4,0), L=(.244,.005,.563),
                  FL=(.093,-.018,.066), FR=(-.128,-.161,.142), LR=(0,-6), P=1)),
        (26, {}),
    ],
    "KnockBack": [
        (0, {}),
        (3, dict(B=(-.025,.045,.033,-25,6,-11), H=(-12,8,8), L=(.202,-.132,.678), R=(-.203,-.043,.655),
                 FR=(-.106,-.111,.102), P=.25)),
        (8, dict(B=(.005,.185,.235,-43,14,-16), H=(-18,4,0), L=(.229,.102,.916), R=(-.264,.246,.873),
                 FL=(.166,-.049,.447), FR=(-.113,-.095,.361), LR=(-26,-15), P=.87)),
        (12, dict(B=(.019,.248,.119,-64,7,-8), H=(-8,3,-6), L=(.256,.278,.669), R=(-.265,.300,.581),
                  FL=(.133,-.190,.299), FR=(-.092,-.127,.223), LR=(-15,13), P=1)),
        (16, FALLEN),
        (20, dict(FALLEN, B=(0,.186,-.226,-76,3,-5), FL=(.108,-.270,.098))),
        (26, FALLEN),
    ],
    "Dizzy": [
        (0, FALLEN),
        (8, dict(FALLEN,H=(9,4,9),R=(-.230,.266,.126))),
        (16, dict(FALLEN,H=(4,-5,-12),L=(.226,.280,.128))),
        (26, dict(FALLEN,H=(7,4,8))),
        (35, FALLEN),
        (44, dict(B=(0,.106,-.197,-35,6,-9),H=(10,0,2),L=(.211,.183,.082),R=(-.199,.218,.084),
                  FL=(.103,-.167,.063),FR=(-.102,-.168,.065),P=1)),
        (53, dict(CROUCH, P=.75)), (66, {}),
    ],
    "Kiss": [
        (0, {}), (7, dict(B=(0,.008,-.017,-3,-5,6), H=(-7,0,-6), L=(.148,-.127,.615), P=.45)),
        (12, dict(B=(.006,-.015,.003,10,-5,1), H=(5,-4,5), L=(.044,-.196,.720), P=1)),
        (17, dict(B=(.005,-.038,.009,14,-1,2), H=(-2,-4,4), L=(.076,-.264,.720), P=1)),
        (24, dict(B=(.005,-.020,.008,7,-2,3), H=(-3,-4,4), L=(.097,-.200,.657), P=1)),
        (34, {}),
    ],
    "HighFive": [
        (0, {}),
        (7, dict(B=(.018,.011,-.012,-6,-6,-8), H=(-5,1,-6), L=(.221,.015,.703), P=.75)),
        (13, dict(B=(.022,-.025,.025,13,-7,-14), H=(-7,-2,-5), L=(.178,-.232,.796), P=1)),
        (17, dict(B=(.020,-.022,.016,8,-6,-14), H=(-7,-2,-5), L=(.194,-.203,.764), P=1)),
        (24, dict(B=(.013,-.009,.010,5,-3,-8), L=(.181,-.108,.666), P=.85)),
        (34, {}),
    ],
    "Hug": [
        (0, {}),
        (8, dict(B=(0,-.009,.012,4,0,0), H=(3,0,-3), L=(.270,-.143,.588), R=(-.265,-.129,.585), P=1)),
        (18, dict(B=(0,-.034,-.014,16,1,6), H=(9,-4,-10), L=(.057,-.263,.552), R=(-.058,-.274,.575), P=1)),
        (29, dict(B=(0,-.040,-.016,15,4,8), H=(11,-3,-10), L=(.057,-.271,.564), R=(-.058,-.267,.576), P=1)),
        (40, dict(B=(.002,-.014,.006,6,0,0), L=(.246,-.089,.578), R=(-.239,-.096,.572), P=.76)),
        (51, {}),
    ],
    "Jump": [
        (0, {}),
        (6, dict(B=(0,.025,-.092,13,0,0),H=(11,0,0),L=(.238,.085,.437),R=(-.243,.072,.434),P=1)),
        (11, dict(B=(.003,.008,.118,-3,-2,0),H=(-6,0,0),L=(.184,-.130,.873),R=(-.175,-.090,.850),
                  FL=(.115,-.057,.218),FR=(-.113,-.028,.192),LR=(22,15),P=1)),
        (15, dict(B=(0,0,.222,-7,0,0),H=(-12,0,0),L=(.184,-.114,.997),R=(-.173,-.088,.958),
                  FL=(.111,-.109,.346),FR=(-.110,-.021,.385),LR=(18,29),P=1)),
        (21, dict(B=(0,-.017,-.081,16,0,0),H=(9,0,0),L=(.214,-.125,.560),R=(-.196,-.115,.562),P=1)),
        (27, dict(B=(0,.004,.008,-3,0,0),L=(.151,-.131,.559),P=.8)), (35, {}),
    ],
    "Like": [
        (0, {}), (5, dict(B=(.021,.006,-.021,5,-5,8),H=(6,0,-8),L=(.134,-.151,.582),P=.55)),
        (13, dict(B=(.020,-.020,.010,7,-5,-6),H=(-7,1,7),L=(.202,-.194,.694),P=1)),
        (20, dict(B=(.015,-.018,.008,8,-3,-4),H=(5,1,7),L=(.198,-.193,.687),P=1)),
        (28, dict(B=(.017,-.017,.013,4,-5,-4),H=(-8,1,7),L=(.201,-.205,.698),P=1)),
        (42, {}),
    ],
    "GiveFlower": [
        (0, {}), (8, dict(B=(.012,.011,-.024,3,-3,9),H=(6,6,-8),L=(.145,-.052,.441),P=.4)),
        (14, dict(B=(.010,-.015,.002,11,-4,2),H=(3,6,-1),L=(.090,-.149,.639),P=.8)),
        (21, dict(B=(.006,-.041,-.014,18,-1,-4),H=(12,5,2),L=(.080,-.258,.610),P=1)),
        (35, dict(B=(.006,-.035,-.011,14,-1,-2),H=(5,6,4),L=(.083,-.248,.609),P=1)),
        (45, {}),
    ],
}


def with_animation(rig, tracks, scene, key, open_frame=192):
    anim = rig.animation_data
    bones = rig.pose.bones
    scene.frame_set(1)
    idle_bases = {bone.name: bone.matrix_basis.copy() for bone in bones}
    idle = {bone.name: bone.matrix.copy() for bone in bones}
    rest = {bone.name: bone.bone.matrix_local.copy() for bone in bones}
    anchor = idle["Hand.R"].inverted() @ idle["Prop_Nom"]
    parked = Matrix.Translation((-.342,.064,0)) @ rest["Prop_Nom"].to_quaternion().to_matrix().to_4x4()
    trap = next(obj for obj in scene.objects if obj.type == "MESH" and obj.name == "Nom_Tre")
    prop_space = idle["Prop_Nom"].inverted() @ rig.matrix_world.inverted() @ trap.matrix_world
    parked.translation.z = .013 - min((parked @ prop_space @ Vector(corner)).z for corner in trap.bound_box)
    zero = (0,0,0)
    default = dict(B=(0,0,0,0,0,0), H=zero, P=0, LR=(0,0),
                   L=idle["Hand.L"].translation, R=idle["Hand.R"].translation,
                   FL=idle["Foot.L"].translation, FR=idle["Foot.R"].translation)
    all_tracks = list(anim.nla_tracks)
    for track in all_tracks:
        track.mute = True
    for bone in bones:
        bone.rotation_mode = "QUATERNION"
    variation = {"nam":1.0,"nu":.96,"ong":.89}[key]

    def ease(n):
        return n*n*(3-2*n)

    def channel(keys, frame, duration, name):
        t = frame/duration * keys[-1][0]
        for (a, ap), (b,bp) in zip(keys,keys[1:]):
            if t <= b:
                p,q = ap.get(name, default[name]), bp.get(name, default[name])
                v = ease((t-a)/(b-a))
                return (p+(q-p)*v) if name == "P" else tuple(x + (y-x)*v for x,y in zip(p,q))
        return keys[-1][1].get(name, default[name])

    def pose(p, q):
        return Matrix.Translation(p) @ q.to_matrix().to_4x4()

    def rotation(angles):
        return (Quaternion((0,0,1),math.radians(angles[2])) @ Quaternion((0,1,0),math.radians(angles[1]))
                @ Quaternion((1,0,0),math.radians(angles[0])))

    def aim(name, pos, target, reference):
        direction = reference @ Vector((0,1,0))
        bones[name].matrix = pose(pos, direction.rotation_difference((target-pos).normalized()) @ reference)
        bpy.context.view_layer.update()

    def solve(names, target, guide, end_rot):
        a,b,end = names
        joint = bones[a].head.copy()
        delta = target - joint
        if delta.length < .005:
            delta = Vector((0,-.005,0))
        length_a, length_b = bones[a].bone.length, bones[b].bone.length
        span = max(abs(length_a-length_b)+.0002, min(delta.length, length_a+length_b-.001))
        axis = delta.normalized()
        bend = guide - axis*guide.dot(axis)
        if bend.length < .01:
            bend = axis.cross(Vector((0,0,1)))
        part = (length_a**2 - length_b**2 + span**2) / (2*span)
        middle = joint + axis*part + bend.normalized()*math.sqrt(max(0,length_a**2-part*part))
        tip = joint + axis*span
        aim(a,joint,middle,idle[a].to_quaternion())
        aim(b,middle,tip,idle[b].to_quaternion())
        tail_rotation = end_rot(middle, tip)
        bones[end].matrix = pose(tip, tail_rotation)
        bpy.context.view_layer.update()

    ends = {}
    cursor = open_frame
    for clip, keys in POSES.items():
        action = bpy.data.actions.new(f"AN_{key}_{clip}")
        anim.action = action
        duration = keys[-1][0]
        previous = {}
        for frame in range(duration+1):
            scene.frame_set(frame+1)
            for bone in bones:
                bone.matrix_basis = idle_bases[bone.name]
            v = {name: channel(keys,frame,duration,name) for name in default}
            hip = v["B"]
            displacement = Vector(hip[:3])
            unusual = clip in {"Dizzy","KnockBack"}
            factor = 1 if unusual else variation
            body_rot = rotation(tuple(a*factor for a in hip[3:])) @ idle["Body"].to_quaternion()
            bones["Body"].matrix = pose(idle["Body"].translation+displacement*factor, body_rot)
            bpy.context.view_layer.update()
            head = bones["Head"]
            head.matrix = pose(head.head, rotation(v["H"]) @ head.matrix.to_quaternion())
            bpy.context.view_layer.update()
            for index,side in enumerate(("L","R")):
                sign = 1 if side=="L" else -1
                old_foot = idle["Foot."+side]
                target = old_foot.translation.lerp(Vector(v["F"+side]),factor)
                foot_angle = v["LR"][index]
                if hip != default["B"] or (target-old_foot.translation).length > 1e-5:
                    solve(tuple(n+"."+side for n in ("Thigh","Shin","Foot")),target,
                          Vector((.23*sign,-1, .42 if unusual else 0)),
                          lambda a,b,q=old_foot.to_quaternion(),f=foot_angle: rotation((f,0,0)) @ q)
                old_hand = idle["Hand."+side]
                target = old_hand.translation.lerp(Vector(v[side]),factor)
                def hand_rot(a,b,old=old_hand,sign=sign):
                    # Align the wrist with the forearm, but avoid a rigid straight hand at the peak.
                    q = old.to_quaternion()
                    local_y = q @ Vector((0,1,0))
                    line = (b-a).normalized()
                    rotated = local_y.rotation_difference(line) @ q
                    return rotated.slerp(q,.34 if sign>0 else .45)
                # Basket hand keeps the source pose when it has no independent cue.
                if (Vector(v[side])-old_hand.translation).length < 1e-5:
                    continue
                solve(tuple(n+"."+side for n in ("UpperArm","Forearm","Hand")),target,
                      Vector((sign*.75,.23,-1 if clip not in {"Jump","HighFive"} else -.58)), hand_rot)
            held = bones["Hand.R"].matrix @ anchor
            bones["Prop_Nom"].matrix = held.lerp(parked,v["P"])
            for bone in bones:
                q = bone.rotation_quaternion.copy()
                if bone.name in previous:
                    q.make_compatible(previous[bone.name])
                bone.rotation_quaternion = q
                previous[bone.name] = q.copy()
                bone.keyframe_insert(data_path="rotation_quaternion", frame=frame+1, group=bone.name)
                if bone.name in ("Body","Prop_Nom"):
                    bone.keyframe_insert(data_path="location", frame=frame+1, group=bone.name)
        anim.action = None
        track = anim.nla_tracks.new()
        track.name = clip
        strip = track.strips.new(clip,cursor,action)
        strip.extrapolation = "NOTHING"
        track.mute = True
        all_tracks.append(track)
        ends[clip] = (cursor,cursor+duration)
        cursor += duration + 12
    for track in all_tracks:
        track.mute = False
    scene.frame_set(1)
    return ends


def add_elder_posture(scene, rig, body):
    """Retain the planted feet and the grip while bending the upper torso."""
    upper_name = "UpperBack"
    rig.data.pose_position = "REST"
    scene.frame_set(1)
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    edit_bones = rig.data.edit_bones
    upper = edit_bones.new(upper_name)
    upper.head = (0, .018, .463)
    upper.tail = (0, .018, .621)
    upper.parent = edit_bones["Body"]
    for name in ("Head", "UpperArm.L", "UpperArm.R"):
        edit_bones[name].parent = upper
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.context.view_layer.update()

    def blend_torso(mesh):
        local = rig.matrix_world.inverted() @ mesh.matrix_world
        hips = mesh.vertex_groups.get("Body")
        if hips is None:
            hips = mesh.vertex_groups.new(name="Body")
            hips.add(list(range(len(mesh.data.vertices))), 1.0, "REPLACE")
        shoulder = mesh.vertex_groups.new(name=upper_name)
        for vertex in mesh.data.vertices:
            body_weight = next((g.weight for g in vertex.groups if g.group == hips.index), 0)
            height = (local @ vertex.co).z
            blend = min(1.0, max(0.0, (height - .438) / .147))
            amount = body_weight * blend * blend * (3 - 2 * blend)
            if amount > 0:
                hips.add([vertex.index], body_weight - amount, "REPLACE")
                shoulder.add([vertex.index], amount, "REPLACE")

    blend_torso(body)
    strap = next(obj for obj in scene.objects if obj.name == "Dây đeo giỏ")
    world = strap.matrix_world.copy()
    strap.parent = rig
    strap.parent_type = "OBJECT"
    strap.matrix_parent_inverse = Matrix.Identity(4)
    bpy.context.view_layer.update()
    strap.matrix_world = world
    deform = strap.modifiers.new("Theo lưng và vai", "ARMATURE")
    deform.object = rig
    bpy.context.view_layer.update()
    blend_torso(strap)

    rig.data.pose_position = "POSE"
    anim = rig.animation_data
    bones = rig.pose.bones
    upper = bones[upper_name]
    upper.rotation_mode = "QUATERNION"
    lateral = Vector((1, 0, 0))
    upper_axis = upper.bone.matrix_local.to_quaternion().inverted() @ lateral
    for name, (pitch, counter_pitch, sway) in {"Walk": (10, 5, 1.0), "Run": (7.5, 4, 1.1)}.items():
        track = anim.nla_tracks[name]
        strip = track.strips[0]
        start, scale = strip.frame_start, strip.scale
        count = round(strip.action_frame_end - strip.action_frame_start)
        samples = []
        for frame in range(count + 1):
            at = start + frame * scale
            scene.frame_set(math.floor(at), subframe=at % 1)
            samples.append((
                {bone.name: bone.matrix_basis.copy() for bone in bones},
                bones["Hand.R"].matrix.inverted() @ bones["Prop_Nom"].matrix,
                [bones[name].head.copy() for name in ("Foot.L", "Foot.R")],
            ))

        for clip_track in anim.nla_tracks:
            clip_track.mute = True
        action = bpy.data.actions.new(f"AN_ong_{name}_Khom_Lung")
        anim.action = action
        previous = {}
        for frame, (basis, grip, feet) in enumerate(samples):
            scene.frame_set(frame + 1)
            for bone in bones:
                bone.matrix_basis = basis[bone.name]
            cycle = math.cos(math.tau * 2 * frame / count)
            upper.rotation_quaternion = Quaternion(upper_axis, math.radians(pitch + sway * cycle))
            bpy.context.view_layer.update()
            head = bones["Head"]
            chin_up = Quaternion(lateral, math.radians(-counter_pitch))
            look = chin_up @ head.matrix.to_quaternion()
            head.matrix = Matrix.Translation(head.head) @ look.to_matrix().to_4x4()
            bones["Prop_Nom"].matrix = bones["Hand.R"].matrix @ grip
            bpy.context.view_layer.update()
            for foot, original in zip(("Foot.L", "Foot.R"), feet):
                if (bones[foot].head - original).length > .0002:
                    raise ValueError(f"{name}: the posture pass moved {foot} at frame {frame}")
            for bone in bones:
                q = bone.rotation_quaternion.copy()
                if bone.name in previous:
                    q.make_compatible(previous[bone.name])
                bone.rotation_quaternion = q
                previous[bone.name] = q.copy()
                bone.keyframe_insert(data_path="rotation_quaternion", frame=frame + 1, group=bone.name)
                if bone.name in ("Body", "Prop_Nom"):
                    bone.keyframe_insert(data_path="location", frame=frame + 1, group=bone.name)

        anim.action = None
        track.strips.remove(strip)
        replace = track.strips.new(name, int(start), action)
        replace.scale = scale
        replace.extrapolation = "NOTHING"
        for clip_track in anim.nla_tracks:
            clip_track.mute = False
        scene.frame_set(math.floor(start), subframe=start % 1)
        reference = {bone.name: bone.matrix.copy() for bone in bones}
        end = replace.frame_end
        scene.frame_set(math.floor(end), subframe=end % 1)
        for bone in bones:
            before = reference[bone.name]
            if (bone.matrix.translation - before.translation).length > .00045:
                raise ValueError(f"{name}: loop translation discontinuity on {bone.name}")
            if abs(bone.matrix.to_quaternion().dot(before.to_quaternion())) < .9998:
                raise ValueError(f"{name}: loop rotation discontinuity on {bone.name}")
        print(f"POSTURE {name}: {pitch:g}° upper back, {counter_pitch:g}° chin lift, original foot paths")
    scene.frame_set(1)
