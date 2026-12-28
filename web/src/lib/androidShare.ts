import { invoke } from '@tauri-apps/api/core'
import { isNativeMobileShell } from './mobile'
import { hasOffline, importLocalPdf } from './offlineStore'

export const ANDROID_SHARED_PDF_IMPORTED = 'paperead:android-shared-pdf-imported'
const COMMAND = 'android_shared_pdf'
const MAX_BYTES = 200 * 1024 * 1024
const MAX_TOTAL = 256 * 1024 * 1024
const CHUNK = 256 * 1024
const isDigest = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)
export interface SharedPdfItem { id: string; name: string; size: number }
export interface SharedPdfSnapshot { items: SharedPdfItem[]; staging: boolean; errors: number }

export function supportedAndroidShare(): boolean {
  return isNativeMobileShell() && /Android/i.test(navigator.userAgent)
}

export async function listSharedPdfs(): Promise<SharedPdfSnapshot> {
  const reply = await invoke<unknown>(COMMAND, { operation: 'list' })
  if (!reply || typeof reply !== 'object') throw new Error('无法检查共享文件')
  const row = reply as Partial<SharedPdfSnapshot>
  if (!Array.isArray(row.items) || row.items.length > 8 || typeof row.staging !== 'boolean') throw new Error('无法检查共享文件')
  const ids = new Set<string>()
  let total = 0
  for (const item of row.items) {
    if (!item || !isDigest(item.id) || ids.has(item.id) || typeof item.name !== 'string' || item.name.length > 124
      || !/\.pdf$/i.test(item.name) || !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > MAX_BYTES) {
      throw new Error('无效的共享文件')
    }
    ids.add(item.id)
    total += item.size
  }
  if (total > MAX_TOTAL) throw new Error('共享文件太大')
  return { items: row.items, staging: row.staging, errors: Math.max(0, Number(row.errors) || 0) }
}

export async function discardSharedPdf(id: string): Promise<void> {
  if (!isDigest(id)) throw new Error('无效的共享文件')
  await invoke(COMMAND, { operation: 'discard', id })
}

export async function clearSharedPdfErrors(): Promise<void> {
  await invoke(COMMAND, { operation: 'clearErrors' })
}

/** Only imports explicitly accepted entries. Read bounded chunks from app-private
 * cache, verify PDF with the same parser as manual import, commit to IndexedDB,
 * then acknowledge the native temporary copy. Replaying the same bytes after
 * a crash or failed acknowledgement cannot create another library document. */
export async function saveSharedPdf(item: SharedPdfItem, onProgress?: (loaded: number) => void): Promise<'saved' | 'duplicate'> {
  if (!isDigest(item.id) || !Number.isSafeInteger(item.size) || item.size <= 0 || item.size > MAX_BYTES) throw new Error('无效的共享文件')
  const libraryId = 'localpdf-shared-' + item.id
  if (await hasOffline(libraryId)) {
    await discardSharedPdf(item.id)
    return 'duplicate'
  }
  const parts: Uint8Array<ArrayBuffer>[] = []
  for (let offset = 0; offset < item.size; offset += CHUNK) {
    const size = Math.min(CHUNK, item.size - offset)
    const result = await invoke<{ data?: string }>(COMMAND, { operation: 'read', id: item.id, offset, size })
    if (typeof result?.data !== 'string' || result.data.length !== Math.ceil(size / 3) * 4) throw new Error('共享文件读取中断')
    const decoded = atob(result.data)
    if (decoded.length !== size) throw new Error('共享文件读取中断')
    const bytes = new Uint8Array(size)
    for (let i = 0; i < size; i++) bytes[i] = decoded.charCodeAt(i)
    parts.push(bytes)
    onProgress?.(offset + size)
  }
  const file = new File(parts, item.name, { type: 'application/pdf' })
  await importLocalPdf(file, undefined, item.id)
  // Local library refresh is independent from sync.
  window.dispatchEvent(new Event(ANDROID_SHARED_PDF_IMPORTED))
  await discardSharedPdf(item.id)
  return 'saved'
}
