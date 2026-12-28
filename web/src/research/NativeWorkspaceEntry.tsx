import { useState } from 'react'
import { IconChat } from '../components/icons'

/** Explicit developer preview only; ordinary desktop/mobile UI stays untouched. */
export function NativeWorkspaceEntry({ sessionId, onClose, onError }: {
  sessionId: string
  onClose: () => void
  onError: (message: string) => void
}) {
  const [busy, setBusy] = useState(false)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)
      || new URLSearchParams(window.location.search).get('nativeHarness') !== '1') return null

  async function open() {
    if (busy) return
    const popup = window.open('about:blank', '_blank')
    if (!popup) { onError('请允许弹出新窗口后重试'); return }
    popup.opener = null
    setBusy(true)
    try {
      const response = await fetch('/api/research/sessions/' + encodeURIComponent(sessionId) + '/native-workspace', {
        method: 'POST',
        headers: { 'X-Paperead-Native-Preview': '1' },
        cache: 'no-store',
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error('原版工作台暂不可用，请确认本地预览已开启。')
      const data = await response.json() as { loginUrl: string; sessionId: string }
      const url = new URL(data.loginUrl)
      if (data.sessionId !== sessionId || url.protocol !== 'http:' || url.hostname !== '127.0.0.1')
        throw new Error('原版工作台地址无效')
      popup.location.replace(url.href)
      onClose()
    } catch (error) {
      popup.close()
      onError(error instanceof Error ? error.message : '打开原版工作台失败')
    } finally {
      setBusy(false)
    }
  }
  return <button type="button" disabled={busy} onClick={() => void open()}>
    <IconChat />{busy ? '正在打开…' : '原版工作台（预览）'}
  </button>
}
