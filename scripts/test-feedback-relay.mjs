import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createFeedbackRelay, PREFIX } from './feedback-relay.mjs'
import { DeliveryError, createOutbox } from './feedback-outbox.mjs'
const token='fixture-not-a-real-token-123456'
const url='https://gitee.com/deng_xiaohui/paperead_issue/issues/FIXTURE1'
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lGCcAAAAASUVORK5CYII='
async function fixture(fn,opts={}){
  const dir=mkdtempSync(join(tmpdir(),'paperead-feedback-')),seen=[],mails=[]
  const fetchImpl=async (path,init)=>{
    seen.push({path,form:Object.fromEntries(init.body),redirect:init.redirect})
    return path.includes('/contents/')?new Response('{}',{status:201}):new Response(JSON.stringify({number:'FIXTURE1',html_url:url}),{status:201})
  }
  const server=createFeedbackRelay({token,outboxDir:dir,auto:false,fetchImpl,deliverMail:async r=>{mails.push(r.id)},...opts})
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const root='http://127.0.0.1:'+server.address().port+PREFIX
  const post=(body,headers={})=>fetch(root+'/submit',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)})
  try {await fn({root,seen,mails,post,outbox:server.outbox,dir})}
  finally {server.closeAllConnections();await new Promise(r=>server.close(r));rmSync(dir,{recursive:true,force:true})}
}
test('202 before sending, durable receipt, fixed issue and independent mail, duplicate safe',()=>fixture(async({root,seen,mails,post,outbox})=>{
  const st=await (await fetch(root+'/status')).text();assert.equal(JSON.parse(st).available,true);assert.ok(!st.includes(token))
  const id=randomUUID(),body={request_id:id,title:'Synthetic feedback',body:'Mock only',images:[{type:'image/png',data:png}]}
  const res=await post(body);assert.equal(res.status,202);assert.deepEqual(await res.json(),{accepted:true,feedback_id:id,images:1})
  assert.equal(seen.length,0);assert.equal(mails.length,0);assert.equal(outbox.read(id).mail.state,'pending')
  assert.equal((await post(body)).status,202);assert.equal((await post({...body,title:'different'})).status,409)
  await outbox.runOnce()
  assert.deepEqual(mails,[id]);assert.equal(seen.length,2);assert.equal(seen[1].form.repo,'paperead_issue');assert.equal(seen[1].form.access_token,token);assert.ok(seen[1].form.body.includes(id));assert.equal(seen[0].redirect,'error')
  assert.equal(outbox.read(id).issue.result.issue_url,url);assert.equal(outbox.read(id).images.length,0)
  await outbox.runOnce();assert.equal(seen.length,2);assert.equal(mails.length,1)
},{limits:{perIP:10}}))
test('credentials missing disables public submissions',()=>fixture(async({root,seen,post})=>{
 assert.equal((await (await fetch(root+'/status')).json()).available,false);assert.equal((await post({title:'x'})).status,503);assert.equal(seen.length,0)
},{token:''}))
test('mail missing disables public submissions',()=>fixture(async({root,post})=>{
 assert.equal((await (await fetch(root+'/status')).json()).available,false);assert.equal((await post({title:'x'})).status,503)
},{deliverMail:undefined}))
test('validate input and fixed target; IP spoof rejected',()=>fixture(async({seen,post})=>{
 for(const b of [{title:'x',token:'bad'},{title:'x',repo:'bad'},{title:'x',request_id:'../bad'},{title:'x',images:[{type:'image/png',data:'AAAA'}]},{title:' '}])assert.equal((await post(b)).status,400)
 assert.equal(seen.length,0)
},{limits:{perIP:20}}))
test('rate limited, spoof cannot bypass',()=>fixture(async({post})=>{
 assert.equal((await post({title:'a'})).status,202)
 assert.equal((await post({title:'b'},{'X-Real-IP':'8.8.8.8'})).status,429)
},{limits:{perIP:1}}))
test('mail retry after definite failure does not recreate issue; restart resumes',async()=>{
 let t=1000,calls=0,issues=0
 const dir=mkdtempSync(join(tmpdir(),'paperead-retry-'))
 try{
 const f=()=>createOutbox(dir,{now:()=>t,auto:false,deliverMail:async()=>{if(++calls===1)throw new DeliveryError(true)},deliverIssue:async()=>{issues++;return {issue_url:url}}})
 const q=f(),id=q.accept({title:'x',body:'',decoded:[]}).id
 await q.runOnce();assert.equal(q.read(id).mail.state,'retry');assert.equal(q.read(id).issue.state,'done')
 t+=60001;const restart=f();await restart.runOnce();assert.equal(restart.read(id).mail.state,'done');assert.equal(issues,1);assert.equal(calls,2)
 }finally{rmSync(dir,{recursive:true,force:true})}
})
test('Gitee uncertain result requires review, mail succeeds independently',()=>fixture(async({post,outbox,mails})=>{
 const {feedback_id:id}=await (await post({title:'x'})).json();await outbox.runOnce();assert.equal(outbox.read(id).issue.state,'review');assert.equal(outbox.read(id).mail.state,'done');assert.deepEqual(mails,[id]);await outbox.runOnce();assert.deepEqual(mails,[id])
},{fetchImpl:async()=>new Response('upstream failure',{status:500})}))
