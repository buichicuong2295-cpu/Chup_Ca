import cv2, sys, numpy as np
cap=cv2.VideoCapture(sys.argv[1]); n=int(cap.get(7)); fps=cap.get(5); print("frames",n,"fps",fps, cap.get(3), cap.get(4))
idx=np.linspace(0,n-1,8).astype(int); ims=[]
for i in idx:
    cap.set(1,int(i)); ok,f=cap.read()
    if ok: f=cv2.resize(f,(448,256)); cv2.putText(f,f"{i/fps:.1f}s",(8,24),0,0.7,(0,0,255),2); ims.append(f)
g=np.vstack([np.hstack(ims[0:4]),np.hstack(ims[4:8])]); cv2.imwrite(sys.argv[2],g)
