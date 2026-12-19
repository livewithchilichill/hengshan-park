import { normalizeLongitude, type MapView } from './map-geometry'

type MapPoint = [number, number]
type MapCoordinate = [number, number]
type InvertibleProjection = {
  invert?: (point: MapPoint) => MapCoordinate | null
}

export function invertMapScreenPoint(
  projection: InvertibleProjection | null | undefined,
  view: Pick<MapView, 'x' | 'y' | 'k'>,
  point: MapPoint,
): MapCoordinate | null {
  const coordinate = projection?.invert?.([
    (point[0] - view.x) / view.k,
    (point[1] - view.y) / view.k,
  ])
  if (!coordinate || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1])) return null
  return [
    normalizeLongitude(coordinate[0]),
    Math.max(-90, Math.min(90, coordinate[1])),
  ]
}

export function formatMapReadout(coordinate: MapCoordinate | null, prefix: string): string {
  if (!coordinate) return `${prefix}—`
  const [longitude, latitude] = coordinate
  return `${prefix}${Math.abs(latitude).toFixed(2)}°${latitude >= 0 ? 'N' : 'S'} ${Math.abs(longitude).toFixed(2)}°${longitude >= 0 ? 'E' : 'W'}`
}
