"""Clean auto-rig skin weights by limb: a vertex on one limb may not follow another limb's bones.
Torso/head vertices may blend with the first bone of each limb only. Head and torso influences are always kept (hat, strap, bag)."""
import json, struct, numpy as np, sys
from collections import deque, Counter
src, dst = sys.argv[1], sys.argv[2]; MAX_HOPS = int(sys.argv[3]) if len(sys.argv) > 3 else 2
b = bytearray(open(src, 'rb').read())
l = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20+l]); binoff = 20 + l + 8
CT = {5126: np.float32, 5123: np.uint16, 5121: np.uint8, 5125: np.uint32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
def loc(ai):
    a = j['accessors'][ai]; bv = j['bufferViews'][a['bufferView']]
    return a, binoff + bv.get('byteOffset', 0) + a.get('byteOffset', 0)
def read(ai):
    a, o = loc(ai); ct = CT[a['componentType']]; nc = NC[a['type']]
    return np.frombuffer(bytes(b), dtype=ct, count=a['count'] * nc, offset=o).reshape(a['count'], nc).copy()
nodes = j['nodes']; sk = j['skins'][0]; joints = sk['joints']; names = [nodes[i]['name'] for i in joints]
nk = len(joints); kof = {ni: k for k, ni in enumerate(joints)}
parent = [-1] * nk
for k, ni in enumerate(joints):
    for c in nodes[ni].get('children', []):
        if c in kof: parent[kof[c]] = k
adj = [[] for _ in range(nk)]
for k, p in enumerate(parent):
    if p >= 0: adj[k].append(p); adj[p].append(k)
hops = np.full((nk, nk), 99)
for s in range(nk):
    hops[s, s] = 0; dq = deque([s])
    while dq:
        u = dq.popleft()
        for v in adj[u]:
            if hops[s, v] == 99: hops[s, v] = hops[s, u] + 1; dq.append(v)
ibm = read(sk['inverseBindMatrices']).reshape(-1, 4, 4).transpose(0, 2, 1).astype(float)
pos = np.linalg.inv(ibm)[:, :3, 3]
# bone segments: joint -> each child (leaf: zero-length)
seg = [(k, c) for c in range(nk) for k in [parent[c]] if k >= 0]
seg += [(k, k) for k in range(nk) if k not in [p for p, _ in seg]]
A = np.array([pos[a] for a, _ in seg]); B = np.array([pos[c] for _, c in seg]); home = np.array([a for a, _ in seg])
prim = j['meshes'][0]['primitives'][0]['attributes']
P = read(prim['POSITION']).astype(float); JI = read(prim['JOINTS_0']).astype(int)
wa, wo = loc(prim['WEIGHTS_0']); WT = read(prim['WEIGHTS_0']).astype(float)
norm = wa.get('normalized') and wa['componentType'] != 5126
if norm: WT /= np.iinfo(CT[wa['componentType']]).max
def limb(k):
    n = names[k].replace('mixamorig:', '')
    for side in ('Left', 'Right'):
        if n.startswith(side) and any(x in n for x in ('Arm', 'Hand')): return side + 'Arm'
        if n.startswith(side) and any(x in n for x in ('UpLeg', 'Leg', 'Foot', 'Toe')): return side + 'Leg'
    return 'Torso'      # Hips, Spine*, Neck, Head, HeadTop, Shoulders
FIRST = {'LeftArm', 'RightArm', 'LeftUpLeg', 'RightUpLeg'}
def allowed(h, k):
    lh, lk = limb(h), limb(k)
    if lk == lh: return True
    if lk == 'Torso':
        # deeper limb bones (forearm/hand/fingers, shin/foot/toes) may not blend with the torso, only with the head (hat)
        return names[h].replace('mixamorig:', '') in FIRST or lh == 'Torso' or 'Head' in names[k]
    if lh == 'Torso': return names[k].replace('mixamorig:', '') in FIRST
    return False
AB = B - A; L2 = np.maximum((AB ** 2).sum(1), 1e-12)
changed = 0; removed = Counter(); moved_w = 0.0
for v in range(len(P)):
    t = np.clip(((P[v] - A) * AB).sum(1) / L2, 0, 1); d = np.linalg.norm(A + t[:, None] * AB - P[v], axis=1)
    h = home[d.argmin()]
    ok = (WT[v] > 0) & np.array([allowed(h, JI[v, k]) for k in range(4)])
    if (WT[v] > 0).sum() == ok.sum(): continue
    changed += 1
    for k in range(4):
        if WT[v, k] > 0 and not ok[k]: removed[(names[h].replace('mixamorig:', ''), names[JI[v, k]].replace('mixamorig:', ''))] += 1; moved_w += WT[v, k]
    if ok.any(): w = np.where(ok, WT[v], 0); WT[v] = w / w.sum()
    else: JI[v] = [h, 0, 0, 0]; WT[v] = [1, 0, 0, 0]
print(f'{src}: changed {changed}/{len(P)} verts, removed weight total {moved_w:.1f}')
for (h, bad), n in removed.most_common(12): print(f'   on {h:22s} dropped {bad:22s} x{n}')
out = np.round(WT * np.iinfo(CT[wa['componentType']]).max).astype(CT[wa['componentType']]) if norm else WT.astype(np.float32)
b[wo:wo + out.nbytes] = out.tobytes()
ja, jo = loc(prim['JOINTS_0']); jout = JI.astype(CT[ja['componentType']]); b[jo:jo + jout.nbytes] = jout.tobytes()
open(dst, 'wb').write(b)
