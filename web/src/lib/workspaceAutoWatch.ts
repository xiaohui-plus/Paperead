import { sha256 } from './syncV2Protocol'
import type { ActiveWorkspaceBinding, WorkspaceBinding } from './workspaceTransferApi'

export interface WorkspaceWatch {
  projectId:string;workspaceId:string;target:string;paths:string[];digest:string;lastSent:number;paused?:boolean;issue?:string
}
export const WORKSPACE_WATCH_INTERVAL = 120000
export const WORKSPACE_WATCH_SEND_INTERVAL = 300000
type Actions = {
  active:()=>boolean
  status:(project:string)=>Promise<WorkspaceBinding>
  selected:(project:string,binding:ActiveWorkspaceBinding,paths:string[])=>Promise<unknown>
  send:(plain:Uint8Array,target:string,active:()=>boolean)=>Promise<unknown>
}
type WatchResult = {status:'paused';issue:string}|{status:'sent';digest:string}|{status:'unchanged'|'throttled'|'canceled'}

/** A single bounded check, with no authority to bind a different root, enumerate
 * a directory, add a path, change target, or import onto the recipient. */
export async function runWorkspaceWatch(watch:WorkspaceWatch, actions:Actions, now=Date.now()):Promise<WatchResult>{
 if(!actions.active())return {status:'canceled'}
 const binding=await actions.status(watch.projectId)
 if(!actions.active())return {status:'canceled'}
 if(!binding.enabled||binding.root_changed||binding.workspace_id!==watch.workspaceId||binding.cursor===undefined)
  return {status:'paused',issue:'工作目录发生变化，请重新明确选择文件'}
 if(now-watch.lastSent<WORKSPACE_WATCH_SEND_INTERVAL)return {status:'throttled'}
 if(!watch.paths.length||watch.paths.length>100)return {status:'paused',issue:'所选文件集合无效'}
 const payload=await actions.selected(watch.projectId,{workspace_id:watch.workspaceId,cursor:binding.cursor},watch.paths.slice())
 const plain=new TextEncoder().encode(JSON.stringify(payload)),digest=await sha256(plain)
 if(!actions.active())return {status:'canceled'}
 if(digest===watch.digest)return {status:'unchanged'}
 await actions.send(plain,watch.target,actions.active)
 return actions.active()?{status:'sent',digest}:{status:'canceled'}
}
