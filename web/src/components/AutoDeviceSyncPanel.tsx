import {useEffect,useRef,useState} from 'react'
import QRCode from 'qrcode'
import {Format,scan,checkPermissions,requestPermissions} from '@tauri-apps/plugin-barcode-scanner'
import {Monitor,Smartphone,QrCode,Link2,Copy,RefreshCw,Check,Wifi,Cloud,ShieldCheck,ImagePlus,ChevronRight,Pause,Play,AlertCircle,X} from 'lucide-react'
import {isMobileShell,isNativeMobileShell} from '../lib/mobile'
import {createSyncV2Invite,joinSyncV2,startSyncV2,syncV2Status,SYNC_V2_STATUS,syncV2Peers,syncV2PeerOnline,revokeSyncV2Device,setSyncV2Paused,syncV2Trash,restoreSyncV2Doc,tick} from '../lib/syncV2'
import './sync-v2.css'

const shortCode=(raw:string)=>'PR2.'+btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
function decodeCode(value:string){
 const raw=value.trim()
 if(raw.startsWith('PR2.'))try{return atob(raw.slice(4).replace(/-/g,'+').replace(/_/g,'/'))}catch{throw new Error('配对码无效，请重新复制')}
 return raw // Existing QR and pasted JSON invitations remain compatible.
}
function visibleError(e:unknown){
 const msg=e instanceof Error?e.message:String(e)
 if(/cancel/i.test(msg))return ''
 if(/^[\u3400-\u9fff]/.test(msg))return msg
 return '暂时无法连接，请刷新二维码后重试。'
}
function lastSync(value:number){return value?new Date(value).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'尚未同步'}

export function AutoDeviceSyncPanel({onDone}:{onDone?:()=>void}){
 const mobile=isMobileShell(),native=isNativeMobileShell()
 const [status,setStatus]=useState(syncV2Status),[busy,setBusy]=useState(false),[code,setCode]=useState(''),[qr,setQr]=useState(''),[error,setError]=useState(''),[expiry,setExpiry]=useState(0),[now,setNow]=useState(Date.now)
 const [inputOpen,setInputOpen]=useState(false),[repair,setRepair]=useState(false),[copied,setCopied]=useState(false),[success,setSuccess]=useState(false),[copyFallback,setCopyFallback]=useState(false)
 const inputRef=useRef<HTMLInputElement>(null),copyRef=useRef<HTMLTextAreaElement>(null),peerCount=useRef(0)
 const peers=syncV2Peers(),needsRepair=status.issue==='authorization',pairing=mobile?(!status.enabled||repair):!!qr
 useEffect(()=>{const update=()=>setStatus(syncV2Status());window.addEventListener(SYNC_V2_STATUS,update);void startSyncV2().then(update);return()=>window.removeEventListener(SYNC_V2_STATUS,update)},[])
 useEffect(()=>{if(!expiry)return;const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer)},[expiry])
 useEffect(()=>{if(qr&&peers.length>peerCount.current){setQr('');setCode('');setExpiry(0);setSuccess(true);setCopyFallback(false)}},[qr,peers.length])
 const clearInvite=()=>{setQr('');setCode('');setExpiry(0);setCopyFallback(false);setCopied(false)}
 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError(visibleError(e))}finally{setBusy(false)}}
 const finish=async(raw:string)=>{await joinSyncV2(decodeCode(raw),repair&&status.enabled);setCode('');setInputOpen(false);setRepair(false);setSuccess(true);onDone?.()}
 const join=(raw:string)=>run(()=>finish(raw))
 const scanCode=()=>run(async()=>{
   let perm=await checkPermissions();if(perm!=='granted')perm=await requestPermissions()
   if(perm!=='granted')throw new Error('请在系统设置中允许相机权限，或使用相册识别。')
   const result=await scan({windowed:false,formats:[Format.QRCode]})
   if(result.content)await finish(result.content)
 })
 const readImage=(file:File)=>run(async()=>{
   if(file.size>20*1024*1024)throw new Error('图片过大，请选择二维码截图。')
   const url=URL.createObjectURL(file)
   try{
    const img=new window.Image();img.src=url;await img.decode()
    const canvas=document.createElement('canvas'),scale=Math.min(1,1600/Math.max(img.width,img.height))
    canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale))
    const ctx=canvas.getContext('2d');if(!ctx)throw new Error('无法读取图片，请粘贴配对码。')
    ctx.drawImage(img,0,0,canvas.width,canvas.height)
    const {default:jsQR}=await import('jsqr'),pixels=ctx.getImageData(0,0,canvas.width,canvas.height)
    const result=jsQR(pixels.data,pixels.width,pixels.height)
    if(!result)throw new Error('没有识别到二维码，请选择清晰截图。')
    await finish(result.data)
   }finally{URL.revokeObjectURL(url)}
 })
 const invite=()=>run(async()=>{
   clearInvite();setSuccess(false);peerCount.current=syncV2Peers().length
   const raw=await createSyncV2Invite();setCode(raw);setQr(await QRCode.toDataURL(raw,{width:320,margin:4,errorCorrectionLevel:'M'}));setExpiry(JSON.parse(raw).expires);setNow(Date.now())
 })
 const copy=async()=>{
   try{await navigator.clipboard.writeText(shortCode(code));setCopied(true);window.setTimeout(()=>setCopied(false),1600)}
   catch{setCopyFallback(true);requestAnimationFrame(()=>copyRef.current?.select())}
 }
 const paste=async()=>{try{const value=await navigator.clipboard.readText();if(value)setCode(value)}catch{/* keyboard paste is always available */}}
 const remaining=Math.max(0,Math.ceil((expiry-now)/1000)),expired=!!expiry&&!remaining
 const online=!!status.route&&status.onlineDevices>0
 const displayRoute=mobile?status.route:status.peerRoute
 const hasPeers=mobile?status.enabled:peers.length>0
 const stateTitle=status.paused?'同步已暂停':needsRepair?'需要重新连接':status.downloads.length?'正在同步文献':online?'设备已连接':status.enabled&&hasPeers?'等待设备上线':'尚未连接设备'
 const stateDesc=status.paused?'恢复后自动继续':needsRepair?'旧连接已失效，文献仍保存在本机':online?(status.direct?'设备直连':displayRoute==='lan'?'同一网络 · 直接同步':displayRoute==='cloud'?'跨网络 · 加密同步':'自动同步'):status.enabled&&hasPeers?'另一台设备上线后自动同步':'连接一次，之后自动同步'
 const beginRepair=()=>{setRepair(true);setInputOpen(false);setCode('');setError('');setSuccess(false)}
 return <section className="sync-v2-panel" aria-label="设备同步">
  {success&&<div className="sync-v2-success" role="status"><Check size={16}/> 配对成功，文献正在自动同步 <button aria-label="关闭提示" onClick={()=>setSuccess(false)}><X size={14}/></button></div>}
  {mobile&&pairing?<>
   <div className="sync-v2-pair-hero">
    <div className="sync-v2-device-art" aria-hidden="true"><span><Monitor/></span><i><Link2/></i><span><Smartphone/></span></div>
    <h3>{repair?'重新连接电脑':'连接你的电脑'}</h3>
    <p>{repair?'本机文献和批注不受影响；换一台电脑后，仅远端文献会重新加载。':'在电脑上打开设备同步，扫描二维码。'}</p>
   </div>
   <button className="sync-v2-primary" disabled={busy} onClick={()=>native?void scanCode():inputRef.current?.click()}><QrCode size={20}/>{busy?'正在连接…':native?'扫码连接':'识别二维码图片'}</button>
   <div className="sync-v2-alternatives">
    {native&&<button disabled={busy} onClick={()=>inputRef.current?.click()}><ImagePlus size={15}/> 相册识别</button>}
    <button disabled={busy} aria-expanded={inputOpen} onClick={()=>setInputOpen(v=>!v)}><Link2 size={15}/> 使用配对码 <ChevronRight size={13}/></button>
   </div>
   <input ref={inputRef} type="file" accept="image/*" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void readImage(f)}}/>
   {inputOpen&&<form className="sync-v2-code-form" onSubmit={e=>{e.preventDefault();void join(code)}}>
    <label htmlFor="sync-v2-code">电脑上的配对码</label>
    <div className="sync-v2-code-field"><input id="sync-v2-code" aria-label="配对码" placeholder="粘贴配对码" value={code} onChange={e=>setCode(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} type="password"/><button type="button" onClick={()=>void paste()}>粘贴</button></div>
    <button className="sync-v2-primary" disabled={busy||!code.trim()} type="submit">连接</button>
   </form>}
   {repair&&<button className="sync-v2-text-action" disabled={busy} onClick={()=>{setRepair(false);setError('');setCode('')}}>取消重新连接</button>}
  </>:!mobile&&qr?<>
   <div className="sync-v2-pair-hero compact"><h3>用手机扫描</h3><p>手机端 Paperead → 设备同步 → 扫码连接</p></div>
   <div className="sync-v2-qr" data-expired={expired}>
    {!expired?<img src={qr} alt="设备配对二维码"/>:<div className="sync-v2-expired"><QrCode size={34}/><strong>二维码已过期</strong><button className="sync-v2-primary" onClick={()=>void invite()} disabled={busy}>刷新二维码</button></div>}
   </div>
   {!expired&&<div className="sync-v2-qr-meta"><span><i/> 等待手机连接 · {Math.floor(remaining/60)}:{String(remaining%60).padStart(2,'0')}</span><button onClick={()=>void invite()} disabled={busy} aria-label="刷新二维码"><RefreshCw size={15}/></button></div>}
   {!expired&&<button className="sync-v2-secondary" onClick={()=>void copy()}><Copy size={16}/>{copied?'已复制配对码':'复制配对码'}</button>}
   {copyFallback&&!expired&&<textarea ref={copyRef} aria-label="可复制的配对码" readOnly value={shortCode(code)} onFocus={e=>e.target.select()}/>}
   <button className="sync-v2-text-action" onClick={clearInvite}>取消</button>
  </>:<>
   <div className="sync-v2-state" data-tone={needsRepair?'warn':online?'ok':'neutral'}>
    <div className="sync-v2-state-icon">{needsRepair?<AlertCircle/>:status.paused?<Pause/>:online?<Check/>:<Link2/>}</div>
    <div><h3>{stateTitle}</h3><p>{stateDesc}</p></div>
    {online&&<span className="sync-v2-online-dot" aria-label="在线"/>}
   </div>
   {status.enabled&&hasPeers&&<div className="sync-v2-device-list">
    <div className="sync-v2-device-row"><div className="sync-v2-device-icon">{mobile?<Smartphone/>:<Monitor/>}</div><div><b>这台{mobile?'设备':'电脑'}</b><small>本机</small></div><span className="sync-v2-device-tag">当前</span></div>
    {mobile?<div className="sync-v2-device-row"><div className="sync-v2-device-icon"><Monitor/></div><div><b>已配对的电脑</b><small>{needsRepair?'连接失效':online?'在线':'等待上线'}</small></div><span className="sync-v2-device-tag">{online?'已连接':'已配对'}</span></div>:peers.map((id,i)=><div className="sync-v2-device-row" key={id}><div className="sync-v2-device-icon"><Smartphone/></div><div><b>移动设备 {i+1}</b><small>{syncV2PeerOnline(id)?'在线':'离线'}</small></div><button className="sync-v2-text-action" disabled={busy} onClick={()=>{if(window.confirm('移除此设备的同步权限？设备上已下载的文献不会删除。'))void run(()=>revokeSyncV2Device(id))}}>移除</button></div>)}
   </div>}
   {status.enabled&&hasPeers&&<div className="sync-v2-info-row"><span>最近同步</span><b>{lastSync(status.lastSync)}</b></div>}
   {status.enabled&&status.downloads.map(job=><div key={job.doc} className="sync-v2-download"><span>文献下载 {Math.round(job.done/Math.max(1,job.total)*100)}%</span><progress max={job.total} value={job.done}/></div>)}
   {mobile&&needsRepair?<button className="sync-v2-primary" disabled={busy} onClick={beginRepair}><QrCode size={18}/>重新连接</button>:!mobile?<button className="sync-v2-primary" disabled={busy} onClick={()=>void invite()}><QrCode size={18}/>{hasPeers?'添加设备':'连接手机 / 平板'}</button>:null}
   {status.enabled&&hasPeers&&!needsRepair&&<div className="sync-v2-actions"><button className="sync-v2-secondary" disabled={busy||status.paused} onClick={()=>void run(()=>tick())}><RefreshCw size={15}/>{busy?'同步中':'立即同步'}</button><button className="sync-v2-secondary" disabled={busy} onClick={()=>void run(()=>setSyncV2Paused(!status.paused))}>{status.paused?<Play size={15}/>:<Pause size={15}/>} {status.paused?'恢复同步':'暂停同步'}</button></div>}
   {mobile&&status.enabled&&!needsRepair&&<button className="sync-v2-text-action" disabled={busy} onClick={beginRepair}>重新连接电脑</button>}
  </>}
  {error&&<p className="sync-v2-error" role="alert"><AlertCircle size={15}/>{error}</p>}
  {status.enabled&&!pairing&&syncV2Trash().length>0&&<details className="sync-v2-trash"><summary>最近移除的文献</summary>{syncV2Trash().map(row=><div className="sync-v2-device-row" key={row.id}><span>{row.title}</span><button className="sync-v2-text-action" onClick={()=>void run(()=>restoreSyncV2Doc(row.id))}>恢复</button></div>)}</details>}
  <div className="sync-v2-privacy"><ShieldCheck size={15}/><span>原件保存在设备，跨网络加密中转</span>{displayRoute==='lan'?<Wifi size={15}/>:displayRoute==='cloud'?<Cloud size={15}/>:null}</div>
 </section>
}