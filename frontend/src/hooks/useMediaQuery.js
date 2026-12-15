import { useState, useEffect } from 'react'

/**
 * Hook to detect screen size for conditional rendering
 * Returns true if screen width is <= 768px (mobile)
 */
export const useMediaQuery = (query) => {
  // Initialize from matchMedia so the first paint on phones is mobile
  // (avoids desktop→mobile remount and a wrong first products query).
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined') return false
    return window.matchMedia(query).matches
  })

  useEffect(() => {
    const media = window.matchMedia(query)
    const listener = () => setMatches(media.matches)
    setMatches(media.matches)
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
  }, [query])

  return matches
}

/**
 * Convenience hook for mobile detection
 */
export const useIsMobile = () => {
  return useMediaQuery('(max-width: 768px)')
}

