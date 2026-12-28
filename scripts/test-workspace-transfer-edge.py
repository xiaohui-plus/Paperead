"""Synthetic browser transfer smoke: two headless profiles, one fixture API, no external traffic."""
import base64
import json
import pathlib
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import uuid

import websocket
import uvicorn
from fastapi import FastAPI

root=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from server.research.store import ResearchStore
from server.research.api import build_router

run=root/".tmp"/("workspace-transfer-edge-"+uuid.uuid4().hex[:8])
run.mkdir(parents=True)
fixture=root/"web"/(".workspace-transfer-fixture-"+uuid.uuid4().hex[:8])
fixture.mkdir()
store=ResearchStore(run/"data")
source=run/"source"; receiver=run/"receiver"
source.mkdir(); receiver.mkdir()
(source/"paper.md").write_text("synthetic original",encoding="utf8")
(source/"other.md").write_text("unselected",encoding="utf8")
(receiver/"paper.md").write_text("recipient edited",encoding="utf8")
a,b=[store.create_project("research",name,root_path=str(directory))["id"] for name,directory in [("Sender",source),("Receiver",receiver)]]
group=uuid.uuid4().hex; key=uuid.uuid4().hex+uuid.uuid4().hex
app=FastAPI(); app.include_router(build_router(store))
@app.get("/api/sync/v2/local/state")
def state():
 return {"version":2,"credentials":{"group":group,"device":uuid.uuid4().hex,"verifier":key,"key":key,"admin":True,"lan":[],"cloud":""},"records":{},"docs":{},"folders":{},"outbox":{},"peers":{},"downloads":{}}
def port():
 with socket.socket() as s:s.bind(("127.0.0.1",0));return s.getsockname()[1]
backend_port,vite_port=port(),port()
server=uvicorn.Server(uvicorn.Config(app,host="127.0.0.1",port=backend_port,log_level="warning"))
thread=threading.Thread(target=server.run,daemon=True);thread.start()
(fixture/"index.html").write_text('<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="./main.tsx"></script>',encoding="utf8")
(fixture/"main.tsx").write_text("""import React from 'react'; import {createRoot} from 'react-dom/client'; import {WorkspaceTransferDialog} from '../src/research/WorkspaceTransferDialog';
const params=new URLSearchParams(location.search); const send=params.get('mode')==='export';
createRoot(document.getElementById('root')!).render(<WorkspaceTransferDialog projectId={params.get('project')!} projectName={send?'Sender':'Receiver'} initialMode={send?'export':'import'} initialPath={send?'paper.md':undefined} files={['paper.md','other.md']} onClose={()=>{}} onImported={()=>{document.body.dataset.imported='yes'}}/>);
""",encoding="utf8")
config=fixture/"vite.config.mjs"
config.write_text("export default "+json.dumps({"cacheDir":str(run/"vite-cache"),"server":{"proxy":{"/api":{"target":"http://127.0.0.1:"+str(backend_port),"changeOrigin":False}}}}),encoding="utf8")
log=(run/"vite.log").open("w",encoding="utf8")
vite=subprocess.Popen(["node",str(root/"web/node_modules/vite/bin/vite.js"),"--config",str(config),"--host","127.0.0.1","--port",str(vite_port),"--strictPort"],cwd=root/"web",stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
edge=pathlib.Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
def wait(fn,timeout=90):
 until=time.monotonic()+timeout;err=None
 while time.monotonic()<until:
  try:
   value=fn()
   if value:return value
  except Exception as e:err=e
  time.sleep(.2)
 raise AssertionError("timeout: "+str(err))
class Browser:
 def __init__(self,name,project,mode):
  p=port(); (run/(name+"-port.txt")).write_text(str(p)); self.proc=subprocess.Popen([str(edge),"--headless=new","--disable-gpu","--no-first-run","--no-default-browser-check","--no-proxy-server","--remote-debugging-port="+str(p),"--remote-allow-origins=*","--user-data-dir="+str(run/name),"--window-size=1000,780","about:blank"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
  tab=wait(lambda:json.load(urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{p}/json/new?about:blank",method="PUT"),timeout=2)))
  self.ws=websocket.create_connection(tab["webSocketDebuggerUrl"],timeout=45); self.seq=0
  self.cdp("Network.enable");self.cdp("Network.setBlockedURLs",{"urls":["https://*"]})
  self.cdp("Page.enable")
  self.cdp("Page.navigate",{"url":f"http://127.0.0.1:{vite_port}/{fixture.name}/?project={project}&mode={mode}&edition=desktop"})
 def cdp(self,method,params=None):
  self.seq+=1; self.ws.send(json.dumps({"id":self.seq,"method":method,"params":params or {}}))
  while True:
   x=json.loads(self.ws.recv())
   if x.get("id")==self.seq:
    if "error" in x:raise RuntimeError(x)
    return x["result"]
 def js(self,expr):
  result=self.cdp("Runtime.evaluate",{"expression":expr,"awaitPromise":True,"returnByValue":True})
  if "exceptionDetails" in result:raise RuntimeError(result)
  return result["result"].get("value")
 def click(self,selector):
  try:
   wait(lambda:self.js("!!document.querySelector("+json.dumps(selector)+")&&!document.querySelector("+json.dumps(selector)+").disabled"))
  except AssertionError:
   self.snap("failed.png"); print("Synthetic page:",self.js("document.body.innerText"),flush=True); raise
  self.js("document.querySelector("+json.dumps(selector)+").click()")
 def snap(self,name):
  (run/name).write_bytes(base64.b64decode(self.cdp("Page.captureScreenshot",{"format":"png"})["data"]))
 def close(self):
  self.ws.close();self.proc.terminate()
sender=recipient=None
try:
 wait(lambda:urllib.request.urlopen(f"http://127.0.0.1:{vite_port}/{fixture.name}/",timeout=2).status==200)
 sender=Browser("sender",a,"export");downloads=run/"downloads";downloads.mkdir()
 sender.cdp("Browser.setDownloadBehavior",{"behavior":"allow","downloadPath":str(downloads)})
 sender.click(".workspace-transfer-primary")
 packet=wait(lambda:next(downloads.glob("*.paperead-workspace"),None))
 wait(lambda:packet.stat().st_size>50)
 assert packet.read_bytes().startswith(b"PAPEREAD-WORKSPACE-V1\n")
 assert b"paper.md" not in packet.read_bytes() and b"synthetic original" not in packet.read_bytes()
 sender.snap("sender.png")
 recipient=Browser("recipient",b,"import")
 wait(lambda:recipient.js("!!document.querySelector('.workspace-transfer-picker input')"))
 recipient.cdp("DOM.enable")
 node=recipient.cdp("DOM.getDocument")["root"]["nodeId"]
 file_input=recipient.cdp("DOM.querySelector",{"nodeId":node,"selector":"input[type=file]"})["nodeId"]
 recipient.cdp("DOM.setFileInputFiles",{"nodeId":file_input,"files":[str(packet)]})
 recipient.click(".workspace-transfer-primary")
 wait(lambda:recipient.js("!!document.querySelector('.workspace-transfer-preview')"))
 assert recipient.js("document.querySelectorAll('.workspace-transfer-preview').length")==1
 assert (receiver/"paper.md").read_text(encoding="utf8")=="recipient edited" and len(list(receiver.iterdir()))==1
 recipient.snap("preview.png")
 recipient.click(".workspace-transfer-primary")
 wait(lambda:recipient.js("document.body.dataset.imported==='yes'"))
 files=list(receiver.glob("*.md"))
 assert len(files)==2 and sorted(f.read_text(encoding="utf8") for f in files)==["recipient edited","synthetic original"]
 assert not (receiver/"other.md").exists()
 recipient.snap("receiver.png")
 print("PASS real Edge paired encrypted download, receiver preview, confirm and exact conflict copy",flush=True)
 print("Synthetic screenshots: "+str(run),flush=True)
finally:
 for browser in (sender,recipient):
  if browser:browser.close()
 vite.terminate();server.should_exit=True;log.close()
 # Only the exact newly created fixture source directory; never touch user workspaces.
 for name in ("index.html","main.tsx","vite.config.mjs"):
  (fixture/name).unlink(missing_ok=True)
 fixture.rmdir()
