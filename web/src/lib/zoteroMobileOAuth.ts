const BASE='https://paperead.cn/api/paperead/zotero-oauth-v1'
const valid=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{43}$/.test(v)
const b64=(v:Uint8Array)=>btoa(String.fromCharCode(...v)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
const decode=(v:string)=>Uint8Array.from(atob(v.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))
async function relay(path:string,body?:object){
 const res=await fetch(BASE+'/'+path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:undefined,body:body?JSON.stringify(body):undefined,cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(20000),referrerPolicy:'no-referrer'})
 if(!res.ok)throw new Error('Zotero 官网授权服务暂时不可用，请重试或使用 API Key')
 return res.json()
}
export async function mobileZoteroOAuthAvailable(){
 try{return (await relay('status')).available===true}catch{return false}
}
export async function startMobileZoteroOAuth(write=false){
 const proof=b64(crypto.getRandomValues(new Uint8Array(32)))
 const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof))))
 const keys=await crypto.subtle.generateKey({name:'RSA-OAEP',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},false,['encrypt','decrypt'])
 const {kty,n,e}=await crypto.subtle.exportKey('jwk',keys.publicKey)
 const started=await relay('start',{challenge,public_key:{kty,n,e},write})
 if(!valid(started.session)||typeof started.authorize_url!=='string')throw new Error('Zotero 授权服务返回无效会话')
 const url=new URL(started.authorize_url)
 if(url.origin!=='https://www.zotero.org'||url.username||url.password||url.pathname!=='/oauth/authorize'||url.hash)throw new Error('无效 Zotero 官方授权地址')
 const binding={session:started.session,proof}
 return {
  authorize_url:url.href,
  cancel:async()=>{try{await relay('cancel',binding)}catch{/* 会话自动到期 */}},
  poll:async():Promise<string|null>=>{
   const out=await relay('poll',binding)
   if(out.state==='pending')return null
   if(out.state!=='completed'||typeof out.ciphertext!=='string'||!/^[A-Za-z0-9_-]{342}$/.test(out.ciphertext))throw new Error('Zotero 授权未完成，请重试')
   const plain=await crypto.subtle.decrypt({name:'RSA-OAEP'},keys.privateKey,decode(out.ciphertext))
   const key=new TextDecoder().decode(plain)
   if(!/^[A-Za-z0-9_.~-]{1,128}$/.test(key))throw new Error('Zotero 授权返回无效凭据')
   return key
  }
 }
}
