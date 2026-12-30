import { useEffect } from 'react'
import { refreshLiveImsCatalog } from './boutiqueStore'

const REFRESH_MS = 10000

export default function BoutiqueBootstrap() {
  useEffect(() => {
    let inFlight = false
    const sync = () => {
      if (inFlight) return
      inFlight = true
      refreshLiveImsCatalog()
        .catch((err) => {
          console.warn('Boutique catalog sync failed', err)
        })
        .finally(() => {
          inFlight = false
        })
    }

    sync()
    const timer = window.setInterval(sync, REFRESH_MS)
    const onFocus = () => sync()
    const onVisible = () => {
      if (document.visibilityState === 'visible') sync()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return null
}
