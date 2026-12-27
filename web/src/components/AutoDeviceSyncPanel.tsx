import {useEffect,useState} from 'react'
import QRCode from 'qrcode'
import {Format,scan,checkPermissions,requestPermissions} from '@tauri-apps/plugin-barcode-scanner'
import {isMobileShell,isNativeMobileShell} from '../lib/mobile'
import {createSyncV2Invite,joinSyncV2,startSyncV2,syncV2Status,SYNC_V2_STATUS, syncV2Peers, revokeSyncV2Device,setSyncV2Paused,syncV2Trash,restoreSyncV2Doc,tick} from '../lib/syncV2'
import './sync-v2.css'

export function AutoDeviceSyncPanel({onDone}:{onDone?:()=>void}){
 const mobile=isMobileShell()
 const [status,setStatus]=useState(syncV2Status),[busy,setBusy]=useState(false),[code,setCode]=useState(''),[qr,setQr]=useState(''),[error,setError]=useState(''),[expiry,setExpiry]=useState(0)
 useEffect(()=>{const update=()=>setStatus(syncV2Status());window.addEventListener(SYNC_V2_STATUS,update);void startSyncV2().then(update);return()=>window.removeEventListener(SYNC_V2_STATUS,update)},[])
 useEffect(()=>{if(!expiry)return;const t=window.setTimeout(()=>{setQr('');setCode('');setExpiry(0)},Math.max(0,expiry-Date.now()));return()=>window.clearTimeout(t)},[expiry])
 const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');try{await fn()}catch(e){setError(e instanceof Error?e.message:'操作失败')}finally{setBusy(false)}}
 const join=(raw:string)=>run(async()=>{await joinSyncV2(raw);setCode('');onDone?.()})
 const scanCode=()=>run(async()=>{
   let perm=await checkPermissions();if(perm!=='granted')perm=await requestPermissions()
   if(perm!=='granted')throw new Error('请允许相机权限后扫码')
   const result=await scan({windowed:false,formats:[Format.QRCode]})
   const value=result.content;if(value){await joinSyncV2(value);onDone?.()}
 })
 const invite=()=>run(async()=>{const raw=await createSyncV2Invite();setCode(raw);setQr(await QRCode.toDataURL(raw,{width:260,margin:1,errorCorrectionLevel:'M'}));setExpiry(JSON.parse(raw).expires)})
 return <section className="sync-v2-panel">
 <div className="sync-v2-heading"><div><h3>自动设备同步</h3><p>配对一次 · 双向增量 · 原件留在设备</p></div><span className={'sync-v2-badge'+(status.enabled&&!status.paused?' active':'')}>{status.paused?'已暂停':status.enabled?'已开启':'未开启'}</span></div>
 {status.enabled&&<><div className="sync-v2-details"><span>{status.message}</span><b>{status.direct?'P2P \u76f4\u8fde':status.route==='lan'?'局域网直传':status.route==='cloud'?'加密中转':'等待连接'}</b></div>
 <div className="sync-v2-actions"><button className="btn ghost" disabled={busy} onClick={()=>void run(()=>setSyncV2Paused(!status.paused))}>{status.paused?'恢复':'暂停'}同步</button><button className="btn ghost" disabled={busy||status.paused} onClick={()=>void tick()}>立即同步</button></div>
 {status.downloads.map(j=><div key={j.doc} className="sync-v2-download"><span>文献原件 {Math.round(j.done/Math.max(1,j.total)*100)}%</span><progress max={j.total} value={j.done}/></div>)}
 {!mobile&&syncV2Peers().map((id,i)=><div key={id} className="sync-v2-peer"><span>已配对设备 {i+1}</span><button className="mini-btn" onClick={()=>{if(window.confirm('撤销该设备的同步权限？'))void run(()=>revokeSyncV2Device(id))}}>移除</button></div>)}
 {syncV2Trash().length>0&&<details><summary>已移除文献（可恢复）</summary>{syncV2Trash().map(row=><div className="sync-v2-peer" key={row.id}><span>{row.title}</span><button className="mini-btn" onClick={()=>void run(()=>restoreSyncV2Doc(row.id))}>恢复</button></div>)}</details>}
 </>}
 {!mobile&&<><p className="sync-v2-caption">首次连接会同步文献目录、文件夹、批注与阅读进度。跨网传输时仅转发加密文件，不长期保存论文。</p>
 <button className="btn primary" disabled={busy} onClick={()=>void invite()}>{status.enabled?'添加设备':'开启同步并生成配对码'}</button>
 {qr&&<div className="sync-v2-qr"><img alt="一次性设备配对二维码" src={qr}/><small>手机扫描 · 5 分钟内有效 · 请勿转发</small><button className="mini-btn" onClick={()=>void navigator.clipboard.writeText(code)}>复制配对码</button></div>}</>}
 {mobile&&!status.enabled&&<><p className="sync-v2-caption">在电脑「设置 → 同步与连接 → 手机同步」生成配对码。以后自动选择最快的传输方式。</p>
 <div className="sync-v2-actions">{isNativeMobileShell()&&<button className="btn primary" disabled={busy} onClick={()=>void scanCode()}>扫描配对码</button>}<button className="btn ghost" disabled={busy||!code.trim()} onClick={()=>void join(code)}>连接设备</button></div>
 <textarea aria-label="同步配对码" placeholder="或粘贴电脑的配对码" value={code} onChange={e=>setCode(e.target.value)}/></>}
 {error&&<p className="sync-v2-error" role="alert">{error}</p>}
 </section>
}
