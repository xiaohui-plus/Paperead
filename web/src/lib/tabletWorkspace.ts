import { useEffect, useState } from 'react'
import { isMobileShell } from './mobile'

const TABLET_QUERY = '(min-width: 760px) and (min-height: 540px)'

/** Do not classify landscape phones as tablets. Tablet split-screen falls
 * back to phone layout rather than cramping the workspace. */
export function isTabletWorkspace(): boolean {
  if (typeof window === 'undefined' || !isMobileShell()) return false
  const ua = navigator.userAgent
  const phone = /iPhone|iPod|Android.*Mobile/i.test(ua) && !/iPad/i.test(ua)
    && !(navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height) >= 760)
  return !phone && window.matchMedia(TABLET_QUERY).matches
}

export function useTabletWorkspace(): boolean {
  const [tablet, setTablet] = useState(isTabletWorkspace)
  useEffect(() => {
    const mq = window.matchMedia(TABLET_QUERY)
    const update = () => setTablet(isTabletWorkspace())
    mq.addEventListener('change', update)
    window.addEventListener('resize', update)
    update()
    return () => { mq.removeEventListener('change', update); window.removeEventListener('resize', update) }
  }, [])
  return tablet
}
