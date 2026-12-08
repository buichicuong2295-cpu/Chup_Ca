"""Build independent character meshes and retarget the existing Ao Làng clips."""

import math
import sys
import tempfile
from pathlib import Path

import bpy
from mathutils import Matrix, Quaternion, Vector
from mathutils.bvhtree import BVHTree

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "Model_3D_Nhan_Vat_Nu_Toc_Bui"))
import dung_model as art
from chuyen_hoat_anh_nu_toc_bui import main as retarget_game
from dung_nhan_vat import VARIANTS, build, reduce_mesh


def female_base():
    scene, _, rig, _, _, _ = art.build_scene()
    hair = bpy.data.collections["COL_Toc_Bui"]
    hair.name = "COL_Toc_Bim"
    for obj in tuple(hair.objects):
        if obj.name.startswith(("SM_Bui_Toc_Thap", "SM_Nep_Bui_Toc")):
            bpy.data.objects.remove(obj, do_unlink=True)
    art.rigged.clear()
    dark = art.material("Bim_Toc", (58, 32, 27))
    light = art.material("Nep_Bim_Toc", (87, 53, 40))
    tie = art.material("Day_Buoc_Toc_Hong", (184, 69, 83))
    blueshadow = art.material("Bim_Toc_Bong", (43, 24, 22))
    art.swept("SM_Bim_Goc", [(0,.113,.78),(.019,.162,.724),(.044,.175,.682),(.061,.171,.631)],
              [.036,.041,.036,.025], dark, hair, "Head", sides=14)
    for index in range(6):
        z = .654 - index*.027
        x = .060 + .015*math.sin(index*.52)
        scale = 1 - .065*index
        for side in (-1,1):
            art.oval(f"SM_Bim_Toc_{index}_{side}", (x+side*.014*scale,.169+(z-.65)*.16,z+side*.006),
                     (.022*scale,.025*scale,.024*scale), dark if side==1 else light,
                     hair,"Head", turn=side*.46,sides=14,rows=9)
    art.oval("SM_Day_Buoc_Toc", (.067,.144,.497), (.023,.021,.013), tie,hair,"Head",sides=18,rows=9)
    art.swept("SM_Duoi_Bim",[(.068,.143,.490),(.065,.135,.464),(.045,.129,.441)],
              [.019,.017,.001],blueshadow,hair,"Head",sides=12)
    art.bind_rig(rig)
    scene["Nguon"] = "Nữ áo hồng, khuôn mặt và áo riêng, tóc bím sau nón."
    return scene


def elder_face(face, hair, mats):
    profile = [(.667,-.058,.037,.032),(.682,-.057,.072,.057),(.704,-.049,.102,.080),
               (.730,-.039,.128,.091),(.761,-.033,.153,.110),(.796,-.025,.163,.118),
               (.832,-.008,.159,.125),(.867,.006,.150,.125),(.901,.017,.122,.116),
               (.931,.026,.088,.087),(.946,.030,.037,.046),(.951,.033,.009,.014)]
    rows = [(z,0,y,rx,ry) for z,y,rx,ry in profile]
    rows = list(zip(*([p.x for p in art.smooth_path([(value,0,0) for value in column], 2)]
                      for column in zip(*rows))))

    def contours(point, angle, _row):
        front = max(0,-math.sin(angle)) ** 5
        cheek = math.exp(-((abs(point.x)-.090)/.041)**2-((point.z-.765)/.037)**2)
        socket = math.exp(-((abs(point.x)-.064)/.050)**2-((point.z-.801)/.025)**2)
        nose = math.exp(-(point.x/.028)**2-((point.z-.786)/.052)**2)
        point.y += front * (.016*socket - .013*cheek - .021*nose)
        return point

    head = art.loft("SM_Ong_Dau_Ma_Cao",rows,mats["skin"],face,"Head",44,shape=contours)
    skin = head.data.color_attributes.new(name="COL_Da_Mat",type="FLOAT_COLOR",domain="POINT")
    warm, flush = [Vector(art.color(rgb)) for rgb in ((226,154,104),(192,99,73))]
    shaded_skin = mats["skin"].copy()
    shaded_skin.name = "MAT_Ong_Da_Ma_Ap"
    tint = shaded_skin.node_tree.nodes.new("ShaderNodeVertexColor")
    tint.layer_name = skin.name
    shader = next(node for node in shaded_skin.node_tree.nodes if node.type == "BSDF_PRINCIPLED")
    shaded_skin.node_tree.links.new(tint.outputs["Color"], shader.inputs["Base Color"])
    head.data.materials[0] = shaded_skin
    for vertex in head.data.vertices:
        x,y,z = vertex.co
        blush = art.smoothstep(.04,.13,-y)*math.exp(-((abs(x)-.087)/.061)**2-((z-.755)/.055)**2)
        skin.data[vertex.index].color = (*warm.lerp(flush,.45*blush),1)

    surface = BVHTree.FromPolygons([v.co for v in head.data.vertices],[p.vertices[:] for p in head.data.polygons])

    def surface_path(points, relief):
        result = []
        for x,z in points:
            p = surface.ray_cast(Vector((x,-1,z)),Vector((0,1,0)),1.3)[0]
            result.append((x,(p.y if p is not None else -.119)-relief,z))
        return result

    for sign,label in ((-1,"R"),(1,"L")):
        art.oval("SM_Tai_Ong."+label,(sign*.151,-.032,.773),(.036,.026,.048),mats["skin"],face,"Head",turn=sign*.19)
        art.oval("SM_Long_Tai_Ong."+label,(sign*.167,-.051,.774),(.019,.011,.029),mats["ear"],face,"Head",sides=14)
        eye = surface_path([(sign*x,z) for x,z in ((.035,.792),(.052,.802),(.068,.803),(.086,.799),(.100,.790))],.003)
        art.swept("SM_Mat_Cuoi."+label,eye,[.0009,.0050,.0064,.0047,.001],mats["ink"],face,"Head",sides=10,depth=.58)
        art.oval("SM_Go_Ma."+label,(sign*.102,-.118,.759),(.036,.022,.022),mats["cheek"],face,"Head",turn=sign*.15,sides=20)
        brow = surface_path([(sign*x,z) for x,z in ((.028,.826),(.047,.837),(.070,.837),(.091,.830),(.108,.822))],.008)
        art.swept("SM_May_Bac_Day."+label,brow,[.004,.010,.012,.010,.001],mats["silver"],hair,"Head",sides=12,depth=.73)
        for wrinkle in (
            [(sign*.088,.785),(sign*.106,.783),(sign*.118,.779)],
            [(sign*.103,.790),(sign*.115,.791),(sign*.126,.785)],
        ):
            art.swept("SM_Nep_Cuoi."+label,surface_path(wrinkle,.002),[.0007,.0018,.0005],
                      mats["ear"],face,"Head",sides=6)
        temple = [(sign*.103,.031,.899),(sign*.147,.024,.858),(sign*.155,-.004,.826),(sign*.149,-.025,.801)]
        art.swept("SM_Toc_Mai_Bac."+label,temple,[.015,.040,.032,.004],mats["silver"],hair,"Head",sides=13,depth=.73)
        whisker = [(sign*.012,-.177,.730),(sign*.036,-.176,.731),(sign*.062,-.161,.720),
                   (sign*.087,-.146,.714),(sign*.101,-.138,.722)]
        art.swept("SM_Ria_Bac."+label,whisker,[.008,.018,.016,.010,.001],mats["silver"],hair,"Head",sides=14,depth=.78)

    art.oval("SM_Mui_Ong",(0,-.154,.758),(.036,.045,.035),mats["cheek"],face,"Head",sides=25,rows=15)
    art.swept("SM_Mieng_Mim",[(-.033,-.147,.709),(0,-.154,.703),(.034,-.145,.710)],
              [.0011,.004,.0011],mats["ink"],face,"Head",sides=9)
    art.oval("SM_Toc_Bac_Sau_Gay",(0,.064,.844),(.153,.123,.123),mats["silver_shadow"],hair,"Head",sides=32,rows=16,ribs=.035)
    for index, x in enumerate((-.066,-.041,0,.040,.065)):
        long = 1 - abs(x)*4
        points = [(x,-.124,.707),(x*.92,-.142,.680),(x*.67,-.137,.652),
                  (x*.43,-.123,.704-.127*long)]
        art.swept(f"SM_Chom_Rau_{index}",points,[.024,.030,.020,.001],
                  mats["silver"] if index in (1,2,3) else mats["silver_shadow"],hair,"Head",sides=12,depth=.70)
    art.loft("SM_Co_Ong",[(.584,0,-.010,.053,.047),(.617,0,-.017,.054,.051),
                           (.654,0,-.029,.045,.042),(.692,0,-.046,.047,.046)],
             mats["skin"],face,"UpperBack",28)


def elder_clothes(skin, mats):
    rows = [(.328,0,.018,.151,.099),(.342,0,.023,.164,.103),(.380,0,.029,.168,.116),
            (.425,0,.035,.159,.119),(.471,0,.036,.151,.112),(.517,0,.026,.147,.103),
            (.550,0,.019,.156,.092),(.575,0,.011,.150,.079),(.598,0,-.003,.102,.066),
            (.619,0,-.014,.060,.060)]

    def tunic_shape(point, angle, row):
        point.y += .004 * math.cos(5*angle + .63*row)
        if row < 2:
            point.z += .029 * math.exp(-((point.x+.039)/.027)**2)*max(0,-math.sin(angle))**9
        return point

    tunic = art.loft("SM_Ao_Xanh_Vai_Xuoi", rows,mats["olive"],skin,sides=48,shape=tunic_shape)
    torso = BVHTree.FromPolygons([v.co for v in tunic.data.vertices],[p.vertices[:] for p in tunic.data.polygons])

    def front(x,z,lift=.005):
        hit=torso.ray_cast(Vector((x,-1,z)),Vector((0,1,0)),1.2)[0]
        return (x,(hit.y if hit is not None else -.073)-lift,z)

    wrap = [front(x,z) for x,z in ((.040,.609),(.010,.590),(-.034,.554),(-.059,.520),
                                     (-.075,.477),(-.076,.442),(-.076,.401),(-.073,.361))]
    art.swept("SM_Nep_Ao_Vat_Cheo",wrap,[.008,.009,.010,.010,.008,.007,.006,.003],mats["trim"],skin,"Body",sides=9)
    collar = [(x,y,z) for x,y,z in ((-.045,-.053,.596),(-.061,-.010,.624),(-.036,.032,.631),
              (0,.044,.631),(.038,.031,.627),(.056,-.013,.617),(.054,-.055,.598),(.040,-.071,.589))]
    art.swept("SM_Co_Ao_Gap",collar,[.004,.012,.013,.014,.014,.013,.011,.004],mats["trim"],skin,"UpperBack",sides=10)
    for x,z in ((-.050,.522),(-.069,.471)):
        art.oval("SM_Khuy_Go",front(x,z,.009),(.014,.009,.011),mats["wood"],skin,"Body",turn=.20,sides=14,rows=9)
    belt_rows = [(z,0,.029,rx,ry) for z,rx,ry in ((.399,.165,.114),(.406,.170,.121),(.427,.166,.122),(.435,.162,.116))]
    art.loft("SM_That_Lung_Rong",belt_rows,mats["sash"],skin,"Body",48)
    art.oval("SM_Nut_Dai_Lung",(-.089,-.079,.416),(.026,.014,.018),mats["trim"],skin,"Body",sides=18)

    shells = [tunic]
    for side,sign in (("R",-1),("L",1)):
        sleeve = [(sign*x,y,z,ry,rz) for x,y,z,ry,rz in (
            (.085,.018,.547,.069,.060),(.117,.016,.551,.071,.063),(.152,.011,.558,.071,.063),
            (.185,.006,.570,.065,.056),(.219,.002,.577,.058,.051),(.251,.000,.581,.053,.046),
            (.266,-.002,.582,.051,.042))]
        shells.append(art.loft("SM_Tay_Ao_Ong."+side,sleeve,mats["olive"],skin,sides=30,axis="X"))
        cuff = [(sign*x,-.001,.582,ry,rz) for x,ry,rz in ((.237,.054,.047),(.243,.061,.051),(.264,.060,.050),(.275,.051,.044))]
        arm_weights = (f"Forearm.{side}",f"UpperArm.{side}","X",.206,.252)
        art.loft("SM_Tay_Ao_Xan."+side,cuff,mats["trim"],skin,arm_weights,28,axis="X")
        arm = [(sign*x,-.003,.581,ry,rz) for x,ry,rz in ((.249,.035,.033),(.267,.041,.038),(.292,.042,.033),
                                                        (.323,.035,.026),(.349,.029,.020),(.373,.027,.018))]
        art.loft("SM_Cang_Tay_Ong."+side,arm,mats["skin"],skin,f"Forearm.{side}",24,axis="X")
        art.oval("SM_Ban_Tay_Ong."+side,(sign*.387,-.007,.577),(.048,.036,.024),mats["skin"],skin,f"Hand.{side}",sides=22)
        for finger,y in enumerate((-.026,-.010,.008,.024)):
            end = .448-.006*abs(finger-1)
            art.swept("SM_Ngon_Tay_Ong."+side,[(sign*.406,y,.579),(sign*end,y,.572),(sign*(end-.007),y,.555)],
                      [.011,.010,.003],mats["skin"],skin,f"Hand.{side}",sides=9)
        art.swept("SM_Ngon_Cai_Ong."+side,[(sign*.374,-.024,.582),(sign*.391,-.047,.574),(sign*.411,-.046,.561)],
                  [.012,.013,.004],mats["skin"],skin,f"Hand.{side}",sides=10)
        leg = [(z,sign*x,y,rx,ry) for z,x,y,rx,ry in ((.128,.078,.003,.057,.050),(.144,.079,.002,.066,.058),
               (.177,.082,.004,.073,.063),(.213,.084,.003,.072,.071),(.259,.082,.009,.077,.074),
               (.304,.077,.012,.087,.078),(.346,.066,.013,.080,.070),(.374,.062,.009,.072,.062))]
        art.loft("SM_Quan_Ong."+side,leg,mats["pants"],skin,(f"Thigh.{side}",f"Shin.{side}","Z",.193,.249),32)
        rolled = [(z,sign*.079,.003,rx,ry) for z,rx,ry in ((.132,.062,.053),(.136,.071,.062),(.162,.071,.064),(.177,.064,.057))]
        art.loft("SM_Quan_Xan_Ong."+side,rolled,mats["pants_cuff"],skin,f"Shin.{side}",32)
        foot = [(z,sign*.079,y,rx,ry) for z,y,rx,ry in ((.004,-.033,.037,.066),(.013,-.039,.054,.082),(.025,-.037,.054,.083),
                (.045,-.025,.048,.068),(.068,-.005,.037,.050),(.092,.004,.038,.045),(.135,.005,.048,.050),(.153,.005,.050,.052))]
        art.loft("SM_Chan_Tran_Ong."+side,foot,mats["skin"],skin,(f"Shin.{side}",f"Foot.{side}","Z",.047,.104),28)
        for digit,x in enumerate((-.027,-.006,.012,.029)):
            art.oval("SM_Ngon_Chan_Ong."+side,(sign*(.079+x),-.115+digit*.004,.021),
                     (.012-digit*.001,.020-digit*.0016,.016),mats["skin"],skin,f"Foot.{side}",sides=12,rows=8)

    bpy.ops.object.select_all(action="DESELECT")
    for obj in shells:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = tunic
    bpy.ops.object.join()
    remesh = tunic.modifiers.new("Liền vai áo", "REMESH")
    remesh.mode,remesh.voxel_size,remesh.use_smooth_shade = "VOXEL",.0055,True
    bpy.ops.object.modifier_apply(modifier=remesh.name)
    smooth = tunic.modifiers.new("Bo nếp áo", "SMOOTH")
    smooth.factor,smooth.iterations = .48,4
    bpy.ops.object.modifier_apply(modifier=smooth.name)
    tunic.data.calc_loop_triangles()
    reduce = tunic.modifiers.new("Lưới áo cho game", "DECIMATE")
    reduce.ratio = min(1,3300/len(tunic.data.loop_triangles))
    bpy.ops.object.modifier_apply(modifier=reduce.name)
    art.rigged.append((tunic,"Tunic"))
    return tunic


def elder_base():
    scene = bpy.context.scene
    asset = art.collection("COL_Ong_Gia",scene.collection)
    body = art.collection("COL_Trang_Phuc_Va_Da",asset)
    face = art.collection("COL_Khuon_Mat",asset)
    hair = art.collection("COL_Toc_Bac_Va_Rau",asset)
    hat = art.collection("COL_Non_La",asset)
    bamboo = art.collection("COL_Nom_Va_Gio",asset)
    rig_collection = art.collection("COL_Rig",asset)
    studio = art.collection("COL_Studio",scene.collection)
    mats = art.colors()
    palette = {
        "skin":(225,154,104), "cheek":(227,140,94), "ear":(173,92,66), "ink":(74,46,40),
        "silver":(238,231,213), "silver_shadow":(173,177,166),
        "olive":(94,126,65), "trim":(135,154,81), "sash":(65,82,44), "wood":(177,123,72),
        "pants":(73,64,48), "pants_cuff":(103,88,62), "rim":(166,133,63),
        "hat":(224,171,93), "hat_warm":(206,151,75), "hat_light":(235,184,104),
    }
    mats.update({name:art.material("Ong_"+name,rgb) for name,rgb in palette.items()})
    tunic = elder_clothes(body,mats)
    elder_face(face,hair,mats)
    rig = art.create_rig(rig_collection)
    rig.name = rig.data.name = "ARM_Ong_Gia"
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    bones = rig.data.edit_bones
    upper = bones.new("UpperBack")
    upper.head, upper.tail = (0,.021,.455),(0,-.011,.620)
    upper.parent = bones["Body"]
    for name in ("Head","UpperArm.L","UpperArm.R"):
        bones[name].parent = upper
    bpy.ops.object.mode_set(mode="OBJECT")
    art.bind_rig(rig)
    for obj in (tunic,bpy.data.objects["SM_Nep_Ao_Vat_Cheo"]):
        lower = obj.vertex_groups["Body"]
        upper_group = obj.vertex_groups.new(name="UpperBack")
        for vertex in obj.data.vertices:
            base = next((group.weight for group in vertex.groups if group.group == lower.index),0)
            weight = base*art.smoothstep(.437,.578,vertex.co.z)
            if weight:
                lower.add([vertex.index],base-weight,"REPLACE")
                upper_group.add([vertex.index],weight,"REPLACE")
    hat_pivot = art.make_hat(hat,mats,rig)
    hat_pivot.matrix_world = (Matrix.Translation((0,.037,.855)) @
                              Quaternion((1,0,0),-.238).to_matrix().to_4x4() @
                              Matrix.Diagonal((1.0,.94,.89,1.0)))
    art.import_bamboo(bamboo,mats)
    art.studio(scene,studio)
    scene.camera = art.camera(scene,studio,"CAM_Ba_Phan_Tu",(0,0,.535),(.72,-1,.32),1.55)
    scene.unit_settings.system = "METRIC"
    scene["Nguon"] = "Ông già áo xanh lá, vai xuôi, áo vạt chéo, đầu lớn và râu bạc."
    return scene


def render_portrait(scene, destination):
    studio = bpy.data.collections["COL_Studio"]
    art.camera(scene,studio,"CAM_Portrait",(0,-.023,.832),(.46,-1,.34),.72)
    scene.cycles.samples = 14
    scene.render.resolution_x = scene.render.resolution_y = 240
    scene.render.filepath = str(destination)
    bpy.ops.render.render(write_still=True)


def optimize_hat():
    pivot = bpy.data.objects["Non_La"]
    for name in ("SM_Gan_La", "SM_Vong_Lat_Ngoai", "SM_Vong_Lat_Lot"):
        strips = [obj for obj in pivot.children if obj.name.split(".")[0] == name]
        if not strips:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        for strip in strips:
            strip.select_set(True)
        bpy.context.view_layer.objects.active = strips[0]
        bpy.ops.object.join()
        reduce_mesh(strips[0], .54)


def build_characters(output, selected, donor_elder=None, portraits=None):
    unknown = set(selected) - {"nu","ong"}
    if unknown:
        raise ValueError(f"Unsupported character variants: {unknown}")
    output.mkdir(parents=True,exist_ok=True)
    if portraits is not None:
        portraits.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="chup-ca-rig-") as staging:
        if "ong" in selected and donor_elder is None:
            stage = Path(staging)
            build("ong",*VARIANTS["ong"],stage,refresh_renders=False)
            donor_elder = stage/"ong.blend"
        for name in selected:
            bpy.ops.wm.read_factory_settings(use_empty=True)
            art.rigged.clear()
            if name == "nu":
                female_base()
                optimize_hat()
                retarget_game(HERE/"models"/"nam.blend",output,"nu")
            elif name == "ong":
                elder_base()
                optimize_hat()
                retarget_game(donor_elder,output,"ong",basket_position=(.191,.041,.283),rear_offset=.62)
            if portraits is not None:
                render_portrait(bpy.context.scene,portraits/f"{name}.png")


if __name__ == "__main__":
    arguments = sys.argv[sys.argv.index("--")+1:]
    output = Path(arguments[0])
    build_characters(output,["nu","ong"],Path(arguments[1]) if len(arguments)>1 else None,output/"portraits")
