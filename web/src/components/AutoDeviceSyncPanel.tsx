import {useEffect,useRef,useState} from 'react'
import QRCode from 'qrcode'
import {Format,scan,checkPermissions,requestPermissions} from '@tauri-apps/plugin-barcode-scanner'
import {Monitor,Smartphone,QrCode,Link2,Copy,RefreshCw,Check,Wifi,Cloud,ShieldCheck,ImagePlus,Pause,Play,AlertCircle,ArrowLeft,Plus,LoaderCircle,ClipboardPaste} from 'lucide-react'
import {isMobileShell,isNativeMobileShell} from '../lib/mobile'
import {createSyncV2Invite,joinSyncV2,startSyncV2,syncV2Status,SYNC_V2_STATUS,syncV2Peers,syncV2PeerOnline,revokeSyncV2Device,setSyncV2Paused,syncV2Trash,restoreSyncV2Doc,tick} from '../lib/syncV2'
import './sync-v2.css'

const shortCode=(raw:string)=>'PR2.'+btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')
function decodeCode(value:string){
 const raw=value.trim()
 if(raw.startsWith('PR2.'))try{return atob(raw.slice(4).replace(/-/g,'+').replace(/_/g,'/'))}catch{throw new Error('配对码无效，请重新复制')}
 return raw
}
function visibleError(e:unknown){
 const msg=e instanceof Error?e.message:String(e)
 if(/cancel|取消/i.test(msg))return ''
 if(/^[\u3400-\u9fff]/.test(msg))return msg
 return '暂时无法连接，请刷新二维码后重试。'
}
function lastSync(value:number){
 if(!value)return '尚未同步'
 const date=new Date(value),today=new Date().toDateString()===date.toDateString()
 return (today?'':date.toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})+' ')+date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})
}
type Operation='invite'|'camera'|'image'|'connect'|'sync'|'settings'|null

export function AutoDeviceSyncPanel({onDone}:{onDone?:()=>void}){
 const mobile=isMobileShell(),native=isNativeMobileShell()
 const [status,setStatus]=useState(syncV2Status),[operation,setOperation]=useState<Operation>(null)
 const [code,setCode]=useState(''),[qr,setQr]=useState(''),[error,setError]=useState(''),[expiry,setExpiry]=useState(0),[now,setNow]=useState(Date.now)
 const [method,setMethod]=useState<'scan'|'code'>('scan'),[repair,setRepair]=useState(false),[inviteOpen,setInviteOpen]=useState(false)
 const [copied,setCopied]=useState(false),[success,setSuccess]=useState(false),[copyFallback,setCopyFallback]=useState(false)
 const inputRef=useRef<HTMLInputElement>(null),codeRef=useRef<HTMLInputElement>(null),copyRef=useRef<HTMLTextAreaElement>(null)
 const initialPeers=useRef<Set<string>>(new Set()),operationRef=useRef<Operation>(null)
 const peers=syncV2Peers(),peersKey=peers.join('|'),needsRepair=status.issue==='authorization'
 const pairing=mobile?(!status.enabled||repair):inviteOpen
 const busy=operation!==null
 useEffect(()=>{const update=()=>setStatus(syncV2Status());window.addEventListener(SYNC_V2_STATUS,update);void startSyncV2().then(update);return()=>window.removeEventListener(SYNC_V2_STATUS,update)},[])
 useEffect(()=>{if(!expiry)return;const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer)},[expiry])
 useEffect(()=>{if(!success)return;const timer=window.setTimeout(()=>setSuccess(false),3000);return()=>window.clearTimeout(timer)},[success])
 useEffect(()=>{if(!copied)return;const timer=window.setTimeout(()=>setCopied(false),1600);return()=>window.clearTimeout(timer)},[copied])
 const clearInvite=()=>{setInviteOpen(false);setQr('');setCode('');setExpiry(0);setCopyFallback(false);setCopied(false);setError('')}
 useEffect(()=>{
   if(inviteOpen&&qr&&syncV2Peers().some(id=>!initialPeers.current.has(id))){
    clearInvite();setSuccess(true);onDone?.()
   }
 },[inviteOpen,qr,peersKey])
 const run=async(kind:Exclude<Operation,null>,fn:()=>Promise<void>)=>{
   if(operationRef.current)return
   operationRef.current=kind;setOperation(kind);setError('')
   try{await fn()}catch(e){setError(visibleError(e))}finally{operationRef.current=null;setOperation(null)}
 }
 const finish=async(raw:string)=>{
   setOperation('connect')
   await joinSyncV2(decodeCode(raw),repair&&status.enabled)
   setCode('');setMethod('scan');setRepair(false);setSuccess(true);onDone?.()
 }
 const join=(raw:string)=>run('connect',()=>finish(raw))
 const scanCode=()=>run('camera',async()=>{
   let perm=await checkPermissions();if(perm!=='granted')perm=await requestPermissions()
   if(perm!=='granted')throw new Error('未获得相机权限，可从相册识别或使用配对码。')
   const result=await scan({windowed:false,formats:[Format.QRCode]})
   if(result.content)await finish(result.content)
 })
 const readImage=(file:File)=>run('image',async()=>{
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
 const invite=()=>run('invite',async()=>{
   if(!inviteOpen){initialPeers.current=new Set(syncV2Peers());setQr('');setCode('');setExpiry(0);setInviteOpen(true)}
   setSuccess(false);setCopied(false);setCopyFallback(false)
   const raw=await createSyncV2Invite()
   const image=await QRCode.toDataURL(raw,{width:360,margin:4,errorCorrectionLevel:'M'})
   setCode(raw);setQr(image);setExpiry(JSON.parse(raw).expires);setNow(Date.now())
 })
 const copy=async()=>{
   if(busy||!code)return
   try{await navigator.clipboard.writeText(shortCode(code));setCopied(true)}
   catch{setCopyFallback(true);requestAnimationFrame(()=>copyRef.current?.select())}
 }
 const paste=()=>run('connect',async()=>{
   let value=''
   try{value=await navigator.clipboard.readText()}catch{codeRef.current?.focus();throw new Error('请长按输入框，粘贴电脑上的配对码。')}
   if(!value.trim()){codeRef.current?.focus();throw new Error('剪贴板里没有配对码，请先复制。')}
   setCode(value);await finish(value)
 })
 const remaining=Math.max(0,Math.ceil((expiry-now)/1000)),expired=!!expiry&&!remaining
 const online=!!status.route&&status.onlineDevices>0&&!needsRepair
 const displayRoute=mobile?status.route:status.peerRoute
 const hasPeers=mobile?status.enabled:peers.length>0
 const stateTitle=needsRepair?'需要重新连接':status.paused?'同步已暂停':success?'配对成功':status.downloads.length?'正在同步文献':online?'设备已连接':status.enabled&&hasPeers?'等待设备上线':'连接你的设备'
 const networkLabel=status.direct?'设备直连':displayRoute==='lan'?'同网直连':displayRoute==='cloud'?'异网加密连接':'自动同步'
 const stateDesc=needsRepair?'本机文献与批注仍然保留':status.paused?'恢复后自动继续':success?'已配对，自动开始同步':online?networkLabel:status.enabled&&hasPeers?'对方上线后自动同步':'连接一次，跨网络自动同步'
 const beginRepair=()=>{setRepair(true);setMethod('scan');setCode('');setError('');setSuccess(false)}
 const spinner=<LoaderCircle className="sync-v2-spinner" size={17}/>
 const primaryBusy=operation==='connect'?'正在连接…':operation==='image'?'正在识别…':operation==='camera'?'正在打开相机…':''
 return <section className="sync-v2-panel" data-side={mobile?'mobile':'desktop'} data-view={pairing?(mobile?method:'invite'):'devices'} aria-label="设备同步">
  {mobile&&pairing?<div className="sync-v2-view" key="mobile-pair">
   <div className="sync-v2-pair-hero">
    <div className="sync-v2-device-art" aria-hidden="true"><span><Monitor/></span><i><Link2/></i><span><Smartphone/></span></div>
    <h3>{repair?'重新连接电脑':'连接电脑'}</h3>
    <p>{repair?'保留本机文献；切换同步库后，未下载的旧文献暂不显示。':'在电脑上打开设备同步，无需同一网络。'}</p>
   </div>
   <div className="sync-v2-methods" role="group" aria-label="连接方式" data-method={method}>
    <button aria-pressed={method==='scan'} disabled={busy} onClick={()=>{setMethod('scan');setError('')}}><QrCode size={15}/> 扫码连接</button>
    <button aria-pressed={method==='code'} disabled={busy} onClick={()=>{setMethod('code');setError('')}}><Link2 size={15}/> 使用配对码</button>
   </div>
   {method==='scan'?<div className="sync-v2-method-body" key="scan">
    <button className="sync-v2-primary" disabled={busy} onClick={()=>native?void scanCode():inputRef.current?.click()}>{busy?spinner:<QrCode size={20}/>} {primaryBusy||(native?'打开相机扫码':'识别二维码图片')}</button>
    {native&&<button className="sync-v2-text-action sync-v2-icon-action" disabled={busy} onClick={()=>inputRef.current?.click()}><ImagePlus size={15}/> 从相册识别</button>}
   </div>:<form className="sync-v2-code-form sync-v2-method-body" key="code" onSubmit={e=>{e.preventDefault();void join(code)}}>
    <div className="sync-v2-code-field"><input ref={codeRef} id="sync-v2-code" aria-label="配对码" placeholder="粘贴电脑上的配对码" value={code} onChange={e=>setCode(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} type="password"/></div>
    {code.trim()?<button className="sync-v2-primary" type="submit" disabled={busy}>{busy?spinner:<Link2 size={18}/>} {busy?'正在连接…':'连接'}</button>:<button className="sync-v2-primary" type="button" disabled={busy} onClick={()=>void paste()}>{busy?spinner:<ClipboardPaste size={18}/>} {busy?'正在连接…':'粘贴并连接'}</button>}
   </form>}
   <input ref={inputRef} type="file" accept="image/*" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void readImage(f)}}/>
   {repair&&<button className="sync-v2-text-action sync-v2-icon-action" disabled={busy} onClick={()=>{setRepair(false);setError('');setCode('')}}><ArrowLeft size={15}/> 返回</button>}
  </div>:!mobile&&inviteOpen?<div className="sync-v2-view" key="desktop-invite">
   <div className="sync-v2-invite-layout">
    <div className="sync-v2-qr" data-expired={expired} aria-busy={operation==='invite'}>
     {qr&&!expired?<img src={qr} alt="设备配对二维码"/>:<div className="sync-v2-expired">{busy?spinner:<QrCode size={34}/>}<strong>{busy?'生成二维码…':expired?'二维码已过期':'暂未生成二维码'}</strong>{!busy&&<button className="sync-v2-secondary" onClick={()=>void invite()}>重新生成</button>}</div>}
     {qr&&!expired&&operation==='invite'&&<div className="sync-v2-qr-loading">{spinner}</div>}
    </div>
    <div className="sync-v2-invite-content">
     <h3>用手机扫描</h3>
     <p>手机端 Paperead → 设备同步 → 扫码连接</p>
     <div className="sync-v2-qr-meta" aria-live="off"><span><i/> {busy?'准备配对…':expired?'二维码已过期':qr?'等待手机连接':'等待生成'}{qr&&!expired&&!busy?' · '+Math.floor(remaining/60)+':'+String(remaining%60).padStart(2,'0'):''}</span>{qr&&<button onClick={()=>void invite()} disabled={busy} aria-label="刷新二维码" title="刷新二维码"><RefreshCw size={15}/></button>}</div>
     <button className="sync-v2-secondary" disabled={busy||expired||!qr} onClick={()=>void copy()}>{copied?<Check size={16}/>:<Copy size={16}/>} {copied?'已复制配对码':'复制配对码'}</button>
     <small className="sync-v2-invite-note">无需连接同一个 Wi-Fi</small>
    </div>
   </div>
   {copyFallback&&!expired&&<textarea ref={copyRef} aria-label="可复制的配对码" readOnly value={shortCode(code)} onFocus={e=>e.target.select()}/>}
   <button className="sync-v2-text-action sync-v2-icon-action" disabled={busy} onClick={clearInvite}><ArrowLeft size={15}/> 返回设备</button>
  </div>:<div className="sync-v2-view" key="devices">
   <div className="sync-v2-state" role="status" data-tone={needsRepair?'warn':status.paused?'neutral':online||success?'ok':'neutral'}>
    <div className="sync-v2-state-icon">{needsRepair?<AlertCircle/>:status.paused?<Pause/>:online||success?<Check/>:<Link2/>}</div>
    <div className="sync-v2-state-copy"><h3>{stateTitle}</h3><p>{stateDesc}</p></div>
    {status.enabled&&hasPeers&&!needsRepair&&<div className="sync-v2-state-time"><small>最近同步</small><b>{lastSync(status.lastSync)}</b></div>}
   </div>
   {status.enabled&&hasPeers&&<div className="sync-v2-device-list">
    <div className="sync-v2-device-row"><div className="sync-v2-device-icon">{mobile?<Smartphone/>:<Monitor/>}</div><b>这台{mobile?'设备':'电脑'}</b><span className="sync-v2-device-tag">当前设备</span></div>
    {mobile?<div className="sync-v2-device-row"><div className="sync-v2-device-icon"><Monitor/></div><b>已配对的电脑</b><span className="sync-v2-device-tag" data-online={online}>{needsRepair?'连接失效':online?'在线':'等待上线'}</span></div>:peers.map((id,i)=><div className="sync-v2-device-row" key={id}><div className="sync-v2-device-icon"><Smartphone/></div><b>移动设备 {i+1}</b><span className="sync-v2-device-tag" data-online={syncV2PeerOnline(id)}>{syncV2PeerOnline(id)?'在线':'离线'}</span><button className="sync-v2-text-action" disabled={busy} onClick={()=>{if(window.confirm('移除此设备的同步权限？设备上已下载的文献不会删除。'))void run('settings',()=>revokeSyncV2Device(id))}}>移除</button></div>)}
   </div>}
   {status.enabled&&status.downloads.map(job=><div key={job.doc} className="sync-v2-download"><span>文献下载 {Math.round(job.done/Math.max(1,job.total)*100)}%</span><progress max={job.total} value={job.done}/></div>)}
   {mobile&&needsRepair?<button className="sync-v2-primary" disabled={busy} onClick={beginRepair}><QrCode size={18}/> 重新连接</button>:!mobile?<button className="sync-v2-primary" disabled={busy} onClick={()=>void invite()}>{hasPeers?<Plus size={18}/>:<QrCode size={18}/>} {hasPeers?'添加设备':'连接手机 / 平板'}</button>:null}
   {status.enabled&&hasPeers&&!needsRepair&&(status.paused?<button className={mobile?'sync-v2-primary':'sync-v2-secondary'} disabled={busy} onClick={()=>void run('settings',()=>setSyncV2Paused(false))}><Play size={15}/> 恢复同步</button>:<div className="sync-v2-actions"><button className={mobile?'sync-v2-primary':'sync-v2-secondary'} disabled={busy||status.paused} onClick={()=>void run('sync',()=>tick())}>{operation==='sync'?spinner:<RefreshCw size={15}/>} {operation==='sync'?'同步中…':'立即同步'}</button><button className="sync-v2-secondary" disabled={busy} onClick={()=>void run('settings',()=>setSyncV2Paused(!status.paused))}><Pause size={15}/> 暂停同步</button></div>)}
   {mobile&&status.enabled&&!needsRepair&&<button className="sync-v2-text-action sync-v2-icon-action" disabled={busy} onClick={beginRepair}><Link2 size={14}/> 更换连接</button>}
  </div>}
  {error&&<p className="sync-v2-error" role="alert"><AlertCircle size={15}/>{error}</p>}
  {status.enabled&&!pairing&&syncV2Trash().length>0&&<details className="sync-v2-trash"><summary>最近移除的文献</summary>{syncV2Trash().map(row=><div className="sync-v2-device-row" key={row.id}><span>{row.title}</span><button className="sync-v2-text-action" disabled={busy} onClick={()=>void run('settings',()=>restoreSyncV2Doc(row.id))}>恢复</button></div>)}</details>}
  <div className="sync-v2-privacy"><ShieldCheck size={15}/><span>本地储存 · 加密同步</span>{displayRoute==='lan'?<Wifi size={15}/>:displayRoute==='cloud'?<Cloud size={15}/>:null}</div>
 </section>
}