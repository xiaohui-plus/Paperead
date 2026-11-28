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

export function DependencyGate({
  children,
  enabled = true,
}: {
  children: ReactNode
  enabled?: boolean
}) {
  const [state, setState] = useState<DependencyBootstrap | null>(null)
  const [ready, setReady] = useState(!enabled)
  const [connectError, setConnectError] = useState('')
  const retrying = useRef<DependencyKey | null>(null)

  useEffect(() => {
    if (!enabled) {
      setReady(true)
      return
    }
    let cancelled = false
    let timer = 0
    let readyTimer = 0

    const tick = async () => {
      try {
        const data = await getDependencyBootstrap()
        if (cancelled) return
        setConnectError('')
        setState(data)
        if (data.ready) {
          readyTimer = window.setTimeout(() => {
            if (!cancelled) setReady(true)
          }, 320)
          return
        }
      } catch (error) {
        if (cancelled) return
        setConnectError(error instanceof Error ? error.message : String(error))
      }
      timer = window.setTimeout(tick, connectError ? CONNECT_RETRY_MS : POLL_MS)
    }

    void tick()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.clearTimeout(readyTimer)
    }
    // connectError 不参与依赖：仅用于首次连接失败时放慢重试。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])

  const retry = async (key: DependencyKey) => {
    retrying.current = key
    try {
      const data = await retryDependency(key)
      setConnectError('')
      setState(data)
    } catch (error) {
      setConnectError(error instanceof Error ? error.message : String(error))
    } finally {
      retrying.current = null
    }
  }

  if (ready) return <>{children}</>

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
          {items.map((item, index) => {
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
          })}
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
            <div className="dep-gate__conn">正在连接本地服务…</div>
          )}
        </div>
      </div>
    </div>
  )
}