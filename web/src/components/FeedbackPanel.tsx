import { useEffect, useRef, useState } from 'react'
import {
  clearFeedbackToken,
  getFeedbackStatus,
  getOfficialFeedbackStatus,
  submitOfficialFeedback,
  FEEDBACK_ISSUES_PAGE,
  saveFeedbackToken,
  submitFeedback,
  type FeedbackResult,
  type QueuedFeedbackResult,
  type FeedbackStatus,
  type OfficialFeedbackStatus,
} from '../lib/feedback'
import { IconClose, IconImage, IconSend } from './icons'

const MAX_IMAGES = 6
const MAX_BYTES = 8 * 1024 * 1024
const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const TOKEN_PAGE = 'https://gitee.com/profile/personal_access_tokens'

// Mobile browser previews over LAN HTTP do not always expose crypto.randomUUID.
function feedbackRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('')
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-')
}

interface DraftImage {
  id: string
  name: string
  type: string
  size: number
  data: string
  url: string
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '提交失败，请稍后重试'
}

function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`
  return `${bytes}B`
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

/** 设置 → 问题反馈：提交标题、描述与截图到 Gitee Issue。 */
export function FeedbackPanel() {
  const [status, setStatus] = useState<FeedbackStatus | null>(null)
  const [official, setOfficial] = useState<OfficialFeedbackStatus | null>(null)
  const [officialLoading, setOfficialLoading] = useState(true)
  const [channel, setChannel] = useState<'official' | 'personal'>('official')
  const [statusError, setStatusError] = useState('')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [images, setImages] = useState<DraftImage[]>([])
  const [dragging, setDragging] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [result, setResult] = useState<FeedbackResult | QueuedFeedbackResult | null>(null)
  const [token, setToken] = useState('')
  const [savingToken, setSavingToken] = useState(false)
  const [tokenError, setTokenError] = useState('')
  const requestRef = useRef<{ key: string; id: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const imagesRef = useRef<DraftImage[]>([])

  useEffect(() => {
    imagesRef.current = images
  }, [images])

  useEffect(() => {
    return () => {
      imagesRef.current.forEach((item) => URL.revokeObjectURL(item.url))
    }
  }, [])

  const loadStatus = async () => {
    setStatusError('')
    try {
      setStatus(await getFeedbackStatus())
    } catch (loadError) {
      setStatusError(errorText(loadError))
    }
  }

  const loadOfficial = async () => {
    setOfficialLoading(true)
    try { setOfficial(await getOfficialFeedbackStatus()) }
    catch { setOfficial(null) }
    finally { setOfficialLoading(false) }
  }
  useEffect(() => {
    void loadStatus()
    void loadOfficial()
  }, [])

  const addFiles = async (files: File[]) => {
    if (sending || !files.length) return
    setError('')
    setNotice('')
    const accepted: File[] = []
    let slots = MAX_IMAGES - imagesRef.current.length
    for (const file of files) {
      if (!ALLOWED_TYPES.includes(file.type)) {
        setError(`「${file.name || '图片'}」格式不支持，请使用 PNG / JPG / GIF / WebP`)
        continue
      }
      if (file.size > MAX_BYTES) {
        setError(`「${file.name || '图片'}」有 ${sizeText(file.size)}，单张不能超过 8MB`)
        continue
      }
      if (slots <= 0) {
        setError(`最多上传 ${MAX_IMAGES} 张图片`)
        break
      }
      accepted.push(file)
      slots -= 1
    }
    if (!accepted.length) return

    const next: DraftImage[] = []
    for (const file of accepted) {
      try {
        const data = await readAsDataUrl(file)
        next.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name || '截图',
          type: file.type,
          size: file.size,
          data,
          url: URL.createObjectURL(file),
        })
      } catch (readError) {
        setError(errorText(readError))
      }
    }
    if (next.length) setImages((prev) => [...prev, ...next].slice(0, MAX_IMAGES))
  }

  const removeImage = (id: string) => {
    setImages((prev) => {
      const target = prev.find((item) => item.id === id)
      if (target) URL.revokeObjectURL(target.url)
      return prev.filter((item) => item.id !== id)
    })
  }

  const onPaste = (event: React.ClipboardEvent) => {
    const files = Array.from(event.clipboardData.files || []).filter((file) =>
      file.type.startsWith('image/'),
    )
    if (!files.length) return
    event.preventDefault()
    const text = event.clipboardData.getData('text/plain')
    if (text) setBody((prev) => (prev ? `${prev}\n${text}` : text))
    void addFiles(files)
  }

  const submit = async () => {
    if (sending) return
    if (!title.trim()) {
      setError('请先填写问题标题')
      titleRef.current?.focus()
      return
    }
    if (channel === 'official' && images.reduce((sum, item) => sum + item.size, 0) > (official?.max_total_image_bytes ?? 12 * 1024 * 1024)) {
      setError('官方通道截图总大小不能超过 12MB，请减少截图后重试。'); return
    }
    setSending(true)
    setError('')
    setNotice('')
    setResult(null)
    try {
      const payload = {
        title: title.trim(),
        body: body.trim(),
        images: images.map(({ name, type, data }) => ({ name, type, data })),
      }
      const key = JSON.stringify([payload.title, payload.body, images.map(x => x.id)])
      if (!requestRef.current || requestRef.current.key !== key) requestRef.current = {key, id: feedbackRequestId()}
      const created = await (channel === 'official' ? submitOfficialFeedback(payload, requestRef.current.id) : submitFeedback(payload))
      requestRef.current = null
      setResult(created)
      imagesRef.current.forEach((item) => URL.revokeObjectURL(item.url))
      setImages([])
      setTitle('')
      setBody('')
    } catch (submitError) {
      setError(errorText(submitError))
    } finally {
      setSending(false)
    }
  }

  const copyAndOpen = async () => {
    const text = [
      title.trim() ? `# ${title.trim()}` : '',
      body.trim(),
      images.length ? `（另有 ${images.length} 张截图，请在网页里手动拖入）` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
    try {
      await navigator.clipboard.writeText(text)
      setNotice('内容已复制，打开 Gitee 后直接粘贴即可。')
    } catch {
      setNotice('复制失败，请手动选中文本复制。')
    }
  }

  const saveToken = async () => {
    if (savingToken) return
    setSavingToken(true)
    setTokenError('')
    try {
      const next = await saveFeedbackToken(token.trim())
      setStatus(next)
      setToken('')
      setNotice('个人账号已连接，之后可以选择使用自己的账号提交。')
    } catch (saveError) {
      setTokenError(errorText(saveError))
    } finally {
      setSavingToken(false)
    }
  }

  const dropToken = async () => {
    setTokenError('')
    try {
      setStatus(await clearFeedbackToken())
      setNotice('已断开个人账号，官方反馈通道不受影响。')
    } catch (clearError) {
      setTokenError(errorText(clearError))
    }
  }

  // Never interpret a legacy local status for an embedded/shared credential as a personal account.
  const personalConnected = status?.configured === true && status.source === 'user'
  const configured = channel === 'official' ? official?.available === true : personalConnected
  const hint = error ? (
    <span className="feedback-hint is-error">{error}</span>
  ) : notice ? (
    <span className="feedback-hint is-ok">{notice}</span>
  ) : (
    <span className="feedback-hint">
      {channel === 'official' ? (officialLoading ? '正在检查官方反馈通道…' : configured ? '反馈将由官方渠道代为发布到公开 Gitee Issue。' : '官方通道暂不可用，可选择个人账号或网页提交。') :
        configured ? '以你自己的 Gitee 账号发布；普通用户上传截图可能需要在 Gitee 网页操作。' : '可在 Gitee 网页登录提交，或连接个人账号后直接在应用内提交。'}
    </span>
  )
  const selectChannel = (next: 'official' | 'personal') => {
    if (sending) return
    setChannel(next); setError(''); setNotice(''); setToken(''); setTokenError('')
  }

  return (
    <div className="modal-body feedback-panel" onPaste={onPaste}>
      <section className="reading-card">
        <div className="reading-card-head">
          <div>
            <h3>问题反馈</h3>
            <p>只提交你填写的标题、描述与截图，不会附带论文内容、密钥或日志。</p>
          </div>
        </div>
        <div className="feedback-channel-picker" role="group" aria-label="选择反馈身份">
          <button type="button" data-feedback-channel="official" data-active={channel === 'official'} aria-pressed={channel === 'official'} disabled={sending} onClick={() => selectChannel('official')}>
            <b>官方代提交</b><small>{officialLoading ? '检查中…' : official?.available ? '无需登录 · 由官方反馈渠道代为发布' : '无需登录 · 暂不可用'}</small>
          </button>
          <button type="button" data-feedback-channel="personal" data-active={channel === 'personal'} aria-pressed={channel === 'personal'} disabled={sending} onClick={() => selectChannel('personal')}>
            <b>我的 Gitee 账号</b><small>{personalConnected ? '已连接 · 以自己的账号发布' : '登录网页或连接个人账号'}</small>
          </button>
        </div>
        <p className="feedback-privacy-note">反馈及所附截图将公开发布，请勿包含密钥、个人隐私或未公开论文内容。</p>
        {channel === 'official' && !officialLoading && !official?.available && <button type="button" className="feedback-link feedback-recheck" onClick={() => void loadOfficial()}>重新检查官方通道</button>}

        <div
          className="feedback-composer"
          data-active={dragging}
          onDragOver={(event) => {
            if (!Array.from(event.dataTransfer.types).includes('Files')) return
            event.preventDefault()
            event.stopPropagation()
            event.dataTransfer.dropEffect = sending ? 'none' : 'copy'
            if (!sending) setDragging(true)
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
          }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return
            event.preventDefault()
            event.stopPropagation()
            setDragging(false)
            if (!sending) void addFiles(Array.from(event.dataTransfer.files))
          }}
        >
          <input
            ref={titleRef}
            className="feedback-title"
            aria-label="反馈标题"
            value={title}
            maxLength={120}
            placeholder="一句话描述你的问题或建议"
            disabled={sending}
            onChange={(event) => setTitle(event.target.value)}
          />
          <textarea
            aria-label="反馈内容"
            value={body}
            maxLength={20000}
            placeholder="详细描述你的建议、遇到的问题或复现步骤…"
            disabled={sending}
            onChange={(event) => setBody(event.target.value)}
          />
          {images.length > 0 && (
            <div className="feedback-shots" aria-label="已添加的图片">
              {images.map((item) => (
                <figure className="feedback-shot" key={item.id} title={item.name}>
                  <img src={item.url} alt={item.name} />
                  <button
                    type="button"
                    title="移除图片"
                    aria-label={`移除图片 ${item.name}`}
                    disabled={sending}
                    onClick={() => removeImage(item.id)}
                  >
                    <IconClose />
                  </button>
                  <figcaption>{sizeText(item.size)}</figcaption>
                </figure>
              ))}
            </div>
          )}
          <div className="feedback-composer-toolbar">
            <button
              className="feedback-attach"
              type="button"
              aria-label="添加图片"
              disabled={sending || images.length >= MAX_IMAGES}
              onClick={() => fileRef.current?.click()}
            >
              <IconImage /><span>添加图片</span>
            </button>
            <span className="feedback-attach-hint">支持粘贴、拖入截图</span>
            <span className="feedback-attach-count" aria-live="polite">{images.length}/{MAX_IMAGES}</span>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            hidden
            disabled={sending}
            onChange={(event) => {
              void addFiles(Array.from(event.target.files || []))
              event.target.value = ''
            }}
          />
        </div>
      </section>

      {result && (
        <div className="feedback-result">
          <b>已提交</b>
          <span>
            {'accepted' in result ? '反馈编号：' + result.feedback_id : 'Issue #' + result.number}
            {result.images ? ` · ${result.images} 张截图` : ''}
          </span>
          {'accepted' in result ? <span>服务器已保存，正在后台同步至 Gitee 并通知维护者。</span> : <a href={result.issue_url} target="_blank" rel="noreferrer">
            在 Gitee 查看
          </a>}
        </div>
      )}

      <div className="feedback-actions">
        {hint}
        {(channel === 'personal' || !configured || error) && (
          <button type="button" className="feedback-link" onClick={() => void copyAndOpen()}>
            复制内容
          </button>
        )}
        {(channel === 'personal' || !configured || error) && (
          <a
            className="feedback-link"
            href={`${status?.issue_page || FEEDBACK_ISSUES_PAGE}/new`}
            target="_blank"
            rel="noreferrer"
          >
            打开 Gitee 新建 Issue
          </a>
        )}
        <button
          type="button"
          className="btn primary feedback-submit"
          disabled={sending || !configured}
          onClick={() => void submit()}
        >
          <IconSend />
          {sending ? '提交中…' : channel === 'official' ? '通过官方渠道提交' : '使用我的账号提交'}
        </button>
      </div>

      {channel === 'personal' && <details className="feedback-token">
        <summary>在应用内连接个人账号（可选）</summary>
        <div className="feedback-token-body">
          <p>{personalConnected ? '已连接你的 Gitee 账号。' : '直接在网页登录 Gitee 无需令牌；如希望在应用内提交，可以设置你自己的访问令牌。'} 个人令牌只提交给当前连接的 Paperead 后端，不会发给官方反馈服务。</p>
          {statusError && <p className="feedback-token-error">当前本地或已连接的后端不可用，可使用 Gitee 网页提交。</p>}
          <div className="feedback-token-row">
            <input className="input" type="password" autoComplete="off" value={token}
              placeholder="仅填写你自己的 Gitee 访问令牌" onChange={event => setToken(event.target.value)} />
            <button type="button" className="btn" disabled={savingToken || token.trim().length < 16} onClick={() => void saveToken()}>{savingToken ? '验证中…' : '连接账号'}</button>
            {personalConnected && <button type="button" className="btn ghost" onClick={() => void dropToken()}>断开</button>}
          </div>
          {tokenError && <p className="feedback-token-error">{tokenError}</p>}
          <ol className="feedback-steps">
            <li>在 <a href={TOKEN_PAGE} target="_blank" rel="noreferrer">Gitee 个人访问令牌页面</a> 登录自己的账号。</li>
            <li>创建仅用于反馈的令牌，创建 Issue 需要 issues 权限；附件上传还取决于仓库写入权限。</li>
            <li>填入你自己的令牌并连接。也可复制反馈内容，在 Gitee 网页登录后添加截图。</li>
          </ol>
        </div>
      </details>}
    </div>
  )
}