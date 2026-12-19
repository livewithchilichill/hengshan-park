import { describe, expect, it } from 'vitest'
import { geoPath } from 'd3-geo'
import { loadBenchGeometry, median, report, BENCH_SIZE } from './map-perf.bench'
import { createMapDrawing, createEqualEarthProjection, createWorldCopyProjection } from './map-geometry'

describe('map frame budget', () => {
  it('breaks down per-frame cost', () => {
    const { china, land } = loadBenchGeometry()
    const size = BENCH_SIZE
    const proj = createEqualEarthProjection(size, 0)
    const path = geoPath(proj)

    report('createMapDrawing (pan, cache miss)', median((i) => {
      createMapDrawing(size, land, china, i * 1.5, [-1, 0, 1])
    }))
    report('createMapDrawing (cache hit)', median(() => {
      createMapDrawing(size, land, china, 0, [-1, 0, 1])
    }, 7, 20))
    report('  geoPath(land) ×1 copy', median(() => { path(land as never) }))
    report('  geoPath(china) ×1 copy', median(() => {
      for (const f of china.features) path(f.geometry as never)
    }))
    report('  createWorldCopyProjection', median(() => { createWorldCopyProjection(proj, -1) }, 7, 20))
    expect(true).toBe(true)
  }, 900_000)
})
