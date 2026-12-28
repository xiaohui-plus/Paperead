"""Real isolated Edge viewports with synthetic Zotero data and mocked native transport.
Never touches a real account or sends traffic to Zotero.
"""
import base64,json,os,pathlib,socket,subprocess,sys,threading,time,urllib.request,uuid
import httpx,pymupdf,uvicorn,websocket
from fastapi import FastAPI
from fastapi.responses import Response
root=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from server import zotero_web
from server.store import LibraryStore

run=root/".tmp"/("zotero-cloud-edge-"+uuid.uuid4().hex[:8]);run.mkdir(parents=True)
fixture=root/"web"/(".zotero-cloud-fixture-"+uuid.uuid4().hex[:8]);fixture.mkdir()
store=LibraryStore(run/"desktop-library")
def pdf(label):
 d=pymupdf.open()
 for index in range(3):
  p=d.new_page();p.insert_text((50,50),label+" / Page "+str(index+1))
  for y in range(90,710,30):p.insert_text((50,y),"Synthetic page text for continuous scrolling.",fontsize=11)
 value=d.tobytes();d.close();return value
local_a=store.add("chosen.pdf",pdf("desktop chosen"),{"title":"Chosen local"})
local_b=store.add("other.pdf",pdf("desktop other"),{"title":"Unselected local"})
remote=pdf("remote synthetic content");remote2=pdf("other remote")
calls=[]
def item(key,title):
 return {"key":key,"version":1,"data":{"itemType":"journalArticle","title":title,"creators":[{"creatorType":"author","firstName":"Lei","lastName":"Shi"},{"creatorType":"editor","name":"Synthetic editor"}],"publicationTitle":"Synthetic journal","journalAbbreviation":"SJ","series":"Research Series","tags":[{"tag":"Graph"},{"tag":"Research"}],"abstractNote":"Synthetic abstract for rich metadata.","date":"2026-03-12","volume":"12","issue":"4","pages":"20-29","DOI":"10.0000/synthetic","collections":["COLL0001"]}}
items=[item("PAPER001","Remote chosen"),item("PAPER002","Remote unselected")]
for key,title in [("PAPER003","A Comparative Study of Literature Retrieval and Large Language Models"),("PAPER004","Practical Evaluation of Scientific Document Translation"),("PAPER005","Cross-device Research Notes and Academic Reading")]:
 row=item(key,title);row["data"].update(itemType="attachment",filename=key+".pdf",contentType="application/pdf",linkMode="imported_file",md5="synthetic-"+key)
 items.append(row)
class Fake:
 prefix="/users/42"
 def __init__(self,config):pass
 async def __aenter__(self):return self
 async def __aexit__(self,*args):pass
 async def verify(self):return {"userID":42,"username":"desktop-fixture","access":{"user":{"library":True,"write":True}}}
 async def request(self,method,path,**kwargs):
  calls.append([method,path])
  if path.endswith("/items/top"):
   q=kwargs.get("params",{}).get("q","").lower()
   selected=[i for i in items if not q or q in i["data"]["title"].lower()]
   return httpx.Response(200,json=selected,headers={"Total-Results":str(len(selected))})
  if path.endswith("/PAPER001"):return httpx.Response(200,json=items[0])
  if path.endswith("/PAPER002"):return httpx.Response(200,json=items[1])
  for row in items[2:]:
   if path.endswith("/"+row["key"]):return httpx.Response(200,json=row)
  raise AssertionError(path)
 async def list_all(self,path,params=None):
  calls.append(["list",path])
  if path=="collections":return [{"key":"COLL0001","data":{"name":"Reading folder","parentCollection":False},"meta":{"numItems":2}}]
  if path=="items/PAPER001/children":return [{"key":"ATTACH01","data":{"parentItem":"PAPER001","itemType":"attachment","linkMode":"imported_file","contentType":"application/pdf","filename":"remote.pdf","md5":"a"}}]
  if path=="items/PAPER002/children":return [{"key":"ATTACH02","data":{"parentItem":"PAPER002","itemType":"attachment","linkMode":"imported_file","contentType":"application/pdf","filename":"other-remote.pdf","md5":"b"}}]
  raise AssertionError(path)
 async def download_file(self,key):calls.append(["download",key]);return remote if key=="ATTACH01" else remote2
 async def create_item(self,payload):calls.append(["create",payload["title"]]);return "NEWPDF01",1
 async def upload_pdf(self,parent,data,filename,attachment_key=None):calls.append(["upload",filename]);assert data==store.pdf_path(local_a["id"]).read_bytes();return "NEWATT01"
zotero_web.ZoteroWebClient=Fake
app=FastAPI()
connected=False
@app.get("/api/zotero/oauth/status")
def status():
 return {"ok":True,"oauth":{"configured":False},"web":{"configured":connected,"username":"desktop-fixture" if connected else "","user_id":"42" if connected else "","library_type":"user","group_id":"","can_write":connected}}
@app.put("/api/zotero/web")
def connect(body:dict):
 global connected
 assert body["api_key"]=="desktop-synthetic-key"
 connected=True;zotero_web.save_config(run,{"api_key":"synthetic","user_id":"42","library_type":"user","can_write":True})
 return status()["web"]
@app.post("/api/zotero/web/test")
def verify():
 return {"username":"desktop-fixture","user_id":"42","access":{"user":{"library":True,"write":True}}}
@app.post("/api/zotero/oauth/disconnect")
def disconnect():
 global connected
 connected=False
 return {"ok":True,"web":status()["web"]}
@app.get("/api/zotero/web/collections")
async def collections():return await zotero_web.list_remote_collections(run)
@app.get("/api/zotero/web/browse")
async def browse(q:str="",collection:str="",start:int=0,limit:int=50):return await zotero_web.browse_cloud_page(run,store,q,collection,start,limit)
@app.get("/api/zotero/web/cloud-details")
async def detail(key:str):return await zotero_web.cloud_item_details(run,key)
@app.get("/api/zotero/web/cloud-pdf")
async def preview(key:str):
 blob,_=await zotero_web.preview_selected_pdf(run,key);return Response(blob,media_type="application/pdf")
@app.post("/api/zotero/web/download-selected")
async def pull(body:dict):return await zotero_web.download_selected(run,store,lambda _:None,body["keys"])
@app.post("/api/zotero/web/push")
async def push(body:dict):return await zotero_web.push_selected(run,store,body["paper_ids"],body.get("collection",""))
@app.get("/api/papers")
def papers():return {"papers":[{**x,"file_url":"/file/"+x["id"],"size":len(store.pdf_path(x["id"]).read_bytes()),"status":"ready"} for x in store.list()]}
@app.get("/synthetic-local/{name}")
def sample(name:str):return Response(pdf("mobile "+name),media_type="application/pdf")
def port():
 with socket.socket() as s:s.bind(("127.0.0.1",0));return s.getsockname()[1]
bp,vp=port(),port()
server=uvicorn.Server(uvicorn.Config(app,host="127.0.0.1",port=bp,log_level="warning"));threading.Thread(target=server.run,daemon=True).start()
(fixture/"index.html").write_text('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"><div id="root"></div><script type="module" src="./main.tsx"></script>',encoding="utf8")
(fixture/"main.tsx").write_text("""import React from 'react';import {createRoot} from 'react-dom/client';import {ZoteroCloudPage} from '../src/components/ZoteroCloudPage';import {importLocalPdf} from '../src/lib/offlineStore';import {connectNutstore} from '../src/lib/nutstore';
import '../src/styles.css';import '../src/mobile-edition.css';import '../src/mobile-library-compact.css';import '../src/research/research.css';if(new URLSearchParams(location.search).get('edition')==='mobile')document.documentElement.classList.add('mobile-shell');
(window as any).seedNutstore=async()=>{await connectNutstore({account:'fixture@example.invalid',password:'fake-app-password',upload:false})};
(window as any).seed=async()=>{for(const [name,title] of [['mobile-chosen.pdf','Chosen mobile'],['mobile-other.pdf','Unselected mobile']]){const blob=await fetch('/synthetic-local/'+name).then(x=>x.blob());await importLocalPdf(new File([blob],name,{type:'application/pdf'}),{title,authors:'Fixture'});}};
createRoot(document.getElementById('root')!).render(<ZoteroCloudPage onNav={()=>{}} onOpenPaper={id=>{document.body.dataset.opened=id}}/>);
""",encoding="utf8")
config=fixture/"vite.config.mjs"
config.write_text("export default "+json.dumps({"cacheDir":str(root/".tmp/zotero-edge-vite-cache"),"server":{"proxy":{"/api":{"target":f"http://127.0.0.1:{bp}","changeOrigin":False},"/synthetic-local":{"target":f"http://127.0.0.1:{bp}","changeOrigin":False}}}}),encoding="utf8")
log=(run/"vite.log").open("w",encoding="utf8")
vite=subprocess.Popen(["node",str(root/"web/node_modules/vite/bin/vite.js"),"--config",str(config),"--host","127.0.0.1","--port",str(vp),"--strictPort"],cwd=root/"web",stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
edge=pathlib.Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
def wait(fn,timeout=120):
 until=time.monotonic()+timeout;error=None
 while time.monotonic()<until:
  try:
   v=fn()
   if v:return v
  except Exception as e:error=e
  time.sleep(.2)
 raise AssertionError("timeout "+str(error))
mock_native="""
window.__zoteroTrace=[];
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
 if(cmd==='nutstore_request'){if(args.request.method==='PROPFIND')return {status:207,body:''};throw 'Unexpected fixture Nutstore action';}
 if(cmd!=='zotero_cloud_request')return {};
 const r=args.request;
 window.__zoteroTrace.push({action:r.action,item:r.item_key,filename:r.filename,q:r.q,collection:r.collection});
 if(r.api_key!=='mobile-synthetic-key')throw 'Invalid test key';
 const item=(key,title)=>({key,data:{itemType:'journalArticle',title,creators:[{creatorType:'author',firstName:'Lei',lastName:'Shi'},{creatorType:'editor',name:'Synthetic editor'}],publicationTitle:'Synthetic journal',journalAbbreviation:'SJ',series:'Research Series',tags:[{tag:'Graph'},{tag:'Research'}],abstractNote:'Synthetic abstract for rich metadata.',date:'2026-03-12',volume:'12',issue:'4',pages:'20-29',DOI:'10.0000/synthetic',collections:['COLL0001']}});
 switch(r.action){
 case 'verify':return {userID:42,username:'mobile-fixture',access:{user:{library:true,write:true}}};
 case 'collections':return {data:[{key:'COLL0001',data:{name:'Reading folder',parentCollection:false},meta:{numItems:2}}],total:1};
 case 'items':{const files=[['PAPER003','A Comparative Study of Literature Retrieval and Large Language Models'],['PAPER004','Practical Evaluation of Scientific Document Translation'],['PAPER005','Cross-device Research Notes and Academic Reading']].map(([key,title])=>{const v=item(key,title);Object.assign(v.data,{itemType:'attachment',filename:key+'.pdf',contentType:'application/pdf',linkMode:'imported_file',md5:'synthetic-'+key});return v});const list=[item('PAPER001','Remote chosen'),item('PAPER002','Remote unselected'),...files].filter(i=>!r.q||i.data.title.toLowerCase().includes(r.q.toLowerCase()));return {data:list,total:list.length}};
 case 'item':return {data:item(r.item_key,r.item_key==='PAPER001'?'Remote chosen':'Remote unselected')};
 case 'children':return {data:[{key:r.item_key==='PAPER001'?'ATTACH01':'ATTACH02',data:{parentItem:r.item_key,itemType:'attachment',linkMode:'imported_file',filename:'remote.pdf',contentType:'application/pdf',md5:'abc'}}],total:1};
 case 'file':return {file:REMOTE};
 case 'upload':{if(r.filename!=='mobile-chosen.pdf')throw 'unexpected file';return {uploaded:true,attachment:'MOBILE01'}};
 default:throw 'Unexpected fixture action';
 }
}};
""".replace("REMOTE",json.dumps(base64.b64encode(remote).decode()))
class Browser:
 def __init__(self,name,mobile):
  p=port();self.proc=subprocess.Popen([str(edge),"--headless=new","--disable-gpu","--no-first-run","--no-default-browser-check","--no-proxy-server","--remote-debugging-port="+str(p),"--remote-allow-origins=*","--user-data-dir="+str(run/name),"--window-size=1400,900","about:blank"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
  tab=wait(lambda:json.load(urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{p}/json/new?about:blank",method="PUT"),timeout=2)))
  self.ws=websocket.create_connection(tab["webSocketDebuggerUrl"],timeout=45);self.seq=0;self.errors=[]
  self.cdp("Runtime.enable");self.cdp("Log.enable")
  self.cdp("Page.addScriptToEvaluateOnNewDocument",{"source":"window.__fixtureErrors=[];window.addEventListener('error',e=>window.__fixtureErrors.push(String(e.message)));window.addEventListener('unhandledrejection',e=>window.__fixtureErrors.push(String(e.reason)));"});
  self.cdp("Network.enable");self.cdp("Network.setBlockedURLs",{"urls":["https://*"]})
  self.cdp("Page.enable")
  if mobile:
   self.cdp("Emulation.setUserAgentOverride",{"userAgent":"Mozilla/5.0 (Linux; Android 16; Synthetic) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36"})
   self.cdp("Emulation.setDeviceMetricsOverride",{"width":390,"height":844,"deviceScaleFactor":1,"mobile":True})
   self.cdp("Page.addScriptToEvaluateOnNewDocument",{"source":mock_native})
  navigation=self.cdp("Page.navigate",{"url":f"http://127.0.0.1:{vp}/{fixture.name}/?edition="+("mobile" if mobile else "desktop")});assert not navigation.get("errorText"),navigation
 def cdp(self,method,params=None):
  self.seq+=1;self.ws.send(json.dumps({"id":self.seq,"method":method,"params":params or {}}))
  while True:
   x=json.loads(self.ws.recv())
   if x.get("method")=="Runtime.exceptionThrown":self.errors.append(x["params"]["exceptionDetails"].get("exception",{}).get("description",""))
   if x.get("method")=="Log.entryAdded" and x["params"]["entry"].get("level")=="error":self.errors.append(x["params"]["entry"].get("text",""))
   if x.get("id")==self.seq:
    if "error" in x:raise RuntimeError(x)
    return x["result"]
 def js(self,expr):
  r=self.cdp("Runtime.evaluate",{"expression":expr,"awaitPromise":True,"returnByValue":True})
  if "exceptionDetails" in r:raise RuntimeError(r)
  return r["result"].get("value")
 def click(self,selector):
  wait(lambda:self.js("!!document.querySelector("+json.dumps(selector)+")&&!document.querySelector("+json.dumps(selector)+").disabled"))
  self.js("document.querySelector("+json.dumps(selector)+").click()")
 def fill(self,selector,text):
  self.js("""(()=>{const el=document.querySelector(%s);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,%s);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))})()"""%(json.dumps(selector),json.dumps(text)))
 def expect(self,text):wait(lambda:self.js("document.body.innerText.includes("+json.dumps(text)+")"))
 def snap(self,name):(run/name).write_bytes(base64.b64decode(self.cdp("Page.captureScreenshot",{"format":"png"})["data"]))
 def close(self):self.ws.close();self.proc.terminate()
a=b=None
try:
 wait(lambda:urllib.request.urlopen(f"http://127.0.0.1:{vp}/{fixture.name}/",timeout=2).status==200)
 if os.environ.get("PAPEREAD_ZOTERO_MOBILE_ONLY")!="1":
  a=Browser("desktop",False)
  wait(lambda:a.js("!!document.querySelector('[aria-label=\"Zotero API Key\"]')"))
  a.fill('[aria-label="Zotero API Key"]','desktop-synthetic-key');a.click('.zotero-connect-actions button.primary');a.expect("desktop-fixture");a.expect("Remote chosen")
  assert not any(c[0]=="download" for c in calls)
  assert a.js("[...document.querySelectorAll('.zotero-paper-icon img')].every(n=>getComputedStyle(n).display!=='none') && document.querySelectorAll('.zotero-paper-icon img').length===5")
  assert a.js("document.querySelector('.zotero-folder').getBoundingClientRect().width >= document.querySelector('.cloud-dense-table').getBoundingClientRect().width-25 && [...document.querySelectorAll('.cloud-dense-row')].every(r=>parseFloat(getComputedStyle(r).height)<=34&&parseFloat(getComputedStyle(r).height)>=28) && document.querySelector('.cloud-dense-table').scrollWidth<=document.querySelector('.cloud-dense-table').clientWidth+1")
  assert a.js("(()=>{const r=document.querySelector('.zotero-folder'),b=r.querySelector('b'),i=r.querySelector('svg');return Math.abs(b.getBoundingClientRect().top+b.getBoundingClientRect().height/2-i.getBoundingClientRect().top-i.getBoundingClientRect().height/2)<4})()")
  a.snap("desktop-folder-list.png");a.click('.zotero-folder');a.expect("Reading folder");wait(lambda:any(c[0]=="GET" and "collections/COLL0001/items/top" in c[1] for c in calls))
  a.click('[aria-label="网格"]');wait(lambda:a.js("!!document.querySelector('.zotero-paper-list.grid')"))
  a.click('[aria-label="列表"]');a.fill('[aria-label="检索 Zotero"]','chosen');wait(lambda:a.js("document.querySelectorAll('.zotero-paper').length===1"))
  a.click('.zotero-paper-open');wait(lambda:a.js("!!document.querySelector('.zotero-desktop-preview-rail canvas')"))
  assert a.js("!!document.querySelector('.zotero-desktop-preview-rail') && !document.querySelector('.zotero-overlay') && document.querySelector('[role=tab][aria-selected=true]').textContent==='预览'")
  assert [c for c in calls if c[0]=='download']==[['download','ATTACH01']] and len(store.list())==2
  geometry=a.js("(()=>{const n=document.querySelector('.zotero-desktop-preview-rail'),r=n.getBoundingClientRect(),c=getComputedStyle(n);return {top:r.top,bottom:r.bottom,height:r.height,width:r.width,innerHeight,visual:visualViewport.height,cssHeight:c.height,cssMinHeight:c.minHeight,cssMaxHeight:c.maxHeight,flex:c.flex,mainTop:document.querySelector('.library-main').getBoundingClientRect().top,scale:devicePixelRatio}})()")
  assert geometry["bottom"]<=geometry["innerHeight"]+1,geometry
  assert a.js("document.querySelector('.cloud-compact-preview-header').getBoundingClientRect().height<=37 && document.querySelector('.pdf-preview-toolbar').getBoundingClientRect().bottom<=innerHeight+1 && document.querySelector('.pdf-preview-compact .pdf-preview-hint')===null")
  wait(lambda:a.js("!!document.querySelector('[data-preview-page=\"0\"] .react-pdf__Page__textContent span') || !!document.querySelector('[data-preview-page=\"0\"] .textLayer span')"))
  a.snap("desktop-direct-preview.png")
  a.js("(()=>{const scroll=document.querySelector('.zotero-desktop-preview-rail .pdf-preview-scroll');const page=scroll.querySelector('[data-preview-page=\"1\"]');scroll.scrollTop=page.offsetTop-scroll.offsetTop;return true})()")
  wait(lambda:a.js("document.querySelector('.zotero-desktop-preview-rail .pdf-preview-scroll').scrollTop>0 && !!document.querySelector('[data-preview-page=\"1\"] canvas')"))
  a.snap("desktop-direct-preview-page2.png")
  a.click('.zotero-preview-tabs button:nth-child(2)');a.expect('2026-03-12');a.expect('10.0000/synthetic');a.expect('Lei Shi');a.expect('Synthetic editor');a.expect('Research Series');a.expect('Graph');a.expect('Synthetic abstract')
  assert a.js("!!document.querySelector('.cloud-document-inspector[role=complementary]') && !document.querySelector('.zotero-overlay')")
  assert a.js("document.querySelector('.cloud-compact-save').getBoundingClientRect().bottom<=innerHeight+1 && getComputedStyle(document.querySelector('.cloud-inspector-actions')).display==='none'")
  a.snap("desktop-inspector.png")
  a.click('.zotero-cloud-toolbar >button.zotero-icon')
  a.click('.zotero-paper-open')
  assert a.js("document.querySelector('.zotero-paper input').checked && !!document.querySelector('.cloud-document-inspector')")
  a.click('.zotero-cloud-toolbar >button.zotero-icon')
  a.click('.zotero-preview-tabs button:first-child');wait(lambda:a.js("!!document.querySelector('.zotero-desktop-preview-rail canvas')"));assert len(store.list())==2
  assert [c for c in calls if c[0]=='download']==[['download','ATTACH01']]
  a.click('.cloud-compact-save');a.expect("打开本机");assert len(store.list())==3
  a.click('[aria-label="关闭文献预览"]');a.fill('[aria-label="检索 Zotero"]','');a.expect("Remote unselected")
  a.click('.zotero-cloud-actions button.primary');a.expect("Chosen local")
  assert a.js("document.querySelectorAll('.zotero-upload-picker input[type=checkbox]:checked').length===0")
  a.click('[aria-label="选择上传 Chosen local"]');a.click('.zotero-upload-picker button.primary');a.expect("已上传 1 篇")
  assert ["upload","chosen.pdf"] in calls and not any(c==["upload","other.pdf"] for c in calls)
  a.snap("desktop-library.png")
 b=Browser("phone",True)
 wait(lambda:b.js("!!document.querySelector('[aria-label=\"Zotero API Key\"]')"))
 b.fill('[aria-label="Zotero API Key"]','mobile-synthetic-key');b.click('.zotero-connect-actions button.primary');b.expect("mobile-fixture");b.expect("Remote chosen")
 assert b.js("!window.__zoteroTrace.some(x=>x.action==='file')")
 assert b.js("innerWidth===390 && !!document.querySelector('.mobile-library-nav')")
 b.js("window.seedNutstore()")
 wait(lambda:b.js("!!document.querySelector('[data-nav-key=nutstore] img') && !!document.querySelector('[data-nav-key=zotero] img')"))
 assert b.js("document.querySelectorAll('.mobile-library-nav nav button[data-nav-key]').length===6 && document.documentElement.scrollWidth<=innerWidth+1")

 assert b.js("!!document.querySelector('.zotero-paper-list.list') && getComputedStyle(document.querySelector('.zotero-mobile-file-type')).display!=='none'")
 wait(lambda:b.js("document.querySelectorAll('.zotero-paper').length===5"))
 assert b.js("document.documentElement.scrollWidth===innerWidth && document.querySelector('.zotero-paper-list').scrollWidth<=document.querySelector('.zotero-paper-list').clientWidth")
 assert b.js("document.querySelector('.zotero-folder').getBoundingClientRect().width>=document.querySelector('.zotero-folder-grid').clientWidth-2")
 b.snap("phone-list-390.png")
 b.cdp("Emulation.setDeviceMetricsOverride",{"width":320,"height":720,"deviceScaleFactor":1,"mobile":True})
 wait(lambda:b.js("innerWidth===320"))
 assert b.js("document.documentElement.scrollWidth===innerWidth && document.querySelector('.zotero-paper-list').scrollWidth<=document.querySelector('.zotero-paper-list').clientWidth")
 b.snap("phone-list-320.png")
 b.cdp("Emulation.setDeviceMetricsOverride",{"width":390,"height":844,"deviceScaleFactor":1,"mobile":True})
 wait(lambda:b.js("innerWidth===390"))
 b.click('[aria-label="网格"]');b.snap("phone-grid.png")
 b.fill('[aria-label="检索 Zotero"]','chosen');wait(lambda:b.js("document.querySelectorAll('.zotero-paper').length===1"))
 b.click('.zotero-paper-open');b.expect('2026-03-12');b.expect('10.0000/synthetic')
 assert b.js("!!document.querySelector('.cloud-document-inspector[role=dialog]') && !window.__zoteroTrace.some(x=>x.action==='file')")
 b.snap("phone-inspector.png")
 b.click('.cloud-inspector-actions button.ghost');wait(lambda:b.js("!!document.querySelector('.zotero-preview canvas')"));b.snap("phone-preview.png")
 b.click('.zotero-preview header button.primary');b.expect("打开本机");b.click('[aria-label="关闭预览"]');b.click('[aria-label="关闭文献详情"]')
 b.js("window.seed()")
 b.click('.zotero-cloud-actions button.primary');b.expect("Chosen mobile")
 assert b.js("document.querySelectorAll('.zotero-upload-picker input[type=checkbox]:checked').length===0")
 b.click('[aria-label="选择上传 Chosen mobile"]');b.click('.zotero-upload-picker button.primary');b.expect("已上传 1 篇")
 assert b.js("window.__zoteroTrace.filter(x=>x.action==='upload').map(x=>x.filename).join(',')==='mobile-chosen.pdf'")
 b.snap("phone-library.png")
 b.cdp('Emulation.setDeviceMetricsOverride',{'width':320,'height':844,'deviceScaleFactor':1,'mobile':True})
 assert b.js("document.documentElement.scrollWidth<=innerWidth+1 && document.querySelector('.mobile-library-nav').scrollWidth<=innerWidth+1")
 b.snap("phone-both-clouds-320.png")
 b.cdp('Emulation.setDeviceMetricsOverride',{'width':390,'height':844,'deviceScaleFactor':1,'mobile':True})
 # Disconnect only local credential; imported files remain (desktop real store).
 if a:
  a.js("window.confirm=()=>true");a.click('[aria-label="断开 Zotero"]');a.expect("连接 Zotero");assert len(store.list())==3
 b.js("window.confirm=()=>true");b.click('[aria-label="断开 Zotero"]');b.expect("连接 Zotero")
 print("PASS " + ("desktop + " if a else "") + "Android-class Edge Zotero login, full-width collection rows, list/grid, inline desktop PDF with optional rich info, explicit mobile preview, selected download/upload, disconnect",flush=True);print(run,flush=True)
except Exception:
 for name,browser in (("desktop",a),("phone",b)):
  if browser:
   try: print(name+" fixture page:",browser.js("({url:location.href,body:document.body.innerText,errors:window.__fixtureErrors,trace:window.__zoteroTrace})"),browser.errors[-12:],flush=True);browser.snap(name+"-failed.png")
   except Exception: pass
 raise
finally:
 for browser in (a,b):
  if browser:browser.close()
 vite.terminate();server.should_exit=True;log.close()
 for name in ("index.html","main.tsx","vite.config.mjs"):(fixture/name).unlink(missing_ok=True)
 fixture.rmdir()
