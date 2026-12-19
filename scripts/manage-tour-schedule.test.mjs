import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runTourScheduleCli } from './manage-tour-schedule.mjs'

const production = fileURLToPath(new URL('../web/public/data/schedule.json', import.meta.url))
const temporaryRoot = resolve(tmpdir())
let directory
let target
let input
let baseline

beforeEach(async () => {
  directory = await mkdtemp(join(temporaryRoot, 'chilichill-schedule-'))
  target = join(directory, 'schedule.json')
  input = join(directory, 'updates.json')
  await copyFile(production, target)
  baseline = JSON.parse(await readFile(target, 'utf8'))
})

afterEach(async () => {
  const location = relative(temporaryRoot, resolve(directory))
  assert.ok(!isAbsolute(location) && !location.startsWith('..') && location.startsWith('chilichill-schedule-'))
  await rm(directory, { recursive: true, force: true })
})

async function run(mode) {
  const args = [mode]
  if (mode === 'import') args.push(input)
  args.push('--target', target)
  const stdout = []
  const stderr = []
  const status = await runTourScheduleCli(args, { log: message => stdout.push(message), error: message => stderr.push(message) })
  return { status, stdout: stdout.join('\n'), stderr: stderr.join('\n') }
}

async function rejectedUpdate(update, error) {
  const before = await readFile(target, 'utf8')
  await writeFile(input, JSON.stringify(update), 'utf8')
  const result = await run('import')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, error)
  assert.equal(await readFile(target, 'utf8'), before)
  assert.deepEqual((await readdir(directory)).sort(), ['schedule.json', 'updates.json'])
}

test('validate reads a temporary production copy without rewriting its bytes', async () => {
  const before = await readFile(target, 'utf8')
  const result = await run('validate')
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Validated \d+ sourced performances/)
  assert.equal(await readFile(target, 'utf8'), before)
})

test('import upserts an existing stable ID once and retains unrelated performances', async () => {
  const existing = baseline.stops[0]
  const replacement = { ...existing, venue: 'Updated Test Venue', status: 'announced' }
  await writeFile(input, JSON.stringify({ stops: [replacement] }), 'utf8')
  const result = await run('import')
  assert.equal(result.status, 0, result.stderr)
  const imported = JSON.parse(await readFile(target, 'utf8'))
  assert.equal(imported.stops.length, baseline.stops.length)
  assert.equal(imported.stops.filter(stop => stop.id === existing.id).length, 1)
  assert.deepEqual(imported.stops.find(stop => stop.id === existing.id), replacement)
  const untouched = baseline.stops.find(stop => stop.id !== existing.id)
  assert.deepEqual(imported.stops.find(stop => stop.id === untouched.id), untouched)
  assert.deepEqual((await readdir(directory)).sort(), ['schedule.json', 'updates.json'])
})

test('an invalid calendar date rejects the whole batch without writing a partial update', async () => {
  await rejectedUpdate({ stops: [
    { ...baseline.stops[0], venue: 'Must Not Be Published' },
    { ...baseline.stops[1], date: '2024-02-30' },
  ] }, /expected a real YYYY-MM-DD calendar date/)
})

test('full-record upsert preserves optional event day and stage for future updates', async () => {
  const existing = baseline.stops.find(stop => stop.id === 'festival-2026-08-29-qinhuangdao')
  const replacement = { ...existing, eventDay: 2, stage: 'Updated Test Stage' }
  await writeFile(input, JSON.stringify({ stops: [replacement] }), 'utf8')
  const result = await run('import')
  assert.equal(result.status, 0, result.stderr)
  const imported = JSON.parse(await readFile(target, 'utf8'))
  assert.deepEqual(imported.stops.find(stop => stop.id === replacement.id), replacement)
  assert.equal(imported.stops.length, baseline.stops.length)
  await rejectedUpdate({ stops: [{ ...replacement, eventDay: 0 }] }, /expected a positive safe integer/)
  await rejectedUpdate({ stops: [{ ...replacement, stage: ' ' }] }, /expected a nonempty, trimmed stage name/)
})

test('excluded publisher cannot be restored as primary or supplementary evidence by an old import', async () => {
  for (const patch of [{ sourceUrl: 'https://www.df962388.com/old-show' }, { additionalSources: [{ url: 'https://archive.df962388.com/old-show', title: 'Old archive' }] }]) {
    await rejectedUpdate({ stops: [{ ...baseline.stops[0], ...patch }] }, /source publisher is excluded/)
  }
})

test('import retains null exact dates and confirmed occurrence years without parsing date-like IDs', async () => {
  const replacement = { ...baseline.stops[0], date: null, year: 2024, status: 'announced', evidence: { scheduleConfidence: 'low', venueConfidence: 'low', occurrence: 'confirmed', note: 'Known performance; exact date unavailable.' } }
  await writeFile(input, JSON.stringify({ stops: [replacement] }), 'utf8')
  const result = await run('import')
  assert.equal(result.status, 0, result.stderr)
  const imported = JSON.parse(await readFile(target, 'utf8'))
  assert.deepEqual(imported.stops.find(stop => stop.id === replacement.id), replacement)
})

test('repeated update IDs cannot overwrite the temporary production snapshot', async () => {
  await rejectedUpdate({ stops: [baseline.stops[0], { ...baseline.stops[0], venue: 'Duplicate ID' }] }, /invalid or repeated ID/)
})

test('repeated city update IDs reject the batch before changing either collection', async () => {
  const city = { id: 'test-city', name: 'Test City', nameEn: 'Test City', province: 'Test Province', lat: 1, lng: 2, timezone: 'Etc/UTC' }
  await rejectedUpdate({ cities: [city, { ...city, lat: 3 }], stops: [baseline.stops[0]] }, /invalid or repeated ID/)
})

test('import refuses duplicate IDs already present in the original snapshot instead of silently deduplicating them', async () => {
  await writeFile(target, JSON.stringify({ ...baseline, stops: [...baseline.stops, baseline.stops[0]] }), 'utf8')
  await rejectedUpdate({ stops: [{ ...baseline.stops[0], venue: 'Must Not Be Published' }] }, /Existing schedule is invalid:.*duplicate stop ID/)
})

test('import retains independent confidence and confirmed-occurrence evidence without upgrading venue precision', async () => {
  const existing = baseline.stops[0]
  const replacement = {
    ...existing, status: 'documented', location: null, locationPrecision: 'city-center',
    evidence: { scheduleConfidence: 'medium', venueConfidence: 'low', occurrence: 'confirmed', note: 'Occurrence confirmed; exact venue remains unresolved.' },
  }
  await writeFile(input, JSON.stringify({ stops: [replacement] }), 'utf8')
  const result = await run('import')
  assert.equal(result.status, 0, result.stderr)
  const imported = JSON.parse(await readFile(target, 'utf8'))
  assert.deepEqual(imported.stops.find(stop => stop.id === existing.id), replacement)
  assert.deepEqual(imported.excludedStopIds, baseline.excludedStopIds)
})

for (const [label, evidence] of [
  ['unverified', { scheduleConfidence: 'high', venueConfidence: 'high', occurrence: 'unverified', note: 'Only a schedule announcement is available.' }],
  ['low-schedule', { scheduleConfidence: 'low', venueConfidence: 'high', occurrence: 'confirmed', note: 'The date is not sufficiently substantiated.' }],
  ['malformed', { scheduleConfidence: 'certain', venueConfidence: 'high', occurrence: 'confirmed', note: 'Invalid enum.' }],
]) {
  test(`import atomically rejects documented ${label} evidence`, async () => {
    await rejectedUpdate({ stops: [
      { ...baseline.stops[0], venue: 'Must Not Be Published' },
      { ...baseline.stops[1], status: 'documented', evidence },
    ] }, /documented requires confirmed occurrence|expected schedule\/venue confidence/)
  })
}

test('excluding an active ID removes it and retains the persistent withdrawal tombstone', async () => {
  const withdrawn = baseline.stops[0]
  await writeFile(input, JSON.stringify({ stops: [], excludeStopIds: [withdrawn.id] }), 'utf8')
  const result = await run('import')
  assert.equal(result.status, 0, result.stderr)
  const imported = JSON.parse(await readFile(target, 'utf8'))
  assert.equal(imported.stops.length, baseline.stops.length - 1)
  assert.equal(imported.stops.some(stop => stop.id === withdrawn.id), false)
  assert.deepEqual(imported.excludedStopIds, [...new Set([...(baseline.excludedStopIds ?? []), withdrawn.id])])
  for (const unchanged of baseline.stops.filter(stop => stop.id !== withdrawn.id)) {
    assert.deepEqual(imported.stops.find(stop => stop.id === unchanged.id), unchanged)
  }
  assert.deepEqual((await readdir(directory)).sort(), ['schedule.json', 'updates.json'])
})

test('an ordinary upsert and new exclusion preserve all earlier tombstones', async () => {
  const previousExclusions = [...new Set([...(baseline.excludedStopIds ?? []), 'previous-withdrawal-test-id'])]
  await writeFile(target, JSON.stringify({ ...baseline, excludedStopIds: previousExclusions }), 'utf8')
  const updated = { ...baseline.stops[0], venue: 'Updated And Retained Venue' }
  const withdrawn = baseline.stops[1]
  await writeFile(input, JSON.stringify({ stops: [updated], excludeStopIds: [withdrawn.id] }), 'utf8')
  const result = await run('import')
  assert.equal(result.status, 0, result.stderr)
  const imported = JSON.parse(await readFile(target, 'utf8'))
  assert.deepEqual(imported.stops.find(stop => stop.id === updated.id), updated)
  assert.equal(imported.stops.some(stop => stop.id === withdrawn.id), false)
  assert.deepEqual(imported.excludedStopIds, [...previousExclusions, withdrawn.id])
  await writeFile(input, JSON.stringify({ stops: [{ ...updated, venue: 'Next Update' }] }), 'utf8')
  const ordinary = await run('import')
  assert.equal(ordinary.status, 0, ordinary.stderr)
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')).excludedStopIds, imported.excludedStopIds)
})

test('a withdrawn stable ID cannot be reimported in any performance status', async () => {
  const withdrawn = baseline.stops[0]
  await writeFile(input, JSON.stringify({ stops: [], excludeStopIds: [withdrawn.id] }), 'utf8')
  const removal = await run('import')
  assert.equal(removal.status, 0, removal.stderr)
  for (const status of ['documented', 'announced', 'cancelled']) {
    await rejectedUpdate({ stops: [{ ...withdrawn, status }] }, /restore a withdrawn performance/)
  }
})

test('excluding and reimporting the same ID in one update is rejected atomically', async () => {
  const stop = baseline.stops[0]
  await rejectedUpdate({ stops: [stop], excludeStopIds: [stop.id] }, /restore a withdrawn performance/)
})

test('an invalid row prevents both staged removal and otherwise valid upserts', async () => {
  await rejectedUpdate({ excludeStopIds: [baseline.stops[0].id], stops: [
    { ...baseline.stops[1], venue: 'Must Not Be Published' },
    { ...baseline.stops[2], date: '2026-04-31' },
  ] }, /expected a real YYYY-MM-DD calendar date/)
})

for (const [index, excludeStopIds] of [null, {}, 'withdrawn-id', [null], [1], [''], [' padded '], ['same', 'same']].entries()) {
  test(`malformed excludeStopIds batch ${index} cannot rewrite the snapshot`, async () => {
    await rejectedUpdate({ stops: [], excludeStopIds }, /excludeStopIds must contain unique, nonempty trimmed IDs/)
  })
}

test('validate rejects an active performance listed in the exclusion tombstones without rewriting it', async () => {
  const exclusions = [...new Set([...(baseline.excludedStopIds ?? []), baseline.stops[0].id])]
  await writeFile(target, JSON.stringify({ ...baseline, excludedStopIds: exclusions }), 'utf8')
  const before = await readFile(target, 'utf8')
  const result = await run('validate')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /withdrawn performance cannot appear in the active schedule/)
  assert.equal(await readFile(target, 'utf8'), before)
})

test('invalid original exclusion tombstones cannot be erased through an otherwise valid import', async () => {
  await writeFile(target, JSON.stringify({ ...baseline, excludedStopIds: ['same', 'same'] }), 'utf8')
  await rejectedUpdate({ stops: [] }, /Existing schedule is invalid:.*excludedStopIds/)
})
