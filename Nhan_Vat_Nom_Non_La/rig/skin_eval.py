import json, struct, numpy as np, sys, matplotlib
matplotlib.use("Agg"); import matplotlib.pyplot as plt
f, anim_name, t_eval, outpng = sys.argv[1], sys.argv[2], float(sys.argv[3]), sys.argv[4]
b=open(f,'rb').read(); l=struct.unpack('<I',b[12:16])[0]; j=json.loads(b[20:20+l]); binoff=20+l+8
def read(ai):
    a=j['accessors'][ai]; bv=j['bufferViews'][a['bufferView']]
    ct={5126:np.float32,5123:np.uint16,5121:np.uint8,5125:np.uint32}[a['componentType']]
    nc={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4,'MAT4':16}[a['type']]
    o=binoff+bv.get('byteOffset',0)+a.get('byteOffset',0)
    arr=np.frombuffer(b,dtype=ct,count=a['count']*nc,offset=o).reshape(a['count'],nc).astype(np.float64)
    if a.get('normalized') and ct!=np.float32: arr=arr/np.iinfo(ct).max
    return arr
nodes=j['nodes']; par={}
for i,n in enumerate(nodes):
    for c in n.get('children',[]): par[c]=i
trs=[{'translation':np.array(n.get('translation',[0,0,0]),float),'rotation':np.array(n.get('rotation',[0,0,0,1]),float),'scale':np.array(n.get('scale',[1,1,1]),float)} for n in nodes]
anim=[a for a in j['animations'] if a['name']==anim_name][0]
for c in anim['channels']:
    s=anim['samplers'][c['sampler']]; t=read(s['input'])[:,0]; v=read(s['output'])
    k=np.searchsorted(t,t_eval)
    if k<=0: val=v[0]
    elif k>=len(t): val=v[-1]
    else:
        if s.get('interpolation')=='STEP': val=v[k-1]
        else:
            a_=(t_eval-t[k-1])/(t[k]-t[k-1]); v0,v1=v[k-1],v[k]
            if c['target']['path']=='rotation' and np.dot(v0,v1)<0: v1=-v1
            val=v0*(1-a_)+v1*a_
            if c['target']['path']=='rotation': val/=np.linalg.norm(val)
    trs[c['target']['node']][c['target']['path']]=val
def M(i):
    x,y,z,w=trs[i]['rotation']; R=np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],[2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],[2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])
    T=np.eye(4); T[:3,:3]=R*trs[i]['scale']; T[:3,3]=trs[i]['translation']; return T
def W(i):
    m=M(i)
    while i in par: i=par[i]; m=M(i)@m
    return m
sk=j['skins'][0]; ibm=read(sk['inverseBindMatrices']).reshape(-1,4,4).transpose(0,2,1)
J=[W(ji)@ibm[k] for k,ji in enumerate(sk['joints'])]; J=np.array(J)
p=j['meshes'][0]['primitives'][0]['attributes']
P=read(p['POSITION']); JI=read(p['JOINTS_0']).astype(int); WT=read(p['WEIGHTS_0'])
Ph=np.c_[P,np.ones(len(P))]
out=np.zeros((len(P),4))
for k in range(4): out+=WT[:,k:k+1]*np.einsum('nij,nj->ni',J[JI[:,k]],Ph)
# mesh node world transform
mn=[i for i,n in enumerate(nodes) if 'mesh' in n][0]
names=[nodes[i]['name'] for i in sk['joints']]
tw=[k for k,n in enumerate(names) if 'Twist' in n]
istw=np.isin(JI,tw).any(1)
q=out[:,:3]
print('bbox',q.min(0).round(3),q.max(0).round(3))
fig,ax=plt.subplots(1,2,figsize=(12,6))
for a,(i0,i1) in zip(ax,[(0,1),(2,1)]):
    a.scatter(q[::3,i0],q[::3,i1],s=.2,c='gray'); a.scatter(q[istw,i0],q[istw,i1],s=.5,c='r'); a.set_aspect('equal')
plt.savefig(outpng,dpi=60)
far=np.abs(q[:,0])>0.28
from collections import Counter
cnt=Counter()
for v in np.where(far)[0]:
    for k in range(4):
        if WT[v,k]>0.05: cnt[names[JI[v,k]]]+=1
print('far verts',far.sum(), cnt.most_common(8))
# rest positions of far verts
print('rest bbox of far verts', P[far].min(0).round(3), P[far].max(0).round(3))
hand=[k for k,n in enumerate(names) if n.endswith('LeftHand')][0]
print('LeftHand world now', (W(sk['joints'][hand]))[:3,3].round(3))
for nm in ['mixamorig:LeftArm','mixamorig:LeftForeArm','mixamorig:LeftHand','mixamorig:LeftHandIndex1','mixamorig:LeftHandIndex4']:
    if nm in names: print(nm, W(sk['joints'][names.index(nm)])[:3,3].round(3))
