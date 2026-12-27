# Baut das Benutzerhandbuch neu: Bildschirmfotos aus der Vorschau mit Beispieldaten,
# dann HTML und PDF. Text: inhalt.html. Aufruf im Projektordner:
#   python tools/handbuch/build.py            (braucht Pillow und PyMuPDF)
import sys,re,base64,json,subprocess,os,io,time,shutil
from PIL import Image
sys.stdout.reconfigure(encoding='utf-8')
S=os.path.dirname(os.path.abspath(__file__)); ROOT=os.path.dirname(os.path.dirname(S))
os.makedirs(S+'/img',exist_ok=True)
def electron(script,timeout):
    env={k:v for k,v in os.environ.items() if k!='ELECTRON_RUN_AS_NODE'}
    return subprocess.run([ROOT+'/node_modules/electron/dist/electron.exe',f'{S}/{script}'],env=env,cwd=ROOT,check=True,timeout=timeout,stdout=subprocess.PIPE,stderr=subprocess.STDOUT).stdout.decode('utf-8','replace')
start=time.time()
electron('setup.js',60); out=electron('shots.js',120)
# Bricht die Aufnahme mittendrin ab, blieben sonst unbemerkt alte Bilder stehen.
assert 'FEHLER' not in out and 'Konsolenfehler []' in out,out
src=open(S+'/inhalt.html',encoding='utf-8').read()
ver=json.load(open(ROOT+'/package.json',encoding='utf-8'))['version']
alt=dict(re.findall(r'\{\{img:(\w+)\}\}<figcaption>(.*?)</figcaption>',src))
def img(m):
    n=m.group(1); f=ROOT+'/logo.png' if n=='logo' else f'{S}/img/{n}.png'
    assert n=='logo' or os.path.getmtime(f)>=start-2,'Bild nicht neu: '+n
    im=Image.open(f); b=io.BytesIO()
    if n!='logo': im=im.convert('RGB').quantize(256,dither=0)
    im.save(b,'PNG',optimize=True)
    return f'<img alt="{alt.get(n,"WorkFlow Manager").replace(chr(34),"")}" src="data:image/png;base64,{base64.b64encode(b.getvalue()).decode()}">'
src=src.replace('{{version}}',ver); src=re.sub(r'\{\{img:(\w+)\}\}',img,src)
heads=[]
def hid(m):
    if m.group(2)=='Inhalt': return m.group(0)
    heads.append(m.group(2)); return f'<h1 id="k{len(heads)}"{m.group(1)}>{m.group(2)}</h1>'
src=re.sub(r'<h1([^>]*)>(.*?)</h1>',hid,src)
def write(pages):
    toc=''.join(f'<li><a href="#k{i+1}"><span>{h}</span><span>{pages.get(h,"")}</span></a></li>' for i,h in enumerate(heads))
    open(S+'/Benutzerhandbuch.html','w',encoding='utf-8').write(src.replace('{{toc}}',toc))
    electron('pdf.js',45)
    import fitz
    d=fitz.open(S+'/Benutzerhandbuch.pdf'); out={}
    for n,pg in enumerate(d,1):
        for bl in pg.get_text('dict')['blocks']:
            for l in bl.get('lines',[]):
                t=''.join(x['text'] for x in l['spans']).strip()
                if n>2 and t in heads and l['spans'][0]['size']>17: out.setdefault(t,n)
    k=len(d); d.close()
    return out,k
p,_=write({}); q,n=write(p); assert p==q and list(q)==heads and list(q.values())==sorted(q.values()),(p,q,heads)
# Die HTML-Datei bleibt hier im Ordner (nicht im Repo), nur die PDF wird veroeffentlicht.
shutil.copyfile(S+'/Benutzerhandbuch.pdf',ROOT+'/Benutzerhandbuch.pdf')
print(n,'Seiten',q)
