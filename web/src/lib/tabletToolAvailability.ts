import { useSyncExternalStore } from 'react'

export type TabletExternalTool = 'add-supplement-page' | 'export-annotated-pdf'
const registered = new Map<string, number>()
const subscribers = new Set<() => void>()
const key = (paperId: string, tool: TabletExternalTool) => paperId + ':' + tool
function publish() { subscribers.forEach(fn => fn()) }
function subscribe(fn: () => void) { subscribers.add(fn); return () => { subscribers.delete(fn) } }
export function registerTabletTool(paperId: string, tool: TabletExternalTool) {
  const id = key(paperId, tool)
  registered.set(id, (registered.get(id) ?? 0) + 1)
  publish()
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    const count = (registered.get(id) ?? 1) - 1
    if (count > 0) registered.set(id, count)
    else registered.delete(id)
    publish()
  }
}
export function useTabletToolAvailable(paperId: string, tool: TabletExternalTool) {
  return useSyncExternalStore(subscribe, () => registered.has(key(paperId, tool)) || external.has(key(paperId, tool)), () => false)
}
const external = new Set<string>()
if(typeof window !== 'undefined')window.addEventListener('paperead:tablet:tool-availability', event=>{
  const detail=(event as CustomEvent).detail
  if(typeof detail?.paperId!=='string'||!['add-supplement-page','export-annotated-pdf'].includes(detail.tool))return
  const id=key(detail.paperId,detail.tool)
  if(detail.available===true)external.add(id)
  else external.delete(id)
  publish()
})
