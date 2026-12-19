import { useEffect, useRef, useState } from 'react'
import {
  createTourScheduleLoader, TOUR_SCHEDULE_REFRESH_MS,
  type TourScheduleLoader, type TourScheduleState,
} from '../lib/tour-schedule'
import type { CityPoint } from '../types'

export default function useTourSchedule(baseCities: readonly CityPoint[]) {
  const [state, setState] = useState<TourScheduleState>({ schedule: null, loading: true, refreshing: false, error: null })
  const loaderRef = useRef<TourScheduleLoader | null>(null)

  useEffect(() => {
    const loader = createTourScheduleLoader({ baseCities })
    loaderRef.current = loader
    const unsubscribe = loader.subscribe(setState)
    void loader.refresh()
    let seenHidden = false
    let lastResumeAt = Date.now()
    const resume = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastResumeAt < TOUR_SCHEDULE_REFRESH_MS) return
      lastResumeAt = now
      void loader.refresh()
    }
    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      lastResumeAt = Date.now()
      void loader.refresh()
    }, TOUR_SCHEDULE_REFRESH_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        seenHidden = true
        return
      }
      if (document.visibilityState !== 'visible') return
      seenHidden = false
      resume()
    }
    const onFocus = () => {
      if (document.visibilityState !== 'visible' || !seenHidden) return
      seenHidden = false
      resume()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      unsubscribe()
      loader.dispose()
      if (loaderRef.current === loader) loaderRef.current = null
    }
  }, [baseCities])

  function refresh() {
    return loaderRef.current?.refresh() ?? Promise.resolve()
  }

  return { ...state, refresh }
}
