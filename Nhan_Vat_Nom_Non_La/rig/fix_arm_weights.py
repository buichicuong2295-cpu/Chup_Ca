"""Fix auto-rig skin weights: arm/hand vertices must only follow bones of their own arm chain."""
import json, struct, numpy as np, sys
src, dst = sys.argv[1], sys.argv[2]
b = bytearray(open(src, 'rb').read())
l = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20+l]); binoff = 20 + l + 8
CT = {5126: np.float32, 5123: np.uint16, 5121: np.uint8, 5125: np.uint32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
def loc(ai):
    a = j['accessors'][ai]; bv = j['bufferViews'][a['bufferView']]
    return a, binoff + bv.get('byteOffset', 0) + a.get('byteOffset', 0), bv.get('byteStride')
def read(ai):
    a, o, st = loc(ai); ct = CT[a['componentType']]; nc = NC[a['type']]
    assert st in (None, np.dtype(ct).itemsize * nc), 'strided buffer not supported'
    return np.frombuffer(bytes(b), dtype=ct, count=a['count'] * nc, offset=o).reshape(a['count'], nc).copy()
nodes = j['nodes']; par = {}
for i, n in enumerate(nodes):
    for c in n.get('children', []): par[c] = i
sk = j['skins'][0]; names = [nodes[i]['name'] for i in sk['joints']]
ibm = read(sk['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)
bind = np.linalg.inv(ibm)[:, :3, 3]          # rest world position of each joint
idx = {n: k for k, n in enumerate(names)}
prim = j['meshes'][0]['primitives'][0]['attributes']
P = read(prim['POSITION']).astype(float)
JI = read(prim['JOINTS_0']).astype(int)
wa, wo, _ = loc(prim['WEIGHTS_0']); WT = read(prim['WEIGHTS_0']).astype(float)
norm = wa.get('normalized') and wa['componentType'] != 5126
if norm: WT /= np.iinfo(CT[wa['componentType']]).max
total_changed = 0
for side in ('Left', 'Right'):
    chain = [k for k, n in enumerate(names) if n.startswith(f'mixamorig:{side}') and ('Arm' in n or 'Hand' in n)]
    arm = bind[idx[f'mixamorig:{side}Arm']]; hand = bind[idx[f'mixamorig:{side}Hand']]
    sgn = np.sign(hand[0] - arm[0])
    region = (sgn * (P[:, 0] - arm[0]) > 0.015) & (np.abs(P[:, 1] - arm[1]) < 0.07) & (np.abs(P[:, 2] - arm[2]) < 0.08)
    torso = [idx[n] for n in (f'mixamorig:{side}Shoulder', 'mixamorig:Spine', 'mixamorig:Spine1', 'mixamorig:Spine2', 'mixamorig:Neck') if n in idx]
    near = sgn * (P[:, 0] - arm[0]) < 0.05          # first 5 cm of the upper arm may still blend with the shoulder/spine
    allowed = lambda v: chain + (torso if near[v] else [])
    bad = region & np.array([any(WT[v, k] > 0 and JI[v, k] not in allowed(v) for k in range(4)) for v in range(len(P))])
    print(side, 'arm region verts', region.sum(), 'with foreign bones', bad.sum())
    for v in np.where(bad)[0]:
        keep = np.array([JI[v, k] in allowed(v) for k in range(4)]) & (WT[v] > 0)
        if keep.any():
            w = np.where(keep, WT[v], 0); WT[v] = w / w.sum()
        else:  # no arm bone at all: bind to nearest bone of the chain
            d = np.linalg.norm(bind[chain] - P[v], axis=1); JI[v] = [chain[int(d.argmin())], 0, 0, 0]; WT[v] = [1, 0, 0, 0]
    total_changed += bad.sum()
# write back weights (and joints, same component type as before)
if norm: out = np.round(WT * np.iinfo(CT[wa['componentType']]).max).astype(CT[wa['componentType']])
else: out = WT.astype(np.float32)
b[wo:wo + out.nbytes] = out.tobytes()
ja, jo, _ = loc(prim['JOINTS_0']); jout = JI.astype(CT[ja['componentType']]); b[jo:jo + jout.nbytes] = jout.tobytes()
open(dst, 'wb').write(b); print('changed verts', total_changed, '->', dst)
