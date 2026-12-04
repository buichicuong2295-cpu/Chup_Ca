"""Author the Nom Tre ObjectSculptSpec componentTree/materials/repetition systems from measured profile.

Measurements (ref/nom_front.png, 0.00242 m/px, base rim radius 0.32 m):
  height above rim (m) -> rib radius (m)
"""
import copy, json, math, sys

SPEC = sys.argv[1] if len(sys.argv) > 1 else "object-sculpt-spec.json"
STARTER = "analysis/starter-spec.json"
s = json.load(open(STARTER, encoding="utf-8"))

# ---- measured bell profile (h, r) -------------------------------------------------------------
PROFILE = [(0.000, 0.320), (0.060, 0.316), (0.157, 0.303), (0.220, 0.290), (0.278, 0.271),
           (0.345, 0.255), (0.411, 0.235), (0.470, 0.210), (0.520, 0.180), (0.552, 0.150),
           (0.575, 0.118), (0.595, 0.098), (0.617, 0.085)]
RIM_H, RIB_R, HOOP_R, RIM_TUBE = 0.012, 0.0095, 0.011, 0.017
HOOPS = [0.157, 0.278, 0.411, 0.520]
N_RIBS = 24

def r_at(h):
    for (h0, r0), (h1, r1) in zip(PROFILE, PROFILE[1:]):
        if h0 <= h <= h1:
            t = (h - h0) / (h1 - h0); return r0 + t * (r1 - r0)
    return PROFILE[-1][1]

def circle(radius, y=0.0, n=32, plane="xz"):
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        pts.append([round(radius * math.cos(a), 5), round(y, 5), round(radius * math.sin(a), 5)] if plane == "xz"
                   else [round(radius * math.cos(a), 5), round(radius * math.sin(a) + y, 5), 0.0])
    return pts

template = s["componentTree"][0]
def comp(cid, name, level, role, primitive, parent, position, descriptor, material, topology, rationale, importance=0.8, conf=0.8, sockets=None, anim="static-part"):
    c = copy.deepcopy(template)
    c.update(id=cid, name=name, level=level, role=role, primitive=primitive, parent=parent, importance=importance,
             confidence=conf, topologyClass=topology, topologyRationale=rationale, material=material, attachment=None)
    c["geometryDescriptor"].update(descriptor)
    c["geometryDescriptor"]["topologyIntent"] = rationale
    c["materialLayers"] = [material]
    c["transform"] = {"position": position, "rotation": [0, 0, 0], "scale": [1, 1, 1]}
    c["dimensions"] = {"width": 0.64, "height": 0.75, "depth": 0.64, "units": "m", "confidence": conf}
    ap = c["actionProfile"]; ap["animationRole"] = anim
    ap["pivot"] = {"mode": "base", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": conf}
    ap["sockets"] = sockets or []
    ap["collider"] = {"type": "none" if level != "macro" else "cylinder", "offset": [0, 0.33, 0], "scale": [0.64, 0.66, 0.64], "isTrigger": False,
                      "notes": "Open cage: one cylinder proxy on the rim covers the whole trap; parts carry none."}
    ap["destruction"]["fractureGroup"] = cid
    return c

comps = []
ROD = "Round bamboo rod: constant circular cross-section swept along a smooth spine (tube)."
comps.append(comp("base-rim", "Base rim hoop", "macro", "body", "tube", None, [0, RIM_H, 0],
                  {"tubePath": {"points": circle(0.320, 0.0, 40), "radius": RIM_TUBE, "radialSegments": 10, "closed": True}},
                  "bamboo-rod", "swept-tube", "Thick closed rim hoop: a circular spine swept by a round section.", 1.0, 0.85,
                  sockets=[{"id": "ground-contact", "localPosition": [0, -RIM_H, 0], "axis": [0, -1, 0], "notes": "rim touches ground when the trap is slammed down"}],
                  anim="root"))
# ribs: from rim up along the profile into the neck collar
for i in range(N_RIBS):
    a = 2 * math.pi * i / N_RIBS
    pts = []
    for h, r in PROFILE:
        pts.append([round(r * math.cos(a), 5), round(h - 0.0 if h > 0 else 0.0, 5), round(r * math.sin(a), 5)])
    pts = [[p[0], round(p[1] - 0.0, 5), p[2]] for p in pts]
    comps.append(comp(f"rib-{i:02d}", f"Vertical rib {i:02d}", "meso", "structure", "tube", "base-rim", [0, 0, 0],
                      {"tubePath": {"points": pts, "radius": RIB_R, "radialSegments": 8, "closed": False}},
                      "bamboo-rod", "swept-tube", ROD + " Follows the bell profile from rim to neck.", 0.9, 0.8))
for k, h in enumerate(HOOPS):
    comps.append(comp(f"hoop-{k+1}", f"Horizontal hoop {k+1}", "meso", "structure", "tube", "base-rim", [0, h, 0],
                      {"tubePath": {"points": circle(r_at(h) + RIB_R + HOOP_R * 0.8, 0.0, 36), "radius": HOOP_R, "radialSegments": 8, "closed": True}},
                      "bamboo-rod", "swept-tube", "Closed horizontal ring lashed on the OUTSIDE of the ribs.", 0.85, 0.75))
# neck collar: stacked coiled rings + cap ring
COLLAR = [(0.585, 0.104, 0.012), (0.607, 0.093, 0.012), (0.628, 0.084, 0.011)]
comps.append(comp("neck-collar", "Neck collar coil (lower)", "macro", "connector", "tube", "base-rim", [0, COLLAR[0][0], 0],
                  {"tubePath": {"points": circle(COLLAR[0][1], 0.0, 28), "radius": COLLAR[0][2], "radialSegments": 10, "closed": True}},
                  "rattan-coil", "swept-tube", "Coiled rattan ring binding the rib tops into the neck.", 1.0, 0.8))
for j, (h, r, t) in enumerate(COLLAR[1:], start=2):
    comps.append(comp(f"collar-coil-{j}", f"Neck collar coil {j}", "meso", "connector", "tube", "neck-collar", [0, h - COLLAR[0][0], 0],
                      {"tubePath": {"points": circle(r, 0.0, 28), "radius": t, "radialSegments": 10, "closed": True}},
                      "rattan-coil", "swept-tube", "Stacked coil ring above the previous one.", 0.85, 0.75))
comps.append(comp("collar-cap", "Collar cap ring", "meso", "connector", "tube", "neck-collar", [0, 0.648 - COLLAR[0][0], 0],
                  {"tubePath": {"points": circle(0.062, 0.0, 24), "radius": 0.010, "radialSegments": 10, "closed": True}},
                  "rattan-coil", "swept-tube", "Narrower ring closing the neck top under the handle.", 0.75, 0.7))
comps.append(comp("loop-handle", "Top loop handle", "macro", "handle", "tube", "neck-collar", [0, 0.705 - COLLAR[0][0], 0],
                  {"tubePath": {"points": circle(0.048, 0.0, 24, plane="xy"), "radius": 0.012, "radialSegments": 10, "closed": True}},
                  "rattan-coil", "swept-tube", "Vertical closed loop (rattan) rising from the collar; hand-grip socket.", 0.95, 0.8,
                  sockets=[{"id": "hand-grip", "localPosition": [0, 0.048, 0], "axis": [0, 1, 0], "notes": "attach to the character's hand bone"}],
                  anim="grip"))
s["componentTree"] = comps

# ---- materials ------------------------------------------------------------------------------
base = s["materials"][0]
def mat(mid, name, dominant, secondary, rough, normal_strength):
    m = copy.deepcopy(base); m.update(id=mid, name=name, baseColor=dominant, color=dominant)
    m["albedo"] = {"dominant": dominant, "secondary": secondary, "samplingNotes": "Albedo estimated from mid-tones of ref/nom_front.png with baked highlight/shadow removed."}
    m["colorVariation"] = {"palette": [dominant] + secondary, "pattern": "fibre-streak along rod length", "amplitude": 0.08, "heightCorrelation": 0.1}
    m["roughness"] = {"base": rough, "variation": 0.08, "map": "independent-procedural-field", "localResponse": "slightly rougher at lashings and rod ends"}
    m["metalness"] = {"base": 0.0, "variation": 0.0}
    m["normal"]["strength"] = normal_strength
    return m
s["materials"] = [
    mat("bamboo-rod", "Dried bamboo rod (satin)", "#D39445", ["#E8AE5C", "#B9772E"], 0.48, 0.25),
    mat("rattan-lashing", "Rattan lashing strip", "#B9772E", ["#C98A3C", "#9C6224"], 0.62, 0.35),
    mat("rattan-coil", "Coiled rattan collar", "#C98A3C", ["#DDA052", "#A86A26"], 0.55, 0.3),
]

# ---- repetition systems (micro): lashings at every rib x hoop crossing, wraps on the rim -------
rep_t = s["repetitionSystems"][0] if s.get("repetitionSystems") else {}
reps = []
for k, h in enumerate(HOOPS):
    rr = r_at(h) + RIB_R + HOOP_R * 0.8
    reps.append({**copy.deepcopy(rep_t), "id": f"lashing-hoop-{k+1}", "name": f"X lashings on hoop {k+1}", "level": "micro",
                 "parent": f"hoop-{k+1}", "count": N_RIBS, "primitive": "box", "material": "rattan-lashing",
                 "instanceScale": [0.030, 0.026, 0.024], "placement": {"mode": "radial", "axis": [0, 1, 0], "radius": 2 * rr, "startAngleDeg": 0},
                 "notes": "Binding at each rib x hoop crossing; radius field is a DIAMETER (generator places at radius*0.5)."})
reps.append({**copy.deepcopy(rep_t), "id": "rim-wraps", "name": "Band wraps on base rim", "level": "micro", "parent": "base-rim",
             "count": N_RIBS, "primitive": "cylinder", "material": "rattan-lashing", "instanceScale": [0.034, 0.016, 0.034],
             "placement": {"mode": "radial", "axis": [0, 1, 0], "radius": 2 * 0.320, "startAngleDeg": 7.5},
             "notes": "Short wraps between ribs on the rim."})
s["repetitionSystems"] = reps

# ---- review targets ---------------------------------------------------------------------------
rib_ids = [c["id"] for c in comps if c["id"].startswith("rib-")]
s["featureReviewTargets"] = [
    {"id": "bell-silhouette", "name": "Bell profile with narrow neck", "tier": "critical", "passIds": ["blockout", "structural-pass"], "minimumScore": 0.8, "mustPass": True, "componentRefs": rib_ids[:1] + ["base-rim", "neck-collar"], "evidenceRefs": ["full-object"]},
    {"id": "rib-array", "name": "24 evenly spaced vertical ribs", "tier": "critical", "passIds": ["structural-pass", "form-refinement"], "minimumScore": 0.8, "mustPass": True, "componentRefs": rib_ids, "evidenceRefs": ["full-object", "ref/nom_brief_bottom.png"]},
    {"id": "hoop-rings", "name": "4 hoops + thick base rim", "tier": "critical", "passIds": ["structural-pass", "form-refinement"], "minimumScore": 0.8, "mustPass": True, "componentRefs": ["hoop-1", "hoop-2", "hoop-3", "hoop-4", "base-rim"], "evidenceRefs": ["full-object"]},
    {"id": "collar-and-handle", "name": "Coiled neck collar + top loop handle", "tier": "critical", "passIds": ["structural-pass", "form-refinement"], "minimumScore": 0.8, "mustPass": True, "componentRefs": ["neck-collar", "collar-coil-2", "collar-coil-3", "collar-cap", "loop-handle"], "evidenceRefs": ["full-object"]},
    {"id": "bamboo-material", "name": "Warm satin bamboo/rattan material", "tier": "critical", "passIds": ["material-pass", "surface-pass"], "minimumScore": 0.75, "mustPass": True, "componentRefs": ["base-rim"], "evidenceRefs": ["full-object"]},
    {"id": "lashings", "name": "Lashings at crossings and rim wraps", "tier": "important", "passIds": ["form-refinement", "material-pass"], "minimumScore": 0.7, "mustPass": False, "componentRefs": ["hoop-1", "base-rim"], "evidenceRefs": ["full-object"]},
]
s["performanceBudget"]["targetTriangles"] = 60000
s["coordinateFrame"] = s.get("coordinateFrame", {}); s["coordinateFrame"].update({"up": "+Y", "forward": "+Z", "units": "m", "handedness": "right"})
# ---- material evidence (extract_pbr_evidence per verified crop) ---------------------------------
EVID = {"bamboo-rod": "rim", "rattan-lashing": "rim", "rattan-coil": "collar"}
for m in s["materials"]:
    ev = json.load(open(f"material-evidence/{EVID[m['id']]}.json", encoding="utf-8"))
    for _ch, _e in ev["maps"].items(): _e["url"] = f"material-evidence/{EVID[m['id']]}/{EVID[m['id']]}_{_ch}.png"
    m["referencePbr"] = {"usable": True, "confidence": ev["confidence"], "maps": ev["maps"], "palette": ev.get("palette"),
                         "source": f"material-evidence/crop-{EVID[m['id']]}.png",
                         "finishNote": "analyze_texture classed the crop 'gem-metal' (metalness 0.75) from specular streaks on round rods; "
                                       "rejected by observation: dried bamboo is a dielectric, so metalness stays 0 and only the palette is used."}
    m["ambientOcclusion"] = {"base": 0.85, "map": "independent-procedural-field", "localResponse": "darker where hoops cross ribs and inside the collar coils"}
    m["localOverrides"] = [{"id": f"{m['id']}-crossing-ao", "region": "rib x hoop crossings", "roughness": 0.62, "aoDarken": 0.18,
                            "notes": "contact darkening under lashings"},
                           {"id": f"{m['id']}-fibre-streak", "region": "along rod length", "colorJitter": 0.06, "pattern": "longitudinal streak",
                            "notes": "bamboo fibre grain"}]
# ---- detail inventory: kind + mapsTo a real link key ----------------------------------------------
LINK = {"rib-array": ("ridge", "rib-00/rib-array"), "hoop-rings": ("ridge", "hoop-1/hoop-ring"), "base-rim": ("bevel", "base-rim/rim-hoop"),
        "rim-wraps": ("stitch", "base-rim/rim-wraps"), "cross-lashing": ("stitch", "hoop-1/cross-lashing"),
        "neck-collar-coils": ("groove", "neck-collar/coil-grooves"), "collar-cap-ring": ("ridge", "collar-cap/cap-ring"),
        "loop-handle": ("ridge", "loop-handle/grip-loop"), "rod-grain": ("linework", "bamboo-rod/bamboo-rod-fibre-streak"),
        "lashing-tone": ("seam", "rattan-lashing/rattan-lashing-crossing-ao"), "open-base": ("hole", "base-rim/open-base"),
        "shoulder-curve": ("contour", "rib-00/shoulder-curve")}
for d in s["preSpecAssessment"]["detailInventory"]["details"]:
    kind, ref = LINK[d["id"]]; d["kind"] = kind; d["mapsTo"] = {"ref": ref}; d["affects"] = "geometry" if kind not in ("linework", "seam") else "material"
    d["region"] = {"x": 0.5, "y": 0.5, "w": 1.0, "h": 1.0}; d["evidenceRef"] = "ref/nom_front.png"
FEATS = {"rib-00": ["rib-array", "shoulder-curve"], "hoop-1": ["hoop-ring", "cross-lashing"], "base-rim": ["rim-hoop", "rim-wraps", "open-base"],
         "neck-collar": ["coil-grooves"], "collar-cap": ["cap-ring"], "loop-handle": ["grip-loop"]}
for c in s["componentTree"]:
    c["localFeatures"] = [{"id": f, "kind": "geometry-feature", "notes": "see detailInventory"} for f in FEATS.get(c["id"], [])]
s["preSpecAssessment"]["unknownsToResolveBeforeImplementation"] = []
s["assumptions"] = (s.get("assumptions") or []) + ["Rib count 24 from bottom view", "Hoop heights +/-3% from one elevation", "Back side assumed radially symmetric"]
s["lightingFromPhoto"] = [
    {"id": "key", "type": "directional", "direction": [-0.5, 0.8, 0.6], "intensity": 2.4, "color": "#FFF4E2", "notes": "soft key from upper front-left (highlight streaks on rods face left)"},
    {"id": "fill", "type": "hemisphere", "sky": "#FFF8EE", "ground": "#E8D9C0", "intensity": 0.9, "notes": "warm cream studio fill matching the background"},
    {"id": "rim", "type": "directional", "direction": [0.6, 0.5, -0.7], "intensity": 0.8, "notes": "back rim separating rods from background"},
    {"id": "tone", "toneMapping": "ACES filmic", "exposure": 1.0, "notes": "exposure and tone mapping for the soft render look"},
    {"id": "ground", "notes": "soft contact shadow / ground shadow under the base rim, ambient occlusion at crossings"},
]
qt = s.setdefault("qualityTargets", {})
qt["reviewViewpoints"] = [{"id": v, "azimuthDeg": a, "elevationDeg": e} for v, a, e in (("front", 0, 5), ("right", 90, 5), ("rear", 180, 5), ("left", 270, 5), ("below", 0, -70))]
json.dump(s, open(SPEC, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("components", len(comps), "repetitions", len(reps), "materials", len(s["materials"]))

# ---- second fix-up pass: topology class, point-anchor attachments, schema fixes -----------------
s = json.load(open(SPEC, encoding="utf-8"))
ANCHOR_NOTE = ("Point anchor: localStart == localEnd marks the single contact point on the parent. Deliberately zero-length so the "
               "generator keeps this component's own curved tubePath instead of replacing it with a straight endpoint cylinder.")
for c in s["componentTree"]:
    c["topologyClass"] = "assembled-solid"
    pts = c["geometryDescriptor"].get("tubePath", {}).get("points", [[0, 0, 0]])
    if c["parent"] is None:
        continue
    root = pts[0]
    contact = {"rib-": ("rim-top", "lashed-overlap"), "hoop-": ("rib-outer-face", "lashed-outside-ribs"),
               "collar-": ("collar-top", "stacked-coil"), "neck-collar": ("rib-tops", "coil-binding"),
               "loop-handle": ("collar-top", "embed")}
    sock, ctype = next(v for k, v in contact.items() if c["id"].startswith(k))
    c["attachment"] = {"parentId": c["parent"], "parentSocket": sock, "localStart": root, "localEnd": root,
                       "contactType": ctype, "overlap": 0.004, "embedDepth": 0.004 if ctype == "embed" else 0.0,
                       "gapTolerance": 0.003, "evidenceRefs": ["ref/nom_front.png"], "notes": ANCHOR_NOTE}
sc = s["preSpecAssessment"]["complexity"]["scores"]
for k in sc: sc[k] = min(int(sc[k]), 3)
s["qualityTargets"]["reviewViewpoints"] = ["front", "right", "rear", "left", "below"]
json.dump(s, open(SPEC, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("fix-up done")

# ---- third pass: evidence-linked colorMaterialRecipe per component ------------------------------
s = json.load(open(SPEC, encoding="utf-8"))
def rgba(h): h = h.lstrip("#"); return f"rgba({int(h[0:2],16)}, {int(h[2:4],16)}, {int(h[4:6],16)}, 1.0)"
MATS = {m["id"]: m for m in s["materials"]}
for c in s["componentTree"]:
    m = MATS[c["material"]]
    c["colorMaterialRecipe"] = {"dominantAlbedo": rgba(m["albedo"]["dominant"]), "secondaryAlbedo": rgba(m["albedo"]["secondary"][1]),
                                "materialClass": "wood", "materialClassConfidence": 0.85,
                                "evidenceRef": m["referencePbr"]["source"],
                                "notes": "bamboo/rattan is a woody grass; 'wood' is the closest dielectric class"}
json.dump(s, open(SPEC, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("color recipes done")
