import csv,json,sys
import sys as _s
# Uso: python3 scripts/semilla-lotowarehouse.py planilla-layout.csv croquis.png
txt=open(_s.argv[1]).read()
lines=txt.split('## Sheet name: ')[1].split('\n')[1:]
def fila(r):
    row=next(csv.reader([lines[r-1]]))
    return {c:v.strip() for c,v in enumerate(row) if v.strip() and v.strip()!=','}
S=0.0645  # metros por pixel del croquis
X=lambda col: 35+(col-49)*6.2
Y={3:362,5:384,7:420,10:442,9:428,12:450,14:478,16:520,17:525,19:545,20:550,22:597,23:600,25:622,26:628,28:683,29:688,31:707,32:712,37:742,39:775,41:790}
bloques=[];pos={}
def cancha(id,nombre,grupo,rows,col,n):
    ch=(Y[rows[1]]-Y[rows[0]]) if len(rows)>1 else 22
    b=dict(id=id,nombre=nombre,grupo=grupo,tipo='cancha',x=round(X(col)*S,2),y=round(Y[rows[0]]*S,2),filas=len(rows),cols=n,cw=round(18.6*S,3),ch=round(ch*S,3),apil=2,prof=1,off={})
    for f,r in enumerate(rows):
        vals=fila(r)
        for c in range(n):
            v=vals.get(col+3*c)
            k='%s|%d-%d'%(id,f,c)
            if v is None: b['off']['%d-%d'%(f,c)]=1
            elif v.upper()!='N': pos[k]={'it':[{'s':v,'p':2}]}
    bloques.append(b); return b
cancha('L-SUP','Línea superior','Línea superior',[3,5],115,15)
cancha('C4-A','Cancha 4 · A','Cancha 4',[7,10],119,2)
cancha('C4-B','Cancha 4 · B','Cancha 4',[7,10],139,7)
cancha('C4-C','Cancha 4 · C','Cancha 4',[16,19],115,15)
cancha('C5-E','Cancha 5 · estanterías','Cancha 5',[9,12],75,9)
cancha('C5-K','Cancha 5 · cabecera','Cancha 5',[14],49,6)
cancha('C5','Cancha 5','Cancha 5',[17,20],49,18)
cancha('C3-I','Cancha 3 · izquierda','Cancha 3',[23,26],49,18)
cancha('C3-D','Cancha 3 · derecha','Cancha 3',[22,25],115,15)
cancha('C2-D','Cancha 2 · derecha','Cancha 2',[28,31],115,15)
b=cancha('C2-I','Cancha 2 · izquierda','Cancha 2',[29,32],49,18)
# fila 34: segundo SKU dentro de las posiciones de la fila 32 (posiciones mixtas)
for c,v in fila(34).items():
    i=(c-49)//3; k='C2-I|1-%d'%i
    if k in pos: pos[k]['it'][0]['p']=1; pos[k]['it'].append({'s':v,'p':1})
    else: pos[k]={'it':[{'s':v,'p':1}]}
cancha('C1-D','Cancha 1 · derecha','Cancha 1',[39,41],82,26)
cancha('C1-I','Cancha 1 · izquierda','Cancha 1',[37],49,4)
# Zonas de pallets en piso (PP): rectángulo en px del croquis, columnas x filas, apilabilidad
PP=[('PP24A','24 PP',868,26,72,118,4,6,2),('PP98','98 PP',946,26,254,126,14,7,2),('PP17','17 PP',1204,66,36,86,2,9,2),
    ('PP15','15 PP',868,224,68,108,3,5,2),('PP84','84 PP',946,224,254,108,14,6,2),('PP10','10 PP',1204,224,36,86,2,5,2),
    ('PP36','36 PP',916,356,114,112,6,6,2),('PP42','42 PP',1066,356,104,108,6,7,2),('PP24B','24 PP (der.)',1324,356,72,108,4,6,2),
    ('PP28','28 PP',1324,553,72,107,4,7,2),('PP54','54 PP',946,626,108,174,6,9,2),('PP77','77 PP',1066,602,126,198,7,11,2),
    ('PP60','60 PP',1198,692,192,108,10,6,1)]
for id,nom,x,y,w,h,c,f,ap in PP:
    off={}
    n=int(nom.split()[0]); extra=c*f-n
    for i in range(extra): off['%d-%d'%(f-1,c-1-i)]=1
    bloques.append(dict(id=id,nombre='Zona '+nom,grupo='Pallets en piso',tipo='piso',x=round(x*S,2),y=round(y*S,2),filas=f,cols=c,cw=round(w/c*S,3),ch=round(h/f*S,3),apil=ap,prof=1,off=off))
# Categoría ABC de cada posición: se toma del color de la celda en el croquis (verde A, amarillo B, rojo C).
from PIL import Image
_im=Image.open(_s.argv[2]).convert('RGB')
_PAL={'A':(146,208,80),'B':(255,217,101),'C':(255,124,128)}
def _cat(p):
    for k,v in _PAL.items():
        if sum(abs(a-b) for a,b in zip(p,v))<40: return k
from collections import Counter as _C
for b in bloques:
    m={}
    for f in range(b['filas']):
        for c in range(b['cols']):
            if b['off'].get('%d-%d'%(f,c)): continue
            x=(b['x']+(c+.5)*b['cw'])/S; y=(b['y']+(f+.5)*b['ch'])/S; v=_C()
            for i in range(-4,5):
                for j in range(-4,5):
                    k=_cat(_im.getpixel((int(x+i*b['cw']/S*.35/4),int(y+j*b['ch']/S*.35/4))))
                    if k: v[k]+=1
            if v and v.most_common(1)[0][1]>=6: m['%d-%d'%(f,c)]=v.most_common(1)[0][0]
    if m: b['abc']=m
# Bloques que no están en el croquis (layout Noviembre 2026, PDF): alero de litro y lata, litro tipo C y rack lateral.
# Posición en metros, medida sobre el PDF del layout (mismo sistema de coordenadas que el croquis).
def _extra(id,nombre,grupo,tipo,x,y,filas,cols,cw,ch,apil,cat,uso=None):
    b=dict(id=id,nombre=nombre,grupo=grupo,tipo=tipo,x=x,y=y,filas=filas,cols=cols,cw=cw,ch=ch,apil=apil,prof=1,off={},abc={'%d-%d'%(f,c):cat for f in range(filas) for c in range(cols)})
    if uso: b['uso']=uso
    bloques.append(b)
_extra('AL-LB','Alero · litro tipo B','Alero','piso',10.72,-21.04,4,8,1.249,1.15,3,'B','litro')
_extra('AL-PL','Alero · 2 pulmones lata A','Alero','piso',10.72,-16.4,4,8,1.249,1.157,2,'A','lata')
_extra('AL-LA','Alero · litro tipo A','Alero','piso',10.72,-11.77,8,8,1.249,1.157,3,'A','litro')
_extra('AL-LC','Litro tipo C (14 pallets)','Alero','piso',38.96,-0.57,1,7,1.161,1.14,2,'C','litro')
_extra('RK-DER','Rack lateral (derecha)','Racks','rack',88.89,2.85,16,1,1.161,1.157,3,'C')
cap=sum((b['filas']*b['cols']-len(b['off']))*b['apil']*b['prof'] for b in bloques)
print(len(bloques),'bloques', sum(b['filas']*b['cols']-len(b['off']) for b in bloques),'posiciones', cap,'cap', len(pos),'ocupadas', file=sys.stderr)
sem=dict(version=1,bloquesV=2,croquis=dict(ancho=round(1417*S,3),alto=round(815*S,3)),
  trans=dict(lat=-38.889338,lng=-68.103735,ang=-17,esc=1),bloques={b['id']:b for b in bloques},pos=pos,dia='2026-11-27')
open('docs/semilla.js','w').write(
 '/* Layout inicial del depósito CD Neuquén, armado desde la planilla "Layout" (hoja Actual - ABC y Apilabilidad).\n   Posiciones en metros sobre el croquis (1 px del croquis = %s m). Lo genera scripts/semilla-lotowarehouse.py. */\nwindow.DEP_SEMILLA = %s;\n'%(S,json.dumps(sem,ensure_ascii=False,separators=(',',':'))))
