import { useState } from 'react'
import type { ProjectKind, ProjectSummary } from '../lib/researchApi'
import { tourBus } from '../tour/tourBus'
import { Composer } from './Composer'
import type { CreateProjectHandler, StartHandler } from './ResearchShell'
import { ProjectPicker } from './ProjectPicker'
import type { HomeExample } from './examples'
import { WorkspaceWelcome } from './WorkspaceWelcome'

interface Props {
  kind: ProjectKind
  projects: ProjectSummary[]
  onStart: StartHandler
  onCreateProject: CreateProjectHandler
  onOpenSettings: () => void
}

/** 研究与写综述的功能首页：一句提问 + 消息框 + 示例。 */
export function ResearchHome({
  kind,
  projects,
  onStart,
  onCreateProject,
  onOpenSettings,
}: Props) {
  const [target, setTarget] = useState<string>('auto')
  const [busy, setBusy] = useState(false)

  const [seed, setSeed] = useState<{ key: number; text: string } | null>(null)

  const effectiveProject =
    target === 'new' ? null : target === 'auto' ? (projects[0]?.id ?? null) : target

  /** 示例只把内容填进输入框，等用户改完再自己发送。 */
  const fillDraft = (example: HomeExample) => {
    tourBus.emit('research:action', { label: example.tag })
    setSeed({ key: Date.now(), text: example.text })
  }

  const run = async (text: string, title: string) => {
    const value = text.trim()
    if (!value || busy) return
    setBusy(true)
    try {
      tourBus.emit('research:action', { label: title })
      await onStart(value, title, effectiveProject, '')
      setSeed(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="workspace-home-frame">
      <section className="research-workspace-main workspace-home-panel" aria-label={kind === 'review' ? '综述首页' : '研究首页'}>
        <WorkspaceWelcome kind={kind} onShortcut={fillDraft}>
          <Composer
            kind={kind}
            variant="home"
            projectId={effectiveProject ?? undefined}
            running={false}
            submitting={busy}
            seed={seed ?? undefined}
            placeholder="Enter 发送 · Shift+Enter 换行"
            workspaceControl={<ProjectPicker projects={projects} value={target} disabled={busy}
              onChange={setTarget} onCreate={onCreateProject} />}
            onSend={(text) => void run(text, text.slice(0, 40))}
            onStop={() => undefined}
            onOpenSettings={onOpenSettings}
          />
        </WorkspaceWelcome>
      </section>
    </div>
  )
}
