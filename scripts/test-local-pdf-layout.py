import base64,json,pathlib,socket,subprocess,threading,time,urllib.request,sys,uuid,http.server
import websocket
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/'local-pdf-layout-test';run.mkdir(parents=True,exist_ok=True)
import fitz,io
from PIL import Image, ImageDraw
pdf=run/'synthetic-layout.pdf'
doc=fitz.open();doc.set_metadata({'title':'Synthetic structured paper','author':'Alice Example, David Example'})
p=doc.new_page(width=600,height=800)
def line(page,x,y,t,sz=11,font='helv'):page.insert_text((x,y),t,fontsize=sz,fontname=font)
line(p,115,65,'Synthetic structured paper',22)
line(p,120,96,'Alice Example, David Example',12)
line(p,155,110,'Institute of Synthetic Research',11)
line(p,45,150,'Abstract',14)
for j,t in enumerate(['The study has genuine left-column text.','The next line continues without mixing','with the right paragraph.']):line(p,45,170+j*14,t)
for j,t in enumerate(['The right column starts separately.','More evidence remains on the right.']):line(p,325,170+j*14,t)
line(p,45,235,'Methods',14);line(p,45,252,'Paragraphs after headings retain a logical boundary.')
line(p,100,297,'E = m c^2  (1)',13)
line(p,325,720,'A continuing result at the bottom of the page')
line(p,325,734,'ends with the observed precision p =')
p2=doc.new_page(width=600,height=800)
line(p2,45,70,'0.82 for the example, as expected.')
line(p2,45,110,'Further evidence begins in a distinct paragraph.')
im=Image.new('RGB',(180,100),'white');draw=ImageDraw.Draw(im);draw.rectangle((15,15,160,85),fill=(37,99,235));buf=io.BytesIO();im.save(buf,format='PNG')
p2.insert_image(fitz.Rect(50,145,230,245),stream=buf.getvalue())
line(p2,50,265,'Figure 1: Synthetic embedded image.')
p2.draw_rect(fitz.Rect(340,145,520,245),color=(0,0,0),width=1)
p2.draw_rect(fitz.Rect(355,170,420,215),fill=(0.2,.5,.8),color=(0,0,0))
p2.draw_rect(fitz.Rect(440,155,500,215),fill=(.8,.2,.3),color=(0,0,0))
line(p2,340,265,'Figure 2: Original vector chart.')
# Borderless table with actual repeated x-coordinate cell starts.
for row,y in [(['Metric','Value','Status'],335),(['A','0.82','Ready'],351),(['B','0.91','Ready'],367)]:
 for x,cell in zip([50,135,220],row): line(p2,x,y,cell)
line(p2,50,389,'Table 3: Measurements.',10)
doc.save(pdf);doc.close()
acl=root/'.tmp'/'mobile-reflow-quality'/'acl-public-test.pdf'
tag=uuid.uuid4().hex[:8]
html=root/'web'/('.tmp-layout-'+tag+'.html');tsx=root/'web'/('.tmp-layout-'+tag+'.tsx')
html.write_text('<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><input id="input" type="file" accept="application/pdf"/><div id="status"></div><script type="module" src="/'+tsx.name+'"></script></body></html>',encoding='utf-8')
tsx.write_text("""import {importLocalPdf,readOffline,ensureLocalPdfText,saveOfflineBlocks} from './src/lib/offlineStore';
const input=document.querySelector<HTMLInputElement>('#input')!;
async function run(file:File){const item=await importLocalPdf(file),local=await readOffline(item.id);if(!local?.pdfUrl)throw Error('No PDF URL');
const result=await ensureLocalPdfText(item.id,local.pdfUrl);sessionStorage.setItem('layout-test-id',item.id);
(window as any).layout={id:item.id,blocks:result.blocks,metadata:result.metadata,indexedPages:result.indexedPages,artworkIncomplete:result.artworkIncomplete};
const images=result.blocks.flatMap(b=>[b.image_path,...(b.inline_math||[]).map(m=>m.image_path)].filter(Boolean));const details=[];
for(const src of images){const blob=await fetch(src!).then(r=>r.blob()),bmp=await createImageBitmap(blob);details.push({src,size:blob.size,w:bmp.width,h:bmp.height});bmp.close()}
(window as any).layout.images=details;(window as any).saveFixture=async()=>{await saveOfflineBlocks(item.id,result.blocks.map(b=>({...b,translated:b.kind==='para'?'sample translated':b.translated})),'zh-Hans')};
document.getElementById('status')!.textContent='done'}
input.onchange=()=>void run(input.files![0]).catch(e=>{(window as any).layoutError=String(e);document.getElementById('status')!.textContent='error: '+String(e)});
(window as any).reloadFixture=async()=>{const v=await readOffline(sessionStorage.getItem('layout-test-id')!);return {paper:v?.paper,textIndexReady:v?.textIndexReady,firstImage:await fetch(v?.paper.blocks.find(b=>b.image_path)?.image_path||'').then(r=>r.blob()).then(b=>b.size)}}
""",encoding='utf-8')
def wait(fn,sec=30):
 end=time.monotonic()+sec;err=None
 while time.monotonic()<end:
  try:
   v=fn()
   if v:return v
  except Exception as e:err=e
  time.sleep(.2)
 raise AssertionError(f'timed out: {err!r}')

with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
vitelog=(run/'vite.log').open('wb')
vite=subprocess.Popen(['node',str(root/'web/node_modules/vite/bin/vite.js'),'--host','127.0.0.1','--port',str(port),'--strictPort'],cwd=root/'web',stdout=vitelog,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
wait(lambda:urllib.request.urlopen(f'http://127.0.0.1:{port}/'+html.name,timeout=2).status==200,30)
with socket.socket() as s:s.bind(('127.0.0.1',0));bp=s.getsockname()[1]
edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
browser=subprocess.Popen([str(edge),'--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+str(bp),'--remote-allow-origins=*','--user-data-dir='+str(run/('profile-'+uuid.uuid4().hex[:8])),'--no-proxy-server','--window-size=1200,900','about:blank'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
try:
 target=next(x for x in wait(lambda:json.load(urllib.request.urlopen(f'http://127.0.0.1:{bp}/json/list',timeout=1))) if x['type']=='page')
 ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=30)
 req=0;errors=[]
 def cdp(method,params=None):
  global req
  req+=1;ws.send(json.dumps({'id':req,'method':method,'params':params or {}}))
  while True:
   d=json.loads(ws.recv())
   if d.get('method')=='Runtime.exceptionThrown':errors.append(d.get('params',{}))
   if d.get('id')==req:
    if 'error' in d:raise RuntimeError(d)
    return d.get('result',{})
 def js(expr,await_promise=False):
  r=cdp('Runtime.evaluate',{'expression':expr,'returnByValue':True,'awaitPromise':await_promise})
  if 'exceptionDetails' in r:raise RuntimeError(r['exceptionDetails'])
  return r['result'].get('value')
 def click(sel):
  assert js("(()=>{const n=document.querySelector("+json.dumps(sel)+");if(!n)return false;n.click();return true})()"),sel
 def clicktext(sel,phrase):
  assert js("(()=>{const n=[...document.querySelectorAll("+json.dumps(sel)+")].find(n=>n.textContent.includes("+json.dumps(phrase)+"));if(!n)return false;n.click();return true})()"),(sel,phrase)
 def snap(name):(run/name).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False})['data']))
 def size(w,h):
  cdp('Emulation.setDeviceMetricsOverride',{'width':w,'height':h,'deviceScaleFactor':1,'mobile':True,'screenWidth':w,'screenHeight':h})
  cdp('Emulation.setTouchEmulationEnabled',{'enabled':True,'maxTouchPoints':5})
 def upload(file=pdf):
  root_node=cdp('DOM.getDocument')['root']['nodeId']
  node=cdp('DOM.querySelector',{'nodeId':root_node,'selector':'#input'})['nodeId']
  cdp('DOM.setFileInputFiles',{'nodeId':node,'files':[str(file)]})
 def touch(typ,points):
  cdp('Input.dispatchTouchEvent',{'type':typ,'touchPoints':[dict(x=x,y=y,id=i) for i,(x,y) in enumerate(points)]})
 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*','http://localhost:*']})


 base=f'http://127.0.0.1:{port}/{html.name}?edition=mobile'
 size(390,844);cdp('Page.navigate',{'url':base});wait(lambda:js("typeof window.reloadFixture==='function'"),30)
 def extract(file):
  upload(file)
  wait(lambda:js("(document.getElementById('status')?.textContent||'').startsWith('done') || !!window.layoutError"),120)
  err=js("window.layoutError");assert not err,err
  return js("window.layout")
 fixture=extract(pdf)
 (run/'synthetic.json').write_text(json.dumps(fixture,ensure_ascii=False,indent=2),encoding='utf-8')
 print('synthetic',[(b['kind'],b['page'],b['text'][:60],bool(b['image_path'])) for b in fixture['blocks']],fixture['metadata'])
 assert fixture['indexedPages']==2
 assert fixture['metadata']['title']=='Synthetic structured paper'
 assert any('The study has genuine left-column text.' in b['text'] and 'The next line' in b['text'] and 'The right column' not in b['text'] for b in fixture['blocks'])
 assert any('The right column starts separately.' in b['text'] and 'More evidence' in b['text'] and 'The next line' not in b['text'] for b in fixture['blocks'])
 assert any(b['kind']=='equation' and b['image_path'] for b in fixture['blocks'])
 assert len([b for b in fixture['blocks'] if b['kind']=='figure' and b['image_path']])>=2
 semantic=next(b for b in fixture['blocks'] if b['kind']=='table' and b['caption'].startswith('Table 3:'))
 assert 'data-paperead-verified="1"' in semantic['table_html'] and all(text in semantic['table_html'] for text in ['Metric','Value','Status','0.82','0.91','Ready']),semantic
 assert semantic['table_html'].count('<tr>')==3 and (semantic['table_html'].count('<td>')+semantic['table_html'].count('<th>'))==9,semantic
 assert semantic['image_path'] and not any('Metric' in b['text'] for b in fixture['blocks'] if b['kind']=='para')
 assert any('observed precision p =' in b['text'] and '0.82' in b['text'] and len(b.get('bboxes',[]))==2 for b in fixture['blocks'])
 assert all(a['size']>100 and a['w']>15 and a['h']>10 for a in fixture['images'])
 js("window.saveFixture()",True);cdp('Page.reload')
 wait(lambda:js("typeof window.reloadFixture==='function'"))
 reload=js("window.reloadFixture()",True)
 assert reload['textIndexReady'] and reload['firstImage']>100
 assert any(b['translated']=='sample translated' for b in reload['paper']['blocks'])
 if acl.is_file():
  js("document.getElementById('status').textContent='';delete window.layout;delete window.layoutError")
  result=extract(acl)
  (run/'acl.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
  print('ACL',result['metadata'],result['indexedPages'],len(result['blocks']),'assets',len(result['images']))
  print('ACL Figure 1 candidates',[(b['page'],b.get('caption'),b['bbox'],b['image_path']) for b in result['blocks'] if b['kind']=='figure'])
  assert result['indexedPages']>=4
  assert result['metadata']['authors']=='Davis Bartles, Deepak Gupta, and Dina Demner-Fushman'
  table1=next(b for b in result['blocks'] if b['page']==2 and b['kind']=='table' and b['caption'].startswith('Table 1:'))
  assert table1['image_path'] and table1['bbox'][1]<75 and table1['bbox'][3]>340 and 'Manually Extracted Nuggets' in table1['text'] and 'Runx2 mutation can cause other dental problems' in table1['text'],table1
  assert not any('Runx2 mutation can cause other dental problems' in b['text'] and b['kind']=='para' for b in result['blocks'])
  assert any(b['page']==1 and 'a set of answers or documents containing information needed' in b['text'] and len(b.get('bboxes',[]))>=2 for b in result['blocks']),[(b['page'],b['text'][:120],b['text'][-120:]) for b in result['blocks'] if 'docu-' in b['text'] or b['text'].startswith('ments')]
  assert not any(b['kind']=='para' and b['text'].startswith('ments containing') for b in result['blocks'])
  assert table1['table_html'].count('<tr>')==14 and 'data-paperead-verified="1"' in table1['table_html'],table1['table_html']
  assert table1['caption'].endswith('and LLM for the same query and answer pair.'),table1['caption']
  table2=next(b for b in result['blocks'] if b['page']==4 and b['kind']=='table' and b['caption'].startswith('Table 2:'))
  assert table2['table_html'].count('<td>')==17*13 and 'colspan="4"' in table2['table_html'],table2['table_html']
  table3=next(b for b in result['blocks'] if b['page']==10 and b['kind']=='table' and b['caption'].startswith('Table 3:'))
  assert 'data-paperead-verified="1"' in table3['table_html'] and '<sup>16</sup>' in table3['table_html'] and 'Gemini 2.0 Flash' in table3['table_html'],table3['table_html']
  print('ACL Table1',table1['bbox'],len(table1['text']), 'structured',bool(table1['table_html']), 'Table2/3 structured',bool(table2['table_html']),bool(table3['table_html']))
  assert 'National Library of Medicine' in result['metadata']['affiliation']
  assert result['metadata']['bibliography']['year']=='2025'
  assert any('Once the assignment is' in b['text'] and 'precision' in b['text'] and 'and recall' in b['text'] for b in result['blocks'] if b['page']==3)
  assert any('precision' in b['text'] and any(m.get('latex') or m.get('image_path') for m in b.get('inline_math',[])) for b in result['blocks'] if b['page']==3)
  assert any(b['page']==4 and b['kind']=='figure' and b['image_path'] and 'Figure 1' in b['caption'] for b in result['blocks'])
  fig=next(b for b in result['blocks'] if b['page']==4 and b['kind']=='figure' and b['image_path'] and 'Figure 1' in b['caption'])
  formula=next(b for b in result['blocks'] if b['page']==3 and 'precision' in b['text'] and 'and recall' in b['text'])
  for prefix in ['p','r']:
   math=next(m for m in formula['inline_math'] if m['source'].strip().startswith(prefix) and '=' in m['source'])
   assert math['latex'] and not math['fallback'] and not math.get('image_path'),math
  assert 'respectively' in formula['text'] and 'formulate' in formula['text'] and 'problem' in formula['text']
  for label,src in [('table1',table1['image_path']),('table2',table2['image_path']),('table3',table3['image_path']),('figure1',fig['image_path'])]:
   data_url=js("fetch("+json.dumps(src)+").then(r=>r.blob()).then(b=>new Promise(resolve=>{let r=new FileReader();r.onload=()=>resolve(r.result);r.readAsDataURL(b)}))",True)
   (run/('acl-'+label+'.png')).write_bytes(base64.b64decode(data_url.split(',',1)[1]))
 print('PASS browser local PDF import, layout/figure/equation pixel crops, cross-page join, persistence')
 assert not errors,errors
finally:
 browser.terminate();vite.terminate();vitelog.close();html.unlink(missing_ok=True);tsx.unlink(missing_ok=True)
