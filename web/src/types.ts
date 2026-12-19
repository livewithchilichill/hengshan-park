export interface CityPoint {
  id: string
  name: string
  nameEn: string
  province: string
  lat: number
  lng: number
  timezone: string
}

export interface TourStop {
  id: string
  cityId: string
  title: string
  date: string | null
  year?: number
  location: { lat: number; lng: number } | null
  series: 'night' | 'human' | 'human-2' | 'festival' | 'special'
  venue: string
  eventDay?: number
  stage?: string
  sourceUrl: string
  sourceTitle: string
  additionalSources?: { url: string; title: string }[]
  evidence?: {
    scheduleConfidence: 'high' | 'medium' | 'low'
    venueConfidence: 'high' | 'medium' | 'low'
    occurrence: 'confirmed' | 'unverified'
    note: string
  }
  locationPrecision: 'city-center' | 'venue'
  status: 'documented' | 'announced' | 'cancelled'
}

export type MapStatus = {
  chinaLayer: 'unconfigured' | 'verified' | 'error'
  projection: string
}
