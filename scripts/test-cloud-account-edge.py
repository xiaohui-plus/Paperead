"""Real Edge Settings regression. Synthetic native account bridge and no real cloud traffic."""
import base64, http.server, json, os, pathlib, socket, subprocess, threading, time, urllib.request, uuid
import websocket

root = pathlib.Path(__file__).resolve().parents[1]
run = root / '.tmp' / ('cloud-account-edge-' + uuid.uuid4().hex[:8]); run.mkdir(parents=True)
dist = pathlib.Path(os.environ.get('PAPEREAD_TEST_WEB_DIST', root / 'web' / 'dist'))
assert (dist / 'index.html').is_file(), 'build frontend first'
requests = []
class Handler(http.server.SimpleHTTPRequestHandler):
    # Windows registry MIME mappings can label .mjs as text/plain; production Paperead explicitly serves JavaScript.
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.js': 'text/javascript'}
    def __init__(self,*args,**kwargs): super().__init__(*args,directory=str(dist),**kwargs)
    def log_message(self,*args): pass
    def do_GET(self):
        if self.path.startswith('/api/'):
            requests.append(self.path.split('?')[0])
            if self.path.startswith('/api/zotero/oauth/status'):
                data=json.dumps({'ok':True,'oauth':{'configured':True},'web':{'configured':False,'username':'','user_id':'','library_type':'user','group_id':'','can_write':False}}).encode()
                self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data);return
            self.send_error(404);return
        super().do_GET()
    def do_POST(self): self.send_error(404)
server = http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
base=f'http://127.0.0.1:{server.server_address[1]}/'
edge=pathlib.Path(r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe')
def wait(fn, timeout=25):
    deadline=time.monotonic()+timeout; error=None
    while time.monotonic()<deadline:
        try:
            result=fn()
            if result:return result
        except Exception as exc:error=exc
        time.sleep(.15)
    raise AssertionError(f'timed out: {error!r}')

def free_port():
    with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]

def validate(width,height,edition,ua):
    p=free_port(); errors=[]; seq=0
    proc=subprocess.Popen([str(edge),'--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port='+str(p),'--remote-allow-origins=*','--no-proxy-server','--user-data-dir='+str(run/edition),'about:blank'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        target=next(x for x in wait(lambda:json.load(urllib.request.urlopen(f'http://127.0.0.1:{p}/json/list',timeout=1))) if x['type']=='page' and x['url']=='about:blank')
        ws=websocket.create_connection(target['webSocketDebuggerUrl'],timeout=25)
        def cdp(method,params=None):
            nonlocal seq
            seq+=1;ws.send(json.dumps({'id':seq,'method':method,'params':params or {}}))
            while True:
                msg=json.loads(ws.recv())
                if msg.get('method')=='Runtime.exceptionThrown':errors.append(msg.get('params',{}))
                if msg.get('id')==seq:
                    if 'error' in msg:raise RuntimeError(msg['error'])
                    return msg.get('result',{})
        def js(expr):
            val=cdp('Runtime.evaluate',{'expression':expr,'returnByValue':True})
            if 'exceptionDetails' in val:raise RuntimeError(str(val['exceptionDetails'])[:500])
            return val['result'].get('value')
        def click(sel):
            wait(lambda:js('!!document.querySelector('+json.dumps(sel)+')'))
            js('document.querySelector('+json.dumps(sel)+').click()')
        mobile=edition!='desktop'
        cdp('Runtime.enable');cdp('Page.enable');cdp('Network.enable')
        cdp('Network.setBlockedURLs',{'urls':['https://*']})
        cdp('Emulation.setDeviceMetricsOverride',{'width':width,'height':height,'deviceScaleFactor':1,'mobile':mobile})
        cdp('Emulation.setUserAgentOverride',{'userAgent':ua})
        stub=r"""
sessionStorage.setItem('paperead.dep-gate.skip','1');
window.__accountTrace=[];window.__openedOfficial=[];
window.open=(url)=>{window.__openedOfficial.push(url);return null};
const davBody=btoa('<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/SyntheticFixture.pdf</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>1200</d:getcontentlength><d:getetag>&quot;fixture&quot;</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>');
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
 if(cmd==='plugin:opener|open_url'){window.__openedOfficial.push(args.url);return null}
 if(cmd==='zotero_cloud_request'){
  const req=args.request;window.__accountTrace.push({type:'zotero',action:req.action});
  if(req.api_key!=='synthetic-zotero-key')throw new Error('synthetic authorization invalid');
  if(req.action==='verify')return {userID:42,username:'fixture-user',access:{user:{library:true,write:true}}};
  if(req.action==='collections'||req.action==='items')return {data:[],total:0};
  throw new Error('unexpected synthetic Zotero action');
 }
 if(cmd==='nutstore_request'){
  const req=args.request;window.__accountTrace.push({type:'nutstore',action:req.method});
  if(req.account!=='fixture@example.invalid'||req.password!=='synthetic-app-password')return {status:401,body:''};
  if(req.method==='PROPFIND')return {status:207,body:''};
  if(req.method==='LIST')return {status:207,body:davBody};
  throw new Error('unexpected synthetic Nutstore action');
 }
 if(cmd==='native_sync_background')return {};
 throw new Error('fixture native call unavailable');
},transformCallback:()=>0,convertFileSrc:p=>p};
"""
        if edition=='tablet-oauth':
            stub += r"""
const realFetch=window.fetch.bind(window); let binding, publicKey, pollCount=0;
window.fetch=async(input,opts={})=>{
 const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
 if(!url.startsWith('https://paperead.cn/api/paperead/zotero-oauth-v1/'))return realFetch(input,opts);
 const action=url.split('/').pop(), data=opts.body?JSON.parse(opts.body):{};
 if(action==='status')return Response.json({available:true});
 if(action==='start'){
  if(data.write!==false)throw Error('unexpected write permission');
  binding=data;publicKey=await crypto.subtle.importKey('jwk',data.public_key,{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
  return Response.json({session:'A'.repeat(43),authorize_url:'https://www.zotero.org/oauth/authorize?oauth_token=synthetic'});
 }
 if(action==='cancel')return Response.json({state:'cancelled'});
 if(action==='poll'){
  if(data.session!=='A'.repeat(43)||data.proof.length!==43)throw Error('missing binding');
  if(++pollCount===1)return Response.json({state:'pending'});
  const cipher=await crypto.subtle.encrypt({name:'RSA-OAEP'},publicKey,new TextEncoder().encode('synthetic-zotero-key'));
  const ciphertext=btoa(String.fromCharCode(...new Uint8Array(cipher))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  return Response.json({state:'completed',ciphertext});
 }
 throw Error('unexpected OAuth fixture request');
};
"""
        if not mobile:stub="sessionStorage.setItem('paperead.dep-gate.skip','1');window.__openedOfficial=[];window.open=(url)=>{window.__openedOfficial.push(url);return null}"
        cdp('Page.addScriptToEvaluateOnNewDocument',{'source':stub})
        cdp('Page.navigate',{'url':base+('?edition=mobile' if mobile else '?edition=desktop')})
        def fill(sel,value):
            js("(()=>{const e=document.querySelector("+json.dumps(sel)+");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,"+json.dumps(value)+");e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()")
        def expect(expr):return wait(lambda:js(expr))
        def screenshot(name):
            time.sleep(.35) # Wait for the real settings slide transition before inspection.
            (run/(edition+'-'+name+'.png')).write_bytes(base64.b64decode(cdp('Page.captureScreenshot',{'format':'png'})['data']))
        def settings():
            if not js("!!document.querySelector('.settings-page')"):click('[data-tour=settings-entry]')
            expect("!!document.querySelector('[data-category=sync],[data-settings-tab=sync],.file-sync-target-grid')")
            if not js("!!document.querySelector('.file-sync-target-grid')"):click('[data-category=sync]' if js("!!document.querySelector('[data-category=sync]')") else '[data-settings-tab=sync]')
            if not js("!!document.querySelector('.file-sync-target-grid')") and js("!!document.querySelector('.settings-subnav button:first-child')"):click('.settings-subnav button:first-child')
            expect("!!document.querySelector('.file-sync-target-grid')")
        def geometry():
            return js("(()=>{const e=document.querySelector('.cloud-account-modal');if(!e)return null;const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,layoutWidth:e.offsetWidth,layoutHeight:e.offsetHeight,viewportWidth:innerWidth,viewportHeight:innerHeight,scroll:e.scrollHeight,client:e.clientHeight}})()")
        expect("!!document.querySelector('[data-tour=settings-entry]')");settings()
        screenshot('settings')
        assert js("!!document.querySelector('[data-sync-target=scholaread]')")== (not mobile)
        click('[data-sync-target=zotero] button');expect("!!document.querySelector('.cloud-account-modal')")
        if not mobile:
            expect("document.body.innerText.includes('在 Zotero 官网登录')")
            js("[...document.querySelectorAll('.cloud-account-modal button')].find(e=>e.textContent.includes('已有 API Key')).click()")
        if edition=='tablet-oauth':
            expect("document.body.innerText.includes('在 Zotero 官网登录')")
            assert not js("document.querySelector('.cloud-account-modal input[type=checkbox]').checked")
            screenshot('zotero-direct')
            click('.cloud-account-modal .cloud-account-primary')
            expect("window.__openedOfficial.includes('https://www.zotero.org/oauth/authorize?oauth_token=synthetic')")
            expect("!!document.querySelector('.zotero-cloud-main')&&!document.querySelector('.settings-page')")
            expect("document.querySelector('.zotero-cloud-main')?.textContent.includes('fixture-user')")
            assert js("window.__accountTrace.some(a=>a.type==='zotero'&&a.action==='verify')")
            screenshot('zotero-library')
            assert not errors,errors[:2]
            print('PASS tablet-oauth official browser, encrypted callback, native verification and direct cloud library',flush=True)
            ws.close()
            return
        expect("!!document.querySelector('[aria-label=\"Zotero API Key\"]')")
        time.sleep(.35)
        g=geometry();assert g['left']>=0 and g['right']<=g['viewportWidth']+1 and g['top']>=0 and g['bottom']<=g['viewportHeight']+1,g
        assert g['layoutWidth']<=461 and g['width']<=g['viewportWidth'] and g['height']<g['viewportHeight']*.85+1,g
        assert g['layoutHeight']<510,g
        screenshot('zotero')
        click('.cloud-account-modal .cloud-account-official');expect("window.__openedOfficial.includes('https://www.zotero.org/settings/keys/new')")
        if mobile:
            fill('[aria-label="Zotero API Key"]','synthetic-invalid');click('.cloud-account-modal button[type=submit]')
            expect("document.querySelector('.cloud-account-modal [role=alert]')?.textContent.includes('synthetic authorization invalid')")
            assert js("!document.querySelector('.zotero-cloud-main')")
            fill('[aria-label="Zotero API Key"]','synthetic-zotero-key');click('.cloud-account-modal button[type=submit]')
            expect("!!document.querySelector('.zotero-cloud-main')&&!document.querySelector('.settings-page')")
            expect("document.querySelector('.zotero-cloud-main')?.textContent.includes('fixture-user')")
            assert js("window.__accountTrace.some(a=>a.type==='zotero'&&a.action==='items')")
            screenshot('zotero-library')
            settings()
        else:click('.cloud-account-modal .sync-modal-head .icon-btn')
        click('[data-sync-target=nutstore] button');expect("!!document.querySelector('.nutstore-form')")
        time.sleep(.35)
        g=geometry();assert g['left']>=0 and g['right']<=g['viewportWidth']+1 and g['top']>=0 and g['bottom']<=g['viewportHeight']+1,g
        assert g['layoutWidth']<=461 and g['width']<=g['viewportWidth'] and g['height']<g['viewportHeight']*.85+1,g
        assert g['layoutHeight']<570,g
        screenshot('nutstore')
        click('.cloud-account-modal .cloud-account-official');expect("window.__openedOfficial.includes('https://www.jianguoyun.com/d/login')")
        if mobile:
            fill('.nutstore-form input[type=text]','fixture@example.invalid');fill('.nutstore-form input[type=password]','synthetic-invalid');click('.nutstore-form button[type=submit]')
            expect("document.querySelector('.nutstore-panel [role=alert]')?.textContent.includes('授权失败')")
            fill('.nutstore-form input[type=password]','synthetic-app-password');click('.nutstore-form button[type=submit]')
            expect("!!document.querySelector('.nutstore-main')&&!document.querySelector('.settings-page')")
            expect("document.querySelector('.nutstore-main')?.textContent.includes('SyntheticFixture.pdf')")
            assert js("window.__accountTrace.some(a=>a.type==='nutstore'&&a.action==='LIST')")
            screenshot('nutstore-library')
        assert not errors,errors[:2]
        print('PASS',edition,'compact settings, official external authorization', 'native direct account validation, same-account browse' if mobile else 'OAuth choice and manual fallback',flush=True)
        ws.close()
    finally:proc.terminate();proc.wait(timeout=10)
try:
    validate(390,844,'phone','Mozilla/5.0 (Linux; Android 16; PHZ110) AppleWebKit/537.36 Chrome/132 Mobile Safari/537.36')
    validate(1120,788,'tablet','Mozilla/5.0 (Linux; Android 17; Tablet) AppleWebKit/537.36 Chrome/132 Mobile Safari/537.36')
    validate(1120,788,'tablet-oauth','Mozilla/5.0 (Linux; Android 17; Tablet) AppleWebKit/537.36 Chrome/132 Mobile Safari/537.36')
    validate(1366,768,'desktop','Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132 Safari/537.36')
    print('RUN',run,flush=True)
finally:server.shutdown();server.server_close()
