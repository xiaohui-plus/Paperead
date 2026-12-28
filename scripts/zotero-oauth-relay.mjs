import http from 'node:http'
import {createHash,createHmac,createPublicKey,publicEncrypt,constants,randomBytes,timingSafeEqual} from 'node:crypto'
import {pathToFileURL} from 'node:url'

const PREFIX='/api/paperead/zotero-oauth-v1'
const CALLBACK='https://paperead.cn'+PREFIX+'/callback'
const ROOT='https://www.zotero.org/oauth/'
const TTL=10*60_000
const origins=new Set(['http://tauri.localhost','https://tauri.localhost','tauri://localhost'])
const b64=()=>randomBytes(32).toString('base64url')
const digest=x=>createHash('sha256').update(x).digest()
const valid=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x)
const token=x=>typeof x==='string'&&/^[A-Za-z0-9_.~-]{1,128}$/.test(x)
const enc=x=>encodeURIComponent(x).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
const base64url=x=>Buffer.from(x,'base64url')
function signature(url,p,secret,temp=''){
 const s=Object.entries(p).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>enc(k)+'='+enc(v)).join('&')
 return createHmac('sha1',enc(secret)+'&'+enc(temp)).update(['POST',enc(url),enc(s)].join('&')).digest('base64')
}
function json(res,status,value){
 res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
 res.end(JSON.stringify(value))
}
function html(res,success){
 res.writeHead(success?200:400,{'Content-Type':'text/html; charset=utf-8'})
 res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zotero 授权</title><main><h2>'+ (success?'Zotero 授权已完成':'Zotero 授权未完成')+'</h2><p>请返回 Paperead 应用'+ (success?'，文献库将自动打开。':'，重新登录或使用专用 API Key。')+'</p></main></html>')
}
async function body(req){
 let size=0,parts=[]
 for await(const chunk of req){size+=chunk.length;if(size>4096)throw Error('body');parts.push(chunk)}
 const data=JSON.parse(Buffer.concat(parts).toString('utf8'))
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('body')
 return data
}
export function createRelay({clientKey='',clientSecret='',fetcher=fetch,now=Date.now}={}){
 const enabled=Boolean(clientKey&&clientSecret)
 const sessions=new Map(),requests=new Map(),ipStarts=new Map()
 function sweep(){
  const t=now()
  for(const [id,row] of sessions)if(row.expires<=t){sessions.delete(id);if(row.request)requests.delete(row.request)}
  for(const [ip,row] of ipStarts)if(row.until<=t)ipStarts.delete(ip)
 }
 const timer=setInterval(sweep,15000);timer.unref()
 function remove(id,row){sessions.delete(id);if(row.request)requests.delete(row.request)}
 async function exchange(path,extra,temp=''){
  const url=ROOT+path
  const p={oauth_consumer_key:clientKey,oauth_signature_method:'HMAC-SHA1',oauth_timestamp:String(Math.floor(now()/1000)),oauth_nonce:b64(),oauth_version:'1.0',...extra}
  p.oauth_signature=signature(url,p,clientSecret,temp)
  const r=await fetcher(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded', 'User-Agent':'Paperead OAuth relay'},body:new URLSearchParams(p),redirect:'error',signal:AbortSignal.timeout(15000)})
  if(!r.ok)throw Error('provider')
  const reader=r.body?.getReader()
  if(!reader)throw Error('provider')
  let size=0,parts=[]
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192)throw Error('provider');parts.push(Buffer.from(value))}}finally{await reader.cancel().catch(()=>{})}
  return Object.fromEntries(new URLSearchParams(Buffer.concat(parts).toString('utf8')))
 }
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
  const origin=req.headers.origin
  if(origin&&origins.has(origin)){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Content-Type')}
  try{
   const url=new URL(req.url,'http://localhost')
   const action=url.pathname===PREFIX+'/status'?'status':url.pathname===PREFIX+'/start'?'start':url.pathname===PREFIX+'/poll'?'poll':url.pathname===PREFIX+'/cancel'?'cancel':url.pathname===PREFIX+'/callback'?'callback':''
   if(!action)return json(res,404,{error:'not_found'})
   if(action!=='callback'&&origin&&!origins.has(origin))return json(res,403,{error:'origin'})
   if(req.method==='OPTIONS'&&action!=='callback'&&origins.has(origin)){res.writeHead(204);return res.end()}
   if(action==='status'&&req.method==='GET')return json(res,200,{available:enabled})
   if(!enabled)return json(res,503,{error:'unavailable'})
   sweep()
   if(action==='callback'&&req.method==='GET'){
    const t=url.searchParams.get('oauth_token'),v=url.searchParams.get('oauth_verifier')
    const denied=url.searchParams.get('denied')
    const id=requests.get(t||denied||''),row=sessions.get(id)
    if(!row||row.state!=='pending'||row.expires<=now())return html(res,false)
    if(!token(t)||!token(v)){if(denied===row.request){row.state='failed';delete row.secret;requests.delete(row.request)}return html(res,false)}
    row.state='exchanging';requests.delete(t)
    const secret=row.secret;delete row.secret
    try{
     const data=await exchange('access',{oauth_token:t,oauth_verifier:v},secret)
     const key=data.oauth_token_secret
     if(!token(key)||!/^\d{1,20}$/.test(data.userID||'')||sessions.get(id)!==row||row.expires<=now())throw Error('provider')
     row.cipher=publicEncrypt({key:row.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(key)).toString('base64url')
     row.state='completed';delete row.publicKey;return html(res,true)
    }catch{row.state='failed';return html(res,false)}
   }
   if(req.method!=='POST'||action==='callback'||action==='status')return json(res,405,{error:'method'})
   if(!String(req.headers['content-type']).startsWith('application/json'))return json(res,415,{error:'body'})
   const b=await body(req)
   if(action==='start'){
    // Reverse proxy overwrites X-Real-IP, service binds only to loopback.
    const ip=String(req.headers['x-real-ip']||req.socket.remoteAddress).slice(0,64)
    let rate=ipStarts.get(ip)
    if(!rate){if(ipStarts.size>=2048)return json(res,429,{error:'rate'});rate={count:0,until:now()+60000};ipStarts.set(ip,rate)}
    if(++rate.count>8||sessions.size>=128)return json(res,429,{error:'rate'})
    if(!valid(b.challenge)||!b.public_key||b.public_key.kty!=='RSA'||b.public_key.e!=='AQAB'||typeof b.public_key.n!=='string'||!/^[A-Za-z0-9_-]{342}$/.test(b.public_key.n)||Object.keys(b.public_key).some(k=>!['kty','e','n'].includes(k)))return json(res,400,{error:'input'})
    const publicKey=createPublicKey({key:b.public_key,format:'jwk'})
    if(publicKey.asymmetricKeyDetails?.modulusLength!==2048)return json(res,400,{error:'input'})
    const id=b64(),row={challenge:base64url(b.challenge),publicKey,state:'starting',expires:now()+TTL}
    sessions.set(id,row)
    try{
     const data=await exchange('request',{oauth_callback:CALLBACK})
     if(!token(data.oauth_token)||!token(data.oauth_token_secret)||data.oauth_callback_confirmed==='false'||requests.has(data.oauth_token)||!sessions.has(id))throw Error('provider')
     row.secret=data.oauth_token_secret;row.request=data.oauth_token;row.state='pending';requests.set(row.request,id)
     const q=new URLSearchParams({oauth_token:row.request,name:'Paperead mobile',library_access:'1',notes_access:'0',write_access:b.write===true?'1':'0',all_groups:'none'})
     return json(res,200,{session:id,authorize_url:ROOT+'authorize?'+q})
    }catch{remove(id,row);return json(res,502,{error:'provider'})}
   }
   if(!valid(b.session)||!valid(b.proof))return json(res,400,{error:'input'})
   const row=sessions.get(b.session)
   if(!row||!timingSafeEqual(row.challenge,digest(b.proof)))return json(res,404,{error:'session'})
   if(action==='cancel'){remove(b.session,row);return json(res,200,{state:'cancelled'})}
   if(action==='poll'){
    if(row.state==='completed'){const ciphertext=row.cipher;remove(b.session,row);return json(res,200,{state:'completed',ciphertext})}
    if(row.state==='failed'){remove(b.session,row);return json(res,200,{state:'failed'})}
    return json(res,200,{state:'pending'})
   }
   return json(res,404,{error:'not_found'})
  }catch{return json(res,400,{error:'request'})}
 })
 server.requestTimeout=20000;server.headersTimeout=10000;server.maxHeadersCount=48
 server.on('close',()=>clearInterval(timer))
 return server
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 createRelay({clientKey:process.env.PAPEREAD_ZOTERO_MOBILE_CLIENT_KEY,clientSecret:process.env.PAPEREAD_ZOTERO_MOBILE_CLIENT_SECRET}).listen(8795,'127.0.0.1')
}
