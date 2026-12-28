"""End-to-end unified research UI with isolated synthetic data.
Run after production build, with PAPEREAD_TEST_WEB_DIST set to build path.
Optional PAPEREAD_TEST_NATIVE_URL tests the separate original DSH preview.
"""
import base64, json, os, pathlib, socket, subprocess, sys, time, urllib.request, uuid
import websocket, httpx
root=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root))
from server.research.store import ResearchStore
run=root/'.tmp'/('unified-research-e2e-'+uuid.uuid4().hex[:8])
run.mkdir(parents=True)
data=run/'data'; data.mkdir()
store=ResearchStore(data/'research')
# Older projects make the real project rail overflow without modifying user data.
older=[]
for index in range(15):
 p=store.create_project('research','Archived-style synthetic project '+str(index+1).zfill(2))
 store.create_session(p['id'],'Synthetic history')
 older.append(p['id'])
research=store.create_project('research','Synthetic Research Project')
review=store.create_project('review','Synthetic Review Project')
first=store.create_session(research['id'],'Research session')
second=store.create_session(review['id'],'Review session')
# More realistic flat-list density using disposable synthetic records.
third=store.create_project('research','图神经网络')
store.create_session(third['id'],'梳理论文稿与代码方法')
store.create_session(third['id'],'阅读项目代码')
store.create_session(research['id'],'分析实验数据与方法')
store.create_session(research['id'],'比较论文的关键贡献')
store.create_session(review['id'],'构建综述大纲')
store.create_session(review['id'],'整理文献引用与证据')
for index in range(6):
 store.create_session(research['id'],'Older synthetic research history '+str(index+1))
payload=b'# Synthetic review file\nVerified download.\n'
(store.workspace_root(review['id'])/'review-result.md').write_bytes(payload)
for session,label in [(first,'Research history'),(second,'Review history')]:
 for event in [
   {'type':'message.user','text':label+' question'},
   {'type':'turn.start','turn':1},
   {'type':'text.delta','turn':1,'text':label+' answer content.'},
   *([{'type':'tool.start','turn':1,'callId':'write-one','name':'write','input':{'path':'review-result.md'}},
      {'type':'tool.end','turn':1,'callId':'write-one','name':'write','result':'success','meta':{'diffs':[{'path':'review-result.md'}]}}] if session==second else []),
   {'type':'turn.end','turn':1,'reason':'stop'}]:
  store.append_event(session['id'],event)
# The catalog sorts in whole seconds; explicit fixture ages make the test deterministic.
with store._db() as conn:
 for i,pid in enumerate(older):conn.execute('UPDATE projects SET updated_at=? WHERE id=?',(10+i,pid))
 conn.execute('UPDATE sessions SET updated_at=? WHERE id=?',(1,first['id']))
def wait(fn,timeout=40):
 end=time.monotonic()+timeout;err=None
 while time.monotonic()<end:
  try:
   v=fn()
   if v:return v
  except Exception as e:err=e
  time.sleep(.2)
 raise AssertionError('timed out: '+str(err))
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
bp=port()
env=os.environ.copy();env.update(PAPEREAD_DATA=str(data),PAPEREAD_CONFIG_DIR=str(run/'config'),PAPEREAD_HOST='127.0.0.1',PAPEREAD_PORT=str(bp),PAPEREAD_MOCK='1',PAPEREAD_NOTES_AUTOSYNC='0',PAPEREAD_SCHOLAR_PREFETCH='0',PAPEREAD_AGENT_AUTOSTART='0',PYTHONUTF8='1',TEST_ROOT=str(root))
for n in ['PAPEREAD_TOKEN','PAPEREAD_AGENT_PORT','PAPEREAD_AGENT_TOKEN']:env.pop(n,None)
assert pathlib.Path(env['PAPEREAD_TEST_WEB_DIST']).is_dir()
boot=run/'server.py';boot.write_text("import os,sys,pathlib\nsys.path.insert(0,os.environ['TEST_ROOT'])\nimport server.runtime as rt\nrt.web_dist=lambda:pathlib.Path(os.environ['PAPEREAD_TEST_WEB_DIST'])\nimport server.main as m;m.main()\n",encoding='utf8')
log=(run/'server.log').open('w',encoding='utf8')
server=subprocess.Popen([sys.executable,str(boot)],cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
base=f'http://127.0.0.1:{bp}'
browser=None
try:
 wait(lambda:urllib.request.urlopen(base+'/api/health',timeout=1).status==200,60)
 edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
 p=port()
 browser=subprocess.Popen([str(edge),'--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+str(p),'--remote-allow-origins=*','--user-data-dir='+str(run/'profile'),'--no-proxy-server','--window-size=1440,900','about:blank'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
 target=next(x for x in wait(lambda:json.load(urllib.request.urlopen(f'http://127.0.0.1:{p}/json/list',timeout=1))) if x['type']=='page')
 ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=30)
 seq=0;errors=[]
 def cdp(method,params=None):
  global seq
  seq+=1;ws.send(json.dumps({'id':seq,'method':method,'params':params or {}}))
  while True:
   x=json.loads(ws.recv())
   if x.get('method')=='Runtime.exceptionThrown':errors.append(x.get('params',{}))
   if x.get('id')==seq:
    if 'error' in x:raise RuntimeError(x['error'])
    return x.get('result',{})
 def js(expr,async_=False):
  x=cdp('Runtime.evaluate',{'expression':expr,'returnByValue':True,'awaitPromise':async_})
  if 'exceptionDetails' in x:raise RuntimeError(x['exceptionDetails'])
  return x['result'].get('value')
 def click(sel):
  wait(lambda:js('!!document.querySelector('+json.dumps(sel)+')'))
  js('document.querySelector('+json.dumps(sel)+').click()')
 def expect(text):return wait(lambda:js('document.body.innerText.includes('+json.dumps(text)+')'))
 def snap(name):(run/name).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
 cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable');cdp('Network.setBlockedURLs',{'urls':['https://*']})
 cdp('Emulation.setDeviceMetricsOverride',{'width':1440,'height':900,'deviceScaleFactor':1,'mobile':False})
 # Synthetic model labels only: no real provider or API key is used.
 model={'version':2,'models':[{'id':'test-model','kind':'answer','label':'DeepSeek-V4.1-Flash','baseUrl':'http://127.0.0.1:9/v1','model':'synthetic-model','apiKey':'synthetic-test-key','keyConfigured':True}],'active':{'answer':'test-model','vision':''}}
 cdp('Page.addScriptToEvaluateOnNewDocument',{'source':"if(location.origin==="+json.dumps(base)+"){localStorage.setItem('paperead.models',"+json.dumps(json.dumps(model))+");localStorage.setItem('paperead.researchModel','test-model')}"})
 cdp('Page.navigate',{'url':base+'/?view=review&edition=desktop'})
 expect('今天想研究什么？');expect('Synthetic Research Project');expect('Synthetic Review Project')
 assert js("getComputedStyle(document.querySelector('.project-empty-title')).fontSize")=='26px'
 assert js("document.querySelectorAll('[data-tour=nav-research]').length===1 && !document.querySelector('[data-tour=nav-review]')")
 assert js("Array.from(document.querySelectorAll('.project-empty-chip')).map(n=>n.innerText).join(',')")=='找文献,定研究问题,设计研究,列大纲,找证据,写初稿'
 print('PASS legacy review route unified, both project types visible, six shortcuts',flush=True)
 # Real pointer movement verifies that invisible controls don't reserve row width or receive clicks.
 def hover(sel):
  pt=js("(()=>{const e=document.querySelector("+json.dumps(sel)+");const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()")
  cdp('Input.dispatchMouseEvent',{'type':'mouseMoved',**pt})
 cdp('Input.dispatchMouseEvent',{'type':'mouseMoved','x':1100,'y':100})
 wait(lambda:js("document.querySelectorAll('.research-project-sessions').length===3 && document.querySelectorAll('.research-session-link').length===8"))
 wait(lambda:js("Number(getComputedStyle(document.querySelector('[aria-label=\"新建项目\"]')).opacity)===0"))
 assert js("Array.from(document.querySelectorAll('.research-project-new-session,.research-tree-more')).every(e=>getComputedStyle(e).opacity==='0' && getComputedStyle(e).pointerEvents==='none')")
 assert js("Array.from(document.querySelectorAll('.research-session-link')).every(e=>!e.querySelector('svg')&&getComputedStyle(e).fontWeight==='400')")
 assert js("getComputedStyle(document.querySelector('.research-project-sessions')).borderLeftWidth==='0px'")
 snap('sidebar-normal.png')
 # Only three recent groups and three recent histories per group start visible.
 assert js("document.querySelectorAll('.research-project-node').length===18")
 research_selector='[data-project-id="'+research['id']+'"]'
 history_toggle=research_selector+' .research-history-toggle'
 assert js("document.querySelectorAll("+json.dumps(research_selector+" .research-session-link")+").length===3")
 assert js("!document.querySelector("+json.dumps('[data-session-id="'+first['id']+'"]')+")")
 click(history_toggle)
 wait(lambda:js("document.querySelectorAll("+json.dumps(research_selector+" .research-session-link")+").length===9"))
 snap('history-expanded.png')
 cdp('Page.reload')
 expect('今天想研究什么？')
 wait(lambda:js("document.querySelectorAll("+json.dumps(research_selector+" .research-session-link")+").length===9"))
 click(history_toggle)
 wait(lambda:js("document.querySelectorAll("+json.dumps(research_selector+" .research-session-link")+").length===3"))
 # Actual wheel scroll moves only the project list, not upper navigation/footer.
 frame=js("(()=>{const r=document.querySelector('.research-project-tree .project-list').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,nav:document.querySelector('.library-nav').getBoundingClientRect().top,footer:document.querySelector('.library-settings').getBoundingClientRect().top}})()")
 cdp('Input.dispatchMouseEvent',{'type':'mouseWheel','x':frame['x'],'y':frame['y'],'deltaX':0,'deltaY':640})
 wait(lambda:js("document.querySelector('.research-project-tree .project-list').scrollTop>30"))
 assert abs(js("document.querySelector('.library-nav').getBoundingClientRect().top")-frame['nav'])<1
 assert abs(js("document.querySelector('.library-settings').getBoundingClientRect().top")-frame['footer'])<1
 snap('sidebar-scroll-bottom.png')
 cdp('Input.dispatchMouseEvent',{'type':'mouseWheel','x':frame['x'],'y':frame['y'],'deltaX':0,'deltaY':-5000})
 wait(lambda:js("document.querySelector('.research-project-tree .project-list').scrollTop===0"))
 print('PASS default recent history, expandable persisted history, independent vertical wheel scroll',flush=True)

 hover('.research-project-heading')
 wait(lambda:js("getComputedStyle(document.querySelector('[aria-label=\"新建项目\"]')).opacity==='1'"))
 snap('sidebar-header-hover.png')
 hover('[aria-label="新建项目"]')
 pt=js("""(()=>{const r=document.querySelector('[aria-label="新建项目"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()""")
 cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','clickCount':1,**pt})
 cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','clickCount':1,**pt})
 wait(lambda:js("!!document.querySelector('.create-project-dialog')"))
 click('.create-project-close')
 wait(lambda:not js("!!document.querySelector('.create-project-dialog')"))

 hover('.research-project-row')
 wait(lambda:js("getComputedStyle(document.querySelector('.research-project-new-session')).opacity==='1'"))
 snap('sidebar-row-hover.png')
 cdp('Input.dispatchMouseEvent',{'type':'mouseMoved','x':1100,'y':100})
 wait(lambda:js("getComputedStyle(document.querySelector('.research-project-new-session')).opacity==='0'"))
 click('.research-project-expand')
 wait(lambda:js("document.querySelectorAll('.research-project-sessions').length===2"))
 click('.research-project-expand')
 wait(lambda:js("document.querySelectorAll('.research-project-sessions').length===3"))
 click('.research-section-toggle')
 assert not js("!!document.querySelector('.project-list')")
 click('.research-section-toggle')
 wait(lambda:js("document.querySelectorAll('.research-project-sessions').length===3"))
 print('PASS reference project list: default expansion, invisible controls, hover, collapse and session typography',flush=True)
 snap('unified-home.png')
 # Home controls are above the card, not repeated in the footer.
 assert js("!!document.querySelector('.rc-home .rc-context-bar .project-picker-trigger') && !!document.querySelector('.rc-home .rc-context-button')")
 assert js("document.querySelectorAll('.rc-home .rc-foot button').length===4")
 assert js("!document.querySelector('.rc-home .rc-foot .rc-icon')")
 assert js("getComputedStyle(document.querySelector('.research-project-link')).fontSize==='12.5px'")
 wait(lambda:js("document.querySelector('.rc-home .model-select-name')?.innerText==='DeepSeek-V4.1-Flash'"))
 snap('composer-home.png')
 click('.rc-home .rc-context-button')
 expect('深度研究')
 click('.rc-home .rc-mode-menu .rc-option:last-child')
 assert js("document.querySelector('.rc-context-button').innerText.includes('深度研究')")
 click('.rc-home .rc-context-button'); click('.rc-home .rc-mode-menu .rc-option:first-child')
 click('.rc-home .rc-add')
 assert js("document.querySelector('.rc-add-menu').innerText.includes('添加附件')&&document.querySelector('.rc-add-menu').innerText.includes('引用文件或论文')&&document.querySelector('.rc-add-menu').innerText.includes('调用指令')")
 snap('composer-add-menu.png')
 click('.rc-home .rc-add')
 cdp('Emulation.setDeviceMetricsOverride',{'width':900,'height':760,'deviceScaleFactor':1,'mobile':False})
 time.sleep(.25)
 assert js("(()=>{const r=document.querySelector('.rc-home .rc-foot');return r.scrollWidth<=r.clientWidth+1})()")
 cdp('Emulation.setDeviceMetricsOverride',{'width':1440,'height':900,'deviceScaleFactor':1,'mobile':False})
 print('PASS compact composer homepage, mode and attachment menu, narrow layout',flush=True)

 click('[aria-label="搜索会话"]')
 js("""(()=>{const input=document.querySelector('[aria-label="搜索科研会话"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Review session');input.dispatchEvent(new Event('input',{bubbles:true}));})()""")
 expect("Review session")
 wait(lambda:js("document.querySelector('.research-session-search-hits button')?.innerText.includes('Review session')"))
 assert not js("!!document.querySelector('.project-list')")
 snap('session-search.png')
 click('.research-session-search-hits button')
 expect('Review history answer content.')
 print('PASS search opens existing session and title fallback works offline',flush=True)

 for project,session,label in [(first['project_id'],first['id'],'Research history'),(second['project_id'],second['id'],'Review history')]:
  cdp('Page.navigate',{'url':base+'/?view=project&id='+project+'&sid='+session})
  expect(label+' question');expect(label+' answer content.')
  assert js("!!document.querySelector('[data-tour=nav-research][data-active=true]')")
  assert js("getComputedStyle(document.querySelector('.turn-text')).fontSize")=='16px'
  if label=='Research history':
   wait(lambda:js("document.querySelectorAll("+json.dumps(research_selector+" .research-session-link")+").length===4"))
   assert js("!!document.querySelector("+json.dumps('[data-session-id="'+first['id']+'"]')+")")
   print('PASS selected older history stays visible while other history is folded',flush=True)
  selected=wait(lambda:js("document.querySelector('.research-session-node[data-active=true] .research-session-row')?.getAttribute('class')"))
  assert js("getComputedStyle(document.querySelector('.research-session-node[data-active=true] .research-session-row')).backgroundColor")=='rgb(233, 234, 236)'
  assert js("getComputedStyle(document.querySelector('.research-session-node[data-active=true] .research-session-link')).fontWeight")=='400'

  assert js("!document.querySelector('.project-session-view .rc-context-bar') && document.querySelectorAll('.project-session-view .rc-foot button').length===4")
  assert js("!document.querySelector('.project-session-view .rc-foot .rc-icon')")
  if label=='Review history':
   snap('composer-session.png')
   click('.project-session-view .rc-add')
   assert js("document.querySelector('.rc-add-menu').innerText.includes('研究模式')")
   click('.project-session-view .rc-add')
  print('PASS preserved',label,flush=True)
  if label=='Review history':
   expect('review-result')
   link=wait(lambda:js("document.querySelector('.turn-produced-download')?.href"))
   assert httpx.get(link,trust_env=False).content==payload
   (run/'downloads').mkdir();cdp('Browser.setDownloadBehavior',{'behavior':'allow','downloadPath':str(run/'downloads')})
   click('.turn-produced-download');wait(lambda:(run/'downloads'/'review-result.md').is_file())
   assert (run/'downloads'/'review-result.md').read_bytes()==payload
   assert not js("!!document.querySelector('.project-preview')")
   snap('review-history.png')
   print('PASS direct download exact bytes, no forced preview',flush=True)
 click('.library-settings');wait(lambda:js("!!document.querySelector('.settings-page')"));snap('research-settings.png')
 print('PASS settings opens inside unified workspace',flush=True)
 cdp('Page.navigate',{'url':base+'/?view=review&edition=mobile'})
 wait(lambda:js("!!document.querySelector('.mobile-library-nav')"))
 assert not js("!!document.querySelector('[data-tour=nav-research]')")
 print('PASS mobile reading-only navigation unchanged',flush=True)
 native=os.environ.get('PAPEREAD_TEST_NATIVE_URL')
 if native:
  cdp('Page.navigate',{'url':native})
  wait(lambda:js("document.body.innerText.length>90"))
  time.sleep(3)
  def native_click_text(text):
   expression="(()=>{const x=[...document.querySelectorAll('button, [role=button], span, div')].find(e=>e.childElementCount===0&&e.textContent.trim()===%s&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0);if(!x)return null;const r=x.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()"%json.dumps(text)
   point=wait(lambda:js(expression))
   cdp('Input.dispatchMouseEvent',{'type':'mousePressed','button':'left','clickCount':1,**point})
   cdp('Input.dispatchMouseEvent',{'type':'mouseReleased','button':'left','clickCount':1,**point})
  # Original rc.6 preview notice is only acknowledged in this disposable profile.
  if js("document.body.innerText.includes('内测声明')"):
   native_click_text('继续')
   wait(lambda:not js("document.body.innerText.includes('内测声明')"))
   time.sleep(.6)
  wait(lambda:js("document.body.innerText.includes('DSH 接入回归')"))
  native_click_text('DSH 接入回归')
  try:expect('Synthetic native interoperability check')
  except AssertionError:
   snap('native-history-debug.png');print('NATIVE DEBUG',js('document.body.innerText.slice(0,1000)'),flush=True);raise
  snap('native-harness.png')
  print('PASS native UI opens exact legacy session history',flush=True)
  native_click_text('设置')
  wait(lambda:js("document.body.innerText.includes('模型')"))
  snap('native-settings.png')
  print('PASS native settings UI opens',flush=True)
 assert not errors,errors[:2]
 print('RUN',run,flush=True)
finally:
 if browser:browser.terminate()
 server.terminate();log.close()
