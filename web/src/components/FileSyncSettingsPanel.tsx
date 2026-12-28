import {useEffect,useState,type ReactNode} from 'react'
import { ChevronDown,ChevronRight } from 'lucide-react'
import nutstoreLogo from '../assets/nutstore.png'
import type { FileSyncTarget } from './FileSyncDialog'
import zoteroIcon from '../assets/zotero.png'
import scholareadIcon from '../assets/scholaread.png'
import phoneIcon from '../assets/phone.svg'
import {startNutstore,nutstoreStatus,NUTSTORE_STATUS} from '../lib/nutstore'
import {syncV2GroupId,SYNC_V2_STATUS} from '../lib/syncV2'
import {startZoteroCloud,zoteroCloudStatus,ZOTERO_CLOUD_CHANGED} from '../lib/zoteroCloud'
import './cloud-account.css'

const TARGETS: Array<{
  id: FileSyncTarget
  name: string
  badge: string
  description: string
  action: string
  icon: ReactNode
}> = [
  {id:'zotero',name:'Zotero',badge:'按需读写',description:'浏览你的 Zotero 云文献，选择下载或上传。',action:'连接 Zotero',icon:<img className="file-sync-target-logo" src={zoteroIcon} alt=""/>},
  {id:'nutstore',name:'坚果云',badge:'云文献库',description:'同账号跨设备浏览云端原件，按需下载和上传。',action:'连接坚果云',icon:<img className="file-sync-target-logo" src={nutstoreLogo} alt=""/>},
  {
    id: 'scholaread', name: '学术阅读（Scholaread）', badge: '拉取 + 写回',
    description:'读取本机学术阅读的文献库，选择导入文献和写回阅读进度。',
    action: '打开学术阅读同步',
    icon: <img className="file-sync-target-logo" src={scholareadIcon} alt="" />,
  },
  {
    id: 'phone', name: '手机 / 平板', badge: '自动双向',
    description:'首次扫码配对，之后自动同步目录、批注和进度；同网直传，异网加密中转。',
    action: '打开设备同步',
    icon: <img className="file-sync-target-logo" src={phoneIcon} alt="" />,
  },
]

export function FileSyncSettingsPanel({onOpen,mobile=false}:{mobile?:boolean;onOpen:(target:FileSyncTarget)=>void}) {
  const [zotero,setZotero]=useState(zoteroCloudStatus),[nutstore,setNutstore]=useState(nutstoreStatus),[group,setGroup]=useState(syncV2GroupId)
  useEffect(()=>{
    const updateZotero=()=>setZotero(zoteroCloudStatus())
    const updateNutstore=()=>{setNutstore(nutstoreStatus());setGroup(syncV2GroupId())}
    window.addEventListener(ZOTERO_CLOUD_CHANGED,updateZotero)
    window.addEventListener(NUTSTORE_STATUS,updateNutstore)
    window.addEventListener(SYNC_V2_STATUS,updateNutstore)
    void startZoteroCloud().then(updateZotero);void startNutstore().then(updateNutstore)
    return()=>{window.removeEventListener(ZOTERO_CLOUD_CHANGED,updateZotero);window.removeEventListener(NUTSTORE_STATUS,updateNutstore);window.removeEventListener(SYNC_V2_STATUS,updateNutstore)}
  },[])
  // Scholaread integration accesses a desktop application's local database.
  // Mobile users can import shared/ exported files instead of a broken probe.
  const targets=TARGETS.filter(item=>!mobile||item.id!=='scholaread').map(item=>{
    if(item.id==='zotero'&&zotero.configured)return {...item,badge:zotero.verified?'已连接':'待验证',action:'管理 Zotero'}
    if(item.id==='nutstore'&&nutstore.configured&&(!nutstore.group||nutstore.group===group))return {...item,badge:nutstore.error?'待验证':'已配置',action:'管理坚果云'}
    if(item.id==='phone'&&mobile)return {...item,name:'设备同步',badge:group?'已配对':'可选',description:'需要同步批注、阅读进度时，再配对自己的其他设备。'}
    return item
  })
  return (
    <div className="modal-body file-sync-settings">
      <section className="model-section">
        <div className="section-head">
          <h3>{mobile?'文献与云端':'文献同步'}</h3>
          <span>{mobile?'各账号独立连接':'选择同步目标 · 先预览，再操作'}</span>
        </div>
        {!mobile&&<p className="model-empty">选择目标，查看可同步的文献后再决定导入或推送。不同服务支持的方向和数据范围不同。</p>}
        <div className={'file-sync-target-grid'+(mobile?' cloud-account-targets':'')}>
          {targets.map(item=>(
            <article className="file-sync-target" key={item.id} data-sync-target={item.id}>
              <div className="file-sync-target-head">
                <span className="file-sync-target-icon">{item.icon}</span>
                <div>
                  <b>{item.name}</b>
                  <span className="file-sync-target-badge" data-connected={['已连接','已配置','已配对'].includes(item.badge)}>{item.badge}</span>
                </div>
              </div>
              <p>{item.description}</p>
              <button type="button" className="btn" onClick={()=>onOpen(item.id)}>{item.action}{mobile&&<ChevronRight size={15}/>}</button>
            </article>
          ))}
        </div>
      </section>
      <details className="model-section settings-disclosure">
        <summary><span><b>同步范围与限制</b><small>各服务支持的文件与数据范围</small></span><ChevronDown size={18} strokeWidth={1.7}/></summary>
        <ul className="file-sync-limits settings-disclosure-content">
          <li>Zotero：选择下载；有个人库写入权限时可选择上传。仅 Zotero 自身存储中的 PDF 可直接下载，外部 WebDAV 附件可能不可读。</li>
          <li>坚果云：选择下载或上传原件，不会自动覆盖同名文件。批注和阅读进度使用设备同步。</li>
          {!mobile&&<li>学术阅读：从本机数据库拉取论文；写回阅读进度须先退出学术阅读，并备份数据。</li>}
          {mobile&&<li>靠岸学术的本地数据库同步仅在电脑端提供；手机和平板可导入已导出的 PDF。</li>}
          <li>设备同步：配对后双向增量同步批注、目录和进度；按稳定 ID 与内容校验，不凭同名覆盖。</li>
        </ul>
      </details>
    </div>
  )
}
