import {useEffect,useState,useRef} from 'react'
import {ArrowRight,Check,ExternalLink,KeyRound,LogOut,RefreshCw,ShieldCheck} from 'lucide-react'
import zoteroLogo from '../assets/zotero.png'
import {startZoteroOAuth} from '../lib/library'
import {zoteroCloudStatus,startZoteroCloud,refreshZoteroCloud,connectZoteroCloud,disconnectZoteroCloud,ZOTERO_CLOUD_CHANGED} from '../lib/zoteroCloud'
import {mobileZoteroOAuthAvailable,startMobileZoteroOAuth} from '../lib/zoteroMobileOAuth'
import {openCloudAccountPage,openCloudLibraryPage} from '../lib/cloudAccount'
import './zotero-cloud.css'
import './cloud-account.css'

export function useZoteroCloud(){
 const [status,setStatus]=useState(zoteroCloudStatus)
 useEffect(()=>{const update=()=>setStatus(zoteroCloudStatus());window.addEventListener(ZOTERO_CLOUD_CHANGED,update);void startZoteroCloud().then(update);return()=>window.removeEventListener(ZOTERO_CLOUD_CHANGED,update)},[])
 return status
}

export const openZoteroCloudPage=()=>openCloudLibraryPage('zotero')
function errorText(e:unknown){return e instanceof Error?e.message:typeof e==='string'?e:'操作失败，请重试'}
export function ZoteroConnectionPanel({onBrowse,compact=false}:{onBrowse?:()=>void;compact?:boolean}){
 const status=useZoteroCloud(),[key,setKey]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[keyMode,setKeyMode]=useState(false)
 const [oauthPending,setOauthPending]=useState(false),[mobileAvailable,setMobileAvailable]=useState(false),[writeAccess,setWriteAccess]=useState(false)
 const cancelMobile=useRef<null|(()=>Promise<void>)>(null)
 useEffect(()=>{if(!status.native)return;let active=true;void mobileZoteroOAuthAvailable().then(v=>{if(active)setMobileAvailable(v)});return()=>{active=false}},[status.native])
 const mounted=useRef(true),oauthEpoch=useRef(0)
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;oauthEpoch.current++;void cancelMobile.current?.()}},[])
 const browse=()=>onBrowse?.()
 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){if(mounted.current)setError(errorText(e))}finally{if(mounted.current)setBusy(false)}}
 const connect=()=>run(async()=>{await connectZoteroCloud(key);if(mounted.current){setKey('');browse()}})
 const goOfficial=async()=>{setError('');try{await openCloudAccountPage('zotero')}catch{if(mounted.current)setError('无法打开浏览器，请在浏览器中访问 zotero.org/settings/keys/new。')}}
 const oauth=async()=>{
  const epoch=++oauthEpoch.current
  setBusy(true);setOauthPending(true);setError('')
  let popup:Window|null=null
  let mobile:Awaited<ReturnType<typeof startMobileZoteroOAuth>>|null=null
  try{
   const native=(window as any).__TAURI_INTERNALS__?.invoke
   if(!native){popup=window.open('about:blank','_blank');if(!popup)throw new Error('请允许打开 Zotero 授权页面')}
   mobile=status.native?await startMobileZoteroOAuth(writeAccess):null
   const started=mobile||await startZoteroOAuth()
   const url=new URL(started.authorize_url)
   if(url.protocol!=='https:'||!['www.zotero.org','zotero.org'].includes(url.hostname)||url.username||url.password||url.pathname!=='/oauth/authorize')throw new Error('无效 Zotero 授权地址')
   if(epoch!==oauthEpoch.current||!mounted.current){popup?.close();void mobile?.cancel();return}
   if(mobile)cancelMobile.current=mobile.cancel
   if(popup){popup.opener=null;popup.location.href=url.href}
   else await native('plugin:opener|open_url',{url:url.href})
   for(let i=0;i<(mobile?400:160)&&mounted.current&&epoch===oauthEpoch.current;i++){
    await new Promise(r=>setTimeout(r,1500))
    if(!mounted.current||epoch!==oauthEpoch.current)return
    const key=mobile?await mobile.poll():null
    if(mobile&&!key)continue
    if(!mounted.current||epoch!==oauthEpoch.current)return
    if(key)setOauthPending(false)
    const next=key?await connectZoteroCloud(key):await refreshZoteroCloud()
    if(next.verified&&epoch===oauthEpoch.current&&mounted.current){browse();return}
   }
   if(mounted.current&&epoch===oauthEpoch.current)setError('授权尚未完成，请重试或使用 API Key')
  }catch(e){popup?.close();if(mounted.current&&epoch===oauthEpoch.current)setError(errorText(e))}
  finally{void mobile?.cancel();if(mounted.current&&epoch===oauthEpoch.current){setBusy(false);setOauthPending(false);cancelMobile.current=null}}
 }
 const cancelOAuth=()=>{oauthEpoch.current++;void cancelMobile.current?.();cancelMobile.current=null;setBusy(false);setOauthPending(false)}
 const chooseKey=()=>{setKeyMode(true);setError('')}
 return <section className={'zotero-connect-card cloud-account-card'+(compact?' compact':'')}>
  <div className="zotero-connect-account cloud-account-identity" data-connected={status.configured}><img src={zoteroLogo} alt="Zotero"/><div><strong>{status.configured?status.username||status.userId:'连接 Zotero'}</strong><small>{status.configured?(status.verified?'已连接 · '+(status.canWrite?'可读写':'只读'):'授权已保存，待验证'):'官方云文献库 · 按需读写'}</small></div>{status.verified&&<Check size={18}/>}</div>
  {status.configured&&!keyMode?<div className="zotero-connect-actions cloud-account-actions">
   {onBrowse&&<button type="button" className="btn primary" disabled={!status.verified||busy} onClick={browse}>浏览云文献库 <ArrowRight size={16}/></button>}
   <button type="button" className="btn ghost" disabled={busy} onClick={()=>void run(async()=>{await refreshZoteroCloud()})}><RefreshCw size={15}/>{busy?'验证中…':'验证连接'}</button>
   {!status.verified&&<button type="button" className="btn ghost" disabled={busy} onClick={chooseKey}>更换授权</button>}
   <button type="button" className="btn ghost" disabled={busy} onClick={()=>{if(window.confirm('解除本机 Zotero 连接？已下载的文献和云端资料将保留。'))void run(disconnectZoteroCloud)}}><LogOut size={15}/>断开连接</button>
  </div>:<>
   {(status.native?mobileAvailable:status.oauthAvailable)&&!keyMode?<>{status.native&&<label className="cloud-account-note"><input type="checkbox" checked={writeAccess} disabled={busy} onChange={e=>setWriteAccess(e.target.checked)}/> 允许上传至 Zotero（可选）</label>}<button type="button" className="btn primary cloud-account-primary" disabled={busy} onClick={()=>void oauth()}>{busy?'等待 Zotero 授权…':'在 Zotero 官网登录'}<ExternalLink size={16}/></button>
     {oauthPending?<><p className="cloud-account-note" role="status">请在浏览器完成授权，然后返回 Paperead。</p><button type="button" className="btn ghost" onClick={cancelOAuth}>取消等待</button></>:<button type="button" className="btn ghost" disabled={busy} onClick={chooseKey}>已有 API Key</button>}</>:<>
     <button type="button" className="btn cloud-account-official" disabled={busy} onClick={()=>void goOfficial()}><ExternalLink size={16}/> 前往 Zotero 官网创建授权</button>
     <p className="cloud-account-note">{status.native&&!mobileAvailable?'官网直接授权暂不可用，可使用专用 API Key。':''}在官网登录后新建专用 API Key，勾选个人文献库读取权限；需要上传时再勾选写入权限。</p>
     <form className="cloud-account-form" onSubmit={e=>{e.preventDefault();void connect()}}>
      <label className="cloud-account-field"><span>专用 API Key</span><span className="zotero-key-input"><KeyRound size={16}/><input type="password" value={key} onChange={e=>setKey(e.target.value)} placeholder="粘贴官网生成的 API Key" autoComplete="off" autoCapitalize="off" spellCheck={false} maxLength={128} aria-label="Zotero API Key"/></span></label>
      <div className="zotero-connect-actions"><button type="submit" className="btn primary cloud-account-primary" disabled={busy||!key.trim()}>{busy?'验证授权中…':'连接并浏览'}<ArrowRight size={16}/></button></div>
     </form>
     {(status.configured||mobileAvailable)&&keyMode&&<button type="button" className="btn ghost" disabled={busy} onClick={()=>setKeyMode(false)}>返回官网登录</button>}
   </>}
  </>}
  {(error||status.error)&&<p className="zotero-error" role="alert">{error||status.error}</p>}
  <div className="cloud-account-privacy"><ShieldCheck size={15}/><span>{status.native?'同账号在各设备独立授权；无需电脑，专用 Key 仅保存在本机。不读取官网密码。':'专用授权保存在本机；密码和验证码只在官网输入。'}</span></div>
 </section>
}
