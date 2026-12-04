import json, struct, sys
for f in sys.argv[1:]:
    b=open(f,'rb').read(); l=struct.unpack('<I',b[12:16])[0]; j=json.loads(b[20:20+l])
    acc=j['accessors']
    anims=[]
    for a in j.get('animations',[]):
        tmax=max(acc[s['input']].get('max',[0])[0] for s in a['samplers'])
        anims.append((a.get('name'),round(tmax,2)))
    print(f, '| nodes',len(j['nodes']),'| skins',len(j.get('skins',[])),'| anims',anims)
