import { useState } from 'react'
import { IconClose } from '../components/icons'
import type { ProjectKind, ProjectSummary } from '../lib/researchApi'
import { tourBus } from '../tour/tourBus'
import { Composer } from './Composer'
import type { CreateProjectHandler, StartHandler } from './ResearchShell'
import { ProjectPicker } from './ProjectPicker'
import { examplesFor, type HomeExample } from './examples'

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
  const [showExamples, setShowExamples] = useState(true)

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

  const examples = examplesFor(kind)

  return (
    <div className="research-home">
      <div className="research-center">
        <header className="rh-hero">
          <h1 className="rh-title">
            {kind === 'research' ? (
              <>
                今天想<span className="rh-accent">研究</span>点什么？
              </>
            ) : (
              <>
                今天想写点<span className="rh-accent">综述</span>？
              </>
            )}
          </h1>
        </header>

        <section className="research-composer">
          <div className="research-composer-top">
            <ProjectPicker
              projects={projects}
              value={target}
              disabled={busy}
              onChange={setTarget}
              onCreate={onCreateProject}
            />
          </div>
          <Composer
            kind={kind}
            variant="home"
            projectId={effectiveProject ?? undefined}
            running={busy}
            seed={seed ?? undefined}
            placeholder={
              kind === 'research'
                ? '描述你想研究的问题，/ 调用指令，@ 引用文件或论文'
                : '描述综述主题与目标读者，/ 调用指令，@ 引用文件或论文'
            }
            onSend={(text) => void run(text, text.slice(0, 40))}
            onStop={() => undefined}
            onOpenSettings={onOpenSettings}
          />
        </section>

        {showExamples && (
          <section
            className="rh-examples"
            data-tour={kind === 'research' ? 'research-actions' : 'review-actions'}
          >
            <header className="rh-examples-head">
              <span className="rh-examples-title">
                {kind === 'research' ? '研究任务示例' : '综述报告示例'}
              </span>
              <button
                type="button"
                className="rh-examples-close"
                title="关闭示例"
                aria-label="关闭示例"
                onClick={() => setShowExamples(false)}
              >
                <IconClose />
              </button>
            </header>
            <div className="rh-examples-list">
              {examples.map((example) => (
                <button
                  key={example.tag}
                  type="button"
                  className="rh-example"
                  onClick={() => fillDraft(example)}
                >
                  <span className="rh-example-tag">{example.tag}</span>
                  <span className="rh-example-text">{example.text}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}