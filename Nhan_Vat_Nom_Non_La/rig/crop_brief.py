from PIL import Image, ImageDraw
import os
src = r"C:\Users\CPU60317\AppData\Local\Temp\claude\7f9eef6187935734\81b1320e-0226-4049-937a-ed493ad9cc70\images"
out = r"E:\Chup_Ca\Nhan_Vat_Nom_Non_La\rig\views"
def load(n):
    im = Image.open(os.path.join(src, f"{n}.webp")).convert("RGB"); print(n, im.size); return im
def blank(im, box):
    bg = im.getpixel((5, 5)); ImageDraw.Draw(im).rectangle(box, fill=bg); return im
# 11: front T-pose with hat + bag, nom on the left -> paint the nom out
im = load(11); w, h = im.size
blank(im, (0, int(h*0.52), int(w*0.37), h)).save(os.path.join(out, "front.png"))
# 7: side (faces left) | back T-pose | nom
im = load(7); w, h = im.size
im.crop((int(w*0.12), 0, int(w*0.39), h)).save(os.path.join(out, "left.png"))
b = im.copy(); blank(b, (int(w*0.725), int(h*0.52), w, h))
b.crop((int(w*0.385), 0, int(w*0.835), h)).save(os.path.join(out, "back.png"))
im.crop((int(w*0.725), int(h*0.52), int(w*0.91), int(h*0.96))).save(os.path.join(out, "nom.png"))
# keep the other brief sheets for reference
for n in (5, 6, 8, 9, 10):
    load(n).save(os.path.join(out, f"brief_{n}.png"))
