import { readFile, writeFile, rename } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cities } from '../web/src/data/cities.ts'
import { tourCities } from '../web/src/data/tour-cities.ts'
import { mergeTourScheduleCities, validateTourSchedule } from '../web/src/lib/tour-schedule.ts'

const defaultTarget = fileURLToPath(new URL('../web/public/data/schedule.json', import.meta.url))
const baseCities = mergeTourScheduleCities(cities, tourCities)

export async function runTourScheduleCli(argv, output = console) {
  const [mode = 'validate', ...arguments_] = argv
  try {
    let target = defaultTarget
    const targetIndex = arguments_.indexOf('--target')
    if (targetIndex >= 0) {
      const destination = arguments_[targetIndex + 1]
      if (!destination || destination.startsWith('--')) throw new Error('--target requires a file path')
      target = resolve(destination)
      arguments_.splice(targetIndex, 2)
    }
    const [input, ...extra] = arguments_
    if (extra.length || (mode === 'validate' && input !== undefined)) throw new Error('Unexpected arguments')
    let payload = JSON.parse(await readFile(target, 'utf8'))
    if (mode === 'import') {
      if (!input) throw new Error('Usage: npm run schedule:import -- path/to/updates.json [--target path/to/schedule.json]')
      const original = validateTourSchedule(payload, baseCities)
      if (!original.valid) throw new Error(`Existing schedule is invalid: ${original.error}`)
      const update = JSON.parse(await readFile(resolve(input), 'utf8'))
      if (!Array.isArray(update.stops) || (update.cities !== undefined && !Array.isArray(update.cities))) throw new Error('Update must contain stops[] and optional cities[]')
      const removals = update.excludeStopIds === undefined ? [] : update.excludeStopIds
      if (!Array.isArray(removals) || removals.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim()) || new Set(removals).size !== removals.length) throw new Error('excludeStopIds must contain unique, nonempty trimmed IDs')
      const excluded = new Set([...(payload.excludedStopIds ?? []), ...removals])
      if (update.stops.some(row => row && excluded.has(row.id))) throw new Error('Update attempts to restore a withdrawn performance; review its exclusion first')
      const mergeById = (existing, changes) => {
        const merged = new Map(existing.map(row => [row.id, row]))
        const seen = new Set()
        for (const row of changes) {
          if (!row || typeof row.id !== 'string' || seen.has(row.id)) throw new Error('Update contains an invalid or repeated ID')
          seen.add(row.id)
          merged.set(row.id, row)
        }
        return [...merged.values()]
      }
      payload = { ...payload, updatedAt: new Date().toISOString(), cities: mergeById(payload.cities, update.cities ?? []), stops: mergeById(payload.stops, update.stops).filter(row => !excluded.has(row.id)), ...(excluded.size ? { excludedStopIds: [...excluded] } : {}) }
    } else if (mode !== 'validate') throw new Error('Expected validate or import')
    const result = validateTourSchedule(payload, baseCities)
    if (!result.valid) throw new Error(result.error)
    if (mode === 'import') {
      result.schedule.stops.sort((a, b) => Number(a.date?.slice(0, 4) ?? a.year) - Number(b.date?.slice(0, 4) ?? b.year)
        || (a.date && b.date ? a.date.localeCompare(b.date) : a.date ? -1 : b.date ? 1 : 0) || a.id.localeCompare(b.id))
      // Publish only after the complete merged snapshot passes validation.
      const temporary = `${target}.${process.pid}.tmp`
      await writeFile(temporary, `${JSON.stringify(result.schedule, null, 2)}\n`, 'utf8')
      await rename(temporary, target)
    }
    output.log(`${mode === 'import' ? 'Imported' : 'Validated'} ${result.schedule.stops.length} sourced performances and ${result.schedule.cities.length} dynamic city anchors.`)
    return 0
  } catch (error) {
    output.error(error instanceof Error ? error.message : String(error))
    return 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runTourScheduleCli(process.argv.slice(2))
}
