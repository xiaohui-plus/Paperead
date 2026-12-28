import {useEffect,useState,useRef} from 'react'
import {ArrowRight,Check,KeyRound,LogOut,RefreshCw} from 'lucide-react'
import zoteroLogo from '../assets/zotero.png'
import {startZoteroOAuth} from '../lib/library'
import {zoteroCloudStatus,startZoteroCloud,refreshZoteroCloud,connectZoteroCloud,disconnectZoteroCloud,ZOTERO_CLOUD_CHANGED,ZOTERO_KEY_PAGE} from '../lib/zoteroCloud'
import './zotero-cloud.css'

export function useZoteroCloud(){
 const [status,setStatus]=useState(zoteroCloudStatus)
 useEffect(()=>{const update=()=>setStatus(zoteroCloudStatus());window.addEventListener(ZOTERO_CLOUD_CHANGED,update);void startZoteroCloud().then(update);return()=>window.removeEventListener(ZOTERO_CLOUD_CHANGED,update)},[])
 return status
}
export function openZoteroCloudPage(){
 const url=new URL(window.location.href)
 for(const key of ['p','v','id','sid','rename','kind'])url.searchParams.delete(key)
 url.searchParams.set('view','zotero');url.hash='';window.history.pushState({},'',url);window.dispatchEvent(new PopStateEvent('popstate'))
}
export function ZoteroConnectionPanel({onBrowse,compact=false}:{onBrowse?:()=>void;compact?:boolean}){
 const status=useZoteroCloud(),[key,setKey]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[keyMode,setKeyMode]=useState(false)
 const mounted=useRef(true)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false}},[])
 const browse=()=>onBrowse?.()
 const connect=async()=>{setBusy(true);setError('');try{await connectZoteroCloud(key);setKey('');browse()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}}
 const oauth=async()=>{
  setBusy(true);setError('')
  let popup:Window|null=null
  try{
   const native=(window as any).__TAURI_INTERNALS__?.invoke
   if(!native){popup=window.open('about:blank','_blank');if(!popup)throw new Error('请允许打开 Zotero 授权页面')}
   const started=await startZoteroOAuth()
   const url=new URL(started.authorize_url)
   if(url.protocol!=='https:'||!['www.zotero.org','zotero.org'].includes(url.hostname))throw new Error('无效 Zotero 授权地址')
   if(popup){popup.opener=null;popup.location.href=url.href}
   else await native('plugin:opener|open_url',{url:url.href})
   for(let i=0;i<160&&mounted.current;i++){
    await new Promise(r=>setTimeout(r,1500))
    if(!mounted.current)return
    const next=await refreshZoteroCloud()
    if(next.configured){browse();return}
   }
   if(mounted.current)setError('授权尚未完成，请重试或使用 API Key')
  }catch(e){popup?.close();if(mounted.current)setError(e instanceof Error?e.message:String(e))}
  finally{if(mounted.current)setBusy(false)}
 }
 return <section className={'zotero-connect-card'+(compact?' compact':'')}>
  <div className="zotero-connect-account"><img src={zoteroLogo} alt="Zotero"/><div><strong>{status.configured?status.username||status.userId:'连接 Zotero'}</strong><small>{status.configured?(status.verified?'已连接 · '+(status.canWrite?'可读写':'只读'):'授权已保存，待验证'):'连接你的 Zotero 云文献库'}</small></div>{status.verified&&<Check size={18}/>}</div>
  {status.configured?<div className="zotero-connect-actions">
   {onBrowse&&<button type="button" className="btn primary" onClick={browse}>浏览云文献库 <ArrowRight size={16}/></button>}
   <button type="button" className="btn ghost" disabled={busy} onClick={()=>void refreshZoteroCloud()}><RefreshCw size={15}/>验证连接</button>
   <button type="button" className="btn ghost" disabled={busy} onClick={()=>{if(window.confirm('解除本机 Zotero 连接？已下载的文献和云端资料将保留。'))void disconnectZoteroCloud().catch(e=>setError(String(e)))}}><LogOut size={15}/>断开连接</button>
  </div>:<>
   {!status.native&&status.oauthAvailable&&!keyMode?<><button type="button" className="btn primary" disabled={busy} onClick={()=>void oauth()}>{busy?'等待 Zotero 授权…':'登录 Zotero'}</button><button type="button" className="btn ghost" disabled={busy} onClick={()=>setKeyMode(true)}>使用 API Key</button></>:<>
    <label className="zotero-key-input"><KeyRound size={16}/><input type="password" value={key} onChange={e=>setKey(e.target.value)} placeholder="Zotero API Key" autoComplete="off" aria-label="Zotero API Key"/></label>
    <div className="zotero-connect-actions"><a href={ZOTERO_KEY_PAGE} target="_blank" rel="noreferrer noopener">获取 API Key ↗</a><button type="button" className="btn primary" disabled={busy||!key.trim()} onClick={()=>void connect()}>{busy?'连接中…':'连接并浏览'}</button></div>
    <small className="zotero-note">在 Zotero 创建个人库读取权限的专用 Key。如需上传，请开启写入权限。{status.native?'此授权仅保存在当前手机/平板，不需要连接电脑。':''}</small>
   </>}
  </>}
  {(error||status.error)&&<p className="zotero-error" role="alert">{error||status.error}</p>}
 </section>
}
