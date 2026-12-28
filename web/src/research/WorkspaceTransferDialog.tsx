import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { IconClose, IconFileText } from '../components/icons'
import { decryptPairedWorkspaceTransfer, encryptPairedWorkspaceTransfer, workspaceTransferReady, workspaceRelayView, sendPairedWorkspaceRelay, fetchPairedWorkspaceRelay, forgetPairedWorkspaceRelay, enableWorkspaceAutoTransfer, stopWorkspaceAutoTransfer, SYNC_V2_STATUS } from '../lib/syncV2'
import { sha256 } from '../lib/syncV2Protocol'
import type { WorkspaceOffer } from '../lib/workspaceTransferRelay'
import { MAX_WORKSPACE_PACKAGE } from '../lib/workspaceTransferCrypto'
import { workspaceTransferApi, type ActiveWorkspaceBinding, type TransferResult, type WorkspaceBinding } from '../lib/workspaceTransferApi'
import './workspace-transfer.css'

type Props = { projectId: string; projectName: string; initialMode: 'export' | 'import'; files: string[]; initialPath?: string; onClose: () => void; onImported: () => void }
const ELIGIBLE = /\.(txt|md|markdown|pdf|docx|pptx|xlsx|csv|tsv|json|jsonl|yaml|yml|toml|bib|tex|rst|html?|css|js|jsx|ts|tsx|py|r|c|h|cpp|hpp|java|rs|go|sql|xml|ipynb|png|jpe?g|webp|gif|svg)$/i
const LABELS: Record<string,string> = {
  new: '新增', identical: '内容一致', conflict_copy: '保留冲突副本', already_received: '已接收',
  tombstone: '仅记录删除标记', tombstone_local_kept: '保留本地修改',
}

export function WorkspaceTransferDialog({projectId, projectName, initialMode, files, initialPath, onClose, onImported}: Props) {
  const [mode,setMode] = useState(initialMode)
  const [selected,setSelected] = useState<string[]>(initialPath && ELIGIBLE.test(initialPath) ? [initialPath] : [])
  const [binding,setBinding] = useState<WorkspaceBinding | null>(null)
  const [paired,setPaired] = useState(false)
  const [ready,setReady] = useState(false)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [message,setMessage] = useState('')
  const [file,setFile] = useState<File | null>(null)
  const [pending,setPending] = useState<{payload: unknown; binding: ActiveWorkspaceBinding; preview: TransferResult; relayId?: string} | null>(null)
  const [relay,setRelay] = useState(workspaceRelayView)
  const [target,setTarget] = useState('')
  const [automatic,setAutomatic] = useState(false)
  useEffect(()=>{
    const update=()=>setRelay(workspaceRelayView())
    window.addEventListener(SYNC_V2_STATUS,update);update()
    return ()=>window.removeEventListener(SYNC_V2_STATUS,update)
  },[])
  useEffect(()=>{
    let live=true
    Promise.all([workspaceTransferApi.status(projectId),workspaceTransferReady()])
      .then(([s,p])=>{if(live){setBinding(s);setPaired(p);setRelay(workspaceRelayView())}})
      .catch(e=>{if(live)setError(e instanceof Error?e.message:String(e))})
      .finally(()=>{if(live)setReady(true)})
    return ()=>{live=false}
  },[projectId])
  useEffect(()=>{
    function key(event: KeyboardEvent){if(event.key==='Escape'&&!busy)onClose()}
    document.addEventListener('keydown',key);return ()=>document.removeEventListener('keydown',key)
  },[busy,onClose])

  async function bind(): Promise<ActiveWorkspaceBinding> {
    const latest=await workspaceTransferApi.status(projectId)
    if(binding?.enabled && (latest.workspace_id!==binding.workspace_id || !!latest.root_changed!==!!binding.root_changed))
      throw new Error('工作目录已改变，请重新打开此窗口')
    if(latest.enabled&&!latest.root_changed&&latest.workspace_id&&latest.cursor!==undefined)
      return {workspace_id:latest.workspace_id,cursor:latest.cursor}
    const bound=await workspaceTransferApi.bind(projectId,latest.root_changed?latest.workspace_id:undefined)
    setBinding({enabled:true,schema:1,...bound})
    return bound
  }
  async function perform(fn:()=>Promise<void>){
    setBusy(true);setError('');setMessage('')
    try{await fn()}catch(err){setError(err instanceof Error?err.message:String(err))}
    finally{setBusy(false)}
  }
  function exportFiles(){void perform(async()=>{
    const bound=await bind()
    const payload=await workspaceTransferApi.export(projectId,bound,selected)
    const encrypted=await encryptPairedWorkspaceTransfer(new TextEncoder().encode(JSON.stringify(payload)))
    const url=URL.createObjectURL(new Blob([encrypted],{type:'application/octet-stream'}))
    const link=document.createElement('a');link.href=url;link.download='Paperead-workspace-'+Date.now()+'.paperead-workspace'
    document.body.appendChild(link);link.click();link.remove();window.setTimeout(()=>URL.revokeObjectURL(url),30000)
    setMessage('加密文件已生成。请将它传给同一配对组中的另一台设备。')
    setBinding(await workspaceTransferApi.status(projectId))
  })}
  function sendToPeer(){void perform(async()=>{
    if(!target)throw new Error('请选择接收设备')
    if(automatic&&relay.watch&&relay.watch.projectId!==projectId)throw new Error('请先停用其他工作区的自动发送')
    const bound=await bind()
    const payload=await workspaceTransferApi.export(projectId,bound,selected)
    const plain=new TextEncoder().encode(JSON.stringify(payload))
    const digest=await sha256(plain)
    await sendPairedWorkspaceRelay(plain,target)
    if(automatic)await enableWorkspaceAutoTransfer({projectId,workspaceId:bound.workspace_id,target,paths:selected,digest})
    setRelay(workspaceRelayView())
    setMessage(automatic?'已发送。仅此文件集合的更新将自动发送至所选设备。':'已发送加密文件，接收设备可打开工作区预览确认。')
    setBinding(await workspaceTransferApi.status(projectId))
  })}
  function previewRelay(offer:WorkspaceOffer){void perform(async()=>{
    const plain=await fetchPairedWorkspaceRelay(offer)
    const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain))
    const bound=await bind()
    const preview=await workspaceTransferApi.preview(projectId,bound,payload)
    setPending({payload,binding:bound,preview,relayId:offer.transfer})
  })}
  function previewFile(){void perform(async()=>{
    if(!file)return
    if(file.size>MAX_WORKSPACE_PACKAGE)throw new Error('工作区加密文件超出大小限制')
    // Decrypt before binding or exposing any file information to the local adapter.
    const plain=await decryptPairedWorkspaceTransfer(new Uint8Array(await file.arrayBuffer()))
    const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain))
    const bound=await bind()
    const preview=await workspaceTransferApi.preview(projectId,bound,payload)
    setPending({payload,binding:bound,preview})
  })}
  function importFiles(){void perform(async()=>{
    if(!pending)return
    const result=await workspaceTransferApi.import(projectId,pending.binding,pending.payload)
    setMessage('接收完成：'+result.entries.length+' 个文件记录。原有文件未覆盖或删除。')
    if(pending.relayId)await forgetPairedWorkspaceRelay(pending.relayId)
    setPending(null);setFile(null);onImported()
    setRelay(workspaceRelayView())
    setBinding(await workspaceTransferApi.status(projectId))
  })}
  const choices=Array.from(new Set([...(initialPath?[initialPath]:[]),...files])).filter(path=>ELIGIBLE.test(path))
  const blocked=!ready||!paired||busy
  const needsBinding=!!binding&&(!binding.enabled||binding.root_changed)
  return createPortal(<div className="workspace-transfer-backdrop" onClick={()=>{if(!busy)onClose()}}>
    <section className="workspace-transfer-dialog" role="dialog" aria-modal="true" aria-label="工作区加密传输" onClick={e=>e.stopPropagation()}>
      <header><div><strong>工作区加密传输</strong><small>{projectName}</small></div><button type="button" disabled={busy} title="关闭" aria-label="关闭" onClick={onClose}><IconClose/></button></header>
      <div className="workspace-transfer-tabs">
        <button type="button" disabled={busy} aria-pressed={mode==='export'} onClick={()=>{setMode('export');setPending(null);setError('');setMessage('')}}>发送文件</button>
        <button type="button" disabled={busy} aria-pressed={mode==='import'} onClick={()=>{setMode('import');setError('');setMessage('')}}>接收文件</button>
      </div>
      {!ready?<p>正在检查设备配对…</p>:!paired?<p className="workspace-transfer-note">请先在设置中完成设备配对并开启同步。</p>:<>
        <p className="workspace-transfer-note">仅发送明确选择的文档、代码及图片（最多 12 MiB）。请勿选择含密钥的文件；同一配对组可解密，不自动上传服务器。</p>
        {relay.watch&&<div className="workspace-transfer-watch"><div><strong>{relay.watch.paused?'自动发送已暂停':'自动发送已启用'} · {relay.watch.paths.length} 个文件</strong>{relay.watch.issue&&<small>{relay.watch.issue}</small>}</div><button type="button" disabled={busy} onClick={()=>void perform(async()=>{await stopWorkspaceAutoTransfer();setRelay(workspaceRelayView());setAutomatic(false)})}>停止</button></div>}
        {needsBinding&&<p className="workspace-transfer-note">{binding?.root_changed?'工作目录已更换；继续将为当前目录建立新清单，不关联旧目录。':'首次使用将绑定当前工作目录，仅登记所选文件。'}</p>}
        {mode==='export'?<>
          <div className="workspace-transfer-choices">{choices.length?choices.map(path=><label key={path}><input type="checkbox" checked={selected.includes(path)} disabled={busy} onChange={e=>setSelected(old=>e.target.checked?(old.length<100?[...old,path]:old):old.filter(p=>p!==path))}/><IconFileText/><span title={path}>{path}</span></label>):<p>展开目录后可选择要发送的文件。</p>}</div>
          {!relay.peers.length&&<p className="workspace-transfer-note">同一配对组中的新版电脑端上线后，可直接接收设备文件。</p>}
          {!!relay.peers.length&&<div className="workspace-transfer-relay-send"><label>接收设备<select value={target} disabled={busy} onChange={e=>setTarget(e.target.value)}><option value="">选择已配对设备</option>{relay.peers.map(peer=><option key={peer} value={peer}>设备 · {peer.slice(-8)}</option>)}</select></label>
            <label className="workspace-transfer-auto"><input type="checkbox" checked={automatic} disabled={busy||!target||!!relay.watch&&relay.watch.projectId!==projectId} onChange={e=>setAutomatic(e.target.checked)}/>自动发送所选文件的更新（不会扫描其他文件）</label>
            <button type="button" className="workspace-transfer-primary" disabled={blocked||!target||!selected.length} onClick={sendToPeer}>{busy?'正在发送…':'发送至配对设备 ('+selected.length+')'}</button></div>}
          <button type="button" className="workspace-transfer-primary" disabled={blocked||!selected.length} onClick={exportFiles}>{busy?'正在加密…':(needsBinding?'绑定目录并生成':'生成加密文件')+' ('+selected.length+')'}</button>
        </>:<>
          {!pending?<>{!!relay.offers.length&&<div className="workspace-transfer-inbox"><strong>待接收的设备文件</strong>{relay.offers.map(offer=><div key={offer.transfer}><span>设备 · {offer.source.slice(-8)} · {(offer.size/1024/1024).toFixed(1)} MiB</span><button type="button" disabled={blocked} onClick={()=>previewRelay(offer)}>预览</button></div>)}</div>}<label className="workspace-transfer-picker"><IconFileText/><span>{file?.name||'选择 .paperead-workspace 文件'}</span><input type="file" accept=".paperead-workspace,application/octet-stream" disabled={busy} onChange={e=>{setFile(e.target.files?.[0]||null);setError('');setMessage('')}}/></label>
            <button type="button" className="workspace-transfer-primary" disabled={blocked||!file} onClick={previewFile}>{busy?'正在验证…':needsBinding?'绑定目录并预览':'预览接收文件'}</button></>:
            <><div className="workspace-transfer-choices">{pending.preview.entries.map(row=><div className="workspace-transfer-preview" key={row.path}><span title={row.path}>{row.path}</span><small>{LABELS[row.status]||row.status}</small>{row.target&&row.target!==row.path&&<small title={row.target}>{row.target}</small>}</div>)}</div>
            <p className="workspace-transfer-note">同名内容不一致时保留独立副本，原有文件不会被覆盖或删除。</p><button type="button" className="workspace-transfer-primary" disabled={blocked} onClick={importFiles}>{busy?'正在接收…':'确认接收至当前目录'}</button></>}
        </>}
      </>}
      {message&&<p role="status" className="workspace-transfer-success">{message}</p>}
      {error&&<p role="alert" className="workspace-transfer-error">{error}</p>}
    </section>
  </div>,document.body)
}
