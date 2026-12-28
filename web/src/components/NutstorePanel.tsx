import {useEffect,useState} from 'react'
import nutstoreLogo from '../assets/nutstore.png'
import {CloudDownload,CloudUpload,Check,RefreshCw,ShieldCheck,AlertCircle,Link2,LoaderCircle,Unplug,ArrowRight,ExternalLink} from 'lucide-react'
import {isMobileShell} from '../lib/mobile'
import {startNutstore,nutstoreStatus,NUTSTORE_STATUS,setNutstoreUpload,disconnectNutstore,checkNutstoreAgain,connectNutstore} from '../lib/nutstore'
import {configureNutstore,syncV2GroupId,syncV2Status,startSyncV2,SYNC_V2_STATUS,tick} from '../lib/syncV2'
import {openCloudAccountPage} from '../lib/cloudAccount'
import './nutstore.css'
import './cloud-account.css'
const masked=(value:string)=>{const at=value.indexOf('@');return at>0?value.slice(0,Math.min(2,at))+'•••'+value.slice(at):value.slice(0,2)+'•••'}

export function NutstorePanel({onBrowse,compact=false}:{onBrowse?:()=>void;compact?:boolean}){
 const mobile=isMobileShell()
 const [status,setStatus]=useState(nutstoreStatus),[group,setGroup]=useState(syncV2GroupId),[sync,setSync]=useState(syncV2Status),[ready,setReady]=useState(false)
 const [account,setAccount]=useState(''),[password,setPassword]=useState(''),[legacy,setLegacy]=useState(false)
 const [busy,setBusy]=useState(false),[error,setError]=useState('')
 useEffect(()=>{
  const update=()=>setStatus(nutstoreStatus()),updateSync=()=>{setGroup(syncV2GroupId());setSync(syncV2Status())}
  window.addEventListener(NUTSTORE_STATUS,update);window.addEventListener(SYNC_V2_STATUS,updateSync)
  void Promise.all([startNutstore(),startSyncV2()]).then(()=>{update();updateSync();setReady(true)})
  return()=>{window.removeEventListener(NUTSTORE_STATUS,update);window.removeEventListener(SYNC_V2_STATUS,updateSync)}
 },[])
 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError(e instanceof Error?e.message:'操作失败，请重试')}finally{setBusy(false)}}
 const goOfficial=async(page:'nutstore'|'nutstoreHelp')=>{setError('');try{await openCloudAccountPage(page)}catch{setError('无法打开浏览器，请访问 jianguoyun.com 获取应用密码。')}}
 const connected=status.configured&&(!status.group||group===status.group),paired=!!status.group
 if(!ready)return <div className="nutstore-loading"><LoaderCircle className="sync-v2-spinner" size={20}/> 正在读取连接状态</div>
 return <section className={'nutstore-panel cloud-account-card'+(compact?' compact':'')}>
  {connected?<>
   <div className="nutstore-hero is-connected"><div className="nutstore-symbol"><img src={nutstoreLogo} alt="" width={28} height={28}/><Check size={14}/></div><div><h3>坚果云已连接</h3><p>{masked(status.account)}</p></div><span className="nutstore-chip">{paired?'旧版加密库':'账号直连'}</span></div>
   <div className="nutstore-settings">
    {paired&&<label className="nutstore-toggle"><div><b>自动同步全部原件</b><small>旧版配对加密库，可关闭自动上传</small></div><input type="checkbox" role="switch" checked={status.upload} disabled={busy} onChange={e=>void run(async()=>{await setNutstoreUpload(e.target.checked);void tick()})}/></label>}
    <div className="nutstore-line"><CloudDownload size={17}/><span>云端原件</span><b>浏览 · 按需下载</b></div>
    {!paired&&<div className="nutstore-line"><CloudUpload size={17}/><span>上传</span><b>手动选择</b></div>}
    {paired&&status.upload&&<div className="nutstore-line"><CloudUpload size={17}/><span>原件已备份</span><b>{status.ready}/{status.total} 篇</b></div>}
   </div>
   {status.busy&&<div className="nutstore-progress" role="status"><div><span>{status.current||status.message}</span><b>{status.percent}%</b></div><progress max={100} value={status.percent}/></div>}
   {paired&&status.upload&&sync.paused&&<div className="nutstore-note">设备同步已暂停，恢复后继续上传</div>}
   {status.error&&<p role="status" className="sync-v2-error"><AlertCircle size={15}/>{status.error}</p>}
   {onBrowse&&<button type="button" className="btn primary cloud-account-primary" onClick={onBrowse} disabled={busy}>浏览云文献库 <ArrowRight size={16}/></button>}
   <div className="nutstore-actions"><button className="sync-v2-secondary" disabled={busy} onClick={()=>void run(async()=>{await checkNutstoreAgain();if(paired)void tick()})}><RefreshCw size={16}/> 检查连接</button><button className="sync-v2-secondary" disabled={busy} onClick={()=>{if(window.confirm('断开连接？本机文献和坚果云文件均不会删除。'))void run(disconnectNutstore)}}><Unplug size={16}/> 断开连接</button></div>
  </>:<>
   <div className="nutstore-hero"><div className="nutstore-symbol"><img src={nutstoreLogo} alt="" width={28} height={28}/></div><div><h3>连接坚果云</h3><p>同账号独立连接 · 无需电脑或配对</p></div></div>
   {status.configured&&paired&&status.group!==group&&<div className="nutstore-note"><AlertCircle size={16}/> 旧版加密库仍保留，可改用账号直连。</div>}
   <button type="button" className="btn cloud-account-official" disabled={busy} onClick={()=>void goOfficial('nutstore')}><ExternalLink size={16}/> 前往坚果云官网授权</button>
   <p className="cloud-account-note">官网账户信息 → 安全选项 → 第三方应用管理，添加 Paperead 应用密码。已有应用密码可直接填写。</p>
   <form className="nutstore-form cloud-account-form" onSubmit={e=>{e.preventDefault();void run(async()=>{if(legacy)await configureNutstore({account,password,upload:false});else await connectNutstore({account,password,upload:false});setPassword('');setGroup(syncV2GroupId());onBrowse?.()})}}>
    <label><span>坚果云注册邮箱</span><input type="text" inputMode="email" autoComplete="username" autoCapitalize="off" spellCheck={false} placeholder="坚果云注册邮箱" value={account} onChange={e=>setAccount(e.target.value)} required maxLength={254}/></label>
    <label><span>坚果云应用密码</span><input type="password" autoComplete="new-password" placeholder="粘贴官网生成的应用密码" value={password} onChange={e=>setPassword(e.target.value)} required maxLength={256}/></label>
    <button type="submit" className="sync-v2-primary" disabled={busy||!account.trim()||!password.trim()}>{busy?<LoaderCircle className="sync-v2-spinner" size={17}/>:<Link2 size={18}/>} {busy?'正在验证…':'连接坚果云'}</button>
    {(!mobile||group)&&<details className="nutstore-help"><summary>旧版配对加密库（可选）</summary><label className="nutstore-toggle"><div><b>使用已有设备配对加密库</b><small>原有加密文件不会删除或迁移</small></div><input type="checkbox" checked={legacy} onChange={e=>setLegacy(e.target.checked)}/></label></details>}
   </form>
   <details className="nutstore-help"><summary>手机上没有应用密码？</summary><p>打开坚果云 App 的设置，在第三方应用管理中生成；也可以使用上方官网入口。登录密码和手机验证码只在坚果云输入，不在 Paperead 输入。</p><button type="button" className="btn ghost" onClick={()=>void goOfficial('nutstoreHelp')}>官方授权帮助 <ExternalLink size={13}/></button></details>
  </>}
  {error&&<p role="alert" className="sync-v2-error"><AlertCircle size={15}/>{error}</p>}
  <div className="sync-v2-privacy"><ShieldCheck size={15}/> {paired||legacy?'旧版配对加密存储':'账号与应用密码保存在本机。原件 HTTPS 直连坚果云；批注与进度用设备同步。'}</div>
 </section>
}
