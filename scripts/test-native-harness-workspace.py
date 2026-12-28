"""Synthetic-only E2E: native Harness Web settings, real project catalog and turns."""
import base64, json, os, pathlib, socket, subprocess, sys, time, urllib.request, uuid
import httpx, websocket
root=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from server.research.store import ResearchStore
run=root/'.tmp'/('native-harness-e2e-'+uuid.uuid4().hex[:8]);run.mkdir(parents=True)
data=run/'data';data.mkdir()
store=ResearchStore(data/'research')
project=store.create_project('research','科研桥接测试')
original=store.create_session(project['id'],'旧会话')
cwd=store.workspace_root(project['id'])

def port():
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]

def wait(fn,timeout=50):
 end=time.monotonic()+timeout;err=None
 while time.monotonic()<end:
  try:
   result=fn()
   if result:return result
  except Exception as exc:err=exc
  time.sleep(.2)
 raise AssertionError('timed out: '+str(err))

node=root/'.tmp'/'node-24.22.3'/'node.exe'
assert node.is_file()
bp,ap,mp,ep=[port() for _ in range(4)]
api=f'http://127.0.0.1:{bp}'; agent=f'http://127.0.0.1:{ap}'
private='synthetic-agent-token'; internal='synthetic-internal-token'
safeenv={k:v for k,v in os.environ.items() if not any(x in k.upper() for x in ('API_KEY','API_TOKEN','DEEPSEEK','OPENAI','ANTHROPIC','PAPEREAD_LLM','PAPEREAD_TOKEN','PAPEREAD_AGENT','DSH_HOME'))}
safeenv.update(PAPEREAD_DATA=str(data),PAPEREAD_CONFIG_DIR=str(run/'config'),PAPEREAD_HOST='127.0.0.1',PAPEREAD_PORT=str(bp),PAPEREAD_MOCK='1',PAPEREAD_NOTES_AUTOSYNC='0',PAPEREAD_SCHOLAR_PREFETCH='0',PAPEREAD_AGENT_AUTOSTART='0',PAPEREAD_INTERNAL_TOKEN=internal,PYTHONUTF8='1',DSH_TELEMETRY_DISABLED='1',PAPEREAD_NODE_AUTODOWNLOAD='0',PAPEREAD_AGENT_PORT=str(ap),PAPEREAD_AGENT_TOKEN=private,PAPEREAD_AGENT_NATIVE_WEB='1')
procs=[]; logs=[]
def start(label,args,env,cwd=root):
 log=(run/(label+'.log')).open('w',encoding='utf8');logs.append(log)
 proc=subprocess.Popen([str(x) for x in args],cwd=cwd,env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
 procs.append(proc);return proc
def post(path,payload):
 response=httpx.post(agent+path,json=payload,headers={'x-agent-token':private},trust_env=False,timeout=20)
 assert response.is_success,(path,response.status_code,response.text[:200])
 return response.json()
try:
 start('python',[sys.executable,'-m','server.main'],safeenv)
 wait(lambda:httpx.get(api+'/api/health',trust_env=False,timeout=1).status_code==200,60)
 start('mock',[node,root/'agent/test/mock-llm.mjs'],{**safeenv,'MOCK_LLM_PORT':str(mp),'MOCK_LLM_RECORD':str(run/'llm-requests.json'),'MOCK_NATIVE_APPROVAL':'1'})
 wait(lambda:httpx.get(f'http://127.0.0.1:{mp}/__record',trust_env=False,timeout=1).status_code==200)
 start('agent',[node,root/'agent/src/bin.mjs'],{**safeenv,'DSH_HOME':str(run/'dsh-home'),
  'PAPEREAD_AGENT_PORT':str(ap),'PAPEREAD_AGENT_TOKEN':private,'PAPEREAD_AGENT_NATIVE_WEB':'1',
  'PAPEREAD_API_BASE':api,'PAPEREAD_LLM_BASE':f'http://127.0.0.1:{mp}/v1','PAPEREAD_LLM_KEY':'synthetic-key','PAPEREAD_MODEL':'deepseek-v4-flash'},root/'agent')
 wait(lambda:httpx.get(agent+'/v1/health',trust_env=False,timeout=1).status_code==200,90)
 post('/v1/sessions',{'sessionId':original['id'],'cwd':str(cwd)})
 preview=api+'/api/research/sessions/'+original['id']+'/native-workspace'
 assert httpx.post(preview,trust_env=False).status_code==403
 headers={'x-paperead-native-preview':'1','origin':api}
 assert httpx.post(preview,headers={**headers,'origin':'https://invalid.local'},trust_env=False).status_code==403
 response=httpx.post(preview,headers=headers,trust_env=False,timeout=30)
 assert response.is_success,(response.status_code,response.text[:200])
 assert response.headers['cache-control']=='no-store'
 linked=response.json()
 created=post('/v1/native/session',{'cwd':str(cwd),'title':'科研桥接测试'})
 assert created['projectId']==project['id']
 assert store.get_session(created['sessionId'])
 print('PASS authenticated native workspace links legacy ID and creates catalog row',flush=True)
 edge=pathlib.Path(r'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
 start('edge',[edge,'--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+str(ep),'--remote-allow-origins=*','--user-data-dir='+str(run/'profile'),'--no-proxy-server','--window-size=1440,900','about:blank'],safeenv)
 target=next(x for x in wait(lambda:json.load(urllib.request.urlopen(f'http://127.0.0.1:{ep}/json/list',timeout=1))) if x['type']=='page')
 ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=30)
 seq=0
 def cdp(method,params=None):
  global seq
  seq+=1;ws.send(json.dumps({'id':seq,'method':method,'params':params or {}}))
  while True:
   x=json.loads(ws.recv())
   if x.get('id')==seq:
    if 'error' in x:raise RuntimeError(x['error'])
    return x.get('result',{})
 def js(expr):
  x=cdp('Runtime.evaluate',{'expression':expr,'returnByValue':True})
  if 'exceptionDetails' in x:raise RuntimeError('browser evaluation failed')
  return x['result'].get('value')
 def snap(name):(run/name).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
 def click_text(text):
  expression="(()=>{const el=[...document.querySelectorAll('button,[role=button],span,div')].find(e=>e.childElementCount===0&&e.textContent.trim()===%s&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0);if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()"%json.dumps(text)
  point=wait(lambda:js(expression))
  cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','clickCount':1,**point})
  cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','clickCount':1,**point})
 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*']})
 cdp('Page.navigate',{'url':linked['loginUrl']})
 wait(lambda:js("document.body.innerText.length>35"))
 if js("document.body.innerText.includes('内测声明')"):click_text('继续')
 wait(lambda:js("document.body.innerText.includes('科研桥接测试')"))
 time.sleep(1)
 snap('native-workspace.png')
 print('NATIVE PAGE',js("document.body.innerText.slice(0,1200)"),flush=True)
 print('NATIVE CONTROLS',js("Array.from(document.querySelectorAll('button,textarea,[contenteditable=true]')).filter(e=>e.getBoundingClientRect().width>0).map(e=>({tag:e.tagName,title:e.title,aria:e.getAttribute('aria-label'),placeholder:e.getAttribute('placeholder'),text:e.innerText?.slice(0,60)})).slice(0,40)"),flush=True)
 # Select the app-owned real model route, then use the official composer
 # to create a third root and send a local mock turn, not the legacy API.
 # The Paperead proxy alias must be an available native model. Its default is
 # provided by the upstream agent-default-model row, not a duplicate key.
 if js("document.body.innerText.includes('请选择模型')"):
  click_text('请选择模型')
  wait(lambda:js("document.body.innerText.includes('deepseek-v4-flash')"))
  snap('native-model-picker.png')
  click_text('deepseek-v4-flash')
 wait(lambda:js("!document.body.innerText.includes('请选择模型')"))
 composer=wait(lambda:js("(()=>{const el=document.querySelector('[contenteditable=true][aria-label]');if(!el)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()"))
 cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','clickCount':1,**composer})
 cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','clickCount':1,**composer})
 cdp('Input.insertText',{'text':'原版工作台合成验证，请列出研究计划。'})
 wait(lambda:js("document.querySelector('[contenteditable=true][aria-label]')?.innerText.includes('原版工作台合成验证')"))
 snap('native-before-send.png')
 point=wait(lambda:js("(()=>{const el=document.querySelector('button[aria-label=发送消息]');if(!el||el.disabled||el.getAttribute('aria-disabled')==='true')return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()"))
 cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','clickCount':1,**point})
 cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','clickCount':1,**point})
 time.sleep(2);snap('native-after-send.png');print('AFTER SEND',js("document.body.innerText.slice(-800)"),flush=True)
 def native_created():
  for row in store.list_sessions(project['id']):
   if any(e.get('type')=='message.user' and '原版工作台合成验证' in e.get('text','') for e in store.list_events(row['id'])):return row
 new=wait(native_created,60)
 def native_turn():
  events=store.list_events(new['id'])
  if any(e.get('type')=='turn.end' for e in events):return events
 events=wait(native_turn,90)
 assert sum(e.get('type')=='message.user' and '原版工作台合成验证' in e.get('text','') for e in events)==1
 assert any(e.get('type')=='text.delta' for e in events)
 assert sum(e.get('type')=='message.user' for e in events)==1
 assert next(i for i,e in enumerate(events) if e.get('type')=='message.user')<next(i for i,e in enumerate(events) if e.get('type')=='turn.start')
 snap('native-turn.png')
 print('PASS real native composer created a Paperead session and mirrored user/assistant turn',flush=True)
 # Explicitly create a fresh native root via the official UI. The first
 # prompt may populate the blank session created by the authenticated API.
 before={r['id'] for r in store.list_sessions(project['id'])}
 def click_selector(selector):
  expr="(()=>{const el=document.querySelector(%s);if(!el||el.disabled)return null;const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()"%json.dumps(selector)
  point=wait(lambda:js(expr))
  cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','clickCount':1,**point})
  cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','clickCount':1,**point})
 def send_new_native(prompt):
  # The upstream UI deliberately reuses existing empty sessions. Fill any
  # blank linked session before proving that a new native ID is allocated.
  click_text('新会话')
  time.sleep(1)
  snap('native-new-session-before-send.png')
  print('NEW VIEW',js("document.body.innerText.slice(0,600)"),flush=True)
  wait(lambda:js("document.body.innerText.includes('探索未至之境') && !document.body.innerText.includes('新建会话失败')"))
  click_selector('[contenteditable=true][aria-label]')
  cdp('Input.insertText',{'text':prompt})
  wait(lambda:js("document.querySelector('[contenteditable=true][aria-label]')?.innerText.includes("+json.dumps(prompt)+")"))
  click_selector('button[aria-label="发送消息"]')
  def matched_turn():
   for row in store.list_sessions(project['id']):
    ev=store.list_events(row['id'])
    match=[i for i,e in enumerate(ev) if e.get('type')=='message.user' and prompt in e.get('text','')]
    if len(match)==1 and any(e.get('type')=='turn.end' for e in ev[match[0]:]):
     return row,ev
  return wait(matched_turn,90)
 for index in range(3):
  new_row,new_events=send_new_native(f'原版新会话映射验证 {index}。')
  if new_row['id'] not in before:break
  print('Native UI reused existing blank linked session:',new_row['id'],flush=True)
 else:raise AssertionError('native UI did not allocate new root after existing blank sessions used')
 assert sum(e.get('type')=='message.user' for e in new_events)==1
 assert any(e.get('type')=='text.delta' for e in new_events)
 snap('native-new-root.png')
 print('PASS actual native New Session creates independent exact-project catalog row',flush=True)
 # Verify native permission UI, then reject a synthetic write request.
 click_selector('[contenteditable=true][aria-label]')
 cdp('Input.insertText',{'text':'创建合成审批测试文件。'})
 click_selector('button[aria-label="发送消息"]')
 wait(lambda:js("document.body.innerText.includes('等待审批') || document.body.innerText.includes('拒绝')"),45)
 snap('native-approval.png')
 print('APPROVAL',js("document.body.innerText.slice(-1000)"),flush=True)
 point=wait(lambda:js("(()=>{const e=[...document.querySelectorAll('button')].find(x=>x.innerText.trim().startsWith('拒绝')&&x.getBoundingClientRect().width>0);if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()"))
 cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','clickCount':1,**point})
 cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','clickCount':1,**point})
 def denied_turn():
  ev=store.list_events(new_row['id'])
  match=[i for i,x in enumerate(ev) if x.get('type')=='message.user' and '创建合成审批测试文件' in x.get('text','')]
  if match and any(x.get('type')=='turn.end' for x in ev[match[0]:]):return ev[match[0]:]
 denied=wait(denied_turn,90)
 assert not (cwd/'approval-synthetic.md').exists()
 assert not any(e.get('type')=='approval.request' for e in denied),'native approval leaked into Paperead legacy UI'
 print('PASS native UI handled rejection; no synthetic file was written',flush=True)
 # Native settings is implemented by the official configuration editor. Its
 # actual live API was tested by full-regression; render the real UI here.
 try:
  click_text('设置')
  wait(lambda:js("document.body.innerText.includes('会话默认权限')")); snap('native-settings.png')
  print('PASS native settings page rendered',flush=True)
 except Exception:
  snap('native-settings-debug.png');raise
 # Reopen the new native session in Paperead's actual legacy workspace.
 # Its internal DB projection must repaint the user before the assistant.
 cdp('Page.navigate',{'url':api+'/?view=project&id='+project['id']+'&sid='+new_row['id']+'&nativeHarness=1'})
 wait(lambda:js("document.body.innerText.includes('原版新会话映射验证') && document.body.innerText.includes('完成：计划已更新')"),90)
 snap('paperead-native-reopen.png')
 assert js("document.body.innerText.indexOf('原版新会话映射验证')<document.body.innerText.indexOf('完成：计划已更新')")
 print('PASS legacy Paperead web UI reopens native session history',flush=True)
 wait(lambda:js("!!document.querySelector('button.research-session-menu')"))
 js("document.querySelector('button.research-session-menu').click()")
 wait(lambda:js("document.body.innerText.includes('原版工作台（预览）')"))
 snap('paperead-native-menu.png')
 point=wait(lambda:js("(()=>{const e=[...document.querySelectorAll('button')].find(x=>x.innerText.trim()==='原版工作台（预览）');if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()"))
 cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','clickCount':1,**point})
 cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','clickCount':1,**point})
 def native_popup():
  targets=json.load(urllib.request.urlopen(f'http://127.0.0.1:{ep}/json/list',timeout=1))
  return any(x['type']=='page' and x['id']!=target['id'] and x['url'].startswith(agent+'/') for x in targets)
 wait(native_popup,30)
 print('PASS opt-in Paperead sidebar menu opens authenticated original UI',flush=True)

 print('RUN',run,flush=True)
finally:
 for proc in reversed(procs):
  if proc.poll() is None:proc.terminate()
 for log in logs:log.close()
