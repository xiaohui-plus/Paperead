import { useSyncExternalStore } from 'react'

export const TABLET_TOOLS = [
  {key:'chat',label:'AI 助手'},
  {key:'comments',label:'批注'},
  {key:'outline',label:'目录'},
  {key:'figures',label:'图表'},
  {key:'overview',label:'页面总览'},
  {key:'focus',label:'全屏专注'},
  {key:'margin',label:'页面留白'},
] as const
export type TabletReaderTool = typeof TABLET_TOOLS[number]['key']
export type TabletMargin = 'default' | 'narrow' | 'wide'
type Prefs = { margin: TabletMargin; shortcuts: TabletReaderTool[] }
const defaults: Prefs = {margin:'default',shortcuts:['chat','comments','outline','figures']}
const storageKey = 'paperead.tablet-reader-tools.v1'
function load(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}')
    const margin = ['default','narrow','wide'].includes(saved.margin) ? saved.margin : defaults.margin
    const shortcuts = Array.isArray(saved.shortcuts) ? [...new Set<TabletReaderTool>(saved.shortcuts.filter((k: unknown) => TABLET_TOOLS.some(item => item.key === k)))].slice(0,7) : defaults.shortcuts
    return {margin,shortcuts}
  } catch { return defaults }
}
let prefs=load()
const listeners=new Set<()=>void>()
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener)}}
export function useTabletReaderPrefs(){return useSyncExternalStore(subscribe,()=>prefs,()=>defaults)}
export function updateTabletReaderPrefs(next: Partial<Prefs>) {
  prefs={...prefs,...next}
  try { localStorage.setItem(storageKey,JSON.stringify(prefs)) } catch { /* keep session preferences */ }
  listeners.forEach(fn=>fn())
}
export function resetTabletShortcuts(){ updateTabletReaderPrefs({shortcuts:[...defaults.shortcuts]}) }
export function dispatchTabletReaderTool(paperId:string, tool:TabletReaderTool){
  window.dispatchEvent(new CustomEvent('paperead:tablet:reader-tool',{detail:{paperId,tool}}))
}
