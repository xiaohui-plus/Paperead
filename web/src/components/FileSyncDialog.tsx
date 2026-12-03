import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  disconnectZoteroOAuth,
  getZoteroOAuthStatus,
  importZotero,
  listPapers,
  pullZoteroWebItems,
  pushZoteroWeb,
  saveZoteroWebConfig,
  startZoteroOAuth,
  syncZotero,
  testZoteroWeb,
  zoteroItems,
  zoteroPdfUrl,
  zoteroStatus,
  zoteroWebItems,
  zoteroWebPdfUrl,
  type PaperRow,
  type ZoteroItem,
  type ZoteroOAuthInfo,
  type ZoteroStatus,
  type ZoteroWebReport,
  type ZoteroWebStatus,
} from '../lib/library'
import { useDialogDrag } from '../lib/useDialogDrag'
import {
  formatSyncTime,
  listScholarReadPapers,
  loadScholarReadSettings,
  probeScholarRead,
  runScholarReadSync,
  saveScholarReadSettings,
  type ScholarReadPaper,
  type ScholarReadStatus,
  type ScholarReadSyncResult,
} from '../lib/scholareadSync'
import { isMobileShell, mediaUrl } from '../lib/mobile'
import zoteroIcon from '../assets/zotero.png'
import scholareadIcon from '../assets/scholaread.png'
import phoneIcon from '../assets/phone.svg'
import { PackageExportPanel, MobileDeviceSyncPanel } from './DeviceSync'
import {
  IconCheck,
  IconChevronDown,
  IconClose,
  IconDownload,
  IconExpand,
  IconKey,
  IconRefresh,
  IconSearch,
  IconSend,
} from './icons'

/** Zotero 拉取前预览 PDF：与研究页复用同一个 pdf.js 查看器。 */
const PdfViewer = lazy(() =>
  import('../research/preview/PdfViewer').then((module) => ({
    default: module.PdfViewer,
  })),
)

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

/** 桌面壳走 Tauri opener；网页端要在点击手势内先开窗，否则会被弹窗拦截。 */
function isTauriShell(): boolean {
  return Boolean(
    (window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } })
      .__TAURI_INTERNALS__?.invoke,
  )
}

/** 用系统浏览器打开 Zotero 授权页：桌面端走 Tauri opener，网页端走新标签页。 */
async function openExternal(url: string): Promise<void> {
  const invoke = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: Function } })
    .__TAURI_INTERNALS__?.invoke
  if (invoke) {
    try {
      await invoke('plugin:opener|open_url', { url })
      return
    } catch {
      // 插件调用失败时交给主窗口的导航拦截（Tauri 会改在系统浏览器打开）。
      window.location.href = url
      return
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

export type FileSyncTarget = 'zotero' | 'scholaread' | 'phone'
type ZoteroDirection = 'pull' | 'push'
type ScholarDirection = 'pull' | 'push'

interface Props {
  open: boolean
  onClose: () => void
  onSynced: () => void
  initialTarget?: FileSyncTarget
}

type SyncTone = 'zotero' | 'scholaread' | 'phone'

const SYNC_META: Record<
  SyncTone,
  { mark: string; title: string; desc: string; icon?: string }
> = {
  zotero: {
    mark: 'Z',
    icon: zoteroIcon,
    title: 'Zotero 同步',
    desc: '将本地文献推送到 Zotero，或从 Zotero 拉取文献到文库。',
  },
  scholaread: {
    mark: 'S',
    icon: scholareadIcon,
    title: '靠岸学术同步',
    desc: '从靠岸学术拉取论文与阅读进度，或把进度写回。',
  },
  phone: {
    mark: 'M',
    icon: phoneIcon,
    title: '手机同步',
    desc: '把文献打包成 .paperead 文件，发到手机离线阅读。',
  },
}

function errorText(error: unknown, fallback = '操作失败，请重试'): string {
  return error instanceof Error ? error.message : fallback
}

function syncTime(value: number): string {
  return value ? new Date(value * 1000).toLocaleString() : '尚未同步'
}

function SyncShell({
  open,
  onClose,
  tone,
  children,
}: {
  open: boolean
  onClose: () => void
  tone: SyncTone
  children: React.ReactNode
}) {
  const drag = useDialogDrag<HTMLDivElement>()
  if (!open) return null
  const meta = SYNC_META[tone]
  return (
    <div className="modal-mask" onMouseDown={onClose}>
      <div
        className={`modal sync-modal sync-modal--${tone}`}
        onMouseDown={(event) => event.stopPropagation()}
        ref={drag.ref}
        {...drag.props}
        role="dialog"
        aria-modal
        aria-label={meta.title}
      >
        <header className="sync-modal-head" data-drag-handle>
          <div className="sync-modal-title">
            <span
              className="sync-brand"
              data-tone={tone}
              data-image={meta.icon ? 'true' : undefined}
            >
              {meta.icon ? <img src={meta.icon} alt="" /> : meta.mark}
            </span>
            <div>
              <h2>{meta.title}</h2>
              <p>{meta.desc}</p>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭" data-no-drag>
            <IconClose />
          </button>
        </header>
        <div className="sync-modal-body">{children}</div>
      </div>
    </div>
  )
}

function CheckAll({
  ids,
  checked,
  disabled,
  onChange,
}: {
  ids: string[]
  checked: Set<string>
  disabled?: boolean
  onChange: (next: Set<string>) => void
}) {
  const all = ids.length > 0 && ids.every((id) => checked.has(id))
  return (
    <button
      type="button"
      className="mini-btn"
      disabled={disabled || ids.length === 0}
      onClick={() => onChange(all ? new Set() : new Set(ids))}
    >
      {all ? '取消全选' : '全选'}
    </button>
  )
}

function PaperCheckRow({
  title,
  subtitle,
  tag,
  checked,
  disabled,
  onToggle,
  onPreview,
  tone,
  coverUrl,
}: {
  title: string
  subtitle: string
  tag?: string
  checked: boolean
  disabled?: boolean
  onToggle: () => void
  onPreview?: () => void
  tone?: SyncTone
  coverUrl?: string
}) {
  const initial = (title || '?').trim().slice(0, 1).toUpperCase()
  return (
    <label
      className="sync-card"
      data-checked={checked || undefined}
      data-disabled={disabled || undefined}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onToggle}
      />
      <div className="sync-card-cover" data-tone={tone || 'zotero'}>
        {coverUrl && (
          <img
            src={coverUrl}
            alt=""
            loading="lazy"
            onError={(event) => {
              event.currentTarget.style.display = 'none'
            }}
          />
        )}
        <span>{initial}</span>
        {tag && <em>{tag}</em>}
        {onPreview && (
          <button
            type="button"
            className="sync-card-preview"
            title="预览 PDF"
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onPreview()
            }}
          >
            <IconExpand />
          </button>
        )}
      </div>
      <div className="sync-card-info">
        <b title={title}>{title || '未命名论文'}</b>
        <span title={subtitle}>{subtitle || '作者未知'}</span>
      </div>
    </label>
  )
}

function SyncGuide({
  title,
  steps,
}: {
  title: string
  steps: React.ReactNode[]
}) {
  return (
    <details className="sync-guide" open>
      <summary>{title}</summary>
      <ol className="sync-steps">
        {steps.map((step, index) => (
          <li key={index}>
            <span className="sync-step-index">{index + 1}</span>
            <div className="sync-step-text">{step}</div>
          </li>
        ))}
      </ol>
    </details>
  )
}

/** 兼容入口：按目标打开各自独立的同步界面，不再共用一个左侧导航。 */
export function FileSyncDialog({
  open,
  onClose,
  onSynced,
  initialTarget = 'zotero',
}: Props) {
  if (!open) return null
  if (initialTarget === 'scholaread') {
    return (
      <SyncShell open={open} onClose={onClose} tone="scholaread">
        <ScholarReadSyncPane onSynced={onSynced} />
      </SyncShell>
    )
  }
  if (initialTarget === 'phone') {
    return (
      <SyncShell open={open} onClose={onClose} tone="phone">
        <PhoneSyncPane onSynced={onSynced} />
      </SyncShell>
    )
  }
  return (
    <SyncShell open={open} onClose={onClose} tone="zotero">
      <ZoteroSyncPane onSynced={onSynced} />
    </SyncShell>
  )
}

function PhoneSyncPane({ onSynced }: { onSynced: () => void }) {
  const mobile = isMobileShell()
  return (
    <div className="file-sync-pane">
      <div className="file-sync-pane-head">
        <div>
          <h3>手机离线阅读</h3>
          <p>
            电脑导出同步包后，用微信、数据线或网盘发到手机；手机在文献库点「导入同步包」。
            不需要同一 Wi-Fi、端口或服务器。
          </p>
        </div>
        <div className="file-sync-status">
          <span className="file-sync-badge is-ok">单向：电脑 → 手机</span>
        </div>
      </div>
      <SyncGuide
        title="发送到手机：4 步"
        steps={[
          <>在下方勾选论文，建议一次 5–10 篇。</>,
          <>点「导出同步包」，生成 .paperead 文件。</>,
          <>用微信、数据线或网盘把文件发到手机。</>,
          <>在手机文献库点「导入同步包」，选择文件即可离线阅读。</>,
        ]}
      />
      <div className="file-sync-phone">
        {mobile ? (
          <MobileDeviceSyncPanel bare onDone={onSynced} />
        ) : (
          <PackageExportPanel pendingFirst />
        )}
      </div>
    </div>
  )
}

// ── Zotero ──────────────────────────────────────────────

function ZoteroSyncPane({ onSynced }: { onSynced: () => void }) {
  const previewDrag = useDialogDrag<HTMLDivElement>()
  const alive = useRef(true)
  const [direction, setDirection] = useState<ZoteroDirection>('pull')
  const [web, setWeb] = useState<ZoteroWebStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [local, setLocal] = useState<ZoteroStatus | null>(null)
  const [items, setItems] = useState<ZoteroItem[]>([])
  const [query, setQuery] = useState('')
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [loadingItems, setLoadingItems] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [total, setTotal] = useState(0)
  const [preview, setPreview] = useState<ZoteroItem | null>(null)

  const [papers, setPapers] = useState<PaperRow[]>([])
  const [checkedPapers, setCheckedPapers] = useState<Set<string>>(new Set())

  const [editing, setEditing] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [userId, setUserId] = useState('')
  const [libraryType, setLibraryType] = useState<'user' | 'group'>('user')
  const [groupId, setGroupId] = useState('')
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [report, setReport] = useState<ZoteroWebReport | null>(null)
  const [oauth, setOauth] = useState<ZoteroOAuthInfo | null>(null)
  const [authBusy, setAuthBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    // 拉取只需本机数据库：先拿到本机状态让列表立即开始加载，
    // Web API 配置只在推送时需要，失败也不影响拉取。
    try {
      setLocal(await zoteroStatus())
    } catch {
      setLocal(null)
    } finally {
      setLoading(false)
    }
    try {
      const status = await getZoteroOAuthStatus()
      setOauth(status.oauth)
      setWeb(status.web)
      setLibraryType(status.web.library_type === 'group' ? 'group' : 'user')
      setUserId(status.web.user_id || '')
      setGroupId(status.web.group_id)
      setEditing(false)
      setReport(status.web.last_report ?? null)
    } catch {
      setWeb(null)
      setOauth(null)
    }
  }, [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const cloud = Boolean(web?.configured)

  const loadItems = useCallback(async (q: string, start = 0, refresh = false) => {
    const append = start > 0
    setLoadingItems(true)
    try {
      // 登录后列表来自 Zotero 云端（不要求论文已下载到本机）；
      // 未登录仍读本机数据库，保持「打开即可用」的免密钥回退。
      const page = cloud
        ? await zoteroWebItems({ q, limit: 100, start, refresh })
        : await zoteroItems({ q, limit: 100, start })
      setItems((prev) => (append ? [...prev, ...page.items] : page.items))
      setTotal(page.total)
      setHasMore(page.has_more)
      setChecked((prev) => {
        const next = append ? new Set(prev) : new Set<string>()
        for (const item of page.items) {
          if (item.pdf && !item.imported) next.add(item.key)
        }
        return next
      })
    } catch (loadError) {
      if (!append) {
        setItems([])
        setTotal(0)
        setError(
          errorText(
            loadError,
            cloud ? '读取 Zotero 云端列表失败' : '读取本机 Zotero 失败',
          ),
        )
      }
      setHasMore(false)
    } finally {
      setLoadingItems(false)
    }
  }, [cloud])

  useEffect(() => {
    if (direction !== 'pull' || (!cloud && !local?.ok)) return
    void loadItems(query)
  }, [direction, cloud, local?.ok, query, loadItems])

  const loadPapers = useCallback(async () => {
    try {
      const list = await listPapers()
      setPapers(list)
      setCheckedPapers(
        new Set(list.filter((item) => item.status === 'ready').map((item) => item.id)),
      )
    } catch {
      setPapers([])
    }
  }, [])

  useEffect(() => {
    if (direction === 'push') void loadPapers()
  }, [direction, loadPapers])

  const save = async () => {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const next = await saveZoteroWebConfig({
        api_key: apiKey,
        user_id: userId,
        library_type: libraryType,
        group_id: groupId,
      })
      setWeb(next)
      setApiKey('')
      setEditing(false)
      setNotice(next.username ? `已连接 Zotero 用户 ${next.username}` : '已保存并连接成功')
    } catch (saveError) {
      setError(errorText(saveError, '保存 Zotero 配置失败'))
    } finally {
      setSaving(false)
    }
  }

  const test = async () => {
    setTesting(true)
    setError('')
    setNotice('')
    try {
      const result = await testZoteroWeb()
      setNotice(`连接正常：${result.username || result.user_id}`)
    } catch (testError) {
      setError(errorText(testError, '连接 Zotero 失败'))
    } finally {
      setTesting(false)
    }
  }

  const login = async () => {
    setAuthBusy(true)
    setError('')
    setNotice('')
    let popup: Window | null = null
    try {
      if (!isTauriShell()) {
        popup = window.open('about:blank', '_blank')
        if (!popup) {
          setError('浏览器拦截了 Zotero 授权窗口，请允许本页弹出窗口后重试。')
          return
        }
      }
      const started = await startZoteroOAuth()
      if (popup) popup.location.href = started.authorize_url
      else await openExternal(started.authorize_url)
      setNotice('已在浏览器打开 Zotero 授权页，登录后点一次「允许」即可完成。')
      for (let attempt = 0; attempt < 160; attempt += 1) {
        await sleep(1500)
        if (!alive.current) return
        try {
          const status = await getZoteroOAuthStatus()
          setOauth(status.oauth)
          if (status.web.configured) {
            setWeb(status.web)
            setEditing(false)
            setNotice(`已登录 ${status.web.username || status.web.user_id}`)
            return
          }
        } catch {
          // 授权尚未完成：继续轮询，不打断用户。
        }
      }
      setError('授权没有完成，请重新点「登录 Zotero」。')
    } catch (loginError) {
      popup?.close()
      setError(errorText(loginError, '打开 Zotero 授权失败'))
    } finally {
      if (alive.current) setAuthBusy(false)
    }
  }

  const logout = async () => {
    setAuthBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await disconnectZoteroOAuth()
      setWeb(next.web)
      setItems([])
      setTotal(0)
      setHasMore(false)
      setNotice('已退出 Zotero 登录')
    } catch (logoutError) {
      setError(errorText(logoutError, '退出 Zotero 登录失败'))
    } finally {
      setAuthBusy(false)
    }
  }

  const pullSelected = async () => {
    if (checked.size === 0) return
    setSyncing(true)
    setError('')
    setNotice('')
    try {
      const result = cloud
        ? await pullZoteroWebItems([...checked])
        : await importZotero([...checked])
      setNotice(
        result.imported
          ? `已拉取 ${result.imported} 篇到文献库，正在解析`
          : '所选条目都已在文献库中',
      )
      onSynced()
      await loadItems(query)
    } catch (pullError) {
      setError(errorText(pullError, '拉取 Zotero 论文失败'))
    } finally {
      setSyncing(false)
    }
  }

  const pullAll = async () => {
    setSyncing(true)
    setError('')
    setNotice('')
    try {
      const result = cloud
        ? await pullZoteroWebItems([], true)
        : await syncZotero('')
      setNotice(
        result.imported
          ? `已拉取 ${result.imported} 篇到文献库，正在解析`
          : cloud
            ? '云端的论文都已在本机文献库'
            : 'Zotero 里的论文都已在本机文献库',
      )
      onSynced()
      await loadItems(query)
    } catch (pullError) {
      setError(errorText(pullError, '全部拉取失败'))
    } finally {
      setSyncing(false)
    }
  }

  const pdfUrl = (key: string) => (cloud ? zoteroWebPdfUrl(key) : zoteroPdfUrl(key))

  const push = async (all = false) => {
    if (!all && checkedPapers.size === 0) return
    setSyncing(true)
    setError('')
    setNotice('')
    try {
      const next = await pushZoteroWeb(all ? [] : [...checkedPapers])
      setReport(next)
      setWeb((prev) =>
        prev ? { ...prev, last_sync: next.finished_at, last_report: next } : prev,
      )
      setNotice(
        next.pushed || next.added || next.updated
          ? `同步完成：推送 ${next.pushed} 篇，拉取新增 ${next.added} 篇`
          : '同步完成，两边已经一致',
      )
      onSynced()
    } catch (syncError) {
      setError(errorText(syncError, '同步到 Zotero 失败'))
    } finally {
      setSyncing(false)
    }
  }

  const readyItems = items.filter((item) => item.pdf && !item.imported)
  const stats: [string, number][] = report
    ? [
        ['本地新增', report.added],
        ['本地更新', report.updated],
        ['推送到 Zotero', report.pushed],
        ['PDF 上传', report.pdf_uploaded],
        ['PDF 下载', report.pdf_downloaded],
      ]
    : []

  return (
    <div className="file-sync-pane zotero-sync-pane">
      <div className="file-sync-tabs" role="tablist" aria-label="Zotero 同步方向">
        <button
          type="button"
          role="tab"
          aria-selected={direction === 'pull'}
          data-active={direction === 'pull'}
          onClick={() => setDirection('pull')}
        >
          <IconDownload /> 拉取到文库
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={direction === 'push'}
          data-active={direction === 'push'}
          onClick={() => setDirection('push')}
        >
          <IconSend /> 推送到 Zotero
        </button>
      </div>

      <div className="zotero-tab-line">
        <p className="zotero-tab-desc">
          {direction === 'pull'
            ? '从 Zotero 拉取文献到本地文库。'
            : '将选中的本地文献同步到你的 Zotero 账户。'}
        </p>
        <div className="file-sync-status">
          {loading ? (
            <span className="file-sync-badge">读取中</span>
          ) : direction === 'pull' ? (
            cloud ? (
              <span className="file-sync-badge is-ok">
                云端已登录{web?.username ? ` · ${web.username}` : ''}
              </span>
            ) : local?.ok ? (
              <span className="file-sync-badge is-ok">本机 Zotero 可用</span>
            ) : (
              <span className="file-sync-badge">未检测到本机库</span>
            )
          ) : web?.configured ? (
            <span className="file-sync-badge is-ok">
              <IconCheck /> 已登录
            </span>
          ) : (
            <span className="file-sync-badge">未登录</span>
          )}
        </div>
      </div>

      {direction === 'push' ? (
        <section className="zotero-connect">
          {web?.configured ? (
            <div className="zotero-connect-main is-connected">
              <span className="zotero-login-who">
                <IconCheck /> 已连接 {web.username || web.user_id}
              </span>
              <div className="zotero-connected-actions">
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => void login()}
                  disabled={authBusy}
                >
                  {authBusy ? '等待授权…' : '重新登录'}
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => void logout()}
                  disabled={authBusy}
                >
                  退出登录
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setEditing((prev) => !prev)}
                >
                  高级
                </button>
              </div>
            </div>
          ) : (
            <div className="zotero-connect-main">
              <div className="zotero-connect-copy">
                <b>连接 Zotero</b>
                <span>登录后可同步文献、分类和 PDF。</span>
              </div>
              <button
                type="button"
                className="btn primary"
                onClick={() => void login()}
                disabled={authBusy}
              >
                {authBusy ? '等待授权…' : '登录 Zotero'}
              </button>
            </div>
          )}

          {!web?.configured || editing ? (
            <div className="zotero-connect-advanced">
              <button
                type="button"
                className="zotero-advanced-toggle"
                aria-expanded={editing}
                onClick={() => {
                  setEditing((prev) => !prev)
                  setError('')
                  setNotice('')
                }}
              >
                <IconKey />
                使用 API Key（高级）
                <IconChevronDown />
              </button>
              {editing && (
                <div className="zotero-advanced-body">
                  <div className="zotero-web-form">
                    <label>
                      <span>API Key</span>
                      <input
                        type="password"
                        value={apiKey}
                        autoComplete="off"
                        onChange={(event) => setApiKey(event.target.value)}
                        placeholder={
                          web?.api_key_masked
                            ? `已保存 ${web.api_key_masked}，留空则不修改`
                            : '在 zotero.org/settings/keys 创建带写权限的 Key'
                        }
                      />
                    </label>
                    <label>
                      <span>同步到</span>
                      <select
                        value={libraryType}
                        onChange={(event) =>
                          setLibraryType(event.target.value === 'group' ? 'group' : 'user')
                        }
                      >
                        <option value="user">我的文库</option>
                        <option value="group">群组文库</option>
                      </select>
                    </label>
                    {libraryType === 'group' && (
                      <label>
                        <span>群组 ID</span>
                        <input
                          value={groupId}
                          inputMode="numeric"
                          onChange={(event) => setGroupId(event.target.value)}
                        />
                      </label>
                    )}
                    <div className="zotero-web-actions">
                      <button
                        className="btn"
                        onClick={() => void save()}
                        disabled={saving}
                      >
                        {saving ? '检测中…' : '保存并检测连接'}
                      </button>
                      <button
                        className="btn ghost"
                        onClick={() => void test()}
                        disabled={testing}
                      >
                        {testing ? '检测中…' : '检测连接'}
                      </button>
                    </div>
                  </div>
                  {!oauth?.configured && (
                    <p className="zotero-dev-note">
                      开发者配置：如需启用 OAuth 登录，请先在 zotero.org/oauth/apps
                      注册应用，回调地址 {oauth?.callback || '本机回调地址'}。
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </section>
      ) : !cloud ? (
        <div className="zotero-login-strip">
          <span>未登录 Zotero，当前读取本机库。</span>
          <button
            type="button"
            className="link-btn"
            onClick={() => void login()}
            disabled={authBusy}
          >
            {authBusy ? '等待授权…' : '登录后可拉取云端文献'}
          </button>
        </div>
      ) : (
        <div className="zotero-connect-main is-connected">
          <span className="zotero-login-who">
            <IconCheck /> 已连接 {web?.username || web?.user_id}
          </span>
          <div className="zotero-connected-actions">
            <button
              type="button"
              className="link-btn"
              onClick={() => void logout()}
              disabled={authBusy}
            >
              退出登录
            </button>
            <button
              type="button"
              className="mini-btn"
              title="刷新云端列表"
              onClick={() => void loadItems(query, 0, true)}
              disabled={loadingItems || syncing}
            >
              <IconRefresh />
            </button>
          </div>
        </div>
      )}

      <div className="zotero-steps" aria-label="同步步骤">
        {direction === 'pull' ? (
          <>
            <span>
              <em>1</em>登录或读取本机库
            </span>
            <span>
              <em>2</em>勾选文献
            </span>
            <span>
              <em>3</em>拉取到文库
            </span>
          </>
        ) : (
          <>
            <span>
              <em>1</em>登录 Zotero
            </span>
            <span>
              <em>2</em>勾选文献
            </span>
            <span>
              <em>3</em>点击推送
            </span>
          </>
        )}
      </div>

      {(direction === 'pull' ? items.length > 0 : papers.length > 0) && (
        <div className="zotero-action-bar">
          <span className="zotero-selected">
            <b>{direction === 'pull' ? checked.size : checkedPapers.size}</b> 篇已选
          </span>
          <div className="zotero-action-buttons">
            {direction === 'pull' ? (
              <>
                <button
                  className="btn primary"
                  disabled={syncing || checked.size === 0}
                  onClick={() => void pullSelected()}
                >
                  {syncing ? '拉取中…' : '拉取选中'}
                </button>
                <button
                  className="btn"
                  disabled={syncing || (!cloud && !local?.ok)}
                  onClick={() => void pullAll()}
                >
                  全部拉取
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn primary"
                  disabled={syncing || !web?.configured || checkedPapers.size === 0}
                  onClick={() => void push(false)}
                >
                  {syncing ? '同步中…' : '推送选中'}
                </button>
                <button
                  className="btn"
                  disabled={syncing || !web?.configured}
                  onClick={() => void push(true)}
                >
                  全部推送
                </button>
              </>
            )}
            <CheckAll
              ids={
                direction === 'pull'
                  ? readyItems.map((item) => item.key)
                  : papers.filter((item) => item.status === 'ready').map((item) => item.id)
              }
              checked={direction === 'pull' ? checked : checkedPapers}
              disabled={direction === 'pull' ? loadingItems || syncing : syncing}
              onChange={direction === 'pull' ? setChecked : setCheckedPapers}
            />
          </div>
        </div>
      )}

      {direction === 'pull' ? (
        <>
          <div className="file-sync-toolbar zotero-list-toolbar">
            <label className="file-sync-search">
              <IconSearch />
              <input
                value={query}
                placeholder={cloud ? '搜索 Zotero 云端论文' : '搜索本机 Zotero 论文'}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <button
              className="mini-btn"
              title="重新读取列表"
              onClick={() => void loadItems(query, 0, cloud)}
              disabled={loadingItems || syncing}
            >
              <IconRefresh />
            </button>
          </div>

          {loadingItems && items.length === 0 ? (
            <p className="file-sync-empty">
              {cloud ? '正在读取 Zotero 云端论文…' : '正在读取 Zotero 论文…'}
            </p>
          ) : items.length === 0 ? (
            <p className="file-sync-empty">
              {cloud
                ? '云端没有可拉取的论文，或这篇论文还没有 PDF 附件。'
                : !local?.ok
                  ? local?.error || '没有检测到本机 Zotero。请打开 Zotero 桌面版后再试。'
                  : '本机 Zotero 里还没有可导入的论文或 PDF。先在 Zotero 桌面版登录并完成同步、把 PDF 下载到本机，回到这里会自动加载。'}
            </p>
          ) : (
            <div className="file-sync-list">
              {items.map((item) => (
                <PaperCheckRow
                  key={item.key}
                  tone="zotero"
                  coverUrl={mediaUrl(item.thumb_url)}
                  title={item.title}
                  subtitle={`${item.authors || '作者未知'}${item.year ? ` · ${item.year}` : ''}${
                    item.publication ? ` · ${item.publication}` : ''
                  }`}
                  tag={item.imported ? '已在库' : item.pdf ? '有 PDF' : '无 PDF'}
                  checked={checked.has(item.key)}
                  disabled={!item.pdf || item.imported || syncing}
                  onPreview={item.pdf ? () => setPreview(item) : undefined}
                  onToggle={() =>
                    setChecked((prev) => {
                      const next = new Set(prev)
                      if (next.has(item.key)) next.delete(item.key)
                      else next.add(item.key)
                      return next
                    })
                  }
                />
              ))}
            </div>
          )}

          {hasMore && (
            <div className="file-sync-more">
              <button
                className="mini-btn"
                disabled={loadingItems || syncing}
                onClick={() => void loadItems(query, items.length)}
              >
                {loadingItems ? '加载中…' : `加载更多（${items.length}/${total}）`}
              </button>
            </div>
          )}

          <p className="zotero-foot">
            {cloud ? '列表来自 Zotero 云端。' : '列表来自本机 Zotero 数据库。'}
            点卡片右上角可预览 PDF。
          </p>
        </>
      ) : (
        <>
          {papers.length === 0 ? (
            <p className="file-sync-empty">
              本地文献库里还没有已解析的论文，导入后再回来推送。
            </p>
          ) : (
            <div className="file-sync-list">
              {papers.map((paper) => (
                <PaperCheckRow
                  key={paper.id}
                  tone="zotero"
                  coverUrl={mediaUrl(paper.thumb_url)}
                  title={paper.title}
                  subtitle={`${paper.authors || '作者未知'} · ${paper.pages} 页`}
                  tag={paper.status === 'ready' ? '已就绪' : '解析中'}
                  checked={checkedPapers.has(paper.id)}
                  disabled={paper.status !== 'ready' || syncing}
                  onToggle={() =>
                    setCheckedPapers((prev) => {
                      const next = new Set(prev)
                      if (next.has(paper.id)) next.delete(paper.id)
                      else next.add(paper.id)
                      return next
                    })
                  }
                />
              ))}
            </div>
          )}

          {stats.length > 0 && (
            <div className="zotero-report-inline">
              {stats.map(([label, value]) => (
                <span key={label}>
                  <b>{value}</b> {label}
                </span>
              ))}
            </div>
          )}

          <p className="zotero-foot">
            {web?.last_sync
              ? `上次同步：${syncTime(web.last_sync)}`
              : '还没有同步过，首次同步会上传本地未关联的论文与 PDF。'}
            <button
              type="button"
              className="link-btn"
              onClick={() => void load()}
              disabled={syncing}
            >
              刷新状态
            </button>
          </p>
        </>
      )}

      {error && <div className="file-sync-alert">{error}</div>}
      {notice && <div className="file-sync-alert is-ok">{notice}</div>}

      {preview && (
        <div className="zotero-preview-backdrop" onClick={() => setPreview(null)}>
          <div
            className="zotero-preview"
            ref={previewDrag.ref}
            {...previewDrag.props}
            role="dialog"
            aria-modal="true"
            aria-label="Zotero PDF 预览"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="zotero-preview-head" data-drag-handle>
              <div>
                <h3>{preview.title}</h3>
                <span>
                  {preview.authors || '作者未知'}
                  {preview.year ? ` · ${preview.year}` : ''}
                </span>
              </div>
              <div className="zotero-preview-actions">
                <a
                  className="icon-btn"
                  href={pdfUrl(preview.key)}
                  target="_blank"
                  rel="noreferrer"
                  title="在新窗口打开"
                >
                  <IconExpand />
                </a>
                <button
                  className="icon-btn"
                  title="关闭预览"
                  onClick={() => setPreview(null)}
                >
                  <IconClose />
                </button>
              </div>
            </header>
            <div className="zotero-preview-body">
              <Suspense fallback={<p className="file-sync-empty">正在加载 PDF…</p>}>
                <PdfViewer url={pdfUrl(preview.key)} title={preview.title} />
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── 学术阅读（Scholaread） ──────────────────────────────

function ScholarReadSyncPane({ onSynced }: { onSynced: () => void }) {
  const [direction, setDirection] = useState<ScholarDirection>('pull')
  const [settings, setSettings] = useState(loadScholarReadSettings)
  const [status, setStatus] = useState<ScholarReadStatus | null>(null)
  const [items, setItems] = useState<ScholarReadPaper[]>([])
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [last, setLast] = useState<ScholarReadSyncResult | null>(null)
  const [draftDir, setDraftDir] = useState(settings.dataDir)
  const [showDir, setShowDir] = useState(false)

  const refresh = useCallback(async (dir: string) => {
    setLoading(true)
    setError('')
    let current: ScholarReadStatus | null = null
    try {
      current = await probeScholarRead(dir)
      setStatus(current)
    } catch (loadError) {
      setStatus(null)
      setItems([])
      setChecked(new Set())
      setError(errorText(loadError, '读取靠岸学术数据失败'))
      setLoading(false)
      return
    }
    if (!current.ok) {
      setItems([])
      setChecked(new Set())
      setError(
        current.error ||
          '未找到靠岸学术数据，请确认已安装并登录，或手动指定数据目录。',
      )
      setLoading(false)
      return
    }
    try {
      const page = await listScholarReadPapers(dir)
      setItems(page.items)
      setChecked(
        new Set(
          page.items
            .filter((item) => item.hasPdf && !item.imported)
            .map((item) => item.id),
        ),
      )
      if (!page.ok && page.error) setError(page.error)
    } catch (loadError) {
      setItems([])
      setChecked(new Set())
      const message = errorText(loadError, '读取靠岸学术论文失败')
      setError(
        message.includes('Not Found') || message.includes('404')
          ? '当前桌面端后端版本较旧，缺少论文列表接口。请重启或更新 Paperead 后再试。'
          : message,
      )
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh(settings.dataDir)
  }, [refresh, settings.dataDir])

  const applyDir = () => {
    const next = saveScholarReadSettings({ dataDir: draftDir.trim() })
    setSettings(next)
    void refresh(next.dataDir)
  }

  const run = async (pull: boolean, push: boolean, ids?: string[]) => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await runScholarReadSync({
        pull,
        push,
        readingIds: ids,
      })
      if (result) {
        setLast(result)
        setNotice(
          result.ok
            ? `同步完成：导入 ${result.pull.imported} 篇，更新进度 ${result.pull.progress_updated} 篇，写回 ${result.push.updated} 篇`
            : result.error || '同步未完成',
        )
        if (result.ok) onSynced()
        await refresh(settings.dataDir)
      }
    } catch (syncError) {
      setError(errorText(syncError, '学术阅读同步失败'))
    } finally {
      setBusy(false)
    }
  }

  const ready = items.filter((item) => item.hasPdf && !item.imported)

  return (
    <div className="file-sync-pane">
      <div className="file-sync-pane-head">
        <div>
          <h3>学术阅读（Scholaread）</h3>
          <p>
            拉取：选择学术阅读里的论文导入文献库，并同步阅读进度；
            推送：把 Paperead 的阅读进度写回学术阅读（需要先退出学术阅读）。
          </p>
        </div>
        <div className="file-sync-status">
          {status?.ok ? (
            <span className="file-sync-badge is-ok">
              <IconCheck /> 已连接
            </span>
          ) : (
            <span className="file-sync-badge">{loading ? '检测中' : '未检测到数据'}</span>
          )}
          {status?.running && <span className="file-sync-badge is-warn">学术阅读运行中</span>}
        </div>
      </div>

      <div className="file-sync-tabs" role="tablist" aria-label="学术阅读同步方向">
        <button
          type="button"
          role="tab"
          aria-selected={direction === 'pull'}
          data-active={direction === 'pull'}
          onClick={() => setDirection('pull')}
        >
          <IconDownload /> 拉取到文献库
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={direction === 'push'}
          data-active={direction === 'push'}
          onClick={() => setDirection('push')}
        >
          <IconSend /> 写回阅读进度
        </button>
      </div>

      <p className="file-sync-note">
        数据目录：{status?.data_dir || settings.dataDir || '自动定位'}
        <button type="button" className="link-btn" onClick={() => setShowDir((v) => !v)}>
          {showDir ? '收起' : '目录不对？手动指定'}
        </button>
      </p>
      {showDir && (
        <div className="file-sync-dir">
          <input
            className="input"
            value={draftDir}
            placeholder="留空自动定位，例如 C:\Users\你\AppData\Roaming\scholaread"
            onChange={(event) => setDraftDir(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') applyDir()
            }}
          />
          <button className="btn" onClick={applyDir}>
            重新检测
          </button>
        </div>
      )}

      <SyncGuide
        title="靠岸学术同步：3 步"
        steps={[
          <>打开靠岸学术并确认已登录；数据目录会自动定位，找不到时可在下方手动指定。</>,
          <>勾选论文后点「拉取选中」，或点「全部拉取」导入整库。</>,
          <>要写回进度时，先完全退出靠岸学术，再切到「写回阅读进度」。</>,
        ]}
      />

      {direction === 'pull' ? (
        <>
          <div className="file-sync-toolbar">
            <span className="file-sync-count">
              共 {items.length} 篇 · 可拉取 {ready.length} 篇 · 已选 {checked.size} 篇
            </span>
            <CheckAll
              ids={ready.map((item) => item.id)}
              checked={checked}
              disabled={busy || loading}
              onChange={setChecked}
            />
            <button className="mini-btn" onClick={() => setChecked(new Set())} disabled={checked.size === 0}>
              清空
            </button>
          </div>
          {loading ? (
            <p className="file-sync-empty">正在读取学术阅读论文…</p>
          ) : items.length === 0 ? (
            <p className="file-sync-empty">
              {error
                ? '暂时无法读取靠岸学术论文列表，请查看下方提示。'
                : '靠岸学术里还没有可拉取的论文。'}
            </p>
          ) : (
            <div className="file-sync-list">
              {items.map((item) => (
                <PaperCheckRow
                  key={item.id}
                  tone="scholaread"
                  coverUrl={mediaUrl(item.thumbUrl)}
                  title={item.title}
                  subtitle={`${item.authors || '作者未知'}${
                    item.readPercent ? ` · 已读 ${Math.round(item.readPercent)}%` : ''
                  }`}
                  tag={item.imported ? '已在库' : item.hasPdf ? '有 PDF' : '无 PDF'}
                  checked={checked.has(item.id)}
                  disabled={!item.hasPdf || item.imported || busy}
                  onToggle={() =>
                    setChecked((prev) => {
                      const next = new Set(prev)
                      if (next.has(item.id)) next.delete(item.id)
                      else next.add(item.id)
                      return next
                    })
                  }
                />
              ))}
            </div>
          )}
          <div className="file-sync-actions">
            <button
              className="btn primary"
              disabled={busy || checked.size === 0}
              onClick={() => void run(true, false, [...checked])}
            >
              {busy ? '拉取中…' : `拉取选中（${checked.size} 篇）`}
            </button>
            <button
              className="btn"
              disabled={busy || !status?.ok}
              onClick={() => void run(true, false)}
            >
              全部拉取
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="file-sync-empty is-tall">
            写回会把 Paperead 里已关联学术阅读的论文阅读进度同步过去。
            学术阅读正在运行时只能拉取，完全退出后才能写回；写回前会自动备份。
          </p>
          <div className="file-sync-actions">
            <button
              className="btn primary"
              disabled={busy || !status?.ok || status?.running === true}
              onClick={() => void run(false, true)}
            >
              {busy ? '写回中…' : '写回阅读进度'}
            </button>
            <button className="btn ghost" disabled={busy} onClick={() => void refresh(settings.dataDir)}>
              <IconRefresh /> 刷新状态
            </button>
          </div>
        </>
      )}

      {last && (
        <p className="file-sync-note">
          上次同步 {formatSyncTime(last.at)}：导入 {last.pull.imported} 篇，关联{' '}
          {last.pull.linked} 篇，写回 {last.push.updated} 篇。
        </p>
      )}
      {error && <div className="file-sync-alert">{error}</div>}
      {notice && <div className="file-sync-alert is-ok">{notice}</div>}
    </div>
  )
}