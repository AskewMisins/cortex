import math
src = open(__file__.replace('icon-cortex-c.py','icon-shapes.py')).read()
exec(src[:src.index("P='#5b2bd6'")])
def ring(angles, r=0.29, cx=0.5, cy=0.5):
    return [(cx + r*math.cos(math.radians(a)), cy + r*math.sin(math.radians(a))) for a in angles]
EIGHT = ring([-38, -78, -118, -158, 158, 118, 78, 38], r=0.295)
P='#5b2bd6'
final = solid_c(P,'#ffffff',EIGHT,w=0.12)
final.convert('RGB').save('cortex-c-final-1024.png')
sil = solid_c((0,0,0,0),'#ffffff',EIGHT,w=0.12)
sil.save('cortex-c-silhouette-1024.png')
sizes=[200,128,96,48]
out=Image.new('RGB',(560,240),'#202020'); x=10
for s in sizes:
    t=final.resize((s,s),Image.LANCZOS)
    m=Image.new('L',(s*4,s*4),0); ImageDraw.Draw(m).ellipse((0,0,s*4-1,s*4-1),fill=255); m=m.resize((s,s),Image.LANCZOS)
    out.paste(t,(x,(240-s)//2),m); x+=s+12
out.save('cfinal-preview.png')
