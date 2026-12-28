import { useCallback, useEffect, useState } from 'react'
import { clearSharedPdfErrors, discardSharedPdf, listSharedPdfs, saveSharedPdf, type SharedPdfSnapshot } from '../lib/androidShare'
import './android-share.css'

const EMPTY: SharedPdfSnapshot = { items: [], staging: false, errors: 0 }
const fileSize = (bytes: number) => bytes < 1024 * 1024
  ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
  : (bytes / 1024 / 1024).toFixed(1) + ' MB'

export function AndroidShareInbox() {
  const [inbox, setInbox] = useState(EMPTY)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [notice, setNotice] = useState('')
  const refresh = useCallback(() => listSharedPdfs().then(setInbox).catch(() => undefined), [])
  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible') void refresh() }
    check()
    const timer = window.setInterval(check, busy ? 1500 : 2500)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      window.clearInterval(timer); window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [refresh, busy])

  async function importAll() {
    if (busy || !inbox.items.length) return
    setBusy(true); setNotice('')
    let imported = 0, duplicates = 0, failed = 0
    try {
      const rows = [...inbox.items]
      for (let index = 0; index < rows.length; index++) {
        const item = rows[index]
        setProgress('正在导入 ' + (index + 1) + '/' + rows.length + ' 篇')
        let last = 0
        try {
          const result = await saveSharedPdf(item, loaded => {
            if (loaded === item.size || loaded - last >= 1024 * 1024) {
              last = loaded
              setProgress(loaded === item.size ? '正在解析并保存 ' + (index + 1) + '/' + rows.length + ' 篇'
                : '正在读取 ' + (index + 1) + '/' + rows.length + ' · ' + Math.floor(loaded * 100 / item.size) + '%')
            }
          })
          if (result === 'saved') imported++
          else duplicates++
        } catch { failed++ }
      }
      setNotice('已导入 ' + imported + ' 篇' + (duplicates ? '，跳过重复 ' + duplicates + ' 篇' : '') + (failed ? '，' + failed + ' 篇未导入，可重试或取消' : ''))
    } finally { setBusy(false); setProgress(''); void refresh() }
  }
  async function cancel() {
    if (busy) return
    setBusy(true)
    try {
      for (const item of inbox.items) await discardSharedPdf(item.id)
      await clearSharedPdfErrors()
      setNotice('')
    } catch { setNotice('暂时无法清理，请重试') }
    finally { setBusy(false); void refresh() }
  }
  const pending = inbox.items.length > 0 || inbox.staging || inbox.errors > 0
  if (!pending && !notice && !busy) return null
  return (
    <div className="android-share-backdrop">
      <section className="android-share-panel" role="dialog" aria-modal="true" aria-labelledby="android-share-title">
        <header>
          <h2 id="android-share-title">导入共享 PDF</h2>
          {!busy && !pending && <button type="button" aria-label="关闭" onClick={() => setNotice('')}>×</button>}
        </header>
        {inbox.items.length > 0 && <ul className="android-share-files">
          {inbox.items.map(item => <li key={item.id}><span>{item.name}</span><small>{fileSize(item.size)}</small></li>)}
        </ul>}
        {inbox.staging && <p role="status">正在接收共享文件…</p>}
        {inbox.errors > 0 && <p role="status">部分文件无法读取：只支持已授权、200 MB 以内的 PDF。</p>}
        {progress && <p role="status">{progress}</p>}
        {notice && <p role="status">{notice}</p>}
        {pending ? <footer>
          <button type="button" onClick={() => void cancel()} disabled={busy || inbox.staging}>{inbox.items.length ? '取消' : '关闭'}</button>
          {inbox.items.length > 0 && <button type="button" className="android-share-primary" onClick={() => void importAll()} disabled={busy || inbox.staging}>
            导入文献库{inbox.items.length > 1 ? ' (' + inbox.items.length + ')' : ''}
          </button>}
        </footer> : <footer><button type="button" className="android-share-primary" onClick={() => setNotice('')}>完成</button></footer>}
      </section>
    </div>
  )
}
