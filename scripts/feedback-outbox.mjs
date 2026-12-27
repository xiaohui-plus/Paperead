import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, openSync, fsyncSync, closeSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { unlinkSync } from 'node:fs'

const ID = /^[a-f0-9-]{36}$/
const MAX_DISK = 512 * 1024 * 1024
const MAX_RECORD_BYTES = 17 * 1024 * 1024
const delays = [60_000, 300_000, 900_000, 3600_000, 14400_000]
const job = () => ({state:'pending', attempts:0, next:0})
export class DeliveryError extends Error {
  constructor(retryable=false) { super('Delivery not confirmed'); this.retryable=retryable }
}
function syncDir(dir) {
  if(process.platform==='win32') return
  const fd=openSync(dir,'r'); try {fsyncSync(fd)} finally {closeSync(fd)}
}
export function createOutbox(dir,{now=Date.now, deliverIssue, deliverMail, auto=true}={}) {
  mkdirSync(dir,{recursive:true,mode:0o700})
  const path=id=>join(dir,id+'.json')
  const names=()=>readdirSync(dir).filter(x=>ID.test(x.slice(0,-5))&&x.endsWith('.json'))
  function save(r) {
    const dest=path(r.id), tmp=join(dir,'.'+r.id+'.'+randomUUID()+'.tmp')
    const fd=openSync(tmp,'wx',0o600)
    try {writeFileSync(fd,JSON.stringify(r));fsyncSync(fd)} finally {closeSync(fd)}
    try {renameSync(tmp,dest); syncDir(dir)} catch(e) {try {unlinkSync(tmp)} catch {} throw e}
  }
  function read(id) { return JSON.parse(readFileSync(path(id),'utf8')) }
  function fingerprint(title,body,images) {
    const hash=createHash('sha256').update(JSON.stringify([title,body]))
    for(const i of images)hash.update(i.mime).update(i.raw)
    return hash.digest('hex')
  }
  function accept({title,body,decoded,requestId}) {
    const id=requestId||randomUUID(), hash=fingerprint(title,body,decoded)
    if(!ID.test(id))throw new Error('invalid id')
    try {
      const old=read(id)
      if(old.hash!==hash)return {conflict:true}
      return {id,duplicate:true,images:old.imageCount}
    } catch(e) {if(e.code!=='ENOENT')throw e}
    const list=names()
    if(list.length>=5000 || list.reduce((s,n)=>s+statSync(join(dir,n)).size,0)>MAX_DISK-MAX_RECORD_BYTES) return {full:true}
    const t=now()
    const r={id,hash,createdAt:new Date(t).toISOString(),title,body,imageCount:decoded.length,images:decoded.map(x=>({mime:x.mime,data:x.raw.toString('base64')})),issue:job(),mail:job()}
    save(r)
    return {id,duplicate:false,images:r.imageCount}
  }
  let busy=false
  async function runOnce() {
    if(busy)return
    busy=true
    try {
      for(const name of names()) {
        let r
        try {r=read(name.slice(0,-5))} catch {continue}
        // A crash while external sending has an ambiguous outcome. Do not automatically resend.
        for(const type of ['issue','mail']) {
          const j=r[type]
          if(j.state==='sending'){j.state='review';save(r)}
        }
        // Email is independent of issue creation and does not wait for Gitee.
        for(const [type,deliver] of [['mail',deliverMail],['issue',deliverIssue]]) {
          const j=r[type]
          if(!deliver||!['pending','retry'].includes(j.state)||j.next>now())continue
          j.state='sending';j.attempts++;save(r)
          try {
            const result=await deliver(r,()=>save(r))
            j.state='done';j.result=result||null
          } catch(e) {
            if(e instanceof DeliveryError && e.retryable && j.attempts<=delays.length) {
              j.state='retry';j.next=now()+delays[j.attempts-1]
            } else j.state='review'
          }
          // Keep screenshots until the Issue succeeds; remove binary copies after delivery.
          if(r.issue.state==='done')r.images=[]
          save(r)
        }
      }
    }finally{busy=false}
  }
  const kick=()=>{void runOnce().catch(()=>console.error('Feedback outbox processing stopped; check disk and permissions'))}
  const timer=auto?setInterval(kick,15_000):null
  timer?.unref()
  return {accept,runOnce,kick,close:()=>clearInterval(timer),read}
}

// A root-configured fixed sender and recipient; no credentials or arbitrary addresses in request data.
export function makeSmtpDelivery({python='python3.11',script,env=process.env}={}) {
  if(!env.PAPEREAD_FEEDBACK_SMTP_USER||!env.PAPEREAD_FEEDBACK_SMTP_PASSWORD||!env.PAPEREAD_FEEDBACK_MAIL_TO||!script)return undefined
  return async r=>new Promise((resolve,reject)=>{
    const mailEnv={PATH:env.PATH||'/usr/bin:/bin',PAPEREAD_FEEDBACK_SMTP_USER:env.PAPEREAD_FEEDBACK_SMTP_USER,PAPEREAD_FEEDBACK_SMTP_PASSWORD:env.PAPEREAD_FEEDBACK_SMTP_PASSWORD,PAPEREAD_FEEDBACK_MAIL_TO:env.PAPEREAD_FEEDBACK_MAIL_TO}
    const child=spawn(python,[script],{env:mailEnv,stdio:['pipe','ignore','ignore'],windowsHide:true})
    const timer=setTimeout(()=>child.kill(),45_000);timer.unref()
    child.on('error',()=>{clearTimeout(timer);reject(new DeliveryError(true))})
    child.on('close',code=>{clearTimeout(timer);if(code===0)resolve(null);else reject(new DeliveryError(code===75))})
    child.stdin.on('error',()=>{})
    const data={id:r.id,title:r.title,createdAt:r.createdAt,imageCount:r.imageCount,issueUrl:r.issue.result?.issue_url||null}
    child.stdin.end(JSON.stringify(data))
  })
}
