import type { ReactNode } from 'react'
import { IconEdit, IconFileText, IconLightbulb, IconList, IconSearch, IconTarget } from '../components/icons'
import type { ProjectKind } from '../lib/researchApi'
import { examplesFor, type HomeExample } from './examples'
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
  const review = kind === 'review'
  return (
    <div className="project-empty workspace-welcome" data-kind={kind}>
      <header className="project-empty-hero">
        <span className="workspace-empty-kicker">{review ? '文献综述工作区' : '研究工作区'}</span>
        <h1 className="project-empty-title">{review ? 'Review' : 'Research'}<span className="project-empty-title-tail"> with </span><span className="project-empty-brand">Paperead</span></h1>
        <p className="project-empty-sub">{review ? '从综述主题、文献或大纲开始。' : '从研究问题、文献或研究设计开始。'}</p>
      </header>
      {children}
      <div className="project-empty-chips" data-tour={review ? 'review-actions' : 'research-actions'}>
        {examplesFor(kind).map((example, index) => {
          const Icon = ICONS[kind][index]
          return <button key={example.tag} type="button" className="project-empty-chip"
            title={example.text} onClick={() => onShortcut(example)}><Icon /><span>{example.tag}</span></button>
        })}
      </div>
    </div>
  )
}
