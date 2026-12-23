import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react'
import {
  getDependencyBootstrap,
  retryDependency,
  type DependencyBootstrap,
  type DependencyItem,
  type DependencyKey,
} from '../lib/dependencyGate'
import { IconRefresh } from './icons'

/** 依赖下载阶段的英文键 → 界面上的简短中文动作。 */
const PHASE_LABEL: Record<string, string> = {
  manifest: '获取清单',
  download: '下载',
  extract: '解压',
  verify: '校验',
  packages: '下载宏包',
  install: '安装',
  configure: '配置',
  extras: '补充中文支持',
  done: '完成',
}

const POLL_MS = 900
const CONNECT_RETRY_MS = 1200
/** 本次标签页内已选择跳过：刷新后不再拦在加载页，但依赖仍在后台继续装。 */
const SKIP_KEY = 'paperead.dep-gate.skip'
/** 本机已装好过依赖：重启后直接进主界面，不再闪「准备运行环境」。 */
const READY_KEY = 'paperead.deps.installed'

function readSkip(): boolean {
  try {
    return sessionStorage.getItem(SKIP_KEY) === '1'
  } catch {
    return false
  }
}

function hasReadyMark(): boolean {
  try {
    return localStorage.getItem(READY_KEY) === '1'
  } catch {
    return false
  }
}

function markReady(): void {
  try {
    localStorage.setItem(READY_KEY, '1')
  } catch {
    // 隐私模式禁用 localStorage 时只影响下次启动是否还要探测，不阻断进入。
  }
}

function phaseText(item: DependencyItem): string {
  if (item.status === 'done') return '已就绪'
  if (item.status === 'skipped') return '本机已可用'
  if (item.status === 'queued') return '等待安装'
  if (item.status === 'error') return item.error || '安装失败'
  return PHASE_LABEL[item.phase] || '准备中'
}

function StateIcon({ status }: { status: DependencyItem['status'] }) {
  if (status === 'done' || status === 'skipped') {
    return <CheckCircle2 size={14} className="dep-row__ok" />
  }
  if (status === 'error') return <AlertCircle size={14} className="dep-row__err" />
  if (status === 'running') return <Loader2 size={14} className="dep-spin" />
  return <span className="dep-row__dot" />
}

function itemPercent(item: DependencyItem): number {
  if (item.status === 'done' || item.status === 'skipped') return 100
  if (item.status === 'running') return Math.max(0, Math.min(99, item.percent || 0))
  if (item.status === 'error') return Math.max(0, Math.min(99, item.percent || 0))
  return 0
}

function shortError(message: string): string {
  const text = (message || '').replace(/\s+/g, ' ').trim()
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

export function DependencyGate({
  children,
  enabled = true,
}: {
  children: ReactNode
  enabled?: boolean
}) {
  const [state, setState] = useState<DependencyBootstrap | null>(null)
  // 乐观放行：先渲染主界面。只有后端明确「首次安装且未就绪」或「从没连上过
  // 本地服务」时才切到加载页——已装好的用户重启时不会再看到依赖加载界面。
  const [ready, setReady] = useState(true)
  const [showGate, setShowGate] = useState(false)
  const [connectError, setConnectError] = useState('')
  const [retryNonce, setRetryNonce] = useState(0)
  const retrying = useRef<DependencyKey | null>(null)
  const connected = useRef(false)
  // Admission is sticky for this tab, even if storage is unavailable or a poll was already in flight.
  const admitted = useRef(readSkip() || hasReadyMark())

  useEffect(() => {
    if (!enabled) {
      setReady(true)
      setShowGate(false)
      return
    }
    let cancelled = false
    let timer = 0
    let failing = false

    const tick = async () => {
      try {
        const data = await getDependencyBootstrap()
        if (cancelled) return
        failing = false
        connected.current = true
        setConnectError('')
        setState(data)
        if (data.ready) {
          // 装好过就记住：之后启动直接进主界面，不再闪加载页。
          markReady()
          admitted.current = true
          setReady(true)
          setShowGate(false)
          return
        }
        if (!data.firstRun) {
          markReady()
          admitted.current = true
        }
        // A successful poll must not undo a click on Skip, nor a previous admission.
        const allowEntry = admitted.current || readSkip() || hasReadyMark()
        if (allowEntry) admitted.current = true
        setReady(allowEntry)
        setShowGate(!allowEntry)
      } catch (error) {
        if (cancelled) return
        failing = true
        setConnectError(error instanceof Error ? error.message : String(error))
        // 从未连上且本机也没有安装标记：视为首次启动，给出加载页（含跳过）
        if (!connected.current && !admitted.current && !readSkip() && !hasReadyMark()) {
          setShowGate(true)
          setReady(false)
        }
      }
      timer = window.setTimeout(tick, failing ? CONNECT_RETRY_MS : POLL_MS)
    }

    void tick()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [enabled, retryNonce])

  const retry = async (key: DependencyKey) => {
    retrying.current = key
    try {
      const data = await retryDependency(key)
      setConnectError('')
      setState(data)
      if (data.ready) {
        markReady()
        admitted.current = true
        setReady(true)
        setShowGate(false)
      }
    } catch (error) {
      setConnectError(error instanceof Error ? error.message : String(error))
    } finally {
      retrying.current = null
    }
  }

  const skip = () => {
    admitted.current = true
    try {
      sessionStorage.setItem(SKIP_KEY, '1')
    } catch {
      // 隐私模式禁用 sessionStorage 时只影响本次会话，不阻断进入。
    }
    setReady(true)
    setShowGate(false)
  }

  if (ready) return <>{children}</>
  if (!showGate) return null

  const items = state?.items || []
  const completed = items.filter((item) => item.status === 'done' || item.status === 'skipped').length
  const overall = items.length
    ? Math.round(items.reduce((sum, item) => sum + itemPercent(item), 0) / items.length)
    : 0
  const ticks = 28
  const litTicks = Math.round((overall / 100) * ticks)

  return (
    <div className="dep-gate">
      <div className="dep-gate__inner">
        <div className="dep-gate__eyebrow">PAPEREAD</div>
        <h1 className="dep-gate__title">准备运行环境</h1>
        <p className="dep-gate__lead">
          {state?.firstRun === false
            ? '正在校验已安装的组件，完成后自动进入。'
            : '首次启动需要安装运行依赖。全部就绪后自动进入，无需手动操作。'}
        </p>

        <div className="dep-gate__list">
          {items.length === 0 ? (
            <div className="dep-row dep-row--idle">
              <span className="dep-row__index">00</span>
              <div className="dep-row__main">
                <div className="dep-row__head">
                  <span className="dep-row__title">等待本地服务</span>
                  <span className="dep-row__note">
                    {connectError ? '连接失败，可跳过先进入' : '正在获取依赖状态'}
                  </span>
                </div>
              </div>
            </div>
          ) : (
            items.map((item, index) => {
              const percent = itemPercent(item)
              return (
                <div className={`dep-row is-${item.status}`} key={item.key}>
                  <span className="dep-row__index">{String(index + 1).padStart(2, '0')}</span>
                  <div className="dep-row__main">
                    <div className="dep-row__head">
                      <span className="dep-row__title">{item.title}</span>
                      <span className="dep-row__note">{item.note}</span>
                    </div>
                    <div className="dep-row__track" role="progressbar" aria-valuenow={percent}>
                      <i className="dep-row__fill" style={{ width: `${percent}%` }} />
                    </div>
                    <div className="dep-row__foot">
                      <span className="dep-row__phase" title={phaseText(item)}>
                        {phaseText(item)}
                      </span>
                      {item.status === 'error' && (
                        <button
                          className="dep-row__retry"
                          type="button"
                          onClick={() => void retry(item.key)}
                          disabled={retrying.current === item.key}
                        >
                          <IconRefresh />
                          重试
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="dep-row__state">
                    <StateIcon status={item.status} />
                    <span className="dep-row__pct">
                      {item.status === 'queued' ? '—' : `${percent}%`}
                    </span>
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div className="dep-gate__foot">
          <div className="dep-gate__total">
            <span>安装进度</span>
            <span className="dep-gate__count">
              {completed} / {items.length || 4}
            </span>
          </div>
          <div className="dep-gate__totalbar">
            <i className="dep-gate__totalfill" style={{ width: `${overall}%` }} />
          </div>
          <div className="dep-gate__ticks" aria-hidden>
            {Array.from({ length: ticks }, (_, index) => (
              <i key={index} className={index < litTicks ? 'is-on' : ''} />
            ))}
          </div>
          {connectError && (
            <div className="dep-gate__conn is-error" title={connectError}>
              未连接到本地服务（{shortError(connectError)}）· 安装会在后台继续
            </div>
          )}
          <div className="dep-gate__actions">
            <button type="button" className="dep-gate__skip" onClick={skip}>
              跳过，先进入
            </button>
            {connectError && (
              <button
                type="button"
                className="dep-gate__retry-conn"
                onClick={() => setRetryNonce((value) => value + 1)}
              >
                重试连接
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}