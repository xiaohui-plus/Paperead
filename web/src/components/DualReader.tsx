import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { PDF_VIEWPORT_RESIZED, PDF_PANE_PANNED } from '../lib/pdfViewport'


interface Props {
  /** 左栏：原版 PDF（pdf.js） */
  pdfPane: ReactNode
  /** 右栏：译文 PDF（pdf.js 渲染同一套页级回填产物） */
  translationPane: ReactNode
  /** 是否显示左侧原文栏；关掉后译文占满 */
  showSource?: boolean
  /** 两栏滚动是否联动（默认开） */
  syncEnabled?: boolean
  /** 右栏译文还在生成：显示顶部进度线条 */
  progress?: {
    done: number
    total: number
    building?: boolean
    /** 外部引擎阶段（translate / typeset / save …）；有值时按引擎段落数计 */
    stage?: string
    stageDone?: number
    stageTotal?: number
  } | null
  /** 右栏译文 PDF 是否已就绪；从骨架切到 PDF 后需要重新绑定滚动联动 */
  translationReady?: boolean
  /** 左栏（原文）页面放大倍率，1 = 适配宽度 */
  zoomLeft?: number
  /** 右栏（译文）页面放大倍率，1 = 适配宽度 */
  zoomRight?: number
  /** 分栏比例（0.28–0.72，默认 0.5）：受控时顶栏两栏头部可与 PDF 分栏对齐 */
  splitRatio?: number
  /** 拖动分隔条时回传新的分栏比例 */
  onSplitRatioChange?: (value: number) => void
}

type PaneScroll = { top: number; left: number }
/** 一侧滚动容器的可滚范围（松开/停滚后刷新，滚动中复用缓存）。 */
type PaneMetrics = { yMax: number; xMax: number; scale: number; viewportHeight: number; viewportWidth: number }

function measurePane(pane: HTMLElement): PaneMetrics {
  const scale = pane.offsetHeight > 0 ? pane.getBoundingClientRect().height / pane.offsetHeight : 1
  return {
    yMax: Math.max(0, pane.scrollHeight - pane.clientHeight),
    xMax: Math.max(0, pane.scrollWidth - pane.clientWidth),
    scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
    viewportHeight: pane.clientHeight,
    viewportWidth: pane.clientWidth,
  }
}

// Both scroll offsets are committed synchronously, in the same JS turn.
// Record the actual (possibly rounded or clamped) values, not the requested
// values: programmatic scroll events must never reverse the active driver.
function writePane(pane: HTMLElement, top: number, left: number, expected: WeakMap<HTMLElement, PaneScroll>): boolean {
  if (Math.abs(top - pane.scrollTop) < 0.25 && Math.abs(left - pane.scrollLeft) < 0.25) return false
  pane.scrollTop = top
  pane.scrollLeft = left
  expected.set(pane, { top: pane.scrollTop, left: pane.scrollLeft })
  return true
}

function wheelDelta(event: WheelEvent, metrics: PaneMetrics): PaneScroll {
  const line = 16
  const sx = event.deltaMode === 1 ? line : event.deltaMode === 2 ? metrics.viewportWidth : 1 / metrics.scale
  const sy = event.deltaMode === 1 ? line : event.deltaMode === 2 ? metrics.viewportHeight : 1 / metrics.scale
  let left = event.deltaX * sx
  let top = event.deltaY * sy
  if (event.shiftKey && !left) {
    left = top
    top = 0
  }
  return {top, left}
}

/**
 * 把 from 栏的滚动态映射到 to 栏：纵向与横向都按可滚范围比例对齐。
 *
 * 两栏页数、页面尺寸一致，同一滚动比例天然对应「同一页 + 同一页内位置」，
 * 放大后仍然成立；横向同理（例如一起停在某一页的左上角）。
 * 返回 false 表示两栏都还不可滚，需要稍后重试。
 */
function syncPane(
  from: HTMLElement,
  to: HTMLElement,
  expected: WeakMap<HTMLElement, PaneScroll>,
): boolean {
  return syncPaneCached(from, to, expected, measurePane(from), measurePane(to))
}

/**
 * 用缓存的滚动范围做比例联动，滚动过程中不读取 scrollHeight/scrollWidth。
 *
 * 读取 scrollHeight 会强制同步布局；双栏大文档滚动时可见页切换会让布局变脏，
 * 每帧读一次就等于每帧强制 reflow 两次。这里改为「停滚/尺寸变化时刷新缓存」，
 * 滚动期间纯比例换算，和主流 PDF 阅读器的双栏联动做法一致。
 */
function syncPaneCached(
  from: HTMLElement,
  to: HTMLElement,
  expected: WeakMap<HTMLElement, PaneScroll>,
  fromMetrics: PaneMetrics,
  toMetrics: PaneMetrics,
): boolean {
  let nextTop = to.scrollTop
  let nextLeft = to.scrollLeft
  let synced = false
  if (fromMetrics.yMax > 0 && toMetrics.yMax > 0) {
    nextTop = Math.min(toMetrics.yMax, Math.max(0, (from.scrollTop / fromMetrics.yMax) * toMetrics.yMax))
    synced = true
  }
  if (fromMetrics.xMax > 0 && toMetrics.xMax > 0) {
    nextLeft = Math.min(toMetrics.xMax, Math.max(0, (from.scrollLeft / fromMetrics.xMax) * toMetrics.xMax))
    synced = true
  }
  if (!synced) return false
  writePane(to, nextTop, nextLeft, expected)
  return true
}

/**
 * 全文翻译双栏模式：左原版 PDF、右译文 PDF，两侧都是 pdf.js 页面。
 *
 * 字号由后端按每篇内容自动统一，这里不提供手动字号。
 * 左右不按页绑定：滚动时纵向、横向都双向实时对齐；
 * 放大/缩小时两栏保持同一视野（例如一起停在某一页的左上角）。
 */
export function DualReader({
  pdfPane,
  translationPane,
  showSource = true,
  syncEnabled = true,
  progress = null,
  translationReady = true,
  zoomLeft = 1,
  zoomRight = 1,
  splitRatio,
  onSplitRatioChange,
}: Props) {
  const [ratioLocal, setRatioLocal] = useState(0.5)
  const rootRef = useRef<HTMLDivElement>(null)
  const ratio = splitRatio ?? ratioLocal
  const updateRatio = (next: number) => {
    setRatioLocal(next)
    onSplitRatioChange?.(next)
  }
  const expectedPos = useRef(new WeakMap<HTMLElement, PaneScroll>())
  const lastInputAt = useRef(0)
  const prevZoomLeft = useRef(zoomLeft)
  const prevZoomRight = useRef(zoomRight)

  useEffect(() => {
    if (!showSource || !syncEnabled) return
    const root = rootRef.current
    if (!root) return
    const expected = expectedPos.current
    const restoredLists = new WeakSet<HTMLElement>()
    let boundLeft: HTMLElement | null = null
    let boundRight: HTMLElement | null = null
    let boundLeftPages: Element | null = null
    let boundRightPages: Element | null = null
    let alignFrame = 0
    let watcher: MutationObserver | null = null
    let resizeObserver: ResizeObserver | null = null
    const timers: number[] = []
    // 最近一次真正由用户滚动触发的栏：尺寸变化后要按它对齐，不能总是把右栏拉回左栏
    let driver: HTMLElement | null = null
    let lastUserScroll = 0
    // 两侧可滚范围缓存：只在绑定、尺寸变化、停滚时刷新，滚动帧内不读 scrollHeight。
    let metricsLeft: PaneMetrics | null = null
    let metricsRight: PaneMetrics | null = null
    let scrollEndTimer = 0
    let wheelRemainder: {pane: HTMLElement; top: number; left: number; at: number} | null = null

    const refreshMetrics = () => {
      if (!boundLeft || !boundRight) {
        metricsLeft = metricsRight = null
        return
      }
      metricsLeft = measurePane(boundLeft)
      metricsRight = measurePane(boundRight)
    }

    const onViewportResized = (event: Event) => {
      const pane = event.target as HTMLElement
      if (pane !== boundLeft && pane !== boundRight) return
      refreshMetrics()
      expected.set(pane, { top: pane.scrollTop, left: pane.scrollLeft })
      restoredLists.add((event as CustomEvent<HTMLElement>).detail)
      if (alignFrame) window.cancelAnimationFrame(alignFrame)
      alignFrame = 0
    }
    root.addEventListener(PDF_VIEWPORT_RESIZED, onViewportResized)

    // 只忽略「程序写 scrollTop / scrollLeft」引发的回环事件，不丢弃用户滚动，任何时刻都按最新位置跟随
    const metricsFor = (pane: HTMLElement) => pane === boundLeft ? metricsLeft : metricsRight
    const syncCurrent = (from: HTMLElement, to: HTMLElement) => {
      const fromMetrics = metricsFor(from)
      const toMetrics = metricsFor(to)
      if (!fromMetrics || !toMetrics || !syncPaneCached(from, to, expected, fromMetrics, toMetrics)) {
        syncPane(from, to, expected)
      }
    }
    const recordDriver = (from: HTMLElement) => {
      driver = from
      lastUserScroll = performance.now()
      lastInputAt.current = lastUserScroll
      if (scrollEndTimer) window.clearTimeout(scrollEndTimer)
      scrollEndTimer = window.setTimeout(() => {
        scrollEndTimer = 0
        refreshMetrics()
        if (driver === boundLeft && boundLeft && boundRight) syncCurrent(boundLeft, boundRight)
        else if (driver === boundRight && boundLeft && boundRight) syncCurrent(boundRight, boundLeft)
      }, 140)
    }
    const follow = (from: HTMLElement, to: HTMLElement) => {
      const exp = expected.get(from)
      if (exp && Math.abs(from.scrollTop - exp.top) < 0.25 && Math.abs(from.scrollLeft - exp.left) < 0.25) return
      expected.delete(from)
      wheelRemainder = null
      if (!metricsLeft || !metricsRight) refreshMetrics()
      recordDriver(from)
      // Native scrollbar, keyboard and programmatic jumps follow in this
      // scroll callback, not in another animation frame.
      syncCurrent(from, to)
    }
    const onLeft = () => {
      if (boundLeft && boundRight) follow(boundLeft, boundRight)
    }
    const onRight = () => {
      if (boundLeft && boundRight) follow(boundRight, boundLeft)
    }

    const pairedWheel = (event: WheelEvent, from: HTMLElement, to: HTMLElement) => {
      // Ctrl/Cmd+wheel remains the existing PDF zoom gesture; form fields and
      // inner menus keep their native behavior.
      if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"], [data-dual-scroll-ignore]')) return
      if (!metricsLeft || !metricsRight || performance.now() - lastUserScroll > 220) refreshMetrics()
      const m = metricsFor(from)
      if (!m) return
      const delta = wheelDelta(event, m)
      if ((!m.yMax || !delta.top) && (!m.xMax || !delta.left)) return
      if (!Number.isFinite(delta.top) || !Number.isFinite(delta.left)) return
      event.preventDefault()
      // Browser-native compositor scrolling on one side followed by a
      // deferred scroll callback shows one frame of lag. Drive both panes
      // from the same wheel input, before either position is painted.
      // High-resolution touchpads may produce subpixel deltas. Carry the
      // fraction the browser rounded away into the next sample, so small
      // motion is not lost; reset between gestures or when switching panes.
      const now = performance.now()
      const carry = wheelRemainder?.pane === from && now - wheelRemainder.at < 220 ? wheelRemainder : null
      const top = Math.max(0, Math.min(m.yMax, from.scrollTop + delta.top + (carry?.top ?? 0)))
      const left = Math.max(0, Math.min(m.xMax, from.scrollLeft + delta.left + (carry?.left ?? 0)))
      recordDriver(from)
      writePane(from, top, left, expected)
      wheelRemainder = {pane: from, top: top - from.scrollTop, left: left - from.scrollLeft, at: now}
      syncCurrent(from, to)
    }
    const wheelLeft = (event: WheelEvent) => {
      if (boundLeft && boundRight) pairedWheel(event, boundLeft, boundRight)
    }
    const wheelRight = (event: WheelEvent) => {
      if (boundLeft && boundRight) pairedWheel(event, boundRight, boundLeft)
    }
    const onPan = (event: Event) => {
      if (event.target === boundLeft) onLeft()
      else if (event.target === boundRight) onRight()
    }
    root.addEventListener(PDF_PANE_PANNED, onPan)

    // Retry initial alignment until the translated pane has page geometry.
    const align = (attempt = 0) => {
      if (!boundLeft || !boundRight) return
      const from = driver === boundRight ? boundRight : boundLeft
      const to = from === boundLeft ? boundRight : boundLeft
      if (syncPane(from, to, expected) || attempt >= 6) return
      timers.push(window.setTimeout(() => align(attempt + 1), 200))
    }
    const alignSoon = () => {
      // 用户正在滚动时不要用尺寸变化回调抢方向：否则从右栏滚动会被左栏覆盖
      if (performance.now() - lastUserScroll < 350) return
      if (alignFrame) return
      alignFrame = window.requestAnimationFrame(() => {
        alignFrame = 0
        align()
      })
    }

    /**
     * 绑定左右滚动容器。译文栏会先渲染骨架、随后被真正的 pdf.js 页面替换，
     * 节点一变监听就失效；因此用 MutationObserver 重新绑定，而不是只依赖一次 effect。
     */
    const bind = () => {
      const left = root.querySelector<HTMLElement>('.dual-pane-pdf .pdf-view')
      const right = root.querySelector<HTMLElement>('.dual-pane-zh .pdf-view')
      if (!left || !right) return
      const leftPages = left.querySelector('.pdf-pages')
      const rightPages = right.querySelector('.pdf-pages')
      if (left === boundLeft && right === boundRight && leftPages === boundLeftPages && rightPages === boundRightPages) return
      if (boundLeft) {
        boundLeft.removeEventListener('scroll', onLeft)
        boundLeft.removeEventListener('wheel', wheelLeft)
      }
      if (boundRight) {
        boundRight.removeEventListener('scroll', onRight)
        boundRight.removeEventListener('wheel', wheelRight)
      }
      resizeObserver?.disconnect()
      boundLeft = left
      boundRight = right
      boundLeftPages = leftPages
      boundRightPages = rightPages
      left.addEventListener('scroll', onLeft, { passive: true })
      right.addEventListener('scroll', onRight, { passive: true })
      left.addEventListener('wheel', wheelLeft, { passive: false })
      right.addEventListener('wheel', wheelRight, { passive: false })
      // 页宽/页高变化（缩放、拖动分隔条、译文页渲染完成）后重新对齐一次
      resizeObserver = new ResizeObserver((entries) => {
        // 两栏按各自的缩放保留页内位置，布局产生的滚动无需再次联动。
        let restored = false
        for (const { target } of entries) {
          if (restoredLists.delete(target as HTMLElement)) restored = true
        }
        if (!restored) {
          refreshMetrics()
          alignSoon()
        }
      })
      if (leftPages) resizeObserver.observe(leftPages)
      if (rightPages) resizeObserver.observe(rightPages)
      refreshMetrics()
      align()
    }

    // pdf.js 渲染文本层时会持续插入节点，若直接以 bind 作回调会在渲染期被高频调用
    // （每个批次都做两次 querySelector）。这里用 rAF 合并到每帧一次，降低重复查询与重绑定。
    let bindFrame = 0
    const scheduleBind = () => {
      if (boundLeft?.isConnected && boundRight?.isConnected && boundLeftPages?.isConnected && boundRightPages?.isConnected) return
      if (bindFrame) return
      bindFrame = window.requestAnimationFrame(() => {
        bindFrame = 0
        bind()
      })
    }
    watcher = new MutationObserver(scheduleBind)
    watcher.observe(root, { childList: true, subtree: true })
    bind()

    return () => {
      root.removeEventListener(PDF_VIEWPORT_RESIZED, onViewportResized)
      root.removeEventListener(PDF_PANE_PANNED, onPan)
      watcher?.disconnect()
      resizeObserver?.disconnect()
      if (alignFrame) window.cancelAnimationFrame(alignFrame)
      if (bindFrame) window.cancelAnimationFrame(bindFrame)
      timers.forEach((id) => window.clearTimeout(id))
      if (scrollEndTimer) window.clearTimeout(scrollEndTimer)
      if (boundLeft) {
        boundLeft.removeEventListener('scroll', onLeft)
        boundLeft.removeEventListener('wheel', wheelLeft)
      }
      if (boundRight) {
        boundRight.removeEventListener('scroll', onRight)
        boundRight.removeEventListener('wheel', wheelRight)
      }
    }
  }, [showSource, syncEnabled, translationReady])

  // 缩放：左右两栏各按自己的倍率换算出新的滚动位置（保持同一视野），再把右栏对齐到左栏
  useLayoutEffect(() => {
    const root = rootRef.current
    const left = root?.querySelector<HTMLElement>('.dual-pane-pdf .pdf-view')
    const right = root?.querySelector<HTMLElement>('.dual-pane-zh .pdf-view')
    const expected = expectedPos.current
    const adjust = (pane: HTMLElement | null | undefined, previous: number, next: number) => {
      if (!pane || previous === next || previous <= 0) return
      const factor = next / previous
      const maxTop = Math.max(0, pane.scrollHeight - pane.clientHeight)
      const maxLeft = Math.max(0, pane.scrollWidth - pane.clientWidth)
      const top = Math.min(maxTop, Math.max(0, pane.scrollTop * factor))
      const leftPos = Math.min(maxLeft, Math.max(0, pane.scrollLeft * factor))
      if (Math.abs(top - pane.scrollTop) < 0.5 && Math.abs(leftPos - pane.scrollLeft) < 0.5) {
        return
      }
      pane.scrollTop = top
      pane.scrollLeft = leftPos
      expected.set(pane, { top: pane.scrollTop, left: pane.scrollLeft })
    }
    const previousLeft = prevZoomLeft.current
    const previousRight = prevZoomRight.current
    prevZoomLeft.current = zoomLeft
    prevZoomRight.current = zoomRight
    adjust(left, previousLeft, zoomLeft)
    adjust(right, previousRight, zoomRight)
    if (!showSource || !syncEnabled || !left || !right) return
    // pdf.js 重新渲染帧尺寸要晚一两帧才稳定，缩放后补两次对齐
    const zoomAt = performance.now()
    const alignAfterZoom = () => {
      if (lastInputAt.current <= zoomAt) syncPane(left, right, expected)
    }
    const timers = [
      window.setTimeout(alignAfterZoom, 120),
      window.setTimeout(alignAfterZoom, 420),
    ]
    return () => timers.forEach((id) => window.clearTimeout(id))
  }, [zoomLeft, zoomRight, showSource, syncEnabled])

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const handle = event.currentTarget
    const box = handle.parentElement?.getBoundingClientRect()
    if (!box) return
    handle.setPointerCapture(event.pointerId)
    const move = (ev: PointerEvent) => {
      const next = (ev.clientX - box.left) / box.width
      updateRatio(Math.min(0.72, Math.max(0.28, next)))
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
  }

  return (
    <div
      ref={rootRef}
      className={`dual-reader${showSource ? '' : ' is-single'}`}
      data-scroll-linked={showSource && syncEnabled ? 'true' : undefined}
      style={{ '--dual-left': `${ratio}fr`, '--dual-right': `${1 - ratio}fr` } as CSSProperties}
    >
      {showSource && (
        <section className="dual-pane dual-pane-pdf">

          <div className="dual-pane-body">{pdfPane}</div>
        </section>
      )}
      {showSource && (
        <div
          className="dual-split"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整原文与译文宽度"
          title="拖动调整左右宽度"
          onPointerDown={startDrag}
        />
      )}
      <section className="dual-pane dual-pane-zh">

        {progress && <DualProgress {...progress} />}
        {/* 控制项（关原文 / 联动 / 下载）统一放在应用顶栏最右侧，这里不再重复 */}
        <div className="dual-pane-body">{translationPane}</div>
      </section>
    </div>
  )
}

function DualProgress({
  done,
  total,
  building = false,
  stage,
  stageDone = 0,
  stageTotal = 0,
}: {
  done: number
  total: number
  building?: boolean
  stage?: string
  stageDone?: number
  stageTotal?: number
}) {
  // PDF 全文翻译的 block 数是回填映射的估算值，不能当进度：
  // 引擎「翻译段落」阶段用真实的段落完成数，其余阶段用不确定动画。
  const paragraphPhase = stage === 'translate' && stageTotal > 0
  const fallbackPhase = !stage && total > 0
  const known = paragraphPhase || fallbackPhase
  const percent = paragraphPhase
    ? Math.min(100, Math.round((stageDone / stageTotal) * 100))
    : fallbackPhase
      ? Math.min(100, Math.round((done / total) * 100))
      : 0
  return (
    <div
      className={`dual-progress${known ? '' : ' is-indeterminate'}${building ? ' is-building' : ''}`}
      role="progressbar"
      aria-label="译文生成进度"
      aria-valuemin={0}
      aria-valuemax={known ? (paragraphPhase ? stageTotal : total) : undefined}
      aria-valuenow={known ? (paragraphPhase ? stageDone : done) : undefined}
    >
      <i style={known ? { width: `${percent}%` } : undefined} />
    </div>
  )
}
