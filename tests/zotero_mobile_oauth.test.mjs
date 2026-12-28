import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {createRelay} from '../scripts/zotero-oauth-relay.mjs'
import {mobileZoteroOAuthAvailable,startMobileZoteroOAuth} from '../web/src/lib/zoteroMobileOAuth.ts'
const P='/api/paperead/zotero-oauth-v1'
const fetchReal=fetch
test('official OAuth relay + actual mobile client: proof, encrypted one-time result, scopes, expiry/cancel',async()=>{
 let seq=0,accesses=0,now=Date.now(),lastBody
 const calls=[]
 const server=createRelay({clientKey:'fixture-client',clientSecret:'fixture-secret',now:()=>now,fetcher:async(url,opts)=>{
  const p=Object.fromEntries(opts.body)
  calls.push(url)
  assert.equal(p.oauth_consumer_key,'fixture-client');assert.ok(p.oauth_signature)
  assert.equal(opts.redirect,'error')
  if(url.endsWith('/request')){
   assert.equal(p.oauth_callback,'https://paperead.cn'+P+'/callback')
   return new Response(new URLSearchParams({oauth_token:'temp'+(++seq),oauth_token_secret:'secret'+seq,oauth_callback_confirmed:'true'}))
  }
  assert.equal(url,'https://www.zotero.org/oauth/access')
  assert.equal(p.oauth_verifier,'verifier');accesses++
  return new Response(new URLSearchParams({oauth_token:'fixturekey',oauth_token_secret:'fixturekey',userID:'555'}))
 }})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+server.address().port+P
 const post=(path,body,origin='http://tauri.localhost')=>fetchReal(base+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(body)})
 const callback=(token)=>fetchReal(base+'/callback?oauth_token='+token+'&oauth_verifier=verifier')
 globalThis.fetch=async(url,init)=>{
  assert.ok(url.startsWith('https://paperead.cn'+P+'/'))
  assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error')
  if(init.body)lastBody=JSON.parse(init.body)
  const res=await fetchReal(url.replace('https://paperead.cn'+P,base),{...init,headers:{...init.headers,Origin:'http://tauri.localhost'}})
  if(url.endsWith('/poll')&&res.ok){
   const raw=await res.clone().text();assert.ok(!raw.includes('fixturekey'))
   assert.equal(res.headers.get('Cache-Control'),'no-store')
  }
  return res
 }
 try{
  assert.equal(await mobileZoteroOAuthAvailable(),true)
  const login=await startMobileZoteroOAuth()
  const official=new URL(login.authorize_url)
  assert.equal(official.origin,'https://www.zotero.org')
  assert.equal(official.searchParams.get('write_access'),'0')
  assert.equal(official.searchParams.get('all_groups'),'none')
  assert.equal(await login.poll(),null)
  const binding={...lastBody}
  const wrong={...binding,proof:randomBytes(32).toString('base64url')}
  assert.equal((await post('/poll',wrong)).status,404)
  assert.equal((await post('/poll',binding,'https://evil.example')).status,403)
  assert.equal((await callback('not-the-token')).status,400)
  const cb=await callback('temp1')
  assert.equal(cb.status,200);assert.ok(!(await cb.text()).includes('fixturekey'))
  assert.equal((await callback('temp1')).status,400);assert.equal(accesses,1)
  assert.equal((await post('/poll',wrong)).status,404)
  assert.equal(await login.poll(),'fixturekey')
  assert.equal((await post('/poll',binding)).status,404)
  const writing=await startMobileZoteroOAuth(true)
  assert.equal(new URL(writing.authorize_url).searchParams.get('write_access'),'1')
  await writing.cancel()
  assert.equal((await callback('temp2')).status,400)
  const expired=await startMobileZoteroOAuth()
  now+=601_000
  assert.equal((await callback('temp3')).status,400)
  await assert.rejects(expired.poll())
  assert.equal(calls.filter(x=>x.endsWith('/access')).length,1)
 }finally{globalThis.fetch=fetchReal;await new Promise(r=>server.close(r))}
})
test('unconfigured relay does not offer OAuth or contact provider',async()=>{
 const server=createRelay({fetcher:()=>{throw Error('should not call provider')}})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 try{
  const base='http://127.0.0.1:'+server.address().port+P
  const r=await fetch(base+'/status');assert.deepEqual(await r.json(),{available:false})
  const s=await fetch(base+'/start',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
  assert.equal(s.status,503)
 }finally{await new Promise(r=>server.close(r))}
})


test('provider must explicitly confirm the registered OAuth callback',async()=>{
 const server=createRelay({clientKey:'fixture-client',clientSecret:'fixture-secret',fetcher:async()=>new Response(new URLSearchParams({oauth_token:'temp',oauth_token_secret:'secret'}))})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+server.address().port+P
 const fetchReal=globalThis.fetch
 globalThis.fetch=(url,init)=>fetchReal(url.replace('https://paperead.cn'+P,base),init)
 try{await assert.rejects(startMobileZoteroOAuth(),/官网授权服务暂时不可用/)}finally{globalThis.fetch=fetchReal;await new Promise(r=>server.close(r))}
})
