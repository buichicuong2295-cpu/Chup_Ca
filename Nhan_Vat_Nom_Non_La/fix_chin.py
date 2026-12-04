import trimesh, numpy as np, sys, cv2
from PIL import Image
src,dst=sys.argv[1],sys.argv[2]
sc=trimesh.load(src); key=list(sc.geometry.keys())[0]; m=sc.geometry[key]
tex=m.visual.material.baseColorTexture; a=np.array(tex.convert("RGB")); H,W,_=a.shape
uv=m.visual.uv.copy(); uv[:,1]=1-uv[:,1]
pos=np.full((H,W,3),np.nan,np.float32)
tu=uv[m.faces]*[W,H]; tv=m.vertices[m.faces]
for t in range(len(m.faces)):
    p=tu[t]; x0,y0=np.floor(p.min(0)).astype(int); x1,y1=np.ceil(p.max(0)).astype(int)
    x0=max(x0,0);y0=max(y0,0);x1=min(x1,W-1);y1=min(y1,H-1)
    if x1<x0 or y1<y0: continue
    xs,ys=np.meshgrid(np.arange(x0,x1+1)+.5,np.arange(y0,y1+1)+.5)
    d=(p[1,1]-p[2,1])*(p[0,0]-p[2,0])+(p[2,0]-p[1,0])*(p[0,1]-p[2,1])
    if abs(d)<1e-9: continue
    l1=((p[1,1]-p[2,1])*(xs-p[2,0])+(p[2,0]-p[1,0])*(ys-p[2,1]))/d
    l2=((p[2,1]-p[0,1])*(xs-p[2,0])+(p[0,0]-p[2,0])*(ys-p[2,1]))/d
    l3=1-l1-l2; ok=(l1>=0)&(l2>=0)&(l3>=0)
    P=l1[...,None]*tv[t,0]+l2[...,None]*tv[t,1]+l3[...,None]*tv[t,2]
    sub=pos[y0:y1+1,x0:x1+1]; sub[ok]=P[ok]
x,y,z=pos[...,0],pos[...,1],pos[...,2]
zone=(~np.isnan(x))&(y>0.03)&(y<0.109)&(z>-0.03)&(np.abs(x)<0.16)
af=a.astype(float); R,G,B=af[...,0],af[...,1],af[...,2]
notblue=(B<R)
skinref=zone&notblue&(R>170)&(R-B>60)&(G>110)
med=np.median(af[skinref],axis=0); print("skin median",med)
dist=np.linalg.norm(af-med,axis=2)
bad=zone&notblue&(dist>28)
print("bad px",bad.sum())
bad=cv2.dilate(bad.astype(np.uint8),np.ones((5,5),np.uint8),iterations=2)
bad=(bad>0)&zone&notblue
out=cv2.inpaint(a,(bad*255).astype(np.uint8),6,cv2.INPAINT_TELEA)
# soften: blur only inside the repaired area
bl=cv2.GaussianBlur(out,(0,0),3); out=np.where(bad[...,None],bl,out)
m.visual.material.baseColorTexture=Image.fromarray(out)
sc.export(dst); print("saved",dst)
