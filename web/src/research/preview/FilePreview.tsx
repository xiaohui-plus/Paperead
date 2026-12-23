import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { IconClose, IconDownload } from '../../components/icons'
import { FileTypeIcon } from '../../components/fileTypeIcons'
import { Markdown } from '../../components/Markdown'
import {
  formatSize,
  researchApi,
  type ProjectFile,
} from '../../lib/researchApi'
import { SpreadsheetPreview } from './SpreadsheetPreview'
import { CodeFilePreview } from './CodeFilePreview'
import { detectKind, KIND_LABEL, type PreviewKind } from './filePreviewKind'
import { RichFilePreview, PagedFilePreview, ArchiveFilePreview, NotebookFilePreview, NativeMediaPreview } from './ExtendedFilePreview'
import { fetchPreviewText } from './previewText'
import './continuous-file-preview.css'

// pdf.js 体积较大，只有真正打开 PDF 时才加载。
const PdfViewer = lazy(() =>
  import('./PdfViewer').then((module) => ({ default: module.PdfViewer })),
)
// PPT 预览依赖解析库 + echarts，同样按需加载。
const PptxPreview = lazy(() =>
  import('./PptxPreview').then((module) => ({ default: module.PptxPreview })),
)
// Word 预览用 docx-preview，只在打开 .docx 时加载。
const DocxPreview = lazy(() =>
  import('./DocxPreview').then((module) => ({ default: module.DocxPreview })),
)

/** 读取纯文本内容（Markdown / CSV / 代码共用）。 */
function useFileText(url: string, enabled: boolean) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(enabled)

  useEffect(() => {
    if (!enabled) return
    let alive = true
    setLoading(true)
    setError(null)
    setText('')
    const controller = new AbortController()
    fetchPreviewText(url, controller.signal)
      .then((value) => {
        if (alive) setText(value)
      })
      .catch((loadError: unknown) => {
        if (alive) {
          setError(loadError instanceof Error ? loadError.message : '读取失败')
        }
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
      controller.abort()
    }
  }, [url, enabled])

  return { text, error, loading }
}

/**
 * SVG 走文本 + Blob URL 渲染：不依赖服务端返回的 Content-Type。
 * Windows 上 .svg 的 MIME 可能被登记成 image/svg（缺 +xml），
 * 浏览器对 <img> 的 MIME 严格校验后会直接不渲染。
 */
function SvgPreview({ url, name }: { url: string; name: string }) {
  const [src, setSrc] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    let objectUrl = ''
    setSrc('')
    setError(null)
    fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`读取失败（HTTP ${response.status}）`)
        return response.text()
      })
      .then((text) => {
        if (!alive) return
        objectUrl = URL.createObjectURL(
          new Blob([text], { type: 'image/svg+xml' }),
        )
        setSrc(objectUrl)
      })
      .catch((loadError: unknown) => {
        if (alive) {
          setError(loadError instanceof Error ? loadError.message : '读取失败')
        }
      })
    return () => {
      alive = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url])

  if (error) return <p className="project-preview-note">{error}</p>
  if (!src) return <p className="project-preview-note">正在读取图片…</p>
  return (
    <div className="project-preview-image-wrap">
      <img src={src} alt={name} className="project-preview-image" />
    </div>
  )
}

/** 代码 / 纯文本：等宽字体 + 行号。 */
function PreviewBody({
  url,
  name,
  kind,
}: {
  url: string
  name: string
  kind: PreviewKind
}) {
  const needsText = kind === 'markdown' || kind === 'code'
  const { text, error, loading } = useFileText(url, needsText)

  if (kind === 'svg') {
    return <SvgPreview url={url} name={name} />
  }
  if (kind === 'image' || kind === 'audio' || kind === 'video') return <NativeMediaPreview key={url} url={url} name={name} kind={kind}/>
  if (kind === 'rich') return <RichFilePreview key={url} url={url} name={name}/>
  if (kind === 'book' || kind === 'raster') return <PagedFilePreview key={url} url={url} name={name} kind={kind}/>
  if (kind === 'archive') return <ArchiveFilePreview key={url} url={url} name={name}/>
  if (kind === 'notebook') return <NotebookFilePreview key={url} url={url} name={name}/>
  if (kind === 'pdf') {
    return (
      <Suspense fallback={<p className="project-preview-note">正在加载 PDF 组件…</p>}>
        <PdfViewer url={url} title={name} />
      </Suspense>
    )
  }
  if (kind === 'pptx') {
    return (
      <Suspense fallback={<p className="project-preview-note">正在加载 PPT 组件…</p>}>
        <PptxPreview url={url} name={name} />
      </Suspense>
    )
  }
  if (kind === 'docx') {
    return (
      <Suspense fallback={<p className="project-preview-note">正在加载 Word 组件…</p>}>
        <DocxPreview url={url} name={name} />
      </Suspense>
    )
  }
  if (kind === 'csv' || kind === 'sheet') {
    return <SpreadsheetPreview url={url} name={name} kind={kind} />
  }
  if (kind === 'markdown') {
    if (error) return <p className="project-preview-note">{error}</p>
    if (loading) return <p className="project-preview-note">正在读取文件…</p>
    return (
      <div className="project-preview-markdown">
        <Markdown text={text} />
      </div>
    )
  }
  if (kind === 'code') {
    if (error) return <p className="project-preview-note">{error}</p>
    if (loading) return <p className="project-preview-note">正在读取文件…</p>
    return <CodeFilePreview key={url} text={text} name={name} />
  }
  return (
    <div className="project-preview-note">
      {/\.(doc|ppt|pps|wps|pages|key|numbers)$/i.test(name) ? '旧版或专有办公格式请先转换为 DOCX/PPTX/XLSX/PDF，或' : '此格式暂不支持内嵌预览，请'}
      <a href={url} download={name}>
        下载文件
      </a>
      。
    </div>
  )
}

interface Props {
  projectId: string
  file: ProjectFile
  onClose: () => void
  hideHeader?: boolean
}

/** 文件预览：按类型分派到图片 / PDF / Markdown / 表格 / 音视频 / 代码预览器。 */
export function FilePreview({ projectId, file, onClose, hideHeader = false }: Props) {
  const url = researchApi.fileContentUrl(projectId, file.id)
  const kind = detectKind(file)
  const rootRef = useRef<HTMLDivElement>(null)

  // 切换文件时回到顶部：PDF / Word 由整块面板滚动，否则会停在上一篇的位置。
  useEffect(() => {
    rootRef.current?.scrollTo({ top: 0 })
  }, [url])

  return (
    <div className="project-preview" data-kind={kind} ref={rootRef}>
      {!hideHeader && <header className="project-preview-head">
        <div className="project-preview-heading">
          <FileTypeIcon name={file.name} mime={file.mime} />
          <div>
            <h2>{file.name}</h2>
            <span>
              {file.path}
              {file.size ? ` · ${formatSize(file.size)}` : ''} · {KIND_LABEL[kind]}
            </span>
          </div>
        </div>
        <div className="project-preview-actions">
          <a className="icon-btn" href={url} download={file.name} title="下载">
            <IconDownload />
          </a>
          <button className="icon-btn" title="关闭预览" onClick={onClose}>
            <IconClose />
          </button>
        </div>
      </header>}

      <div className="project-preview-body" data-kind={kind}>
        <PreviewBody url={url} name={file.name} kind={kind} />
      </div>
    </div>
  )
}

export interface LocalPreviewFile {
  name: string
  path: string
  size: number
  mime?: string
}

interface LocalProps {
  url: string
  file: LocalPreviewFile
  onClose: () => void
  hideHeader?: boolean
}

/** 工作文件夹里的真实文件：与项目文件预览共用同一套渲染器。 */
export function LocalFilePreview({ url, file, onClose, hideHeader = false }: LocalProps) {
  const kind = detectKind(file)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    rootRef.current?.scrollTo({ top: 0 })
  }, [url])

  return (
    <div className="project-preview" data-kind={kind} ref={rootRef}>
      {!hideHeader && <header className="project-preview-head">
        <div className="project-preview-heading">
          <FileTypeIcon name={file.name} mime={file.mime} />
          <div>
            <h2>{file.name}</h2>
            <span>
              {file.path}
              {file.size ? ` · ${formatSize(file.size)}` : ''} · {KIND_LABEL[kind]}
            </span>
          </div>
        </div>
        <div className="project-preview-actions">
          <a className="icon-btn" href={url} download={file.name} title="下载">
            <IconDownload />
          </a>
          <button className="icon-btn" title="关闭预览" onClick={onClose}>
            <IconClose />
          </button>
        </div>
      </header>}

      <div className="project-preview-body" data-kind={kind}>
        <PreviewBody url={url} name={file.name} kind={kind} />
      </div>
    </div>
  )
}