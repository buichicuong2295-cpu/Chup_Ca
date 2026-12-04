"""Nom Tre CARTOON spec builder (stylization contract: analysis/stylization-contract.md).

All geometry is authored here from named cartoon parameters so a refine-spec only edits PARAMS.
Run:  python build_cartoon.py            -> writes object-sculpt-spec.json from analysis/starter-spec.json
      python build_cartoon.py --patch    -> re-applies geometry/material PARAMS onto the existing spec (keeps reviewHistory)
"""
import copy, json, math, sys

PARAMS = {
    "ribs": 16, "ribRadius": 0.018, "hoopRadius": 0.019, "rimTube": 0.028, "rimRadius": 0.330,
    # chubby, low bell that flares into the rim: (height above rim, rib centre-line radius)
    "profile": [(0.000, 0.326), (0.060, 0.312), (0.150, 0.302), (0.240, 0.292), (0.310, 0.274), (0.370, 0.244),
                (0.425, 0.204), (0.465, 0.165), (0.495, 0.130), (0.515, 0.112)],
    "hoops": [0.120, 0.240, 0.350],
    "collar": [(0.525, 0.132, 0.025), (0.570, 0.127, 0.025), (0.613, 0.117, 0.024)],   # (h, ring radius, tube)
    "handle": {"h": 0.715, "radius": 0.080, "tube": 0.027},
    # rounded knots (sphere instances): [radial, vertical, tangential] diameters in metres
    "lashPrimitive": "sphere", "lashScale": [0.056, 0.056, 0.050], "wrapScale": [0.074, 0.074, 0.050],
    "colors": {"bamboo-rod": ("#F2A43C", ["#FFC468", "#C9761F"], 0.5),
               "rattan-lashing": ("#CC7A30", ["#DE8F44", "#A65E22"], 0.65),
               "rattan-coil": ("#E89434", ["#F8B456", "#B86A1E"], 0.55)},
}
SPEC = "object-sculpt-spec.json"
PATCH = "--patch" in sys.argv
s = json.load(open(SPEC if PATCH else "analysis/starter-spec.json", encoding="utf-8"))
P = PARAMS


def r_at(h):
    for (h0, r0), (h1, r1) in zip(P["profile"], P["profile"][1:]):
        if h0 <= h <= h1:
            return r0 + (h - h0) / (h1 - h0) * (r1 - r0)
    return P["profile"][-1][1]


def circle(radius, n=36, plane="xz"):
    out = []
    for i in range(n):
        a = 2 * math.pi * i / n
        out.append([round(radius * math.cos(a), 5), 0.0, round(radius * math.sin(a), 5)] if plane == "xz"
                   else [round(radius * math.cos(a), 5), round(radius * math.sin(a), 5), 0.0])
    return out


def hoop_ring_radius(h):
    # slight embed into the ribs (lashings cover the joint) so hoops never read as detached rings
    return r_at(h) + 0.6 * (P["ribRadius"] + P["hoopRadius"])


C0 = P["collar"][0][0]
H = P["handle"]
# id -> (name, level, role, parent, position, tubePath, material, anim, sockets)
GEOM = {"base-rim": ("Base rim hoop", "macro", "body", None, [0, P["rimTube"], 0],
                     {"points": circle(P["rimRadius"], 40), "radius": P["rimTube"], "radialSegments": 12, "closed": True}, "bamboo-rod", "root",
                     [{"id": "ground-contact", "localPosition": [0, -P["rimTube"], 0], "axis": [0, -1, 0], "notes": "rim touches the ground when slammed down"}])}
for i in range(P["ribs"]):
    a = 2 * math.pi * i / P["ribs"]
    # start inside the rim tube and end inside the first collar coil so the open tube ends are hidden (rounded read)
    pts = [[round(r * math.cos(a), 5), round(h, 5), round(r * math.sin(a), 5)] for h, r in P["profile"]]
    GEOM[f"rib-{i:02d}"] = (f"Vertical rib {i:02d}", "meso", "structure", "base-rim", [0, 0, 0],
                            {"points": pts, "radius": P["ribRadius"], "radialSegments": 10, "closed": False}, "bamboo-rod", "static-part", [])
for k, h in enumerate(P["hoops"], start=1):
    GEOM[f"hoop-{k}"] = (f"Horizontal hoop {k}", "meso", "structure", "base-rim", [0, h, 0],
                         {"points": circle(hoop_ring_radius(h)), "radius": P["hoopRadius"], "radialSegments": 10, "closed": True}, "bamboo-rod", "static-part", [])
for j, (h, r, t) in enumerate(P["collar"]):
    cid = "neck-collar" if j == 0 else f"collar-coil-{j + 1}"
    GEOM[cid] = ("Neck collar coil (lower)" if j == 0 else f"Neck collar coil {j + 1}", "macro" if j == 0 else "meso", "connector",
                 "base-rim" if j == 0 else "neck-collar", [0, h if j == 0 else h - C0, 0],
                 {"points": circle(r, 32), "radius": t, "radialSegments": 12, "closed": True}, "rattan-coil", "static-part", [])
GEOM["loop-handle"] = ("Top loop handle", "macro", "handle", "neck-collar", [0, H["h"] - C0, 0],
                       {"points": circle(H["radius"], 32, "xy"), "radius": H["tube"], "radialSegments": 12, "closed": True}, "rattan-coil", "grip",
                       [{"id": "hand-grip", "localPosition": [0, H["radius"], 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"}])

ANCHOR = ("Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the "
          "generator keeps the curved tubePath instead of substituting a straight endpoint cylinder.")
CONTACT = {"rib-": ("rim-top", "lashed-overlap"), "hoop-": ("rib-outer-face", "lashed-outside-ribs"), "collar-": ("collar-top", "stacked-coil"),
           "neck-collar": ("rib-tops", "coil-binding"), "loop-handle": ("collar-top", "embed")}
FEATS = {"rib-00": ["rib-array", "shoulder-curve"], "hoop-1": ["hoop-ring", "cross-lashing"], "base-rim": ["rim-hoop", "rim-wraps", "open-base"],
         "neck-collar": ["coil-grooves", "cap-ring"], "loop-handle": ["grip-loop"]}


def rgba(h):
    h = h.lstrip("#"); return f"rgba({int(h[0:2], 16)}, {int(h[2:4], 16)}, {int(h[4:6], 16)}, 1.0)"


# ---- materials: flat two-tone clay, declared textureless (evidence kept for the gate) --------------
if not PATCH:
    base_mat = s["materials"][0]
    EVID = {"bamboo-rod": "rim", "rattan-lashing": "rim", "rattan-coil": "collar"}
    mats = []
    for mid, (dom, sec, rough) in P["colors"].items():
        m = copy.deepcopy(base_mat); m.update(id=mid, name=mid.replace("-", " ").title() + " (cartoon clay)")
        ev = json.load(open(f"material-evidence/{EVID[mid]}.json", encoding="utf-8"))
        for ch, e in ev["maps"].items():
            e["url"] = f"material-evidence/{EVID[mid]}/{EVID[mid]}_{ch}.png"
        # A textureless material may not carry texture-authoring fields; palette provenance moves to paletteEvidence.
        for k in ("textureResolution", "textureProjection", "surfaceFrequencyBands", "referencePbr", "normal", "displacement", "bump"):
            m.pop(k, None)
        m["paletteEvidence"] = {"source": f"material-evidence/crop-{EVID[mid]}.png", "palette": ev.get("palette"), "confidence": ev["confidence"]}
        m["textureless"] = {"declared": True,
                            "evidence": ["analysis/stylization-contract.md: user-approved flat two-tone clay finish for the cartoon version",
                                         f"material-evidence/{EVID[mid]}.json: crop palette is a narrow orange band (reference rods read as smooth satin, no visible grain at 328x390)"],
                            "reason": "photo crop carries background between rods and renders as speckle"}
        m["ambientOcclusion"] = {"base": 0.9, "map": "independent-procedural-field", "localResponse": "contact darkening at crossings and under coils"}
        m["metalness"] = {"base": 0.0, "variation": 0.0}
        m["localOverrides"] = [{"id": f"{mid}-crossing-ao", "region": "rib x hoop crossings", "roughness": min(rough + 0.1, 1), "aoDarken": 0.15},
                               {"id": f"{mid}-fibre-streak", "region": "along rod length", "colorJitter": 0.03, "pattern": "soft longitudinal streak"}]
        mats.append(m)
    s["materials"] = mats
for m in s["materials"]:
    dom, sec, rough = P["colors"][m["id"]]
    m.update(baseColor=dom, color=dom)
    m["albedo"] = {"dominant": dom, "secondary": sec, "samplingNotes": "Cartoon palette derived from the reference palette (#D38735/#F4A84E), pushed brighter."}
    m["colorVariation"] = {"palette": [dom] + sec, "pattern": "flat two-tone", "amplitude": 0.04, "heightCorrelation": 0.0}
    m["roughness"] = {"base": rough, "variation": 0.04, "map": "independent-procedural-field", "localResponse": "slightly rougher at lashings"}
MATS = {m["id"]: m for m in s["materials"]}

# ---- components ---------------------------------------------------------------------------------------
template = s["componentTree"][0]
by_id = {c["id"]: c for c in s["componentTree"]} if PATCH else {}
comps = []
for cid, (name, level, role, parent, pos, tube, mat, anim, sockets) in GEOM.items():
    c = by_id.get(cid) or copy.deepcopy(template)
    c.update(id=cid, name=name, level=level, role=role, parent=parent, primitive="tube", material=mat, materialLayers=[mat],
             topologyClass="assembled-solid", importance=1.0 if level == "macro" else 0.85, confidence=0.8,
             topologyRationale="Cartoon rod: constant round section swept along a smooth spine (tube), chunky by contract.")
    c["geometryDescriptor"]["tubePath"] = tube
    c["geometryDescriptor"]["topologyIntent"] = c["topologyRationale"]
    c["transform"] = {"position": pos, "rotation": [0, 0, 0], "scale": [1, 1, 1]}
    c["dimensions"] = {"width": 0.67, "height": 0.82, "depth": 0.67, "units": "m", "confidence": 0.8}
    ap = c["actionProfile"]; ap["animationRole"] = anim; ap["sockets"] = sockets
    ap["pivot"] = {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.8}
    ap["collider"] = {"type": "cylinder" if cid == "base-rim" else "none", "offset": [0, 0.33, 0], "scale": [0.67, 0.66, 0.67], "isTrigger": False,
                      "notes": "One cylinder proxy on the rim covers the open cage."}
    ap["destruction"]["fractureGroup"] = cid
    if parent:
        sock, ctype = next(v for k, v in CONTACT.items() if cid.startswith(k))
        c["attachment"] = {"parentId": parent, "parentSocket": sock, "localStart": tube["points"][0], "localEnd": tube["points"][0],
                           "contactType": ctype, "overlap": 0.006, "embedDepth": 0.006 if ctype == "embed" else 0.0, "gapTolerance": 0.004,
                           "evidenceRefs": ["ref/nom_front.png"], "notes": ANCHOR}
    else:
        c["attachment"] = None
    c["localFeatures"] = [{"id": f, "kind": "geometry-feature", "notes": "see detailInventory"} for f in FEATS.get(cid, [])]
    m = MATS[mat]
    c["colorMaterialRecipe"] = {"dominantAlbedo": rgba(m["albedo"]["dominant"]), "secondaryAlbedo": rgba(m["albedo"]["secondary"][1]),
                                "materialClass": "wood", "materialClassConfidence": 0.85, "evidenceRef": m["paletteEvidence"]["source"]}
    comps.append(c)
s["componentTree"] = comps

# ---- repetition systems: chunky lashings + rim wraps ------------------------------------------------------
rep_t = {}
reps = []
for k, h in enumerate(P["hoops"], start=1):
    reps.append({"id": f"lashing-hoop-{k}", "name": f"X lashings on hoop {k}", "level": "micro", "parent": f"hoop-{k}", "count": P["ribs"],
                 "primitive": P["lashPrimitive"], "material": "rattan-lashing", "instanceScale": P["lashScale"],
                 "placement": {"mode": "radial", "axis": [0, 1, 0], "radius": 2 * hoop_ring_radius(h), "startAngleDeg": 0},
                 "notes": "Binding at each rib x hoop crossing; placement.radius is a DIAMETER (generator places at radius*0.5)."})
reps.append({"id": "rim-wraps", "name": "Band wraps on base rim", "level": "micro", "parent": "base-rim", "count": P["ribs"],
             "primitive": P["lashPrimitive"], "material": "rattan-lashing", "instanceScale": P["wrapScale"],
             "placement": {"mode": "radial", "axis": [0, 1, 0], "radius": 2 * P["rimRadius"], "startAngleDeg": 360 / P["ribs"] / 2},
             "notes": "Chunky wraps between ribs on the rim."})
s["repetitionSystems"] = reps

if not PATCH:
    # ---- detail inventory links, lighting, review targets, viewpoints -----------------------------------
    LINK = {"rib-array": ("ridge", "rib-00/rib-array"), "hoop-rings": ("ridge", "hoop-1/hoop-ring"), "base-rim": ("bevel", "base-rim/rim-hoop"),
            "rim-wraps": ("stitch", "base-rim/rim-wraps"), "cross-lashing": ("stitch", "hoop-1/cross-lashing"),
            "neck-collar-coils": ("groove", "neck-collar/coil-grooves"), "collar-cap-ring": ("ridge", "neck-collar/cap-ring"),
            "loop-handle": ("ridge", "loop-handle/grip-loop"), "rod-grain": ("linework", "bamboo-rod/bamboo-rod-fibre-streak"),
            "lashing-tone": ("seam", "rattan-lashing/rattan-lashing-crossing-ao"), "open-base": ("hole", "base-rim/open-base"),
            "shoulder-curve": ("contour", "rib-00/shoulder-curve")}
    for d in s["preSpecAssessment"]["detailInventory"]["details"]:
        kind, ref = LINK[d["id"]]
        d.update(kind=kind, mapsTo={"ref": ref}, affects="material" if kind in ("linework", "seam") else "geometry",
                 region={"x": 0.5, "y": 0.5, "w": 1.0, "h": 1.0}, evidenceRef="ref/nom_front.png")
    s["lightingFromPhoto"] = [
        {"id": "key", "type": "directional", "direction": [-0.5, 0.8, 0.6], "intensity": 2.4, "color": "#FFF4E2", "notes": "soft key from upper front-left"},
        {"id": "fill", "type": "hemisphere", "sky": "#FFF8EE", "ground": "#E8D9C0", "intensity": 1.0, "notes": "warm cream studio fill"},
        {"id": "rim", "type": "directional", "direction": [0.6, 0.5, -0.7], "intensity": 0.8, "notes": "back rim separating rods from background"},
        {"id": "tone", "toneMapping": "ACES filmic", "exposure": 1.0, "notes": "exposure and tone mapping for the soft render look"},
        {"id": "ground", "notes": "soft contact shadow / ground shadow under the rim, ambient occlusion at crossings"}]
    s.setdefault("qualityTargets", {})["reviewViewpoints"] = ["front", "right", "rear", "left", "three-quarter"]
    s["assumptions"] = (s.get("assumptions") or []) + ["Cartoon stylization per analysis/stylization-contract.md", "Back side radially symmetric"]
    rib_ids = [c for c in GEOM if c.startswith("rib-")]
    s["featureReviewTargets"] = [
        {"id": "cartoon-bell", "name": "Chubby low bell with full shoulders and short neck", "tier": "critical", "passIds": ["blockout", "structural-pass"], "minimumScore": 0.8, "mustPass": True, "componentRefs": ["rib-00", "base-rim", "neck-collar"], "evidenceRefs": ["analysis/stylization-contract.md"]},
        {"id": "rib-array", "name": "16 chunky evenly spaced ribs", "tier": "critical", "passIds": ["structural-pass", "form-refinement"], "minimumScore": 0.8, "mustPass": True, "componentRefs": rib_ids, "evidenceRefs": ["full-object"]},
        {"id": "hoop-rings", "name": "3 thick hoops + flared rim", "tier": "critical", "passIds": ["structural-pass", "form-refinement"], "minimumScore": 0.8, "mustPass": True, "componentRefs": ["hoop-1", "hoop-2", "hoop-3", "base-rim"], "evidenceRefs": ["full-object"]},
        {"id": "collar-and-handle", "name": "Oversized coiled collar + chubby loop handle", "tier": "critical", "passIds": ["structural-pass", "form-refinement"], "minimumScore": 0.8, "mustPass": True, "componentRefs": ["neck-collar", "collar-coil-2", "collar-coil-3", "loop-handle"], "evidenceRefs": ["full-object"]},
        {"id": "clay-material", "name": "Flat two-tone orange/yellow clay material", "tier": "critical", "passIds": ["material-pass", "surface-pass"], "minimumScore": 0.75, "mustPass": True, "componentRefs": ["base-rim"], "evidenceRefs": ["analysis/stylization-contract.md"]},
        {"id": "lashings", "name": "Chunky lashings + rim wraps", "tier": "important", "passIds": ["form-refinement", "material-pass"], "minimumScore": 0.7, "mustPass": False, "componentRefs": ["hoop-1", "base-rim"], "evidenceRefs": ["full-object"]}]
    s["performanceBudget"]["targetTriangles"] = 60000
    s["coordinateFrame"] = {**(s.get("coordinateFrame") or {}), "up": "+Y", "forward": "+Z", "units": "m", "handedness": "right"}

json.dump(s, open(SPEC, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(("patched" if PATCH else "built"), "components", len(comps), "repetitions", len(reps))
