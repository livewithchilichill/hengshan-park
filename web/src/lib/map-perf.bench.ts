/**
 * 地图性能基准。用法：
 *   npx vitest run --configLoader native --pool threads src/lib/map-perf.bench.test.ts
 * 不进生产打包（只在测试里 import）。
 */
import { readFileSync } from 'node:fs'
import { feature } from 'topojson-client'

export const BENCH_SIZE = { width: 1440, height: 900 }

export function loadBenchGeometry() {
  const china = JSON.parse(readFileSync(new URL('../../public/data/china-approved.geojson', import.meta.url), 'utf8'))
  const world = JSON.parse(readFileSync(new URL('../../../node_modules/world-atlas/land-110m.json', import.meta.url), 'utf8'))
  return { china, land: feature(world, world.objects.land as never) as never }
}

/** 中位数，避免 JIT 与 GC 造成的单次抖动。 */
export function median(fn: (i: number) => void, rounds = 7, perRound = 5): number {
  for (let i = 0; i < 3; i++) fn(i)
  const samples: number[] = []
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now()
    for (let i = 0; i < perRound; i++) fn(r * perRound + i)
    samples.push((performance.now() - t0) / perRound)
  }
  samples.sort((a, b) => a - b)
  return samples[Math.floor(samples.length / 2)]
}

export function report(label: string, ms: number, budget = 16.7) {
  console.log(`BENCH ${label}: ${ms.toFixed(2)} ms  (${(ms / budget * 100).toFixed(0)}% of 16.7ms frame)`)
}
