import { useState } from 'react'
import { mediaUrl } from '../lib/mobile'

/** Shared original PDF crop. Native relative API images require the configured
 * server address, but local data/blob images and desktop URLs remain unchanged. */
export function OriginalMedia({ path, alt, width, fallback }: {
  path?: string | null; alt: string; width?: number; fallback?: string
}) {
  const src = mediaUrl(path)
  const [failedSrc, setFailedSrc] = useState('')
  if (!src || failedSrc === src) return (
    <span className="reader-media-unavailable" role="status">
      {fallback || '原图暂不可用，请查看原版 PDF'}
    </span>
  )
  return <img src={src} alt={alt} loading="lazy" decoding="async"
    style={width ? { width: `min(100%, ${width}px)` } : undefined}
    onError={() => setFailedSrc(src)} />
}
