import type { ReactNode } from 'react'
import { IconChat, IconFileText, IconList, IconPlus } from '../components/icons'
import type { ArtifactSummary, ProjectFile, ProjectSummary, SessionSummary } from '../lib/researchApi'
import type { WorkspaceSessionSnapshot } from './workspaceSnapshot'
import { PlanList } from './PlanList'
import { WorkspaceBrowser } from './WorkspaceBrowser'

const PHASE: Record<string, string> = { active: '进行中', paused: '已暂停', blocked: '受阻', complete: '已完成', completed: '已完成' }

export function WorkspaceEmpty({ icon, title, description }: { icon: ReactNode; title: string; description: string }) {
  return <div className="workspace-empty-panel"><span>{icon}</span><strong>{title}</strong><p>{description}</p></div>
}

export function WorkspaceTaskPanel({ project, session, snapshot, fileCount, artifacts, onOpenArtifact, onOpenFiles }: {
  project: ProjectSummary | null; session: SessionSummary | null; snapshot: WorkspaceSessionSnapshot | null
  fileCount: number; artifacts: ArtifactSummary[]
  onOpenArtifact: (artifact: ArtifactSummary) => void; onOpenFiles: () => void
}) {
  const live = snapshot?.sessionId === session?.id ? snapshot : null
  const items = live?.plan ?? []
  const done = items.filter(item => item.status === 'completed').length
  const running = live?.running ?? session?.running ?? false
  const goal = live?.goal
  const sessionArtifacts = session ? artifacts.filter(item => item.sessionId === session.id) : artifacts
  return <div className="workspace-detail-panel">
    <div className="workspace-panel-eyebrow"><IconList /><span>研究工作区</span><span className="workspace-status" data-running={running}><i />{session ? running ? '运行中' : '空闲' : '暂无会话'}</span></div>
    <h2>{session?.title || project?.name || '新项目'}</h2>
    {project?.description && <p className="workspace-project-description">{project.description}</p>}
    <div className="workspace-stat-grid">
      <button type="button" onClick={onOpenFiles}><strong>{fileCount}</strong><span>项目文件</span></button>
      <div><strong>{sessionArtifacts.length}</strong><span>已有产物</span></div>
      <div><strong>{live?.turns ?? '—'}</strong><span>执行轮次</span></div>
      <div><strong>{live?.tools ?? '—'}</strong><span>工具调用</span></div>
    </div>
    {goal && <section className="workspace-detail-card"><div className="workspace-card-heading"><strong>长程目标</strong><span>{PHASE[goal.phase] || goal.phase}</span></div>
      <p>{goal.objective}</p><div className="workspace-progress" aria-label="长程目标轮数"><i style={{ width: Math.min(100, 100 * goal.roundsStarted / Math.max(1, goal.maxGoalRounds)) + '%' }} /></div>
      <small>{goal.roundsStarted} / {goal.maxGoalRounds} 轮</small>{goal.blockedReason && <p>{goal.blockedReason}</p>}</section>}
    <section className="workspace-detail-card">
      <div className="workspace-card-heading"><strong>执行计划</strong>{items.length > 0 && <span>{done}/{items.length}</span>}</div>
      {items.length ? <><div className="workspace-progress"><i style={{ width: 100 * done / items.length + '%' }} /></div><PlanList items={items} /></>
        : <p className="workspace-panel-note">{session ? '当前会话尚未生成执行计划。代理开始规划后会在这里实时显示。' : '新建会话后，这里会显示真实的执行计划和运行状态。'}</p>}
    </section>
    {sessionArtifacts.length > 0 && <section className="workspace-detail-card"><div className="workspace-card-heading"><strong>交付产物</strong></div>
      {sessionArtifacts.map(artifact => <button type="button" className="workspace-detail-row" key={artifact.id} onClick={() => onOpenArtifact(artifact)}><IconFileText /><span>{artifact.title}</span><small>{artifact.kind}</small></button>)}</section>}
  </div>
}

export function WorkspaceSourcesPanel({ snapshot, papers, onOpenFile }: {
  snapshot: WorkspaceSessionSnapshot | null; papers: ProjectFile[]; onOpenFile: (file: ProjectFile) => void
}) {
  return <WorkspaceBrowser sources={snapshot?.sources ?? []} papers={papers} onOpenFile={onOpenFile} />
}

export function WorkspaceSideChatEmpty({ sessions, onSelect, onNew }: { sessions: SessionSummary[]; onSelect: (id: string) => void; onNew: () => void }) {
  return <div className="workspace-detail-panel">
    <div className="workspace-side-chat-head"><h2>侧边对话</h2><button type="button" className="workspace-small-button" onClick={onNew}><IconPlus />新建</button></div>
    <p className="workspace-panel-note">并行查看另一段项目会话，不中断主对话。</p>
    {sessions.length ? <div className="workspace-detail-card">{sessions.map(session => <button className="workspace-detail-row" type="button" key={session.id} onClick={() => onSelect(session.id)}><IconChat /><span>{session.title}</span>{session.running && <i className="project-running" />}</button>)}</div>
      : <WorkspaceEmpty icon={<IconChat />} title="暂无其他会话" description="新建一个侧边会话，可以与当前研究任务并行使用。" />}
    <button type="button" className="workspace-outline-action" onClick={onNew}><IconPlus />新建侧边会话</button>
  </div>
}
