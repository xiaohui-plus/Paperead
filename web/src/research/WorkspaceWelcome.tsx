import type { ReactNode } from 'react'
import { IconEdit, IconFileText, IconLightbulb, IconList, IconSearch, IconTarget } from '../components/icons'
import type { ProjectKind } from '../lib/researchApi'
import { RESEARCH_EXAMPLES, REVIEW_EXAMPLES, type HomeExample } from './examples'
import './project-workspace.css'

const ICONS = {
  research: [IconSearch, IconLightbulb, IconTarget],
  review: [IconList, IconFileText, IconEdit],
}

interface Props {
  kind: ProjectKind
  children: ReactNode
  onShortcut: (example: HomeExample) => void
}

/** Same welcome layout on the feature homepage and a project's empty chat;
 * only the kind-specific text, task chips and composer context differ. */
export function WorkspaceWelcome({ kind, children, onShortcut }: Props) {
  const shortcuts = [...RESEARCH_EXAMPLES, ...REVIEW_EXAMPLES]
  return (
    <div className="project-empty workspace-welcome" data-kind={kind}>
      <header className="project-empty-hero">
        <h1 className="project-empty-title">今天想研究什么？</h1>
        <p className="project-empty-sub">从查找文献、设计研究到综述写作。</p>
      </header>
      {children}
      <div className="project-empty-chips" data-tour="research-actions">
        {shortcuts.map((example, index) => {
          const Icon = index < 3 ? ICONS.research[index] : ICONS.review[index - 3]
          return <button key={example.tag} type="button" className="project-empty-chip"
            data-tour={example.tag === '列大纲' ? 'review-actions' : undefined} title={example.text} onClick={() => onShortcut(example)}><Icon /><span>{example.tag}</span></button>
        })}
      </div>
    </div>
  )
}
