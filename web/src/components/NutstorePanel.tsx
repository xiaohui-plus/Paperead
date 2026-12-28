import {useEffect,useState} from 'react'
import {Cloud,CloudDownload,CloudUpload,Check,RefreshCw,ShieldCheck,AlertCircle,Link2,LoaderCircle,Unplug} from 'lucide-react'
import {isMobileShell} from '../lib/mobile'
import {startNutstore,nutstoreStatus,NUTSTORE_STATUS,setNutstoreUpload,disconnectNutstore,checkNutstoreAgain} from '../lib/nutstore'
import {configureNutstore,syncV2GroupId,syncV2Status,startSyncV2,SYNC_V2_STATUS,tick} from '../lib/syncV2'
import {AutoDeviceSyncPanel} from './AutoDeviceSyncPanel'
import './nutstore.css'
const masked=(value:string)=>{const at=value.indexOf('@');return at>0?value.slice(0,Math.min(2,at))+'•••'+value.slice(at):value.slice(0,2)+'•••'}

export function NutstorePanel(){
 const mobile=isMobileShell()
 const [status,setStatus]=useState(nutstoreStatus),[group,setGroup]=useState(syncV2GroupId),[sync,setSync]=useState(syncV2Status),[ready,setReady]=useState(false)
 const [account,setAccount]=useState(''),[password,setPassword]=useState(''),[upload,setUpload]=useState(!mobile)
 const [busy,setBusy]=useState(false),[error,setError]=useState('')
 useEffect(()=>{
  const update=()=>setStatus(nutstoreStatus()),updateSync=()=>{setGroup(syncV2GroupId());setSync(syncV2Status())}
  window.addEventListener(NUTSTORE_STATUS,update);window.addEventListener(SYNC_V2_STATUS,updateSync)
  void Promise.all([startNutstore(),startSyncV2()]).then(()=>{update();updateSync();setReady(true)})
  return()=>{window.removeEventListener(NUTSTORE_STATUS,update);window.removeEventListener(SYNC_V2_STATUS,updateSync)}
 },[])
 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError(e instanceof Error?e.message:'操作失败，请重试')}finally{setBusy(false)}}
 const connected=status.configured&&group===status.group
 if(!ready)return <div className="nutstore-loading"><LoaderCircle className="sync-v2-spinner" size={20}/> 正在读取连接状态</div>
 if(mobile&&!group)return <div className="nutstore-panel"><div className="nutstore-note"><Link2 size={18}/><span>先连接电脑，共享同一加密文献库，再绑定坚果云。</span></div><AutoDeviceSyncPanel onDone={()=>setGroup(syncV2GroupId())}/></div>
 return <section className="nutstore-panel">
  {connected?<>
   <div className="nutstore-hero is-connected"><div className="nutstore-symbol"><Cloud size={25}/><Check size={14}/></div><div><h3>坚果云已连接</h3><p>{masked(status.account)}</p></div><span className="nutstore-chip">{status.upload?'自动存储':'仅下载'}</span></div>
   <div className="nutstore-settings">
    <label className="nutstore-toggle"><div><b>同步本机文献原件</b><small>电脑离线时，其他已配对设备可联网下载</small></div><input type="checkbox" role="switch" checked={status.upload} disabled={busy} onChange={e=>void run(async()=>{await setNutstoreUpload(e.target.checked);void tick()})}/></label>
    <div className="nutstore-line"><CloudDownload size={17}/><span>云端下载</span><b>按需 · 自动</b></div>
    {status.upload&&<div className="nutstore-line"><CloudUpload size={17}/><span>本机原件已保存</span><b>{status.ready}/{status.total} 篇</b></div>}
   </div>
   {status.busy&&<div className="nutstore-progress" role="status"><div><span>{status.current||status.message}</span><b>{status.percent}%</b></div><progress max={100} value={status.percent}/></div>}
   {status.upload&&sync.paused&&<div className="nutstore-note">设备同步已暂停，恢复后继续上传。</div>}
   {status.error&&<p role="status" className="sync-v2-error"><AlertCircle size={15}/>{status.error}</p>}
   <div className="nutstore-actions"><button className="sync-v2-secondary" disabled={busy} onClick={()=>void run(async()=>{await checkNutstoreAgain();void tick()})}><RefreshCw size={16}/> 立即检查</button><button className="sync-v2-secondary" disabled={busy} onClick={()=>{if(window.confirm('断开坚果云连接？已保存的文献和云端副本不会删除。'))void run(disconnectNutstore)}}><Unplug size={16}/> 断开连接</button></div>
  </>:<>
   <div className="nutstore-hero"><div className="nutstore-symbol"><Cloud size={27}/></div><div><h3>连接坚果云</h3><p>电脑离线也能读取云端原件</p></div></div>
   {status.configured&&status.group!==group&&<div className="nutstore-note"><AlertCircle size={16}/> 已切换文献库，请重新绑定。</div>}
   <form className="nutstore-form" onSubmit={e=>{e.preventDefault();void run(async()=>{await configureNutstore({account,password,upload});setPassword('');setGroup(syncV2GroupId())})}}>
    <label><span>坚果云账号</span><input type="text" autoComplete="username" autoCapitalize="off" spellCheck={false} placeholder="邮箱或手机号" value={account} onChange={e=>setAccount(e.target.value)} required maxLength={254}/></label>
    <label><span>第三方应用密码</span><input type="password" autoComplete="new-password" placeholder="在坚果云生成的应用密码" value={password} onChange={e=>setPassword(e.target.value)} required maxLength={256}/></label>
    <label className="nutstore-toggle"><div><b>同步本机文献原件</b><small>保留本地原件，同时存入自己的坚果云</small></div><input type="checkbox" role="switch" checked={upload} onChange={e=>setUpload(e.target.checked)}/></label>
    <button type="submit" className="sync-v2-primary" disabled={busy||!account.trim()||!password.trim()}>{busy?<LoaderCircle className="sync-v2-spinner" size={17}/>:<Link2 size={18}/>} {busy?'正在连接…':upload?'连接并同步':'连接坚果云'}</button>
   </form>
   <details className="nutstore-help"><summary>怎样获取应用密码？</summary><p>坚果云 → 账户信息 → 安全选项 → 第三方应用管理，添加 Paperead 应用密码。在其他已配对设备上连接同一账号即可共享云端原件。</p></details>
  </>}
  {error&&<p role="alert" className="sync-v2-error"><AlertCircle size={15}/>{error}</p>}
  <div className="sync-v2-privacy"><ShieldCheck size={15}/> 本地授权 · 原件加密存储在坚果云</div>
 </section>
}