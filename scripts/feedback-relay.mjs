/** Public, fixed-purpose relay. Run on paperead.cn only, never in the app installer. */
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { fileURLToPath } from 'node:url'
import { createOutbox, DeliveryError, makeSmtpDelivery } from './feedback-outbox.mjs'
import { pathToFileURL } from 'node:url'

export const PREFIX = '/api/paperead/feedback'
const OWNER = 'deng_xiaohui', REPO = 'paperead_issue', BRANCH = 'master'
const BASE = 'https://gitee.com/api/v5'
const PAGE = `https://gitee.com/${OWNER}/${REPO}/issues`
const MAX_IMAGES = 6, MAX_BYTES = 8 * 1024 * 1024, MAX_TOTAL = 12 * 1024 * 1024
const MAX_JSON = 17 * 1024 * 1024
const WINDOW = 10 * 60_000, HOUR = 60 * 60_000, DAY = 24 * HOUR
const TYPES = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' }
class Failure extends Error { constructor(status, message) { super(message); this.status = status } }
const bad = (message, status = 400) => { throw new Failure(status, message) }
function send(res, status, body) {
  if (res.destroyed || res.headersSent) return
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type', 'X-Content-Type-Options': 'nosniff',
    ...(status === 429 ? { 'Retry-After': '600' } : {}),
  })
  res.end(JSON.stringify(body))
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      req.resume(); reject(new Failure(415, '请使用 JSON 提交')); return
    }
    if (Number(req.headers['content-length'] || 0) > MAX_JSON) {
      req.resume(); reject(new Failure(413, '截图或请求体过大')); return
    }
    const chunks = []; let bytes = 0, rejected = false
    req.on('data', chunk => {
      if (rejected) return
      bytes += chunk.length
      if (bytes > MAX_JSON) { rejected = true; chunks.length = 0; reject(new Failure(413, '截图或请求体过大')); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (rejected) return
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { reject(new Failure(400, '反馈格式不正确')) }
    })
    req.on('error', () => reject(new Failure(400, '请求中断')))
    req.on('aborted', () => reject(new Failure(400, '请求中断')))
  })
}
function isObject(x) { return x !== null && typeof x === 'object' && !Array.isArray(x) }
function onlyFields(x, keys) { return isObject(x) && Object.keys(x).every(key => keys.includes(key)) }
function checkMagic(mime, bytes) {
  if (mime === 'image/png') return bytes.length >= 8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
  if (mime === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
  if (mime === 'image/gif') return ['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii'))
  if (mime === 'image/webp') return bytes.length >= 12 && bytes.subarray(0,4).toString('ascii') === 'RIFF' && bytes.subarray(8,12).toString('ascii') === 'WEBP'
  return false
}
function decodeImage(item, idx) {
  if (!onlyFields(item, ['name','type','data']) || (item.name !== undefined && typeof item.name !== 'string') || typeof item.type !== 'string' || typeof item.data !== 'string') bad(`第 ${idx} 张截图格式不正确`)
  const mime = item.type.toLowerCase()
  if (!Object.hasOwn(TYPES, mime)) bad(`第 ${idx} 张截图格式不支持`)
  let data = item.data.trim()
  if (data.startsWith('data:')) {
    const prefix = `data:${mime};base64,`
    if (!data.startsWith(prefix)) bad(`第 ${idx} 张截图格式不正确`)
    data = data.slice(prefix.length)
  }
  if (data.length > Math.ceil(MAX_BYTES / 3) * 4) bad(`第 ${idx} 张截图超过 8MB`, 413)
  if (!data || data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) bad(`第 ${idx} 张截图格式不正确`)
  const raw = Buffer.from(data, 'base64')
  if (!raw.length || raw.length > MAX_BYTES) bad(`第 ${idx} 张截图大小无效`, 413)
  if (raw.toString('base64') !== data || !checkMagic(mime, raw)) bad(`第 ${idx} 张截图内容与格式不符`)
  return { mime, raw }
}
function validate(input) {
  if (!onlyFields(input, ['title','body','images','request_id']) || typeof input.title !== 'string' || (input.body !== undefined && typeof input.body !== 'string')) bad('反馈格式不正确')
  const title = input.title.trim(), body = (input.body || '').trim(), images = input.images ?? []
  if (!title || [...title].length > 120 || [...body].length > 20000 || /[\u0000-\u001f]/.test(title)) bad('请填写有效标题（120 字以内）及描述（20000 字以内）')
  if (!Array.isArray(images) || images.length > MAX_IMAGES) bad('最多上传 6 张截图')
  const decoded = images.map((x,i) => decodeImage(x,i+1))
  if (decoded.reduce((sum,x)=>sum+x.raw.length,0)>MAX_TOTAL) bad('截图总大小不能超过 12MB',413)
  if (input.request_id !== undefined && (typeof input.request_id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.request_id))) bad('Invalid feedback request ID')
  return { title, body, decoded, requestId: input.request_id }
}
function makeLimiter({ now, perIP = 3, perHour = 30, perDay = 100 }) {
  const ips = new Map(), submitted = []
  const prune = t => {
    for (const [ip,times] of ips) { const recent=times.filter(x=>t-x<WINDOW); if(recent.length)ips.set(ip,recent);else ips.delete(ip) }
    while(submitted.length && t-submitted[0]>=DAY) submitted.shift()
  }
  return {
    attempt(ip) {
      const t=now(); prune(t); const times=ips.get(ip)||[]
      if(times.length>=perIP || (ips.size>=4096&&!ips.has(ip))) bad('反馈提交过于频繁，请稍后重试',429)
      ips.set(ip,[...times,t])
    },
    submit() {
      const t=now(); prune(t)
      if(submitted.length>=perDay || submitted.filter(x=>t-x<HOUR).length>=perHour) bad('官方反馈通道暂时繁忙，请稍后再试或使用自己的 Gitee 账号',429)
      submitted.push(t)
    },
  }
}
function clientIP(req, trustProxy) {
  const remote = req.socket.remoteAddress || 'unknown'
  const fromProxy = ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(remote)
  const real = req.headers['x-real-ip']
  return trustProxy && fromProxy && typeof real === 'string' && isIP(real) ? real : remote
}
async function postGitee(fetchImpl, url, fields, token) {
  try {
    const r=await fetchImpl(url,{method:'POST',body:new URLSearchParams({access_token:token,...fields}),redirect:'error',signal:AbortSignal.timeout(25000)})
    if(![200,201].includes(r.status))throw new DeliveryError(r.status===429)
    return await r.json()
  }catch(e){if(e instanceof DeliveryError)throw e;throw new DeliveryError(false)}
}
function issueDelivery(secret,fetchImpl) {
  return async (r,save) => {
    const urls=r.issue.uploaded||[]
    r.issue.uploaded=urls
    for(let i=urls.length;i<r.images.length;i++){
      const x=r.images[i], relative='feedback-attachments/'+r.createdAt.slice(0,7)+'/'+r.id+'-'+(i+1)+TYPES[x.mime]
      await postGitee(fetchImpl,BASE+'/repos/'+OWNER+'/'+REPO+'/contents/'+relative,{content:x.data,message:'feedback: add screenshot',branch:BRANCH},secret)
      urls.push('https://gitee.com/'+OWNER+'/'+REPO+'/raw/'+BRANCH+'/'+relative);save()
    }
    const parts=[r.body||'（未填写描述）',...(urls.length?['### 截图（'+urls.length+'张）',...urls.map((url,i)=>'![截图 '+(i+1)+']('+url+')')]:[]),'---','反馈编号：'+r.id+'\n由 Paperead 官方反馈通道代为提交，内容来自用户反馈。']
    const issue=await postGitee(fetchImpl,BASE+'/repos/'+OWNER+'/issues',{repo:REPO,title:r.title,body:parts.join('\n\n')},secret)
    const number=String(issue?.number||'')
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(number)||issue.html_url!==PAGE+'/'+number)throw new DeliveryError(false)
    return {issue_url:PAGE+'/'+number,number}
  }
}
export function createFeedbackRelay({token='',fetchImpl=globalThis.fetch,now=Date.now,trustProxy=false,limits={},outboxDir,deliverMail,auto=true}={}) {
  const secret=typeof token==='string'?token.trim():''
  const outbox=outboxDir?createOutbox(outboxDir,{now,deliverIssue:secret.length>=16?issueDelivery(secret,fetchImpl):undefined,deliverMail,auto}):null
  const available=!!outbox&&secret.length>=16&&typeof deliverMail==='function'
  const limiter = makeLimiter({ now, ...limits })
  let active=0
  const server=createServer(async (req,res) => {
    const path = (req.url || '').split('?')[0]
    if (!['GET','POST','OPTIONS'].includes(req.method || '') || ![`${PREFIX}/status`,`${PREFIX}/submit`].includes(path)) { req.resume();send(res,404,{detail:'未找到接口'});return }
    if (req.method==='OPTIONS') { req.resume(); send(res,204,{});return }
    if (req.method==='GET' && path===`${PREFIX}/status`) { req.resume();send(res,200,{available,issue_configured:secret.length>=16,mail_configured:typeof deliverMail==="function",issue_page:PAGE,max_images:MAX_IMAGES,max_image_bytes:MAX_BYTES,max_total_image_bytes:MAX_TOTAL});return }
    if(req.method!=='POST' || path!==`${PREFIX}/submit`) {req.resume();send(res,405,{detail:'请求方法不支持'});return}
    if(!available) {req.resume();send(res,503,{detail:'官方反馈通道暂不可用，请选择自己的 Gitee 账号'});return}
    if(active>=3) {req.resume();send(res,429,{detail:'官方反馈通道繁忙，请稍后重试'});return}
    active++
    try {
      limiter.attempt(clientIP(req,trustProxy))
      const input=validate(await readJson(req))
      limiter.submit()
      const accepted=outbox.accept(input)
      if(accepted.conflict)bad('反馈编号与内容不一致，请重新提交',409)
      if(accepted.full)bad('服务器反馈存储暂时已满，请稍后再试',503)
      send(res,202,{accepted:true,feedback_id:accepted.id,images:accepted.images})
      if(auto)outbox.kick()
    } catch(e) { req.resume(); send(res,e instanceof Failure?e.status:500,{detail:e instanceof Failure?e.message:'反馈提交暂时失败，请稍后再试'}) }
    finally {active--}
  })
  server.requestTimeout=30000; server.headersTimeout=10000; server.keepAliveTimeout=5000
  server.outbox=outbox
  server.on('close',()=>outbox?.close())
  return server
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const mail=makeSmtpDelivery({script:fileURLToPath(new URL('./feedback-mail.py',import.meta.url))})
  const server=createFeedbackRelay({token:process.env.PAPEREAD_FEEDBACK_RELAY_TOKEN,trustProxy:process.env.PAPEREAD_FEEDBACK_TRUST_PROXY==='1',outboxDir:process.env.PAPEREAD_FEEDBACK_OUTBOX,deliverMail:mail})
  server.listen(Number(process.env.PAPEREAD_FEEDBACK_PORT || 8791),'127.0.0.1',()=>console.log('Paperead feedback relay listening on loopback'))
}
