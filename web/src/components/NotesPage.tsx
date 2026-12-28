import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Markdown } from './Markdown'
import './notes-import.css'
import './public-discovery.css'
import { useOfficialDiscovery } from '../lib/discovery'
import { isMobileShell } from '../lib/mobile'
import { hasOffline, importLocalPdf, importLocalMarkdown } from '../lib/offlineStore'
import { SettingsDialog } from './SettingsDialog'
import { Sidebar, type NavKey } from './Sidebar'
import {
  IconAperture,
  IconBack,
  IconBook,
  IconBot,
  IconBrainCircuit,
  IconCalendarDays,
  IconCamera,
  IconChevronDown,
  IconClose,
  IconCode,
  IconCuboid,
  IconExternalLink,
  IconFileText,
  IconGlobe,
  IconHash,
  IconImages,
  IconInbox,
  IconLanguages,
  IconLayers,
  IconLightbulb,
  IconLoader,
  IconMicroscope,
  IconNetwork,
  IconPdf,
  IconRefresh,
  IconSearch,
  IconShieldCheck,
  IconSigma,
  IconTag,
  IconTarget,
} from './icons'
import {
  blocksToMarkdown,
  fetchCatalog,
  fetchDescriptions,
  fetchFieldNotes,
  fetchOnlineNote,
  fetchNotePdf,
  noteDocumentFilename,
  fetchOverview,
  getNote,
  importNotePaper,
  refreshCatalog,
  splitNoteMeta,
  type CatalogCard,
  type CatalogFieldItem,
  type CatalogItem,
  type CatalogOverview,
  type CatalogQueryPlan,
  type FieldNote,
  type FieldTheme,
  type NoteDetail,
  type NoteMetaItem,
} from '../lib/notes'

const PAGE_SIZE = 60


type IconComponent = ComponentType<{ size?: number; className?: string }>

const CONFERENCE_ICONS: Record<string, IconComponent> = {
  CVPR: IconCamera,
  ICCV: IconAperture,
  ECCV: IconAperture,
  ICLR: IconLightbulb,
  ICML: IconBrainCircuit,
  NeurIPS: IconNetwork,
  ACL: IconLanguages,
  AAAI: IconBot,
}

const GROUP_ICONS: Record<string, IconComponent> = {
  'LLM 与大模型': IconBrainCircuit,
  '生成与多模态': IconImages,
  '视觉与 3D': IconCuboid,
  '安全与可信': IconShieldCheck,
  '强化学习与决策': IconTarget,
  '基础与理论': IconSigma,
  '应用与交叉': IconMicroscope,
}

function conferenceIcon(name: string): IconComponent {
  return CONFERENCE_ICONS[name.replace(/\d{4}$/, '')] || IconBook
}

function groupIcon(name: string): IconComponent {
  return GROUP_ICONS[name] || IconLayers
}

/** 默认落点：会议下体量最大的领域，直接作为笔记广场首页展示。 */
function largestField(card: CatalogCard): CatalogFieldItem | null {
  let best: CatalogFieldItem | null = null
  for (const group of card.groups) {
    for (const item of group.fields) {
      if (!best || item.count > best.count) best = item
    }
  }
  return best
}

/** 领域名切成可比较的词：slug 用下划线/连字符，中文标签用空格分隔。 */
function fieldTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[\s_\-/]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)
}

/**
 * 目标会议没有当前领域时，挑最接近的一个：
 * 先看同一大类，再看领域名共享的词，最后取该大类里体量最大的领域。
 */
function relatedFieldOf(
  card: CatalogCard,
  field: string,
  label: string,
  groupName?: string,
): CatalogFieldItem | null {
  const sameGroup = groupName
    ? card.groups.find((group) => group.name === groupName)
    : undefined
  const pool = sameGroup ? sameGroup.fields : card.groups.flatMap((group) => group.fields)
  if (!pool.length) return null
  const wanted = new Set([...fieldTokens(field), ...fieldTokens(label)])
  const ranked = pool
    .map((item) => {
      const tokens = new Set([...fieldTokens(item.name), ...fieldTokens(item.label)])
      let hits = 0
      for (const token of tokens) if (wanted.has(token)) hits += 1
      return { item, hits }
    })
    .sort((left, right) => right.hits - left.hits || right.item.count - left.item.count)
  return ranked[0]?.item ?? null
}

const META_ICONS: Record<string, IconComponent> = {
  '会议': IconCalendarDays,
  conference: IconCalendarDays,
  arxiv: IconHash,
  '代码': IconCode,
  code: IconCode,
  github: IconCode,
  '领域': IconLayers,
  field: IconLayers,
  '关键词': IconTag,
  '关键字': IconTag,
  keyword: IconTag,
  keywords: IconTag,
  '论文链接': IconExternalLink,
  '原文链接': IconExternalLink,
  '链接': IconExternalLink,
  link: IconExternalLink,
  url: IconExternalLink,
}

function metaIcon(label: string): IconComponent {
  return META_ICONS[label.trim().toLowerCase()] ?? IconHash
}

const KEYWORD_LABELS = new Set(['关键词', '关键字', 'keyword', 'keywords'])
const CODE_LABELS = new Set(['代码', 'code', 'github'])

function metaKind(label: string): 'code' | 'keyword' | 'text' {
  const key = label.trim().toLowerCase()
  if (CODE_LABELS.has(key)) return 'code'
  if (KEYWORD_LABELS.has(key)) return 'keyword'
  return 'text'
}

const META_LINK = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s<>()]+)/g

/** 仓库地址去掉协议与前缀斜杠，保留可读的主机 + 路径。 */
function shortLink(href: string): string {
  try {
    const url = new URL(href)
    return `${url.host}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return href
  }
}

/** 元信息值里可能有 markdown 链接或裸地址，渲染成可点链接。 */
function renderMetaValue(value: string, kind: 'code' | 'keyword' | 'text'): ReactNode {
  const source =
    kind === 'keyword' ? value.replace(/\s*[,，、;；]\s*/g, '，').trim() : value
  const nodes: ReactNode[] = []
  let last = 0
  for (const match of source.matchAll(META_LINK)) {
    const index = match.index ?? 0
    if (index > last) nodes.push(source.slice(last, index))
    const href = match[2] ?? match[3]
    nodes.push(
      <a key={`${index}-${href}`} href={href} title={href} target="_blank" rel="noreferrer">
        {match[2] ? match[1] || shortLink(href) : shortLink(href)}
      </a>,
    )
    last = index + match[0].length
  }
  if (last < source.length) nodes.push(source.slice(last))
  return nodes.length > 0 ? nodes : source
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请重试'
}

const CJK_RE = /[\u3400-\u9fff]/

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 把命中的词在文本里的位置找出来：英文按整词（含空格/连字符变体），中文按子串。 */
function hitRanges(text: string, terms: string[]): [number, number][] {
  if (!text || !terms.length) return []
  const ranges: [number, number][] = []
  for (const term of terms) {
    const value = term.trim()
    if (!value) continue
    if (CJK_RE.test(value)) {
      let from = 0
      while (from <= text.length) {
        const at = text.indexOf(value, from)
        if (at < 0) break
        ranges.push([at, at + value.length])
        from = at + value.length
      }
      continue
    }
    // 单个字母/数字不参与高亮，和“字母不算命中”保持一致。
    if (value.length < 2) continue
    const pattern = escapePattern(value).replace(/\s+/g, '[-_\\s]+')
    const regex = new RegExp(`(^|[^a-z0-9])(${pattern})(?![a-z0-9])`, 'gi')
    let match: RegExpExecArray | null
    while ((match = regex.exec(text))) {
      const start = (match.index ?? 0) + (match[1]?.length ?? 0)
      const length = match[2]?.length ?? 0
      if (!length) {
        regex.lastIndex += 1
        continue
      }
      ranges.push([start, start + length])
    }
  }
  ranges.sort((left, right) => left[0] - right[0] || right[1] - left[1])
  const merged: [number, number][] = []
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

function HighlightText({ text, terms }: { text: string; terms: string[] }) {
  // 先把词表拼成稳定 key：父组件每次渲染都会新建数组，直接用它当依赖会反复重算。
  const termsKey = terms.join('###')
  const ranges = useMemo(
    () => hitRanges(text, termsKey ? termsKey.split('###') : []),
    [text, termsKey],
  )
  if (!ranges.length) return <>{text}</>
  const nodes: ReactNode[] = []
  let cursor = 0
  ranges.forEach(([start, end], index) => {
    if (start > cursor) nodes.push(text.slice(cursor, start))
    nodes.push(
      <mark className="notes-hit" key={`hit-${start}-${index}`}>
        {text.slice(start, end)}
      </mark>,
    )
    cursor = end
  })
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return <>{nodes}</>
}

/** 头部展示“中文 → 英文候选”，让用户知道为什么这些英文笔记会被召回。 */
function QueryPlan({ plan }: { plan: CatalogQueryPlan }) {
  const terms = useMemo(
    () =>
      plan.terms
        .map((item) => item.term)
        .filter((term) => term.toLowerCase() !== plan.raw.toLowerCase()),
    [plan],
  )
  if (!terms.length) return null
  return (
    <div className="notes-query-plan" title={terms.join(' · ')}>
      <IconLanguages size={12} />
      <span>
        <b>{plan.raw}</b> 已扩展为 {terms.slice(0, 8).join(' · ')}
        {terms.length > 8 ? ` 等 ${terms.length} 个词` : ''}
      </span>
    </div>
  )
}

interface Props {
  onNav: (key: NavKey) => void
  onOpenPaper?: (id: string) => void
}

export function NotesPage({ onNav, onOpenPaper }: Props) {
  const initial = new URLSearchParams(window.location.search)
  const [overview, setOverview] = useState<CatalogOverview | null>(null)

  const [conference, setConference] = useState(initial.get('conference') || '')
  const [field, setField] = useState(initial.get('field') || '')
  const [fieldLabel, setFieldLabel] = useState('')
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<CatalogItem[]>([])
  const [fieldItems, setFieldItems] = useState<FieldNote[]>([])
  const [across, setAcross] = useState<{ name: string; count: number }[]>([])
  const [themes, setThemes] = useState<FieldTheme[]>([])
  const [fieldLoading, setFieldLoading] = useState(false)
  const [matched, setMatched] = useState(0)
  const [plan, setPlan] = useState<CatalogQueryPlan | null>(null)
  const [loading, setLoading] = useState(false)
  const [detail, setDetail] = useState<NoteDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const mobile = isMobileShell()
  const bootstrapped = useRef(false)
  const [documentBusy, setDocumentBusy] = useState<'pdf' | 'md' | null>(null)
  const importLock = useRef(false)
  const [localLinks, setLocalLinks] = useState<{ noteId: string; pdf?: string; md?: string } | null>(null)
  const [importStatus, setImportStatus] = useState<{ noteId: string; text: string; kind: 'busy' | 'ok' | 'err' } | null>(null)
  const noteId = detail?.id || ''
  useEffect(() => {
    if (!noteId) return
    let disposed = false
    void (async () => {
      const result: { noteId: string; pdf?: string; md?: string } = { noteId }
      for (const type of ['pdf', 'md'] as const) {
        let id = ''
        try { id = localStorage.getItem('paperead.note-document.' + type + '.' + noteId) || '' } catch { /* access may be restricted */ }
        if (id && await hasOffline(id)) result[type] = id
      }
      if (!disposed) setLocalLinks(result)
    })()
    return () => { disposed = true }
  }, [noteId])

  const rememberLocal = (id: string, type: 'pdf' | 'md', documentId: string) => {
    try { localStorage.setItem('paperead.note-document.' + type + '.' + id, documentId) } catch { /* the document is still in IndexedDB */ }
    setLocalLinks(prev => ({ ...(prev?.noteId === id ? prev : { noteId: id }), [type]: documentId }))
  }
  const localPdfId = localLinks?.noteId === noteId ? localLinks.pdf : undefined
  const localMarkdownId = localLinks?.noteId === noteId ? localLinks.md : undefined
  const paperId = mobile ? localPdfId : detail?.paper_id
  const localLinksChecking = Boolean(noteId && localLinks?.noteId !== noteId)
  const visibleImportStatus = importStatus?.noteId === noteId ? importStatus : null
  const [settingsOpen, setSettingsOpen] = useState(false)
  // 窄屏下左右两栏折叠为抽屉，仍可展开切换领域/会议。
  const [navOpen, setNavOpen] = useState(false)
  const [confOpen, setConfOpen] = useState(false)
  const [overviewError, setOverviewError] = useState('')
  const [catalogCached,setCatalogCached]=useState(false)
  const [notice, setNotice] = useState<{ text: string; kind: 'ok' | 'err' } | null>(null)

  const notify = (text: string, kind: 'ok' | 'err' = 'ok') => {
    setNotice({ text, kind })
    window.setTimeout(() => setNotice(null), 4200)
  }

  const loadOverview = async () => {
    try {
      const data = await fetchOverview()
      setOverview(data)
      setCatalogCached(Boolean(data.discovery_cache))
      setOverviewError('')
    } catch (error) {
      setOverviewError(errorText(error))
    }
  }

  useEffect(() => {
    void loadOverview()
  }, [])

  // URL 深链只带 field 名，目录就绪后补回可读标签。
  useEffect(() => {
    if (!field || fieldLabel || !overview) return
    const card = overview.conferences.find((item) => item.name === conference)
    const found = card?.groups.flatMap((group) => group.fields).find((item) => item.name === field)
    if (found) setFieldLabel(found.label)
  }, [field, fieldLabel, overview, conference])

  // 桌面本地目录构建时才轮询。手机仅按需读取服务器的现有公开目录，不追踪服务端建索引。
  // 依赖整个 overview：构建期间 state 一直是 loading，若只依赖 state，
  // effect 不会重新排定定时器，界面就会停在某一档百分比（如 53%）。
  useEffect(() => {
    const state = overview?.status?.state
    if (mobile || !state || state === 'ready' || state === 'error' || overview?.discovery_cache) return
    const timer = window.setTimeout(() => void loadOverview(), 1500)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview, mobile])

  // 目录构建完成后自动刷新当前视图：用户不用离开/切回广场才看到新内容。
  const lastCatalogState = useRef('')
  useEffect(() => {
    const state = overview?.status?.state
    if (!state) return
    const previous = lastCatalogState.current
    lastCatalogState.current = state
    if (!mobile && previous && previous !== 'ready' && state === 'ready') {
      if (field) void loadField(0)
      else void reload(0)
    }
    // 目录状态变化才需要补刷一次；筛选变化由上面的加载 effect 负责。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview?.status?.state, mobile])

  const reload = async (offset = 0) => {
    setLoading(true)
    try {
      const result = await fetchCatalog({
        conference,
        field,
        q: query.trim(),
        limit: PAGE_SIZE,
        offset,
      })
      setMatched(result.matched)
      setPlan(result.query ?? null)
      setCatalogCached(Boolean(result.discovery_cache))
      setItems((prev) => (offset > 0 ? [...prev, ...result.items] : result.items))
      void fillDescriptions(result.items, (map) =>
        setItems((prev) =>
          prev.map((item) =>
            map[item.path] ? { ...item, description: map[item.path] } : item,
          ),
        ),
      )
    } catch (error) {
      notify(errorText(error), 'err')
    } finally {
      setLoading(false)
    }
  }

  const fillDescriptions = async (
    rows: { path: string; description?: string }[],
    apply: (map: Record<string, string>) => void,
  ) => {
    const missing = rows.filter((row) => !row.description?.trim()).map((row) => row.path)
    if (!missing.length) return
    // 后端一次最多取 30 条；整页 60 篇拆两批并发，每批仍只起一条 curl。
    const chunks: string[][] = []
    for (let index = 0; index < missing.length; index += 30) {
      chunks.push(missing.slice(index, index + 30))
    }
    try {
      const maps = await Promise.all(
        chunks.map((chunk) => fetchDescriptions(chunk).catch(() => ({}))),
      )
      apply(Object.assign({}, ...maps) as Record<string, string>)
    } catch {
      // 摘要失败不影响列表展示：无真实摘要时仅展示论文标题。
    }
  }

  const loadField = async (offset = 0) => {
    if (!conference || !field) return
    setFieldLoading(true)
    try {
      const result = await fetchFieldNotes(conference, field, 30, offset)
      setCatalogCached(Boolean(result.discovery_cache))
      setFieldItems((prev) => (offset > 0 ? [...prev, ...result.items] : result.items))
      setMatched(result.matched)
      setPlan(null)
      setAcross(result.across)
      setThemes(result.themes)
      void fillDescriptions(result.items, (map) =>
        setFieldItems((prev) =>
          prev.map((item) =>
            map[item.path] ? { ...item, description: map[item.path] } : item,
          ),
        ),
      )
    } catch (error) {
      notify(errorText(error), 'err')
    } finally {
      setFieldLoading(false)
    }
  }

  // 首次进手机广场先取分类概览，随后只加载选中的领域；不额外拉一页全站目录。
  const awaitingDefaultField = mobile && !field && !query && !bootstrapped.current && !overviewError
    && (!overview || overview.conferences.length > 0)
  useEffect(() => {
    if (awaitingDefaultField) return
    if (field) {
      void loadField(0)
      return
    }
    const timer = window.setTimeout(() => void reload(0), query ? 320 : 0)
    return () => window.clearTimeout(timer)
  }, [conference, field, query, awaitingDefaultField])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const noteId = params.get('note')
    const notePath = params.get('notePath')
    if (!noteId) return
    const request = useOfficialDiscovery() && notePath
      ? fetchOnlineNote(notePath).then(result=>result.note)
      : getNote(noteId)
    void request.then(setDetail).catch(error=>notify(errorText(error),'err'))
  }, [])

  const setFilterUrl = (conf: string, fieldName: string) => {
    const url = new URL(window.location.href)
    if (conf) url.searchParams.set('conference', conf)
    else url.searchParams.delete('conference')
    if (fieldName) url.searchParams.set('field', fieldName)
    else url.searchParams.delete('field')
    window.history.replaceState({}, '', url)
  }

  const openConference = (name: string) => {
    const card = overview?.conferences.find((item) => item.name === name)
    const first = card ? largestField(card) : null
    setQuery('')
    setItems([])
    setFieldItems([])
    setPlan(null)
    if (card && first) {
      setMatched(first.count)
      setConference(name)
      setField(first.name)
      setFieldLabel(first.label)
      setFilterUrl(name, first.name)
      return
    }
    setConference(name)
    setField('')
    setFieldLabel('')
    setFilterUrl(name, '')
  }

  const openField = (card: CatalogCard, item: CatalogFieldItem) => {
    setMatched(item.count)
    setConference(card.name)
    setField(item.name)
    setFieldLabel(item.label)
    setQuery('')
    setItems([])
    setFieldItems([])
    setPlan(null)
    setNavOpen(false)
    setConfOpen(false)
    setFilterUrl(card.name, item.name)
  }

  const switchConference = (name: string) => {
    setConference(name)
    setQuery('')
    setFieldItems([])
    setPlan(null)
    setConfOpen(false)
    setFilterUrl(name, field)
  }

  // 笔记广场不再有独立的广场首页：默认就停在「分类树 + 论文列表」领域页。
  const resetToDefault = () => {
    if (!overview?.conferences.length) return
    const card =
      overview.conferences.find((item) => item.name === conference) ?? overview.conferences[0]
    openConference(card.name)
  }

  const openSearch = () => {
    setConference('')
    setField('')
    setFieldLabel('')
    setQuery('')
    setItems([])
    setFieldItems([])
    setMatched(0)
    setPlan(null)
    setFilterUrl('', '')
  }

  // 首次进入（或深链只带会议）时补全默认落点：会议 + 最大领域。
  useEffect(() => {
    if (bootstrapped.current) return
    if (!overview || overview.conferences.length === 0) return
    bootstrapped.current = true
    const card =
      overview.conferences.find((item) => item.name === conference) ?? overview.conferences[0]
    const existing = field
      ? card.groups.flatMap((group) => group.fields).find((item) => item.name === field)
      : undefined
    const target = existing ?? largestField(card)
    setConference(card.name)
    if (target) {
      setField(target.name)
      setFieldLabel(target.label)
      setMatched(target.count)
      setFilterUrl(card.name, target.name)
    } else {
      setField('')
      setFieldLabel('')
      setFilterUrl(card.name, '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview])

  const openNote = async (item: CatalogItem) => {
    setDetailLoading(true)
    // 先切到详情页显示标题与骨架，网络回来再替换，避免点完停在列表上等待。
    setDetail({
      id: '',
      title: item.title,
      conference: item.conference,
      field: item.field,
      tags: [],
      description: '',
      source_path: item.path.replace(/^docs\//, ''),
      blocks: [],
      sections: {},
    })
    try {
      const result = await fetchOnlineNote(item.path)
      setDetail(result.note)
      const url = new URL(window.location.href)
      url.searchParams.set('note', result.note.id)
      if (useOfficialDiscovery()) url.searchParams.set('notePath', item.path)
      window.history.replaceState({}, '', url)
    } catch (error) {
      setDetail(null)
      notify(errorText(error), 'err')
    } finally {
      setDetailLoading(false)
    }
  }

  const closeNote = () => {
    setDetail(null)
    const url = new URL(window.location.href)
    url.searchParams.delete('note')
    url.searchParams.delete('notePath')
    window.history.replaceState({}, '', url)
  }

  const doRefreshCatalog = async () => {
    try {
      if (mobile || useOfficialDiscovery()) {
        await loadOverview()
        if (field) await loadField(0)
        else await reload(0)
        return
      }
      await refreshCatalog()
      // 刷新反馈只由进度条承担：不再额外弹黄色提示条。
      setOverview((prev) => (prev ? { ...prev, status: { ...prev.status, state: 'loading' } } : prev))
    } catch (error) {
      notify(errorText(error), 'err')
    }
  }

  const doImportPaper = async () => {
    if (!detail?.id || detailLoading || importLock.current) return
    const id = detail.id
    importLock.current = true
    setDocumentBusy('pdf')
    setImportStatus({ noteId: id, kind: 'busy', text: '正在获取论文 PDF，可能需要一些时间…' })
    try {
      if (mobile) {
        let lastUpdate = 0
        const pdf = await fetchNotePdf(id, detail.source_path, (received, total) => {
          const now = Date.now()
          if (now - lastUpdate < 300 && received !== total) return
          lastUpdate = now
          const progress = total > 0 ? Math.min(100, Math.floor(received / total * 100)) + '%' : (received / 1048576).toFixed(1) + ' MB'
          setImportStatus({ noteId: id, kind: 'busy', text: '正在下载原论文 · ' + progress })
        })
        setImportStatus({ noteId: id, kind: 'busy', text: '正在验证 PDF 并保存到本机文献库…' })
        const item = await importLocalPdf(new File([pdf], noteDocumentFilename(detail.title, 'pdf'), { type: 'application/pdf' }))
        rememberLocal(id, 'pdf', item.id)
        setImportStatus({ noteId: id, kind: 'ok', text: 'PDF 已保存到本机文献库，可离线阅读。' })
      } else {
        const result = await importNotePaper(id)
        if (!result.paper?.id) throw new Error('服务器未返回入库后的论文编号，请重试')
        setDetail(prev => prev?.id === id ? { ...prev, paper_id: result.paper.id } : prev)
        setImportStatus({ noteId: id, kind: 'ok', text: result.created
          ? 'PDF 已加入文献库，正在后台解析，可立即打开原文。'
          : '这篇论文已在文献库中，已直接关联。' })
      }
    } catch (error) {
      setImportStatus({ noteId: id, kind: 'err', text: 'PDF 导入失败：' + errorText(error) })
    } finally {
      importLock.current = false
      setDocumentBusy(null)
    }
  }

  const doImportMarkdown = async () => {
    if (!detail?.id || detailLoading || importLock.current) return
    const id = detail.id
    importLock.current = true
    setDocumentBusy('md')
    setImportStatus({ noteId: id, kind: 'busy', text: '正在保存当前笔记 Markdown…' })
    try {
      const body = blocksToMarkdown(detail.blocks)
      if (!body.trim()) throw new Error('笔记正文为空')
      const raw = /^#\s/.test(body.trimStart()) ? body : `# ${detail.title}\n\n${body}`
      const item = await importLocalMarkdown(new File([raw], noteDocumentFilename(detail.title, 'md'), { type: 'text/markdown' }))
      rememberLocal(id, 'md', item.id)
      setImportStatus({ noteId: id, kind: 'ok', text: 'Markdown 笔记已保存到本机文献库，可直接阅读。' })
    } catch (error) {
      setImportStatus({ noteId: id, kind: 'err', text: 'Markdown 导入失败：' + errorText(error) })
    } finally {
      importLock.current = false
      setDocumentBusy(null)
    }
  }

  const openImported = async (id: string, type: 'pdf' | 'md') => {
    if (!detail?.id) return
    if ((mobile || type === 'md') && !await hasOffline(id)) {
      setLocalLinks(prev => prev?.noteId === detail.id ? { ...prev, [type]: undefined } : prev)
      setImportStatus({ noteId: detail.id, kind: 'err', text: '文献已从本机删除，请重新导入。' })
      return
    }
    if (onOpenPaper) onOpenPaper(id)
    else onNav('library')
  }

  const activeCard = useMemo(
    () => overview?.conferences.find((item) => item.name === conference) ?? null,
    [overview, conference],
  )

  // 右侧会议栏：目标会议有当前领域就原地切会议；没有就落到最接近的领域。
  const jumpToConference = (name: string) => {
    if (!name || name === conference) return
    const target = overview?.conferences.find((item) => item.name === name)
    if (!target) return
    const sameField = target.groups
      .flatMap((group) => group.fields)
      .find((item) => item.name === field)
    if (sameField) {
      switchConference(name)
      return
    }
    const currentGroup = activeCard?.groups.find((group) =>
      group.fields.some((item) => item.name === field),
    )
    const next = relatedFieldOf(target, field, fieldLabel, currentGroup?.name)
    if (next) {
      openField(target, next)
      return
    }
    switchConference(name)
  }

  const noteMeta = useMemo(() => splitNoteMeta(detail?.blocks ?? []), [detail])

  // 标题里高亮本次实际命中的英文候选；摘要里补上查询的中文原词。
  const queryTerms = useMemo(() => plan?.concepts ?? [], [plan])
  const termsFor = (item: CatalogItem) =>
    Array.from(new Set([...(item.hits ?? []), ...queryTerms]))

  // 页头已经显示标题，正文里解析出的 title 块不再重复渲染。
  const noteBody = useMemo(
    () => blocksToMarkdown(noteMeta.rest.filter((block) => block.kind !== 'title')),
    [noteMeta],
  )

  const heading = useMemo(() => {
    if (query.trim()) return `“${query.trim()}” 的搜索结果`
    if (field) return `${conference} · ${fieldLabel || field}`
    return conference || '全部笔记'
  }, [query, field, fieldLabel, conference])

  const state = overview?.status?.state
  const catalogPercent = Math.max(0, Math.min(100, overview?.status?.percent ?? 0))
  const phase = overview?.status?.phase || ''
  const catalogPhaseText =
    phase === 'fetching'
      ? '正在获取笔记目录'
      : phase === 'indexing'
        ? '正在建立检索索引'
        : overview?.total
          ? '正在更新笔记目录'
          : '正在构建笔记目录'
  const busyState = state === 'loading' || state === 'idle'

  // 目录构建进度与失败提示：领域页与搜索结果页共用，不再有独立首页承载。
  // 手机只显示真实内容加载/网络失败，不展示服务器的目录构建、同步百分比。
  const catalogStatus = mobile ? (
    !overviewError && !overview?.total && (state === 'error' || busyState) ? (
      <div className="notes-state notes-state-error" role="status">
        公开笔记暂时无法读取，请稍后刷新。
      </div>
    ) : null
  ) : (
    <>
      {busyState && (
        <div className="notes-state notes-building" role="status" aria-live="polite">
          <span className="notes-building-text">
            {catalogPhaseText}
            {overview?.total ? `（已有 ${overview.total} 篇）` : ''}
            {catalogPercent > 0 ? ` · ${catalogPercent}%` : ''}
          </span>
          {catalogPercent > 0 && (
            <div
              className="notes-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={catalogPercent}
            >
              <span style={{ width: `${catalogPercent}%` }} />
            </div>
          )}
        </div>
      )}
      {state === 'error' && (
        <div className="notes-state notes-state-error">
          目录暂时不可用：{overview?.status?.error || '请检查网络'}
        </div>
      )}
      {state === 'ready' && overview?.status?.error && (
        <div className="notes-state notes-state-error">
          目录更新失败，正在使用上次缓存：{overview.status.error}
        </div>
      )}
      {overviewError && (
        <div className="notes-state notes-state-error">目录加载失败：{overviewError}</div>
      )}
    </>
  )

  return (
    <div className="library workspace-glass workspace-notes">
      <Sidebar
        active="notes"
        settingsOpen={settingsOpen}
        onNav={key => {
          if (settingsOpen) {
            setSettingsOpen(false)
          }
          if (key !== 'notes' || !settingsOpen) onNav(key)
        }}
        onSettings={() => setSettingsOpen(true)}
      />

      <main className="library-main">
        {mobile && !detail && (overviewError || catalogCached || overview?.discovery_cache) && (
          <div className="public-discovery-notice" role="status">
            <span>{overviewError || '当前网络不可用，正在展示已缓存的公开笔记'}</span>
            <button type="button" onClick={()=>void doRefreshCatalog()}>重试</button>
          </div>
        )}
        {detail ? (
          <div className="notes-reading">
            <header className="library-head">
              <div className="library-title">
                <button className="notes-icon-btn" onClick={closeNote} title="返回论文列表">
                  <IconBack />
                </button>
                <h1>{detail.title}</h1>
              </div>
              <div className="notes-actions">
                <span className="notes-source">
                  {detail.conference || '未标注会议'} · {detail.field}
                </span>
              </div>
            </header>
            {detail.discovery_cache && <div className="public-discovery-notice" role="status">已缓存的公开笔记，可离线阅读</div>}
            <div className="note-import-panel" aria-label="导入当前论文或笔记">
              <div className="note-import-actions">
                <button type="button" className="note-import-button" data-note-import="pdf"
                  disabled={!noteId || detailLoading || Boolean(documentBusy) || (mobile && localLinksChecking)}
                  onClick={() => paperId ? void openImported(paperId, 'pdf') : void doImportPaper()}>
                  {documentBusy === 'pdf' ? <IconLoader className="notes-spin" /> : paperId ? <IconBook /> : <IconPdf />}
                  <span>{documentBusy === 'pdf' ? '正在导入 PDF…' : paperId ? '打开 PDF' : '导入 PDF 到文献库'}</span>
                </button>
                <button type="button" className="note-import-button secondary" data-note-import="md"
                  disabled={!noteId || detailLoading || Boolean(documentBusy) || localLinksChecking || !detail.blocks.length}
                  onClick={() => localMarkdownId ? void openImported(localMarkdownId, 'md') : void doImportMarkdown()}>
                  {documentBusy === 'md' ? <IconLoader className="notes-spin" /> : <IconFileText />}
                  <span>{documentBusy === 'md' ? '正在导入 Markdown…' : localMarkdownId ? '打开 Markdown' : '导入 Markdown'}</span>
                </button>
              </div>
              {visibleImportStatus && <div className="note-import-status" data-kind={visibleImportStatus.kind}
                role={visibleImportStatus.kind === 'err' ? 'alert' : 'status'} aria-live="polite">
                <span>{visibleImportStatus.text}</span>
                {visibleImportStatus.kind === 'ok' && <button type="button" className="note-import-library" onClick={() => onNav('library')}>查看文献库</button>}
              </div>}
            </div>
            <p className="notes-license">
              内容来源 {detail.origin || 'paper-notes'}，许可 {detail.license || 'CC BY-NC-SA 4.0'}
            </p>
            {noteMeta.meta.length > 0 && (
              <dl className="notes-meta">
                {noteMeta.meta.map((item: NoteMetaItem) => {
                  const MetaIcon = metaIcon(item.label)
                  const kind = metaKind(item.label)
                  return (
                    <div
                      className="notes-meta-row"
                      data-kind={kind}
                      key={`${item.label}:${item.value}`}
                    >
                      <dt title={item.label} aria-label={item.label}>
                        <MetaIcon size={13} />
                      </dt>
                      <dd>{renderMetaValue(item.value, kind)}</dd>
                    </div>
                  )
                })}
              </dl>
            )}
            <div className="notes-detail">
              {detail.blocks.length === 0 && detailLoading ? (
                <div className="notes-state"><IconLoader size={13} className="notes-spin" />正在加载笔记正文…</div>
              ) : (
                <Markdown text={noteBody} breaks={false} />
              )}
            </div>
          </div>
        ) : !overview && !overviewError ? (
          <div className="notes-boot">
            <div className="notes-state notes-building" role="status" aria-live="polite">
              <span className="notes-building-text">{mobile ? '正在加载公开笔记…' : '正在加载笔记目录…'}</span>
            </div>
          </div>
        ) : field && activeCard ? (
          <div className="notes-field" data-nav-open={navOpen} data-conf-open={confOpen}>
            <aside className="notes-nav" aria-label="领域目录">
              <button
                className="notes-nav-back"
                onClick={resetToDefault}
                title={`回到 ${conference || '当前会议'} 默认领域`}
              >
                <IconBack />
                <span>{conference}</span>
              </button>
              {activeCard.groups.map((group) => {
                const GroupIcon = groupIcon(group.name)
                return (
                <section key={group.name} className="notes-nav-group">
                  <h4>
                    <GroupIcon size={12} />
                    {group.name}
                  </h4>
                  {group.fields.map((item) => (
                    <button
                      key={item.name}
                      className="notes-nav-item"
                      data-active={item.name === field}
                      onClick={() => openField(activeCard, item)}
                    >
                      <span>{item.label}</span>
                      <em>{item.count}</em>
                    </button>
                  ))}
                </section>
                )
              })}
            </aside>

            <section className="notes-field-main">
              <header className="notes-field-head">
                <div className="notes-field-title">
                  <h1>{fieldLabel || field}</h1>
                  <span>
                    {conference} · {matched.toLocaleString()} 篇论文解读
                  </span>
                </div>
                <div className="notes-field-actions">
                  <button
                    className="notes-icon-btn notes-nav-toggle"
                    title="领域目录"
                    aria-label="领域目录"
                    aria-expanded={navOpen}
                    onClick={() => { setConfOpen(false); setNavOpen((value) => !value) }}
                  >
                    <IconLayers />
                  </button>
                  <button
                    className="notes-icon-btn notes-conferences-toggle"
                    title="切换会议"
                    aria-label="切换会议"
                    aria-expanded={confOpen}
                    onClick={() => { setNavOpen(false); setConfOpen((value) => !value) }}
                  >
                    <IconCalendarDays />
                  </button>
                  <button className="notes-icon-btn" title="搜索笔记" onClick={openSearch}>
                    <IconSearch />
                  </button>
                  <button
                    className="notes-icon-btn"
                    title={mobile ? "刷新" : "刷新目录"}
                    aria-label={mobile ? "刷新" : "刷新目录"}
                    onClick={() => void doRefreshCatalog()}
                  >
                    <IconRefresh />
                  </button>
                </div>
              </header>

              {catalogStatus}

              {across.length > 1 && (
                <div className="notes-across notes-across-inline">
                  <span className="notes-across-label"><IconGlobe size={12} />同领域跨会议</span>
                  {across
                    .filter((item) => item.name !== conference)
                    .map((item) => (
                      <button key={item.name} onClick={() => switchConference(item.name)}>
                        {item.name} ({item.count})
                      </button>
                    ))}
                </div>
              )}

              {themes.length > 0 && (
                <div className="notes-themes">
                  <span className="notes-across-label"><IconHash size={12} />高频主题</span>
                  {themes.map((theme) => (
                    <span key={theme.word}>
                      {theme.word} ×{theme.count}
                    </span>
                  ))}
                </div>
              )}

              {notice && <div className={'library-notice ' + notice.kind}>{notice.text}</div>}
              {detailLoading && <div className="notes-state">正在加载笔记…</div>}

              {fieldItems.length === 0 && !fieldLoading ? (
                <div className="library-empty notes-empty"><IconInbox size={18} />该领域还没有可浏览的笔记。</div>
              ) : (
                <div className="notes-paper-list">
                  {fieldItems.map((item) => (
                    <article key={item.path} className="notes-paper">
                      <button className="notes-paper-title" onClick={() => void openNote(item)}>
                        <IconFileText size={13} />
                        <span>{item.title}</span>
                      </button>
                      {item.description?.trim() && (
                        <p className="notes-paper-preview">{item.description.trim()}</p>
                      )}
                    </article>
                  ))}
                </div>
              )}

              {fieldItems.length < matched && (
                <div className="notes-more">
                  <button
                    className="notes-icon-btn"
                    title="加载更多"
                    disabled={fieldLoading}
                    onClick={() => void loadField(fieldItems.length)}
                  >
                    <IconChevronDown />
                  </button>
                </div>
              )}

              {fieldLoading && fieldItems.length === 0 && (
                <div className="library-empty notes-empty"><IconLoader size={15} className="notes-spin" />正在加载论文摘要…</div>
              )}
            </section>

            <aside className="notes-conferences" aria-label="切换会议">
              <h4 className="notes-conferences-head">
                <IconCalendarDays size={12} />
                <span>会议</span>
              </h4>
              {overview?.conferences.map((card) => {
                const ConfIcon = conferenceIcon(card.name)
                const owned = card.groups
                  .flatMap((group) => group.fields)
                  .find((item) => item.name === field)
                return (
                  <button
                    key={card.name}
                    className="notes-conferences-item"
                    data-active={card.name === conference}
                    title={
                      card.name === conference
                        ? `${card.name} · 当前会议 · ${owned?.count ?? card.count} 篇`
                        : owned
                          ? `${card.name} · 同领域 ${owned.count} 篇`
                          : `${card.name} · 无此领域，切换到最接近的领域`
                    }
                    onClick={() => jumpToConference(card.name)}
                  >
                    <ConfIcon size={13} />
                    <span className="notes-conferences-name">{card.name}</span>
                    {owned && <IconGlobe size={11} className="notes-conferences-same" />}
                    <em>{owned?.count ?? card.count}</em>
                  </button>
                )
              })}
            </aside>

            {(navOpen || confOpen) && (
              <div
                className="notes-drawer-mask"
                onClick={() => {
                  setNavOpen(false)
                  setConfOpen(false)
                }}
              />
            )}
          </div>
        ) : (
          <>
            <header className="notes-list-head">
              <button className="notes-icon-btn" title="返回领域页" onClick={resetToDefault}>
                <IconBack />
              </button>
              <div className="notes-list-title">
                <h1>{heading}</h1>
                <span>{matched.toLocaleString()} 篇</span>
              </div>
              <button
                className="notes-icon-btn"
                title="刷新"
                onClick={() => void reload(0)}
              >
                <IconRefresh />
              </button>
            </header>

            {catalogStatus}

            <div className="notes-search">
              <IconSearch />
              <input
                value={query}
                placeholder="搜索全部笔记（支持中文）"
                onChange={(event) => setQuery(event.target.value)}
              />
              {query && (
                <button className="notes-icon-btn" title="清除搜索" onClick={() => setQuery('')}>
                  <IconClose />
                </button>
              )}
            </div>

            {plan && <QueryPlan plan={plan} />}

            {notice && <div className={'library-notice ' + notice.kind}>{notice.text}</div>}
            {detailLoading && <div className="notes-state">正在加载笔记…</div>}

            {items.length === 0 && !loading ? (
              <div className="library-empty notes-empty"><IconInbox size={18} />没有匹配的笔记。</div>
            ) : (
              <div className="notes-paper-list">
                {items.map((item) => (
                  <article key={item.path} className="notes-paper">
                    <button
                      className="notes-paper-title"
                      onClick={() => void openNote(item)}
                      title={item.title}
                    >
                      <IconFileText size={13} />
                      <span>
                        <HighlightText text={item.title} terms={termsFor(item)} />
                      </span>
                      <em className="notes-paper-tag">
                        <HighlightText
                          text={`${item.conference} · ${item.label || item.field}`}
                          terms={termsFor(item)}
                        />
                      </em>
                    </button>
                    {item.description?.trim() && (
                      <p className="notes-paper-preview">
                        <HighlightText text={item.description.trim()} terms={termsFor(item)} />
                      </p>
                    )}
                  </article>
                ))}
              </div>
            )}

            {items.length < matched && (
              <div className="notes-more">
                <button
                  className="notes-icon-btn"
                  title="加载更多"
                  disabled={loading}
                  onClick={() => void reload(items.length)}
                >
                  <IconChevronDown />
                </button>
              </div>
            )}

            {loading && items.length === 0 && <div className="library-empty notes-empty"><IconLoader size={15} className="notes-spin" />正在加载…</div>}
          </>
        )}
      </main>

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onLibraryChanged={() => undefined}
      />
    </div>
  )
}