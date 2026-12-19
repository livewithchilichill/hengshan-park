import { describe, expect, it } from 'vitest'
import { createEqualEarthProjection } from './map-geometry'
import { formatMapReadout, invertMapScreenPoint } from './map-readout'

describe('map coordinate readout', () => {
  it('round-trips a southern and western canonical coordinate through screen space', () => {
    const size = { width: 1280, height: 800 }
    const projection = createEqualEarthProjection(size, -20)
    const canonical: [number, number] = [-70.67, -33.45]
    const projected = projection(canonical)
    expect(projected).not.toBeNull()

    const view = { k: 1.75, x: 143.25, y: -38.5 }
    const screenPoint: [number, number] = [
      projected![0] * view.k + view.x,
      projected![1] * view.k + view.y,
    ]
    const inverted = invertMapScreenPoint(projection, view, screenPoint)

    expect(inverted?.[0]).toBeCloseTo(canonical[0], 8)
    expect(inverted?.[1]).toBeCloseTo(canonical[1], 8)
    expect(formatMapReadout(inverted, '光标 ')).toBe('光标 33.45°S 70.67°W')
  })

  it('normalizes world-copy longitude and returns an honest empty state', () => {
    const projection = createEqualEarthProjection({ width: 1000, height: 700 })
    const nextWorldCopy = projection([480, 15])!
    const view = { k: 1.5, x: 0, y: 20 }
    const shifted = invertMapScreenPoint(
      projection,
      view,
      [nextWorldCopy[0] * view.k + view.x, nextWorldCopy[1] * view.k + view.y],
    )

    expect(shifted?.[0]).toBeCloseTo(120, 6)
    expect(shifted?.[1]).toBeCloseTo(15, 6)
    expect(formatMapReadout(null, '视图中心 ')).toBe('视图中心 —')
  })
})
