"""Actual Edge/WebView engine WebP supplement export, with source Blob and PDF unchanged.
Run with Python dependencies websocket-client/Pillow/PyMuPDF and Node/Vite installed.
Optional PAPEREAD_TEST_NODE points to the desired Node executable.
"""
import base64, hashlib, io, json, os, pathlib, shutil, socket, subprocess, time, urllib.request, uuid
import websocket
import pymupdf as fitz
from PIL import Image

root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/('webp-export-edge-'+uuid.uuid4().hex[:8]);run.mkdir(parents=True)
doc=fitz.open();page=doc.new_page(width=600,height=800);page.insert_text((50,80),'Original searchable PDF')
source=doc.tobytes();doc.close()
# Transparent left half, vivid red right half; exact 2:1 aspect and lossless.
im=Image.new('RGBA',(120,60),(0,0,0,0))
im.paste((230,20,40,255),(60,0,120,60))
buf=io.BytesIO();im.save(buf,format='WEBP',lossless=True);webp=buf.getvalue()
source_b64=base64.b64encode(source).decode();webp_b64=base64.b64encode(webp).decode()
entry=root/'web'/('__webp_fixture_'+uuid.uuid4().hex[:8]+'.html')
entry.write_text('<!doctype html><html><body>WebP fixture</body></html>',encoding='utf-8')
def free_port():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def wait(fn, timeout=35):
    deadline=time.monotonic()+timeout;err=None
    while time.monotonic()<deadline:
        try:
            value=fn()
            if value:return value
        except Exception as e:err=e
        time.sleep(.15)
    raise AssertionError(f'timed out: {err!r}')
def start(args,cwd):
    return subprocess.Popen(args,cwd=cwd,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
node=os.environ.get('PAPEREAD_TEST_NODE') or shutil.which('node') or 'node'
port=free_port();browser_port=free_port();edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
vite=browser=None
try:
    vite=start([node,str(root/'web/node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',str(port),'--strictPort'],root/'web')
    base=f'http://127.0.0.1:{port}/'
    wait(lambda:urllib.request.urlopen(base+entry.name,timeout=1).status==200)
    browser=start([str(edge),'--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+str(browser_port),'--remote-allow-origins=*','--no-proxy-server','--user-data-dir='+str(run/'profile'),'about:blank'],root)
    target=next(x for x in wait(lambda:json.load(urllib.request.urlopen(f'http://127.0.0.1:{browser_port}/json/list',timeout=1))) if x['type']=='page')
    ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=50)
    seq=0;errors=[]
    def cdp(method,params=None):
        global seq
        seq+=1;ws.send(json.dumps({'id':seq,'method':method,'params':params or {}}))
        while True:
            msg=json.loads(ws.recv())
            if msg.get('method')=='Runtime.exceptionThrown':errors.append(msg.get('params'))
            if msg.get('id')==seq:
                if 'error' in msg:raise RuntimeError(msg['error'])
                return msg.get('result',{})
    cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable')
    cdp('Network.setBlockedURLs',{'urls':['https://*']})
    cdp('Page.navigate',{'url':base+entry.name})
    expression=r"""
(async(sourceB64,imageB64)=>{
 const toBytes=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
 const source=toBytes(sourceB64),webp=toBytes(imageB64),blob=new Blob([webp],{type:'image/webp'});
 const hash=async b=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',b))].map(x=>x.toString(16).padStart(2,'0')).join('');
 const webpSha=await hash(await blob.arrayBuffer()),sourceSha=await hash(source);
 const {exportAnnotatedPdf}=await import('/src/lib/annotatedPdfExport.ts');
 const {webpToPng}=await import('/src/lib/webpExport.ts');
 const result=await exportAnnotatedPdf(source,[],[{id:'w',paperId:'p',anchorPage:1,position:'after',createdAt:1,template:'blank',width:595,height:842,strokes:[],image:blob}]);
 const png=await webpToPng(webp);
 const bitmap=await createImageBitmap(new Blob([png],{type:'image/png'}));
 const dims=[bitmap.width,bitmap.height];bitmap.close();

 // Invalid image with legal-looking dimensions, but no VP8L payload.
 const invalid=new Uint8Array(26);const dv=new DataView(invalid.buffer);
 invalid.set(new TextEncoder().encode('RIFF'));dv.setUint32(4,18,true);invalid.set(new TextEncoder().encode('WEBPVP8L'),8);
 dv.setUint32(16,5,true);invalid[20]=0x2f;
 let malformed='';try{await webpToPng(invalid)}catch(e){malformed=e.message}
 // Oversized frame must fail before decoding, even when compressed file is tiny.
 const oversized=invalid.slice();new DataView(oversized.buffer).setUint32(21,(16383|(16383<<14))>>>0,true)
 const actualBitmap=window.createImageBitmap;
 let decodeCalls=0;window.createImageBitmap=(...args)=>{decodeCalls++;return actualBitmap(...args)};
 let oversizedError='';try{await webpToPng(oversized)}catch(e){oversizedError=e.message}
 window.createImageBitmap=actualBitmap;
 const toB64=b=>{let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s)};
 return {pdf:toB64(result.bytes),pages:result.pageCount,supplements:result.supplementCount,dims,
 webpSha,afterWebp:await hash(await blob.arrayBuffer()),sourceSha,afterSource:await hash(source),malformed,oversizedError,decodeCalls};
})
"""
    evaluated=cdp('Runtime.evaluate',{'expression':expression+'('+json.dumps(source_b64)+','+json.dumps(webp_b64)+')','awaitPromise':True,'returnByValue':True})
    assert not evaluated.get('exceptionDetails'),evaluated.get('exceptionDetails')
    result=evaluated['result']['value']
    assert result['pages']==2 and result['supplements']==1 and result['dims']==[120,60],result
    assert result['webpSha']==result['afterWebp']==hashlib.sha256(webp).hexdigest()
    assert result['sourceSha']==result['afterSource']==hashlib.sha256(source).hexdigest()
    assert result['malformed'] and 'WebP' in result['malformed'],result
    assert '像素过大' in result['oversizedError'] and result['decodeCalls']==0,result
    output=run/'webp-supplement.pdf';output.write_bytes(base64.b64decode(result['pdf']))
    with fitz.open(output) as pdf:
        assert len(pdf)==2 and 'Original searchable PDF' in pdf[0].get_text()
        page=pdf[1];images=page.get_images(full=True)
        assert len(images)==1 and images[0][1]>0,'PNG alpha mask missing'
        rects=page.get_image_rects(images[0][0]);assert len(rects)==1
        assert abs(rects[0].width/rects[0].height-2)<.01,rects
        pix=page.get_pixmap();assert pix.pixel(int(pix.width*.25),int(pix.height*.5))==(255,255,255)
        pixel=pix.pixel(int(pix.width*.75),int(pix.height*.5));assert pixel[0]>210 and pixel[1]<45 and pixel[2]<70,pixel
        pix.save(run/'webp-page.png')
    assert not errors,errors
    print('PASS real Edge WebP supplementary image: aspect, alpha mask, pixels, source bytes/hash unchanged, malformed decode and huge frame preflight')
    print('RUN',run)
    ws.close()
finally:
    for proc in (browser,vite):
        if proc and proc.poll() is None:proc.terminate();proc.wait(timeout=15)
    entry.unlink(missing_ok=True)
