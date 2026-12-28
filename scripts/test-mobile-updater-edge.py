"""Real Edge mobile Settings update flow with local synthetic native responses; no real download or install."""
import base64,json,os,pathlib,socket,subprocess,time,urllib.request,uuid
import websocket
root=pathlib.Path(__file__).resolve().parents[1]
run=root/'.tmp'/('android-updater-edge-'+uuid.uuid4().hex[:8]);run.mkdir(parents=True)
fixture=root/'web'/('.android-updater-fixture-'+uuid.uuid4().hex[:8]);fixture.mkdir()
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def wait(fn,timeout=90):
 end=time.monotonic()+timeout;err=None
 while time.monotonic()<end:
  try:
   v=fn()
   if v:return v
  except Exception as e:err=e
  time.sleep(.15)
 raise AssertionError('timeout '+str(err))
vp=port()
(fixture/'index.html').write_text('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><div id="root"></div><script type="module" src="./main.tsx"></script>',encoding='utf8')
(fixture/'main.tsx').write_text("""import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {SettingsDialog} from '../src/components/SettingsDialog';import '../src/styles.css';import '../src/mobile-edition.css';import '../src/mobile-library-compact.css';document.documentElement.classList.add('mobile-shell');function App(){const [open,setOpen]=useState(true);(window as any).setOpen=setOpen;return open?<SettingsDialog open={open} onClose={()=>setOpen(false)}/>:<button onClick={()=>setOpen(true)}>Open settings</button>};createRoot(document.getElementById('root')!).render(<App/>);""",encoding='utf8')
(fixture/'vite.config.mjs').write_text('export default '+json.dumps({'cacheDir':str(root/'.tmp/android-updater-vite-cache')}),encoding='utf8')
log=(run/'vite.log').open('w',encoding='utf8')
vite=subprocess.Popen(['node',str(root/'web/node_modules/vite/bin/vite.js'),'--config',str(fixture/'vite.config.mjs'),'--host','127.0.0.1','--port',str(vp),'--strictPort'],cwd=root/'web',stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
mock_native="""
window.trace=[];window.mode='gate';window.installMode='permission';window.progress={stage:'idle',active:false};
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
 window.trace.push(cmd);
 if(cmd==='plugin:app|version')return '0.2.52';
 if(cmd==='check_apk_update'){
  await new Promise(r=>setTimeout(r,70));
  if(window.mode==='gate')return {current:'0.2.52',has_update:false,availability:'unavailable',unavailable_reason:'暂无可用安全更新。此前版本已停止分发，请等待正式版本。'};
  if(window.mode==='network')return {status:'error',error_code:'network',error:'无法连接更新服务，请检查网络后重试。'};
  return {current:'0.2.52',latest:'0.2.53',has_update:true,availability:'available',url:'https://paperead.cn/updates/stable/artifacts/v0.2.53/Paperead_0.2.53_android-arm64.apk',sha256:'a'.repeat(64),size:25000000,notes:'合成测试更新说明',source:'official'};
 }
 if(cmd==='get_apk_update_status')return window.progress;
 if(cmd==='open_apk_install_settings'){window.progress={...window.progress,permission_granted:true};return {status:'opened'};}
 if(cmd==='cancel_apk_update'){window.progress={stage:'cancelled',active:false,message:'已取消更新，可随时重新下载。',source:'manual'};if(window.finish)window.finish({status:'error',error_code:'cancelled',error:'已取消更新，可随时重新下载。'});return window.progress;}
 if(cmd==='install_apk_update'){
  if(window.installMode==='permission'){window.progress={stage:'permission-required',active:false,permission_granted:false,message:'请先允许 Paperead 安装未知应用。',source:'manual'};return {status:'error',error_code:'permission_required',error:'请先允许 Paperead 安装未知应用，再返回点击重试。'};}
  if(window.installMode==='signature'){window.progress={stage:'failed',active:false,message:'安装包签名与当前 Paperead 不一致，未开始安装。',source:'manual'};return {status:'error',error_code:'signature',error:'安装包签名与当前 Paperead 不一致，未开始安装。',retryable:false};}
  if(window.installMode==='ready'){window.progress={stage:'ready',active:false,message:'安装包已验证，返回应用后点击安装。',source:'manual'};return {status:'ready'};}
  if(window.installMode==='success'){window.progress={stage:'installer-opened',active:false,message:'请在系统安装页面确认安装。若取消，可返回重试。',source:'manual'};return {status:'installer_opened'};}
  window.progress={stage:'downloading',active:true,downloaded:10000000,total:25000000,percent:40,attempt:1,source:'manual',message:'正在下载安装包…'};
  return new Promise(resolve=>window.finish=resolve);
 }
 return {};
}};
"""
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

b=None
try:
 wait(lambda:urllib.request.urlopen(f'http://127.0.0.1:{vp}/{fixture.name}/',timeout=2).status==200)
 b=Browser('phone',True)
 def button(text):
  exp="Array.from(document.querySelectorAll('button')).find(e=>e.innerText.includes("+json.dumps(text)+")&&!e.disabled)"
  wait(lambda:b.js('!!('+exp+')'))
  b.js('('+exp+').click()')
 b.expect('关于与支持')
 assert b.js("window.trace.filter(x=>x==='check_apk_update').length===0")
 button('关于与支持');b.expect('暂无可用安全更新')
 assert b.js("!document.querySelector('.update-error')")
 b.snap('gate.png')
 b.js("window.mode='network'");button('检查更新');b.expect('无法连接更新服务')
 assert b.js("!!document.querySelector('.update-error') && !document.body.innerText.includes('暂无可用安全更新') && !document.querySelector('.update-status.is-warn')")
 b.snap('network.png')
 b.js("window.mode='available'");b.click('.update-check-btn');b.expect('立即更新到 v0.2.53')
 b.click('.update-release-actions button.primary');b.expect('去授权')
 assert b.js("!document.querySelector('.update-error')")
 b.snap('permission.png');button('去授权');b.js("window.dispatchEvent(new Event('focus'))")
 b.expect('权限已开启')
 b.js("window.installMode='download'");b.click('.update-release-actions button.primary')
 wait(lambda:b.js("document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')==='40'"))
 b.expect('9.5 / 23.8 MB');b.snap('progress.png')
 assert b.js("document.querySelector('.update-release-actions button.primary').disabled")
 b.js("window.setOpen(false)");b.expect('Open settings');button('Open settings');b.expect('关于与支持');button('关于与支持')
 wait(lambda:b.js("document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')==='40'"))
 button('取消下载');b.expect('已取消更新');assert b.js("!document.querySelector('.update-error')")
 b.snap('cancelled.png')
 b.js("window.installMode='signature'");b.click('.update-release-actions button.primary');b.expect('安装包签名与当前 Paperead 不一致')
 b.snap('signature.png');assert b.js("!!document.querySelector('.update-error')")
 b.js("window.installMode='ready'");b.click('.update-release-actions button.primary');b.expect('安装包已验证');b.expect('安装更新');b.snap('ready.png')
 b.js("window.installMode='success'");b.click('.update-release-actions button.primary');b.expect('请在系统安装页面确认安装')
 b.expect('重新打开安装器');assert b.js("!document.querySelector('.update-release-actions button.primary').disabled")
 b.snap('installer.png')
 assert b.js("window.trace.filter(x=>x==='install_apk_update').length===5 && window.trace.filter(x=>x==='cancel_apk_update').length===1 && window.trace.filter(x=>x==='open_apk_install_settings').length===1")
 print('PASS real Edge 390px Settings: idle gate, network retry, permission, true progress, reopen, cancel, signature rejection and installer confirmation');print(run)
except Exception:
 if b:
  print('fixture state',b.js('({body:document.body.innerText,trace:window.trace,errors:window.__fixtureErrors})'),b.errors[-8:]);b.snap('failed.png')
 raise
finally:
 if b:b.close()
 vite.terminate();log.close()
 for name in ('index.html','main.tsx','vite.config.mjs'):(fixture/name).unlink(missing_ok=True)
 fixture.rmdir()
