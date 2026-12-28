import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import nutstoreLogo from '../assets/nutstore.png'
import type { FileSyncTarget } from './FileSyncDialog'
import zoteroIcon from '../assets/zotero.png'
import scholareadIcon from '../assets/scholaread.png'
import phoneIcon from '../assets/phone.svg'

const TARGETS: Array<{
  id: FileSyncTarget
  name: string
  badge: string
  description: string
  action: string
  icon: ReactNode
}> = [
  {
    id: 'zotero',
    name: 'Zotero',
    badge: '双向',
    description:
      '查看 Zotero 里带 PDF 的论文，选择后拉取到文献库；也可以把本地新增的论文、分类与 PDF 推送到 Zotero 云端。',
    action: '打开 Zotero 同步',
    icon: <img className="file-sync-target-logo" src={zoteroIcon} alt="" />,
  },
  {
    id: 'scholaread',
    name: '学术阅读（Scholaread）',
    badge: '拉取 + 写回',
    description:
      '选择学术阅读里的论文导入文献库，并同步阅读进度；退出学术阅读后，可把 Paperead 的进度写回。',
    action: '打开学术阅读同步',
    icon: <img className="file-sync-target-logo" src={scholareadIcon} alt="" />,
  },
  {
    id: 'phone',
    name: '手机 / 平板',
    badge: '自动双向',
    description:
      '首次扫码配对，之后自动同步目录、批注和进度；同网直传，异网加密中转。',
    action: '打开设备同步',
    icon: <img className="file-sync-target-logo" src={phoneIcon} alt="" />,
  },
  {id:'nutstore',name:'坚果云',badge:'云文献库',description:'使用个人云空间保存原件，同账号无需配对，按需下载。',action:'连接坚果云',icon:<img className="file-sync-target-logo" src={nutstoreLogo} alt=""/>},
]

export function FileSyncSettingsPanel({
  onOpen,
  mobile = false,
}: {
  mobile?: boolean
  onOpen: (target: FileSyncTarget) => void
}) {
  const targets = TARGETS.map(item => mobile && item.id === 'phone' ? {
    ...item, name: '设备同步', badge: '自动双向',
    description: '配对电脑后，文献目录、批注、阅读进度双向增量同步；原件按需下载。',
    action: '打开设备同步',
  } : item)
  return (
    <div className="modal-body file-sync-settings">
      <section className="model-section">
        <div className="section-head">
          <h3>文献同步</h3>
          <span>选择同步目标 · 先预览，再操作</span>
        </div>
        <p className="model-empty">
          选择目标，查看可同步的文献后再决定导入或推送。不同服务支持的方向和数据范围不同。
        </p>
        <div className="file-sync-target-grid">
          {targets.map((item) => (
            <article className="file-sync-target" key={item.id}>
              <div className="file-sync-target-head">
                <span className="file-sync-target-icon">{item.icon}</span>
                <div>
                  <b>{item.name}</b>
                  <span className="file-sync-target-badge">{item.badge}</span>
                </div>
              </div>
              <p>{item.description}</p>
              <button
                type="button"
                className="btn"
                onClick={() => onOpen(item.id)}
              >
                {item.action}
              </button>
            </article>
          ))}
        </div>
      </section>

      <details className="model-section settings-disclosure">
        <summary><span><b>同步范围与限制</b><small>了解同步方向、覆盖和读取限制</small></span><ChevronDown size={18} strokeWidth={1.7} /></summary>
        <ul className="file-sync-limits settings-disclosure-content">
          <li>Zotero：按条目选择拉取；推送会执行双向同步，把本地新增论文和分类推到 Zotero 云端。</li>
          <li>学术阅读：按论文选择拉取；写回阅读进度是整批执行，学术阅读运行中只能拉取，写回前会自动备份。</li>
          <li>手机：配对后自动双向同步，手动导入同步包仍可使用。</li>
          <li>设备同步按稳定 ID 与内容校验，不凭同名覆盖论文；移除记录可恢复。</li>
        </ul>
      </details>
    </div>
  )
}