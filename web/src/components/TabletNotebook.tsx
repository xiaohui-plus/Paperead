import { useState } from 'react'
import { ChevronRight, FilePenLine } from 'lucide-react'

const NOTE_PREFIX = 'paperead.tabletNotebook.v1.'
const MAX_NOTE_LENGTH = 20000
function readNote(key: string): string {
  try { return localStorage.getItem(key) ?? '' } catch { return '' }
}

/** An independent editable reading notebook, scoped to the paper. Never
 * uploads a note automatically; the original PDF marks remain in existing storage. */
export function TabletNotebook({ paperId, annotationCount, onAnnotations }: {
  paperId: string; annotationCount: number; onAnnotations: () => void
}) {
  const key = NOTE_PREFIX + paperId
  const [value, setValue] = useState(() => readNote(key))
  const [saveError, setSaveError] = useState(false)
  const update = (next: string) => {
    setValue(next)
    try {
      localStorage.setItem(key, next)
      setSaveError(false)
    } catch { setSaveError(true) }
  }
  return <div className="tablet-notebook">
    <div className="tablet-notebook-meta">
      <span><FilePenLine /> 自由笔记</span>
      <small role="status">{saveError ? '未能保存，请先复制内容' : '本机保存'}</small>
    </div>
    <textarea aria-label="论文自由笔记" placeholder="记录你的想法、疑问与读后总结…" value={value} maxLength={MAX_NOTE_LENGTH}
      onChange={event => update(event.target.value)} />
    <button className="tablet-notebook-records" type="button" onClick={onAnnotations}>
      <span>手写与摘录</span><small>{annotationCount}</small><ChevronRight />
    </button>
  </div>
}
