import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { researchApi } from './researchApi'
import { isDesktopApp } from './update'

let picking = false

/** All research workspace paths are chosen by the operating system.
 * Local browser previews delegate only the actual dialog to the local backend;
 * never emulate it using an app-internal file list or expose a server GUI remotely.
 */
export async function pickNativeFolder(
  initialPath = '',
  title = '选择工作文件夹',
): Promise<string | null> {
  if (picking) throw new Error('已有系统文件夹选择窗口，请先完成或取消该窗口。')
  picking = true
  try {
    // The development ?desktop=1 flag simulates desktop UI but not a native
    // dialog bridge; the local browser route remains the correct fallback.
    const hasBridge = Boolean((window as any).__TAURI_INTERNALS__?.invoke)
    if (hasBridge && isDesktopApp()) {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title,
        ...(initialPath ? { defaultPath: initialPath } : {}),
      })
      return typeof selected === 'string' && selected ? selected : null
    }
    const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(window.location.hostname)
    if (!local || /Android|iPhone|iPad/i.test(navigator.userAgent)) {
      throw new Error('请在本机桌面客户端选择工作文件夹；远程网页不能打开服务器文件管理器。')
    }
    const result = await researchApi.pickNativeFolder(initialPath)
    if (result.cancelled || !result.path) return null
    return result.path
  } finally {
    picking = false
  }
}
