"""Dựng mẫu Nữ tóc búi trong một scene Blender riêng."""

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Quaternion, Vector
from mathutils.bvhtree import BVHTree


OUT = Path(__file__).resolve().parent
PROJECT = OUT.parent
SOURCE = PROJECT / "Ao_Lang_Nhan_Vat" / "models" / "nam.blend"
FILE = "Chup_Ca_Nu_Toc_Bui"
TAU = math.tau
rigged = []


def collection(name, parent):
    result = bpy.data.collections.new(name)
    parent.children.link(result)
    return result


def color(rgb):
    return tuple((v / 255 / 12.92 if v <= 10 else ((v / 255 + .055) / 1.055) ** 2.4) for v in rgb)


def material(name, rgb, roughness=.72):
    mat = bpy.data.materials.new("MAT_" + name)
    mat.use_nodes = True
    mat.diffuse_color = (*color(rgb), 1)
    node = next(node for node in mat.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    node.inputs["Base Color"].default_value = mat.diffuse_color
    node.inputs["Roughness"].default_value = roughness
    return mat


def weld_normals(mesh):
    edit = bmesh.new()
    edit.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(edit, faces=list(edit.faces))
    edit.to_mesh(mesh)
    edit.free()


def mesh(name, points, faces, mat, target, bone=None, closed=True):
    data = bpy.data.meshes.new(name)
    data.from_pydata(points, [], faces)
    data.update()
    if closed:
        weld_normals(data)
    obj = bpy.data.objects.new(name, data)
    target.objects.link(obj)
    data.materials.append(mat)
    for poly in data.polygons:
        poly.use_smooth = True
    if bone is not None:
        rigged.append((obj, bone))
    return obj


def links(row_count, sides, caps=True):
    faces = []
    for i in range(row_count - 1):
        for j in range(sides):
            a = i * sides + j
            b = i * sides + (j + 1) % sides
            faces.append((a, b, b + sides, a + sides))
    if caps:
        faces.extend((tuple(reversed(range(sides))), tuple(range((row_count - 1) * sides, row_count * sides))))
    return faces


def signed_power(value, power):
    return math.copysign(abs(value) ** power, value)


def loft(name, rows, mat, target, bone=None, sides=32, axis="Z", shape=None):
    points = []
    for i, (height, cx, cy, rx, ry) in enumerate(rows):
        for j in range(sides):
            a = j * TAU / sides
            p = Vector((cx + rx * math.cos(a), cy + ry * math.sin(a), height))
            if shape is not None:
                p = shape(p, a, i)
            if axis == "X":
                p = Vector((p.z, p.x, p.y))
            points.append(p)
    return mesh(name, points, links(len(rows), sides), mat, target, bone)


def oval(name, center, sizes, mat, target, bone=None, turn=0, sides=20, rows=12, ribs=0):
    points = []
    q = Quaternion((0, 1, 0), turn)
    for row in range(rows + 1):
        polar = .018 + (math.pi - .036) * row / rows
        r = math.sin(polar)
        for side in range(sides):
            a = TAU * side / sides
            ripple = 1 + ribs * math.cos(7 * a + polar * .8) * r
            p = Vector((sizes[0] * r * math.cos(a) * ripple, sizes[1] * r * math.sin(a) * ripple,
                        sizes[2] * math.cos(polar)))
            points.append(q @ p + Vector(center))
    return mesh(name, points, links(rows + 1, sides), mat, target, bone)


def tube(name, points, radii, mat, target, bone=None, sides=8, depth=1):
    points = [Vector(p) for p in points]
    vertices = []
    for i, (p, radius) in enumerate(zip(points, radii)):
        forward = (points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]).normalized()
        across = forward.cross(Vector((0, 1, 0)))
        if across.length < .1:
            across = forward.cross(Vector((0, 0, 1)))
        across.normalize()
        normal = forward.cross(across)
        for j in range(sides):
            a = j * TAU / sides
            vertices.append(p + radius * (math.cos(a) * across + depth * math.sin(a) * normal))
    return mesh(name, vertices, links(len(points), sides), mat, target, bone)


def smooth_path(controls, segments=3):
    points = [Vector(p) for p in controls]
    result = []
    for i in range(len(points) - 1):
        a, b = points[max(i - 1, 0)], points[i]
        c, d = points[i + 1], points[min(i + 2, len(points) - 1)]
        for step in range(segments):
            t = step / segments
            result.append(.5 * ((2*b) + (c-a)*t + (2*a-5*b+4*c-d)*t*t + (3*b-a-3*c+d)*t**3))
    result.append(points[-1])
    return result


def swept(name, controls, radii, mat, target, bone=None, sides=8, depth=1, segments=3):
    path = smooth_path(controls, segments)
    widths = [max(.0001, r.x) for r in smooth_path([(radius, 0, 0) for radius in radii], segments)]
    return tube(name, path, widths, mat, target, bone, sides, depth)


def blend(a, b, t):
    return a + (b - a) * t


def smoothstep(lo, hi, n):
    t = min(1, max(0, (n - lo) / (hi - lo)))
    return t * t * (3 - 2 * t)


def make_face(target, mats):
    rows = [
        (.659, 0, -.017, .016, .030), (.667, 0, -.022, .051, .060),
        (.682, 0, -.021, .088, .084), (.701, 0, -.018, .118, .101),
        (.725, 0, -.014, .142, .117), (.750, 0, -.009, .155, .125),
        (.778, 0, -.006, .164, .127), (.806, 0, -.003, .168, .129),
        (.834, 0, .001, .166, .132), (.862, 0, .004, .158, .135),
        (.889, 0, .008, .145, .132), (.918, 0, .012, .116, .113),
        (.944, 0, .015, .071, .082), (.957, 0, .016, .021, .033),
    ]

    def contour(p, a, _):
        p.x = math.copysign(abs(p.x) ** .92, p.x) * .868
        frontal = max(0, -math.sin(a))
        nose = math.exp(-((p.x / .027) ** 2 + ((p.z - .758) / .020) ** 2))
        bridge = math.exp(-((p.x / .021) ** 2 + ((p.z - .785) / .030) ** 2))
        socket = math.exp(-(((abs(p.x) - .069) / .037) ** 2 + ((p.z - .794) / .036) ** 2))
        p.y += frontal**5 * (-.023 * nose - .006 * bridge + .006 * socket)
        return p

    rows = list(zip(*([p.x for p in smooth_path([(v, 0, 0) for v in column], 2)] for column in zip(*rows))))
    head = loft("SM_Khuon_Mat", rows, mats["skin"], target, "Head", 48, shape=contour)
    paint = head.data.color_attributes.new(name="COL_Skin", type="FLOAT_COLOR", domain="POINT")
    peach = Vector(color((242, 171, 123)))
    cheeks = Vector(color((240, 130, 113)))
    for vert in head.data.vertices:
        x, y, z = vert.co
        weight = smoothstep(.015, .120, -y)
        flush = math.exp(-(((abs(x) - .109) / .040)**2 + ((z - .745) / .031)**2))
        tint = peach.lerp(cheeks, weight * flush * .59)
        paint.data[vert.index].color = (*tint, 1)
    head_mat = mats["skin"].copy()
    head_mat.name = "MAT_Da_Mat_Ma_Hong"
    vertex_color = head_mat.node_tree.nodes.new("ShaderNodeVertexColor")
    vertex_color.layer_name = paint.name
    principled = next(n for n in head_mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    head_mat.node_tree.links.new(vertex_color.outputs["Color"], principled.inputs["Base Color"])
    head.data.materials[0] = head_mat

    surface = BVHTree.FromPolygons([v.co for v in head.data.vertices], [p.vertices[:] for p in head.data.polygons])

    def projected(x, z, relief):
        hit = surface.ray_cast(Vector((x, -1, z)), Vector((0, 1, 0)), 1.2)[0]
        return (x, (hit.y if hit is not None else -.12) - relief, z)

    def eye_point(s, theta, amount, depth):
        x = s * (.065 + amount * .0355 * math.cos(theta))
        z = .790 + amount * (.0275 * math.sin(theta) * (1 - .23 * abs(math.cos(theta))) + .004 * math.cos(theta))
        return projected(x, z, depth)

    def disc(name, cx, cz, width, height, mat, relief):
        sides = 28
        points = [projected(cx, cz, relief)]
        points.extend(projected(cx + width*math.cos(TAU*j/sides), cz + height*math.sin(TAU*j/sides), relief)
                      for j in range(sides))
        faces = [(0, j + 1, (j + 1) % sides + 1) for j in range(sides)]
        return mesh(name, points, faces, mat, target, "Head", closed=False)

    for sign, side in ((-1, "R"), (1, "L")):
        oval("SM_Tai." + side, (sign*.157, -.014, .755), (.033, .027, .043), mats["skin"], target, "Head",
             turn=sign*.20, sides=24)
        oval("SM_Long_Tai." + side, (sign*.169, -.033, .756), (.018, .010, .024), mats["ear"], target, "Head",
             turn=sign*.18, sides=16, rows=9)
        pts = [eye_point(sign, TAU*i/40, 1, .0040) for i in range(40)]
        mid = projected(sign*.065, .790, .007)
        inside = [eye_point(sign, TAU*i/40, .57, .009) for i in range(40)]
        pts.extend(inside)
        faces = links(2, 40, caps=False) + [(80, 40+i, 40+(i+1)%40) for i in range(40)]
        if sign < 0:
            faces = [face[::-1] for face in faces]
        mesh("SM_Long_Trang." + side, pts + [mid], faces, mats["white"], target, "Head", closed=False)
        px = sign*.0618
        disc("SM_Vien_Mong_Mat." + side, px, .7878, .0237, .0268, mats["eye_rim"], .0108)
        disc("SM_Mong_Mat." + side, px, .7871, .0209, .0242, mats["iris"], .0119)
        disc("SM_Dong_Tu." + side, px + .0009, .789, .0138, .0179, mats["pupil"], .0130)
        disc("SM_Anh_Mat_Lon." + side, px - .0076, .8011, .0053, .0061, mats["shine"], .0141)
        disc("SM_Anh_Mat_Nho." + side, px + .0075, .7800, .0024, .0028, mats["shine"], .0142)
        top = [eye_point(sign, math.pi*i/18, 1, .0075) for i in range(19)]
        radii = [.001 + .0036*math.sin(math.pi*i/18)**.56 for i in range(19)]
        tube("SM_Mi_Tren." + side, top, radii, mats["brow"], target, "Head", sides=8, depth=.62)
        wing = [projected(sign*x, z, .0055) for x,z in ((.094,.802),(.103,.798),(.109,.803))]
        swept("SM_Duoi_Mi." + side, wing, [.0029,.0025,.0008], mats["brow"], target, "Head", depth=.58)
        brow = [projected(sign*x, z, .0044) for x,z in ((.039,.842),(.053,.850),(.070,.853),(.088,.849),(.103,.840))]
        swept("SM_Long_May." + side, brow, [.0015,.0052,.0066,.0047,.0008], mats["brow"], target, "Head", depth=.56)

    mouth = [projected(x, z, .0032) for x,z in ((-.036,.725),(-.023,.719),(0,.716),(.022,.719),(.036,.725))]
    swept("SM_Mieng_Cuoi", mouth, [.0011,.0025,.0028,.0025,.0011], mats["mouth"], target, "Head", depth=.52)
    for s in (-1, 1):
        nostril = [projected(s*x,z,.0028) for x,z in ((.007,.749),(.012,.753),(.017,.752))]
        swept("SM_Canh_Mui", nostril, [.0006,.0019,.0007], mats["ear"], target, "Head", sides=6, depth=.48)

    loft("SM_Co", [(.601,0,.001,.043,.043),(.621,0,.001,.047,.047),(.651,0,-.003,.044,.044),
                   (.681,0,-.010,.051,.047),(.698,0,-.013,.045,.042)],
         mats["skin"], target, "Body", 28)


def make_hair(target, mats):
    rings, sides = 14, 52
    pts = []
    for row in range(rings + 1):
        for i in range(sides):
            angle = i * TAU / sides
            frontal = max(0, -math.sin(angle))
            phi = .022 + (1.60 + .54*(1-frontal) - .69*frontal**5) * row / rings
            ridge = 1 + .012 * math.cos(10*angle + .62*phi)
            pts.append((.184*math.cos(angle)*math.sin(phi)*ridge,
                        .014 + .155*math.sin(angle)*math.sin(phi)*ridge,
                        .811 + .164*math.cos(phi)))
    cap = mesh("SM_Toc_Mai_Va_Gay", pts, links(rings + 1, sides), mats["hair"], target, "Head")
    cap.data.materials.append(mats["hair_mid"])
    for polygon in cap.data.polygons:
        strip = polygon.index % sides
        if strip in {6, 7, 8, 26, 27, 28, 38, 39, 48, 49, 59, 60}:
            polygon.material_index = 1

    for s, label in ((-1,"R"),(1,"L")):
        lock = [(s*.009,-.103,.930),(s*.041,-.118,.900),(s*.085,-.126,.875),
                (s*.132,-.106,.842),(s*.157,-.074,.809),(s*.163,-.054,.763)]
        swept("SM_Mai_Re_Loi." + label, lock, [.002,.027,.033,.029,.019,.002],
              mats["hair"], target, "Head", sides=12, depth=.61)
        tone = [(s*.015,-.116,.925),(s*.053,-.141,.902),(s*.098,-.139,.873),
                (s*.137,-.119,.847),(s*.156,-.091,.819)]
        swept("SM_Nep_Toc_Mai." + label, tone, [.001,.010,.011,.009,.001], mats["hair_high"], target,
              "Head", sides=8, depth=.34)
        flow = [(s*.134,-.041,.797),(s*.152,-.033,.781),(s*.157,-.039,.754),(s*.144,-.049,.731)]
        swept("SM_Toc_Mai_Xuong." + label, flow, [.012,.013,.010,.001], mats["hair"], target, "Head", depth=.57)
    oval("SM_Bui_Toc_Thap", (.013,.149,.728), (.093,.074,.068), mats["hair"], target, "Head",
         turn=-.12, sides=32, rows=16, ribs=.050)
    for i in (-2, -1, 0, 1, 2):
        pts = []
        for j in range(7):
            t = j / 6
            z = .786 - .11*t
            x = .013 + i * .027 * (.79 + .24*math.sin(t*math.pi)) + .009*math.sin(t*TAU)
            shell = max(.02, 1 - ((x-.013)/.093)**2 - ((z-.728)/.068)**2)
            y = .149 + .074*math.sqrt(shell) + .0017
            pts.append((x,y,z))
        swept("SM_Nep_Bui_Toc", pts, [.0006,.0033,.0043,.0042,.0038,.0028,.0005],
              mats["hair_mid"], target, "Head", sides=7, depth=.61)


def make_body(target, mats):
    # Widen the skirt panels at the hips and open the placket at the hem.
    rows = [
        (.337,0,.003,.162,.096), (.340,0,.003,.164,.098),
        (.367,0,.004,.149,.091), (.407,0,.006,.126,.079), (.445,0,.007,.114,.074),
        (.474,0,.004,.122,.079), (.505,0,.001,.132,.087), (.535,0,.003,.148,.090),
        (.563,0,.006,.155,.087), (.587,0,.008,.142,.075),
        (.609,0,.008,.099,.064), (.629,0,.010,.054,.051), (.634,0,.010,.049,.047),
    ]

    def tunic_shape(p, theta, i):
        forward = max(0, -math.sin(theta))
        opening = max(0, 1 - i / 4) * math.exp(-(p.x / .021)**2) * forward**11
        neckline = max(0, (i - 9) / 3) * forward**11
        p.z += .044 * opening - .027 * neckline
        p.y += .005*math.cos(5*theta + .52*i) * (1 - .50*forward)
        return p

    tunic = loft("SM_Ao_Hong_Co_Dung", rows, mats["rose"], target, sides=52, shape=tunic_shape)
    tunic_parts = [tunic]
    torso = BVHTree.FromPolygons([v.co for v in tunic.data.vertices], [p.vertices[:] for p in tunic.data.polygons])

    def front_y(x, z, offset):
        p = torso.ray_cast(Vector((x,-1,z)), Vector((0,1,0)), 1.2)[0]
        return (p.y if p is not None else -.070) - offset

    neckline = [(-.009,-.054,.609),(-.034,-.043,.637),(-.049,-.005,.641),
                (-.033,.039,.641),(0,.051,.642),(.033,.039,.641),
                (.049,-.005,.641),(.034,-.043,.637),(.009,-.054,.609)]
    swept("SM_Co_Ao_Vien", neckline, [.005,.008,.008,.007,.007,.007,.008,.008,.005],
          mats["rose_edge"], target, "Body", sides=10, depth=.73)
    seam = [(0,front_y(0,z,.002),z) for z in (.607,.581,.551,.520,.489,.454,.421,.392,.380)]
    swept("SM_Nep_Ao_Giua", seam, [.0012,.0017,.0018,.0018,.002,.002,.0019,.0018,.0014], mats["rose_edge"], target,
          "Body", sides=6, depth=.48)
    for index,z in enumerate((.564,.501,.438), start=1):
        cord = [(x,front_y(x,z,offset),z+dz) for x,offset,dz in
                ((-.030,.003,0),(-.018,.006,.002),(0,.005,0),(.017,.005,0),(.029,.003,0))]
        swept(f"SM_Khuy_Day_{index}", cord, [.0048,.0066,.0058,.0060,.0048],
              mats["rose_high"], target, "Body", sides=8)
        for s in (-1,1):
            oval("SM_Dau_Khuy", (s*.027,front_y(s*.027,z,.004),z), (.009,.007,.009),
                 mats["rose_edge"], target, "Body", sides=12, rows=7)
    back = [(0,.061,.610),(0,.081,.568),(0,.097,.528),(0,.084,.477),
            (0,.077,.434),(0,.086,.388),(0,.100,.343)]
    swept("SM_Duong_May_Lung", back, [.0012,.0016,.0015,.0014,.0015,.0014,.0011],
          mats["rose_edge"], target, "Body", sides=6, depth=.59)

    for side, sign in (("R",-1),("L",1)):
        pant_weight = (f"Thigh.{side}", f"Shin.{side}", "Z", .195, .242)
        sleeve_weight = (f"Forearm.{side}", f"UpperArm.{side}", "X", .202, .243)
        pants_rows = [
            (.143,sign*.078,.005,.050,.054),(.158,sign*.080,.004,.064,.061),(.180,sign*.081,.003,.067,.063),
            (.211, sign*.083,.001,.069,.065),(.243,sign*.081,.005,.071,.069),
            (.286,sign*.080,.007,.077,.071),(.320,sign*.072,.004,.077,.069),
            (.344,sign*.066,.003,.073,.064),(.368,sign*.058,.003,.063,.058),
        ]

        def fabric(p, theta, i):
            p.y += .005*math.sin(4*theta + .79*i) * math.sin(math.pi * i/8)**2
            return p

        loft("SM_Quan_Xan." + side, pants_rows, mats["pants"], target, pant_weight, 32, shape=fabric)
        cuff_rows = [(.141,sign*.080,.003,.058,.058),(.146,sign*.080,.003,.065,.065),
                     (.157,sign*.080,.003,.067,.066),(.172,sign*.080,.004,.067,.066),
                     (.182,sign*.080,.003,.060,.061)]
        loft("SM_Gau_Quan." + side, cuff_rows, mats["pants_cuff"], target, f"Shin.{side}", 32)
        foot_rows = [
            (.003,sign*.079,-.035,.031,.061),(.009,sign*.080,-.039,.043,.076),
            (.020,sign*.080,-.037,.047,.082),(.034,sign*.080,-.033,.046,.077),
            (.051,sign*.080,-.021,.041,.065),(.064,sign*.078,-.009,.037,.053),
            (.080,sign*.078,.001,.034,.043),(.106,sign*.078,.004,.037,.042),
            (.133,sign*.079,.005,.044,.048),(.156,sign*.080,.005,.045,.049),
        ]
        loft("SM_Cang_Va_Ban_Chan." + side, foot_rows, mats["skin"], target,
             (f"Shin.{side}",f"Foot.{side}","Z",.047,.104), 28)
        for j, (delta, length, radius) in enumerate(((-.023,.017,.012),(-.005,.013,.009),
                                                    (.010,.008,.008),(.024,.003,.007))):
            oval("SM_Ngon_Chan_" + str(j+1) + "." + side, (sign*(.082+delta),-.108-length*.33,.021),
                 (radius,.018-length*.19,.017-j*.0016), mats["skin"], target, f"Foot.{side}", sides=12, rows=8)

        sleeve = [
            (sign*.080,.004,.563,.056,.042),(sign*.114,.005,.569,.061,.042),
            (sign*.138,.005,.576,.063,.046),(sign*.160,.003,.580,.060,.048),
            (sign*.194,.001,.582,.054,.045),
            (sign*.225,.001,.582,.051,.043),(sign*.245,-.002,.582,.044,.040),
            (sign*.256,-.002,.582,.042,.038),
        ]
        tunic_parts.append(loft("SM_Tay_Ao." + side, sleeve, mats["rose"], target, sides=26, axis="X"))
        cuff = [(sign*x,-.002,.581,yr,zr) for x,yr,zr in
                ((.220,.048,.042),(.226,.052,.045),(.240,.052,.045),(.253,.051,.043),(.259,.045,.038))]
        loft("SM_Gau_Tay_Ao." + side, cuff, mats["rose_high"], target, sleeve_weight, 28, axis="X")
        arm = [(sign*x,-.003,.582,rx,rz) for x,rx,rz in
               ((.217,.035,.034),(.251,.035,.033),(.268,.039,.030),(.295,.037,.027),
                (.326,.031,.023),(.351,.026,.019),(.365,.025,.017),(.378,.024,.015))]
        loft("SM_Cang_Tay." + side, arm, mats["skin"], target, f"Forearm.{side}", 24, axis="X")
        palm = [(sign*x,y,z,yr,zr) for x,y,z,yr,zr in
                ((.349,-.003,.582,.023,.017),(.365,-.004,.582,.028,.016),(.390,-.006,.580,.033,.015),
                 (.407,-.006,.579,.029,.013),(.417,-.006,.578,.023,.011))]
        loft("SM_Ban_Tay." + side, palm, mats["skin"], target, f"Hand.{side}", 24, axis="X")
        for finger, (y,end,radius) in enumerate(((-.022,.451,.0083),(-.006,.464,.0083),
                                               (.010,.457,.0078),(.025,.438,.0070))):
            phalanges = [(sign*.395,y,.580),(sign*.419,y-.001,.579),
                         (sign*(end-.005),y-.002,.577),(sign*end,y-.002,.578)]
            swept(f"SM_Ngon_Tay_{finger + 1}.{side}", phalanges, [radius,radius,radius*.68,.0007],
                  mats["skin"], target, f"Hand.{side}", sides=9)
        thumb = [(sign*.365,-.020,.579),(sign*.380,-.040,.571),(sign*.398,-.043,.569),(sign*.405,-.042,.570)]
        swept("SM_Ngon_Cai." + side, thumb, [.011,.011,.0080,.0008], mats["skin"], target,
              f"Hand.{side}", sides=10)

    bpy.ops.object.select_all(action="DESELECT")
    for part in tunic_parts:
        part.select_set(True)
    bpy.context.view_layer.objects.active = tunic
    bpy.ops.object.join()
    remesh = tunic.modifiers.new("Liền mặt vai áo", "REMESH")
    remesh.mode = "VOXEL"
    remesh.voxel_size = .005
    remesh.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=remesh.name)
    smooth = tunic.modifiers.new("Bo mềm chỗ tiếp giáp", "SMOOTH")
    smooth.factor = .60
    smooth.iterations = 4
    bpy.ops.object.modifier_apply(modifier=smooth.name)
    tunic.data.calc_loop_triangles()
    reduce = tunic.modifiers.new("Rút gọn áo", "DECIMATE")
    reduce.ratio = min(1, 3000 / len(tunic.data.loop_triangles))
    bpy.ops.object.modifier_apply(modifier=reduce.name)
    rigged.append((tunic, "Tunic"))


def create_rig(target):
    armature = bpy.data.armatures.new("ARM_Nu_Toc_Bui")
    rig = bpy.data.objects.new("ARM_Nu_Toc_Bui", armature)
    target.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    rig.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")

    def add(name, head, tail, parent=None, deform=True):
        bone = armature.edit_bones.new(name)
        bone.head, bone.tail = head, tail
        if parent is not None:
            bone.parent = armature.edit_bones[parent]
        bone.use_deform = deform

    add("Root", (0,0,0), (0,0,.343), deform=False)
    add("Body", (0,.010,.348), (0,.010,.595), "Root")
    add("Head", (0,.005,.654), (0,.012,.875), "Body")
    for side, s in (("L",1),("R",-1)):
        add(f"UpperArm.{side}", (s*.123,.003,.581), (s*.225,.000,.582), "Body")
        add(f"Forearm.{side}", (s*.225,.000,.582), (s*.354,-.003,.582), f"UpperArm.{side}")
        add(f"Hand.{side}", (s*.354,-.003,.582), (s*.432,-.005,.579), f"Forearm.{side}")
        add(f"Thigh.{side}", (s*.071,.008,.365), (s*.081,-.012,.231), "Body")
        add(f"Shin.{side}", (s*.081,-.012,.231), (s*.078,.004,.073), f"Thigh.{side}")
        add(f"Foot.{side}", (s*.078,.004,.073), (s*.080,-.102,.026), f"Shin.{side}")
    bpy.ops.object.mode_set(mode="OBJECT")
    rig.show_in_front = True
    armature.display_type = "STICK"
    return rig


def bind_rig(rig):
    for obj, bind in rigged:
        obj.parent = rig
        skin = obj.modifiers.new("Armature", "ARMATURE")
        skin.object = rig
        if bind == "Tunic":
            names = ("Body", "UpperArm.L", "UpperArm.R", "Forearm.L", "Forearm.R")
            groups = {name: obj.vertex_groups.new(name=name) for name in names}
            for v in obj.data.vertices:
                x, z = abs(v.co.x), v.co.z
                side = "L" if v.co.x >= 0 else "R"
                arm = smoothstep(.107,.166,x) * smoothstep(.494,.541,z)
                forearm = arm * smoothstep(.202,.243,x)
                weights = (("Body",1-arm),(f"UpperArm.{side}",arm-forearm),(f"Forearm.{side}",forearm))
                for name,value in weights:
                    if value > 0:
                        groups[name].add([v.index], value, "REPLACE")
            continue
        if isinstance(bind, str):
            primary = obj.vertex_groups.new(name=bind)
            primary.add(list(range(len(obj.data.vertices))), 1, "REPLACE")
            continue
        top, bottom, axis, lo, hi = bind
        upper = obj.vertex_groups.new(name=top)
        lower = obj.vertex_groups.new(name=bottom)
        for vertex in obj.data.vertices:
            p = vertex.co
            coverage = smoothstep(lo, hi, p.z if axis == "Z" else abs(p.x))
            if coverage > 0:
                upper.add([vertex.index], coverage, "REPLACE")
            if coverage < 1:
                lower.add([vertex.index], 1-coverage, "REPLACE")


HAT_PROFILE = [(.326,.0),(.298,.035),(.261,.076),(.219,.119),(.175,.163),
               (.131,.201),(.086,.236),(.048,.257),(.019,.273),(.003,.279)]


def make_hat(target, mats, rig):
    pivot = bpy.data.objects.new("Non_La", None)
    target.objects.link(pivot)
    pivot.empty_display_size = .035
    pivot.location = (0, .007, .880)
    pivot.rotation_mode = "QUATERNION"
    pivot.rotation_quaternion = Quaternion((1, 0, 0), -.164)
    sides = 60

    def rings(profile, phase=0):
        return [(r * math.cos(TAU*i/sides+phase), r * math.sin(TAU*i/sides+phase), z)
                for r,z in profile for i in range(sides)]

    outside = mesh("SM_Non_La_Mat_Ngoai", rings(HAT_PROFILE), links(len(HAT_PROFILE), sides, caps=False),
                   mats["hat"], target, closed=False)
    outside.parent = pivot
    outside.data.materials.append(mats["hat_warm"])
    outside.data.materials.append(mats["hat_light"])
    for poly in outside.data.polygons:
        segment = poly.index % sides
        poly.material_index = (1 if (segment//3) % 7 in (0,4) else 2 if (segment//3) % 7 == 2 else 0)
    inner_profile = [(r*.990, z-.008) for r,z in HAT_PROFILE]
    inner = mesh("SM_Non_La_Lop_Long", rings(inner_profile), [face[::-1] for face in links(len(inner_profile), sides, caps=False)],
                 mats["hat_inside"], target, closed=False)
    inner.parent = pivot
    rim_points = [(.326*math.cos(TAU*i/56), .326*math.sin(TAU*i/56), -.002) for i in range(57)]
    tube("SM_Vien_Non", rim_points, [.0055]*len(rim_points), mats["rim"], target, sides=7).parent = pivot
    top = oval("SM_Chat_Chan_Dinh_Non", (0,0,.277), (.012,.012,.0045), mats["rim"], target, sides=18, rows=8)
    top.parent = pivot
    for j in range(24):
        angle = TAU*j/24
        points = [(r*math.cos(angle),r*math.sin(angle),z+.0011) for r,z in HAT_PROFILE[::2]]
        tube("SM_Gan_La", points, [.0012]*len(points), mats["hat_grid"], target, sides=4).parent = pivot
    for index in (0,1,2,3,5,7):
        r,z = HAT_PROFILE[index]
        points = [(r*math.cos(TAU*j/44),r*math.sin(TAU*j/44),z+.00135) for j in range(45)]
        tube("SM_Vong_Lat_Ngoai", points, [.0014]*len(points), mats["hat_grid"], target, sides=4).parent = pivot
        if index not in (1,3,5,7):
            continue
        r,z = inner_profile[index]
        liner = [(r*math.cos(TAU*j/40),r*math.sin(TAU*j/40),z-.0012) for j in range(41)]
        tube("SM_Vong_Lat_Lot", liner, [.0011]*len(liner), mats["hat_grid_inner"], target, sides=4).parent = pivot

    bpy.context.view_layer.update()
    world = pivot.matrix_world.copy()
    pivot.parent = rig
    pivot.parent_type = "BONE"
    pivot.parent_bone = "Head"
    bpy.context.view_layer.update()
    pivot.matrix_world = world
    return pivot


def import_bamboo(target, mats):
    with bpy.data.libraries.load(str(SOURCE), link=False) as (source, dest):
        required = ("Nom_Tre", "Giỏ tre đeo hông")
        missing = set(required) - set(source.objects)
        if missing:
            raise ValueError(f"Missing bamboo components: {missing}")
        dest.objects = list(required)
    for reference, (name, dimensions, position, pivot) in zip(dest.objects, (
        ("Nom_Tre", (.448,.444,.337), (1.00,.020,.337), "TOP"),
        ("Gio_Tre", (.286,.278,.224), (.632,.005,0), "BOTTOM"),
    )):
        data = reference.data.copy()
        axes = list(zip(*(v.co[:] for v in data.vertices)))
        bounds = [(min(axis), max(axis)) for axis in axes]
        xyz = [(a+b)/2 for a,b in bounds]
        xyz[2] = bounds[2][1 if pivot == "TOP" else 0]
        for vertex in data.vertices:
            vertex.co = [(vertex.co[i]-xyz[i])*dimensions[i]/(bounds[i][1]-bounds[i][0]) for i in range(3)]
        # Preserve the woven geometry and its existing palette from the pond project.
        prop = bpy.data.objects.new(name, data)
        target.objects.link(prop)
        prop.location = position
        bpy.data.objects.remove(reference, do_unlink=True)
        bpy.context.view_layer.objects.active = prop
        reduce = prop.modifiers.new("Tối ưu lưới tre", "DECIMATE")
        reduce.ratio = .67 if name == "Nom_Tre" else .60
        bpy.ops.object.modifier_apply(modifier=reduce.name)
        prop.data.validate(verbose=False, clean_customdata=False)
        if name == "Gio_Tre":
            strap_points = [(-.109,.020,.188),(-.152,.002,.253),(-.150,-.060,.341),
                            (-.117,-.100,.386),(-.042,-.110,.388),(.049,-.080,.345),
                            (.112,-.035,.265),(.118,.014,.196)]
            strap = swept("SM_Quai_Gio_Tre", strap_points, [.0085]*len(strap_points),
                          mats["rim"], target, sides=9)
            strap.parent = prop
        else:
            peg = loft("SM_Can_Cam_Nom", [(-.026,0,0,.016,.016),(-.013,0,0,.017,.016),
                       (.016,0,0,.016,.015),(.027,0,0,.019,.017),(.035,0,0,.018,.016)],
                       mats["rim"], target, sides=20)
            peg.parent = prop
    for obj in tuple(target.objects):
        if obj.type == "MESH" and obj.name in {"Nom_Tre", "Gio_Tre"}:
            obj.data.calc_loop_triangles()
    return list(target.objects)


def colors():
    palette = {
        "skin": ((242,172,124),.51), "ear": ((210,111,82),.59), "mouth": ((111,47,36),.62),
        "brow": ((47,27,23),.69), "white": ((255,244,224),.46), "shine": ((255,250,237),.36),
        "iris": ((123,69,36),.52), "pupil": ((45,23,18),.60), "eye_rim": ((65,35,26),.51),
        "hair": ((55,35,30),.63), "hair_mid": ((63,42,34),.65), "hair_high": ((71,48,40),.68),
        "rose": ((184,101,95),.78), "rose_edge": ((153,77,73),.75), "rose_high": ((195,110,101),.77),
        "pants": ((85,58,47),.78), "pants_cuff": ((106,73,57),.79),
        "hat": ((240,186,109),.70), "hat_warm": ((230,171,95),.72), "hat_light": ((247,196,124),.72),
        "hat_inside": ((179,116,60),.78), "hat_grid": ((207,147,78),.70),
        "hat_grid_inner": ((157,97,49),.78), "rim": ((214,151,75),.70),
    }
    return {name: material(name,rgb,roughness) for name,(rgb,roughness) in palette.items()}


def camera(scene, target, name, at, direction, width):
    data = bpy.data.cameras.new(name)
    obj = bpy.data.objects.new(name, data)
    target.objects.link(obj)
    focus = Vector(at)
    obj.location = focus + Vector(direction).normalized() * 3
    obj.rotation_euler = (focus - obj.location).to_track_quat("-Z", "Y").to_euler()
    data.type = "ORTHO"
    data.ortho_scale = width
    data.lens = 62
    scene.camera = obj
    return obj


def studio(scene, target):
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 22
    scene.cycles.use_denoising = True
    scene.render.film_transparent = True
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_x = scene.render.resolution_y = 620
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "AgX"
    try:
        scene.view_settings.look = "AgX - Medium High Contrast"
    except TypeError:
        pass
    scene.view_settings.exposure = .25
    scene.world = bpy.data.worlds.new("WORLD_Studio_Ao_Lang")
    scene.world.use_nodes = True
    bg = next(node for node in scene.world.node_tree.nodes if node.type == "BACKGROUND")
    bg.inputs["Color"].default_value = (.36,.39,.46,1)
    bg.inputs["Strength"].default_value = .54
    for name, loc, strength, tint, size in (
        ("LGT_Key", (-2.6,-3.0,4.8), 380, (1,.86,.71), 3.1),
        ("LGT_Fill", (3.1,-2.0,2.9), 235, (.78,.87,1), 2.7),
        ("LGT_Rim", (1.4,2.7,3.3), 490, (1,.87,.66), 2.6),
    ):
        data = bpy.data.lights.new(name, "AREA")
        obj = bpy.data.objects.new(name,data)
        target.objects.link(obj)
        obj.location = loc
        obj.rotation_euler = (Vector((0,0,.60))-obj.location).to_track_quat("-Z","Y").to_euler()
        data.energy, data.color, data.shape, data.size = strength, tint, "DISK", size


def build_scene():
    scene = bpy.data.scenes.new("Chụp Cá · Nữ áo hồng tóc búi")
    bpy.context.window.scene = scene
    asset = collection("COL_Nu_Toc_Bui", scene.collection)
    skin = collection("COL_Trang_Phục_Va_Da", asset)
    face = collection("COL_Khuon_Mat", asset)
    hair = collection("COL_Toc_Bui", asset)
    hat = collection("COL_Non_La", asset)
    bamboo = collection("COL_Gio_Tre_Va_Nom", asset)
    rig_collection = collection("COL_Rig", asset)
    studio_collection = collection("COL_Studio", scene.collection)
    angles = {
        "truoc": (0,-1,.079), "ba_phan_tu_truoc": (1,-1,.115), "nghieng": (1,0,.02),
        "ba_phan_tu_sau": (1,1,.105), "sau": (0,1,.06),
    }
    cameras = {key: camera(scene,studio_collection,"CAM_"+key,(0,0,.570),direction,1.27)
               for key,direction in angles.items()}
    cameras["phu_kien"] = camera(scene, studio_collection, "CAM_phu_kien", (.74,0,.49), (1.0,-2,1.08), 1.33)
    cameras["chan_dung"] = camera(scene, studio_collection, "CAM_chan_dung", (0,-.01,.833), (.46,-1,.16), .70)
    mats = colors()
    make_body(skin, mats)
    make_face(face, mats)
    make_hair(hair, mats)
    rig = create_rig(rig_collection)
    bind_rig(rig)
    hat_pivot = make_hat(hat, mats, rig)
    accessories = import_bamboo(bamboo, mats)
    studio(scene, studio_collection)
    scene.camera = cameras["ba_phan_tu_truoc"]
    scene.unit_settings.system = "METRIC"
    scene["Nguon"] = "Concept Nữ áo hồng, 5 góc. Model T-pose, rig cơ bản."
    scene["Huong"] = "Blender -Y là hướng trước, Z là trục đứng, gốc dưới chân."
    scene["Trang thai"] = "T-pose. Nón gắn xương Head, giỏ và nơm là hai vật thể rời."
    bpy.ops.object.select_all(action="DESELECT")
    for screen in (bpy.context.window.screen,):
        for area in screen.areas:
            if area.type == "VIEW_3D":
                view = area.spaces.active
                view.shading.color_type = "MATERIAL"
                view.overlay.show_overlays = False
                view.region_3d.view_distance = 1.83
                view.region_3d.view_location = Vector((0,0,.57))
                view.region_3d.view_rotation = scene.camera.rotation_euler.to_quaternion()
                view.region_3d.view_perspective = "ORTHO"
    return scene, asset, rig, hat_pivot, accessories, cameras


def export_game(scene, asset, rig):
    # Merge only the delivery copy so the .blend keeps the sculpted parts editable.
    delivery = bpy.data.scenes.new("GLB_TPose")
    copies = {}
    for original in asset.all_objects:
        obj = original.copy()
        if original.data is not None:
            obj.data = original.data.copy()
        delivery.collection.objects.link(obj)
        copies[original] = obj
    bpy.context.window.scene = delivery
    try:
        for original, obj in copies.items():
            if original.parent in copies:
                obj.parent = copies[original.parent]
            for mod in obj.modifiers:
                if mod.type == "ARMATURE":
                    mod.object = copies[rig]
        bpy.context.view_layer.update()
        ratios = {"COL_Trang": .61, "COL_Khuon": .80, "COL_Toc": .64, "COL_Non": .66}
        for original, obj in copies.items():
            if obj.type != "MESH":
                continue
            ratio = next((r for prefix,r in ratios.items() if original.users_collection[0].name.startswith(prefix)), 1)
            if ratio < 1:
                bpy.context.view_layer.objects.active = obj
                simp = obj.modifiers.new("Tối ưu GLB", "DECIMATE")
                simp.ratio = ratio
                simp.use_collapse_triangulate = True
                obj.modifiers.move(len(obj.modifiers)-1, 0)
                bpy.ops.object.modifier_apply(modifier=simp.name)
            obj.data.validate(verbose=False, clean_customdata=False)

        def merge(parts, name):
            bpy.ops.object.select_all(action="DESELECT")
            for obj in parts:
                obj.select_set(True)
            bpy.context.view_layer.objects.active = parts[0]
            bpy.ops.object.join()
            bpy.context.object.name = name

        mesh_objects = list(delivery.objects)
        character = [obj for obj in mesh_objects if obj.type == "MESH" and any(m.type == "ARMATURE" for m in obj.modifiers)]
        merge(character, "SM_Nu_Toc_Bui")
        for item in ("Non_La","Gio_Tre","Nom_Tre"):
            parent = next(o for original,o in copies.items() if original.name.split(".", 1)[0] == item)
            children = [obj for obj in parent.children if obj.type == "MESH"]
            if parent.type == "EMPTY":
                merge(children, "SM_Non_La")
            elif children:
                merge([parent, *children], item)

        triangles = 0
        for obj in delivery.objects:
            obj.select_set(True)
            if obj.type == "MESH":
                obj.data.calc_loop_triangles()
                triangles += len(obj.data.loop_triangles)
        bpy.ops.export_scene.gltf(filepath=str(OUT / (FILE + ".glb")), export_format="GLB",
                                 use_selection=True, use_active_scene=True, export_animations=False, export_apply=True)
        return triangles
    finally:
        bpy.context.window.scene = scene
        for obj in list(delivery.objects):
            bpy.data.objects.remove(obj, do_unlink=True)
        bpy.data.scenes.remove(delivery)


def export_assets(scene, asset, rig):
    report = {"objects": len(asset.all_objects), "triangles": {}, "deform_bones": 0,
              "unweighted_vertices": 0, "external_textures": []}
    for obj in asset.all_objects:
        if obj.type == "MESH":
            obj.data.calc_loop_triangles()
            key = obj.users_collection[0].name
            report["triangles"][key] = report["triangles"].get(key, 0) + len(obj.data.loop_triangles)
            if obj.vertex_groups:
                report["unweighted_vertices"] += sum(not v.groups for v in obj.data.vertices)
    report["deform_bones"] = sum(b.use_deform for b in rig.data.bones)
    report["total_triangles"] = sum(report["triangles"].values())
    if report["unweighted_vertices"]:
        raise ValueError("Unweighted skin vertices")
    report["glb_triangles"] = export_game(scene, asset, rig)
    report["external_textures"] = [im.name for im in bpy.data.images if im.users
                                   and im.source == "FILE" and im.filepath and not im.packed_file]
    (OUT / "Thong_So_Xuat.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    bpy.data.libraries.write(str(OUT / (FILE + ".blend")), {scene}, fake_user=True, compress=True)
    print(report)


def render_views(scene, hat, accessories, cameras, keys):
    out = OUT / "goc_nhin"
    out.mkdir(exist_ok=True)
    initial = scene.camera
    original_location = hat.location.copy()
    original_parent = hat.parent
    original_world = hat.matrix_world.copy()
    # Reference framing presents the hat separately above the basket and trap.
    for key in keys:
        accessory_view = key == "phu_kien"
        for obj in scene.objects:
            if obj.type == "MESH":
                belongs_to_hat = obj.parent == hat
                obj.hide_render = (not (belongs_to_hat or obj in accessories)) if accessory_view else (obj in accessories)
        if accessory_view:
            hat.parent = None
            hat.location = (.801,.022,.635)
            hat.rotation_quaternion = Quaternion((1,0,0),-.73)
        scene.camera = cameras[key]
        scene.render.filepath = str(out / (key + ".png"))
        bpy.ops.render.render(write_still=True)
        if accessory_view:
            hat.parent = original_parent
            hat.parent_type = "BONE"
            hat.parent_bone = "Head"
            bpy.context.view_layer.update()
            hat.matrix_world = original_world
            hat.location = original_location
    for obj in scene.objects:
        if obj.type == "MESH":
            obj.hide_render = False
    scene.camera = initial


if __name__ == "__main__":
    scene, asset, rig, hat, accessories, cameras = build_scene()
    export_assets(scene, asset, rig)
    if "--" in sys.argv and "render" in sys.argv[sys.argv.index("--")+1:]:
        render_views(scene, hat, accessories, cameras, cameras.keys())
