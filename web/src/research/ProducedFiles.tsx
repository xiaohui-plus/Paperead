import { useId, useState } from 'react'
import { FileTypeIcon } from '../components/fileTypeIcons'
import { IconChevronDown, IconDownload } from '../components/icons'
import { researchApi } from '../lib/researchApi'
import type { OpenFileTarget } from '../lib/researchTypes'
import { basename } from './turnDeliverables'

/** 首屏只突出三个交付产物；中间文件也可随时展开查看。 */
const SHOWN_LIMIT = 3

interface Props {
  files: OpenFileTarget[]
  projectId?: string
  onOpen: (target: OpenFileTarget) => void
}

function filenameParts(path: string): { stem: string; extension: string } {
  const name = basename(path)
  const dot = name.lastIndexOf('.')
  // 隐藏文件、无扩展名及异常长的后缀按普通文件名展示。
  return dot > 0 && name.length - dot <= 13
    ? { stem: name.slice(0, dot), extension: name.slice(dot) }
    : { stem: name, extension: '' }
}

export function ProducedFiles({ files, onOpen, projectId }: Props) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  if (files.length === 0) return null
  // 正式 artifact 和导出件优先，其次普通工作区文件；组内保留原始产出顺序。
  const primary = (file: OpenFileTarget) => file.kind === 'artifact' || file.deliverable === true
  const ordered = [...files.filter(primary), ...files.filter((file) => !primary(file))]
  const hidden = Math.max(0, ordered.length - SHOWN_LIMIT)
  const shown = expanded ? ordered : ordered.slice(0, SHOWN_LIMIT)

  return (
    <div className="turn-produced">
      <span className="turn-produced-label">产物</span>
      <div className="turn-produced-row">
        <div className="turn-produced-files" id={listId}>
          {shown.map((file) => {
            const { stem, extension } = filenameParts(file.path)
            return (
              <div className="turn-produced-item" key={file.kind === 'artifact' ? `artifact:${file.artifactId}` : `file:${file.path}`}>
              <button type="button"
                className="turn-produced-chip"
                title={file.path}
                aria-label={`打开产物 ${basename(file.path)}`}
                onClick={() => onOpen(file)}
              >
                <FileTypeIcon name={file.path} />
                <span className="turn-produced-filename">
                  <span className="turn-produced-stem">{stem}</span>
                  {extension && <span className="turn-produced-extension">{extension}</span>}
                </span>
              </button>
              {projectId && <a className="turn-produced-download" href={file.kind === 'artifact'
                ? researchApi.artifactContentUrl(projectId, file.artifactId)
                : researchApi.projectExplorerFileUrl(projectId, file.path.replace(/\\/g, '/'))}
                download={basename(file.path)} aria-label={`下载产物 ${basename(file.path)}`} title="下载"><IconDownload /></a>}
              </div>
            )
          })}
        </div>
        {hidden > 0 && (
          <button
            type="button"
            className="turn-produced-more"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? '收起' : `显示更多（${hidden}）`}
            <span className="turn-produced-chevron" data-open={expanded} aria-hidden="true">
              <IconChevronDown />
            </span>
          </button>
        )}
      </div>
    </div>
  )
}
