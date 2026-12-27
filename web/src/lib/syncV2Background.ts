/** Native relay handoff: ciphertext only, no AES group key or plaintext. */
import { invoke } from '@tauri-apps/api/core'
import { CLOUD_SYNC, type WireEvent } from './syncV2Protocol'

type Snapshot = {
  credentials: {group:string;device:string;verifier:string;cloud:string}
  paused?:boolean
  cursors:{cloud:number}
  outbox:Record<string,{wire:WireEvent;sent:Partial<Record<string,boolean>>}>
}
type Inbox = {events:WireEvent[];accepted:string[]}
const empty = (): Inbox => ({events:[],accepted:[]})
let tail:Promise<unknown> = Promise.resolve()
let lastPublished = ""

function nativeMobile():boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window &&
    (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))
}
async function transact(payload:unknown):Promise<unknown> {
  if(!nativeMobile()) return {}
  try {
    const result=await invoke<{result:string}>('native_sync_background',{payload:JSON.stringify(payload)})
    return JSON.parse(result.result)
  } catch { return undefined } // Foreground sync always remains available on older native shells.
}
function serialized(payload:unknown):Promise<unknown> {
  const next=tail.catch(()=>undefined).then(()=>transact(payload))
  tail=next
  return next
}
export async function publishNativeSyncBackground(snapshot:Snapshot):Promise<void> {
  if(!nativeMobile())return
  const {group,device,verifier,cloud}=snapshot.credentials
  const enabled=!snapshot.paused && cloud === CLOUD_SYNC
  const outgoing=enabled?Object.values(snapshot.outbox).filter(e=>!e.sent.cloud&&!e.wire.ephemeral)
    .slice(0,32).map(e=>e.wire):[]
  const payload={action:'publish',group,device,enabled,
    ...(enabled?{verifier,cursor:snapshot.cursors.cloud,outgoing}:{})}
  // A no-change poll must not rewrite the native queue or wake the scheduler.
  const encoded=JSON.stringify(payload)
  const next=tail.catch(()=>undefined).then(async()=>{
    if(encoded===lastPublished)return
    const result=await transact(payload)
    if(result!==undefined)lastPublished=encoded
  })
  tail=next
  await next
}
export async function drainNativeSyncBackground(group:string,device:string):Promise<Inbox> {
  const result=await serialized({action:'drain',group,device}) as Partial<Inbox>|null
  if(!result)return empty()
  return {events:Array.isArray(result.events)?result.events:[],accepted:Array.isArray(result.accepted)?result.accepted:[]}
}
export async function confirmNativeSyncBackground(group:string,device:string,eventIds:string[],acceptedIds:string[]):Promise<void> {
  await serialized({action:'confirm',group,device,events:eventIds,accepted:acceptedIds})
}
