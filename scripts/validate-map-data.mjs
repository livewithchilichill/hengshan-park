import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const publicDataRoot = path.resolve(root, 'web/public/data')
const referenceMasterRoot = publicDataRoot
const boundaryTypes = new Set(['national', 'maritime', 'province'])
const shaPattern = /^[a-f0-9]{64}$/i
const referencePattern = /^\/data\/[a-zA-Z0-9_-]+\.(eps|pdf|png|jpe?g)$/i
const derivedPattern = /^\/data\/[a-zA-Z0-9_-]+\.geojson$/i

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function officialUrl(value) {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
      (url.hostname === 'mnr.gov.cn' || url.hostname.endsWith('.mnr.gov.cn'))
  } catch {
    return false
  }
}

export function validateManifestMetadata(manifest) {
  check(manifest && typeof manifest === 'object', 'Manifest must be an object.')
  check(manifest.projection === 'Equal Earth', 'Manifest projection must be Equal Earth.')
  check(manifest.coordinateSystem === 'WGS84', 'Coordinates must be explicitly WGS84, not tile pixels/GCJ-02.')
  const china = manifest.china
  check(china && ['pending', 'verified'].includes(china.status), 'china.status must be pending or verified.')
  check(derivedPattern.test(china.path), 'China path must be a local /data/name.geojson path.')
  check(officialUrl(china.source), 'Source must identify an actual official MNR record/API URL.')
  if (china.status === 'pending') return china
  check(shaPattern.test(china.sha256 ?? ''), 'Derived GeoJSON requires a SHA-256 digest.')
  if (china.method === 'official-reference-trace') {
    check(referencePattern.test(china.reference?.path ?? ''), 'Official reference must be a local EPS/PDF/image.')
    check(shaPattern.test(china.reference?.sha256 ?? ''), 'Official reference requires a SHA-256 digest.')
  } else {
    check(typeof china.approvalNumber === 'string' && china.approvalNumber.trim().length > 0,
      'A non-trace data source requires its recorded approval number.')
  }
  return china
}

function validatePosition(position, location) {
  check(Array.isArray(position) && position.length === 2, `${location}: expected a 2D [longitude, latitude] position.`)
  check(position.every(Number.isFinite), `${location}: coordinates must be finite numbers.`)
  check(Math.abs(position[0]) <= 180 && Math.abs(position[1]) <= 90,
    `${location}: coordinate outside WGS84 longitude/latitude bounds.`)
}

function validateLine(line, location, ring = false) {
  check(Array.isArray(line) && line.length >= (ring ? 4 : 2), `${location}: insufficient coordinate positions.`)
  line.forEach((position, index) => validatePosition(position, `${location}[${index}]`))
  if (ring) {
    check(line[0][0] === line.at(-1)[0] && line[0][1] === line.at(-1)[1], `${location}: polygon ring must be closed.`)
    check(new Set(line.map((point) => point.join(','))).size >= 3, `${location}: polygon ring is degenerate.`)
  }
}

function validateGeometry(geometry, location, depth = 0) {
  check(geometry && typeof geometry === 'object', `${location}: missing geometry.`)
  check(!Object.hasOwn(geometry, 'crs'), `${location}: CRS overrides are not accepted.`)
  check(depth <= 8, `${location}: geometry nesting exceeds limit.`)
  const coordinates = geometry.coordinates
  switch (geometry.type) {
    case 'LineString':
      validateLine(coordinates, location)
      break
    case 'MultiLineString':
      check(Array.isArray(coordinates) && coordinates.length > 0, `${location}: empty multiline geometry.`)
      coordinates.forEach((line, index) => validateLine(line, `${location}[${index}]`))
      break
    case 'Polygon':
      check(Array.isArray(coordinates) && coordinates.length > 0, `${location}: empty polygon geometry.`)
      coordinates.forEach((ring, index) => validateLine(ring, `${location}[${index}]`, true))
      break
    case 'MultiPolygon':
      check(Array.isArray(coordinates) && coordinates.length > 0, `${location}: empty multipolygon geometry.`)
      coordinates.forEach((polygon, polygonIndex) => {
        check(Array.isArray(polygon) && polygon.length > 0, `${location}[${polygonIndex}]: empty polygon.`)
        polygon.forEach((ring, ringIndex) => validateLine(ring, `${location}[${polygonIndex}][${ringIndex}]`, true))
      })
      break
    case 'GeometryCollection':
      check(Array.isArray(geometry.geometries) && geometry.geometries.length > 0, `${location}: empty geometry collection.`)
      geometry.geometries.forEach((item, index) => validateGeometry(item, `${location}.geometries[${index}]`, depth + 1))
      break
    default:
      throw new Error(`${location}: ${geometry.type} is not a supported boundary geometry.`)
  }
}

function ringArea(ring) {
  return ring.slice(1).reduce((area, point, index) =>
    area + ring[index][0] * point[1] - point[0] * ring[index][1], 0) / 2
}

function ringSignature(ring) {
  const positions = ring.slice(0, -1).map((point) => point.join(','))
  let start = 0
  for (let index = 1; index < positions.length; index++) {
    if (positions[index] < positions[start]) start = index
  }
  return positions.slice(start).concat(positions.slice(0, start)).join(';')
}

function pointInRing(point, ring) {
  let inside = false
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const a = ring[index], b = ring[previous]
    if ((a[1] > point[1]) !== (b[1] > point[1]) &&
      point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside
    }
  }
  return inside
}

function validateExtent(position, extent, location) {
  check(position[0] >= extent[0] && position[0] <= extent[2] &&
    position[1] >= extent[1] && position[1] <= extent[3],
  `${location}: position outside the accepted China source-panel extent.`)
}

function validateLandPolygons(geometry, location, extent) {
  check(geometry?.type === 'MultiPolygon', `${location}: expected MultiPolygon land geometry.`)
  validateGeometry(geometry, location)
  const exteriors = new Set()
  geometry.coordinates.forEach((polygon, polygonIndex) => {
    polygon.forEach((ring, ringIndex) => {
      const ringLocation = `${location}[${polygonIndex}][${ringIndex}]`
      ring.forEach((position, positionIndex) => validateExtent(position, extent, `${ringLocation}[${positionIndex}]`))
      const area = ringArea(ring)
      check(ringIndex === 0 ? area > 0 : area < 0,
        `${ringLocation}: zero-area ring or incorrect RFC 7946 exterior/hole winding.`)
      if (ringIndex > 0) {
        check(ring.slice(0, -1).every((position) => pointInRing(position, polygon[0])),
          `${ringLocation}: hole lies outside its exterior polygon.`)
      }
    })
    const signature = ringSignature(polygon[0])
    check(!exteriors.has(signature), `${location}[${polygonIndex}]: duplicate land/island exterior ring.`)
    exteriors.add(signature)
  })
}

export function validateFineLand(collection) {
  check(collection.chinaMainlandCoastline?.type === 'LineString',
    'chinaMainlandCoastline: expected the required source coastline LineString.')
  validateGeometry(collection.chinaMainlandCoastline, 'chinaMainlandCoastline')
  collection.chinaMainlandCoastline.coordinates.forEach((position, index) =>
    validateExtent(position, [105, 18, 128, 43], `chinaMainlandCoastline[${index}]`))
  check(new Set(collection.chinaMainlandCoastline.coordinates.map((position) => position.join(','))).size >= 2,
    'chinaMainlandCoastline: degenerate source coastline.')
  validateLandPolygons(collection.chinaLandGeometry, 'chinaLandGeometry', [70, 15, 138, 56])
  validateLandPolygons(collection.chinaIslandLandGeometry, 'chinaIslandLandGeometry', [105, 15, 130, 45])
}

export function validateGeoJson(collection) {
  check(collection?.type === 'FeatureCollection' && Array.isArray(collection.features), 'Expected GeoJSON FeatureCollection.')
  check(!Object.hasOwn(collection, 'crs'), 'Collection CRS overrides are not accepted.')
  check(collection.features.length > 0 && collection.features.length <= 100_000, 'Feature count outside accepted limits.')
  const counts = { national: 0, maritime: 0, province: 0 }
  collection.features.forEach((feature, index) => {
    const location = `features[${index}]`
    check(feature?.type === 'Feature' && !Object.hasOwn(feature, 'crs'), `${location}: expected a feature without CRS override.`)
    const kind = feature.properties?.boundaryType
    check(boundaryTypes.has(kind), `${location}: boundaryType must be national, maritime or province.`)
    validateGeometry(feature.geometry, `${location}.geometry`)
    counts[kind] += 1
  })
  boundaryTypes.forEach((kind) => check(counts[kind] > 0, `Missing ${kind} boundary layer.`))
  validateFineLand(collection)
  return counts
}

function resolveAssetPath(dataRoot, localUrl, label) {
  const assetPath = path.resolve(dataRoot, path.basename(localUrl))
  check(path.dirname(assetPath) === dataRoot, `${localUrl}: asset resolved outside ${label}.`)
  return assetPath
}

async function readVerifiedAsset(assetPath, localUrl, expectedHash, maxBytes) {
  check((await stat(assetPath)).size <= maxBytes, `${localUrl}: asset exceeds file-size limit.`)
  const bytes = await readFile(assetPath)
  const digest = createHash('sha256').update(bytes).digest('hex')
  check(digest.toLowerCase() === expectedHash.toLowerCase(), `${localUrl}: SHA-256 mismatch. Refusing untracked changes.`)
  return bytes
}

async function readAsset(localUrl, expectedHash, maxBytes) {
  const assetPath = resolveAssetPath(publicDataRoot, localUrl, 'web public data directory')
  return readVerifiedAsset(assetPath, localUrl, expectedHash, maxBytes)
}

async function readReferenceAsset(localUrl, expectedHash, maxBytes) {
  const assetPath = resolveAssetPath(referenceMasterRoot, localUrl, 'map masters directory')
  return readVerifiedAsset(assetPath, localUrl, expectedHash, maxBytes)
}

const assetByteLimit = 64 * 1024 * 1024
const derivedSkipLog = 'Derived-only mode: local official reference file was not read.'
const verifiedSummary = 'This checks geometry and recorded source hashes. It does not certify geographic accuracy, review status or legal compliance of the derived map.'
const pendingSummary = 'Official reference recorded; derived boundary geometry is still pending validation. No unverified boundaries will be drawn.'

export function acceptedBoundaryCollection() {
  return {
    type: 'FeatureCollection',
    features: [...boundaryTypes].map((boundaryType) => ({
      type: 'Feature', properties: { boundaryType },
      geometry: { type: 'LineString', coordinates: [[100, 20], [101, 21]] },
    })),
    chinaMainlandCoastline: { type: 'LineString', coordinates: [[108, 21.5], [121, 31], [124.4, 40.1]] },
    chinaLandGeometry: { type: 'MultiPolygon', coordinates: [[[[74, 22], [120, 20], [134, 48], [85, 53], [74, 22]]]] },
    chinaIslandLandGeometry: { type: 'MultiPolygon', coordinates: [[[[110, 18.5], [111, 18.5], [111, 19.5], [110, 19.5], [110, 18.5]]]] },
  }
}

export async function validateMapFromManifest(manifest, argv = [], io = {}) {
  const loadAsset = io.readAsset ?? readAsset
  const loadReference = io.readReferenceAsset ?? (io.readAsset ? io.readAsset : readReferenceAsset)
  const log = io.log ?? console.log
  const china = validateManifestMetadata(manifest)
  if (china.status === 'pending') {
    check(!argv.includes('--require-verified'), 'Official boundary trace is still pending validation.')
    log(pendingSummary)
    return
  }
  if (china.method === 'official-reference-trace') {
    if (argv.includes('--derived-only')) log(derivedSkipLog)
    else await loadReference(china.reference.path, china.reference.sha256, assetByteLimit)
  }
  const bytes = await loadAsset(china.path, china.sha256, assetByteLimit)
  const counts = validateGeoJson(JSON.parse(bytes.toString('utf8')))
  log(`Map assets validated: national=${counts.national}, maritime=${counts.maritime}, province=${counts.province}.`)
  log(verifiedSummary)
  return counts
}

export async function assertDerivedOnlyContract(sample) {
  const derivedPath = '/data/china-approved.geojson'
  const referencePath = '/data/china-official-reference.eps'
  const derivedBytes = Buffer.from(JSON.stringify(sample))
  const derivedHash = createHash('sha256').update(derivedBytes).digest('hex')
  const referenceBytes = Buffer.from('official-reference')
  const referenceHash = createHash('sha256').update(referenceBytes).digest('hex')
  const verifiedLogs = [
    'Map assets validated: national=1, maritime=1, province=1.',
    verifiedSummary,
  ]

  function manifestWith(hash) {
    return {
      projection: 'Equal Earth', coordinateSystem: 'WGS84',
      china: {
        status: 'verified', source: 'http://bzdt.ch.mnr.gov.cn/browse.html',
        method: 'official-reference-trace', path: derivedPath,
        sha256: hash, approvalNumber: null,
        reference: { path: referencePath, sha256: referenceHash },
      },
    }
  }

  function reader(files) {
    const calls = []
    const readAsset = async (localUrl, expectedHash, limit) => {
      calls.push({ localUrl, expectedHash, limit })
      const bytes = files.get(localUrl)
      if (!bytes) {
        const error = new Error(`ENOENT: no such file or directory, open '${localUrl}'`)
        error.code = 'ENOENT'
        throw error
      }
      check(bytes.length <= limit, `${localUrl}: asset exceeds file-size limit.`)
      const digest = createHash('sha256').update(bytes).digest('hex')
      check(digest.toLowerCase() === String(expectedHash).toLowerCase(), `${localUrl}: SHA-256 mismatch. Refusing untracked changes.`)
      return bytes
    }
    return { calls, readAsset }
  }

  const present = new Map([[derivedPath, derivedBytes], [referencePath, referenceBytes]])
  const missingReference = new Map([[derivedPath, derivedBytes]])

  {
    const logs = []
    const { calls, readAsset } = reader(present)
    const counts = await validateMapFromManifest(manifestWith(derivedHash), ['--require-verified'], {
      readAsset, log: (message) => logs.push(message),
    })
    assert.deepEqual(counts, { national: 1, maritime: 1, province: 1 })
    assert.deepEqual(calls.map((call) => call.localUrl), [referencePath, derivedPath])
    assert.equal(calls[0].expectedHash, referenceHash)
    assert.equal(calls[1].expectedHash, derivedHash)
    assert.equal(calls.every((call) => call.limit === assetByteLimit), true)
    assert.deepEqual(logs, verifiedLogs)
  }

  {
    const { calls, readAsset } = reader(present)
    await validateMapFromManifest(manifestWith(derivedHash), [], { readAsset, log() {} })
    assert.deepEqual(calls.map((call) => call.localUrl), [referencePath, derivedPath])
  }

  {
    const { calls, readAsset } = reader(missingReference)
    await assert.rejects(
      () => validateMapFromManifest(manifestWith(derivedHash), ['--require-verified'], { readAsset, log() {} }),
      (error) => error.code === 'ENOENT' && error.message.includes(referencePath),
    )
    assert.deepEqual(calls.map((call) => call.localUrl), [referencePath])
  }

  {
    const logs = []
    const { calls, readAsset } = reader(missingReference)
    const counts = await validateMapFromManifest(manifestWith(derivedHash), ['--derived-only'], {
      readAsset, log: (message) => logs.push(message),
    })
    assert.deepEqual(counts, { national: 1, maritime: 1, province: 1 })
    assert.deepEqual(calls, [{ localUrl: derivedPath, expectedHash: derivedHash, limit: assetByteLimit }])
    assert.deepEqual(logs, [derivedSkipLog, ...verifiedLogs])
  }

  {
    const logs = []
    const { calls, readAsset } = reader(missingReference)
    const counts = await validateMapFromManifest(manifestWith(derivedHash), ['--require-verified', '--derived-only'], {
      readAsset, log: (message) => logs.push(message),
    })
    assert.deepEqual(counts, { national: 1, maritime: 1, province: 1 })
    assert.deepEqual(calls.map((call) => call.localUrl), [derivedPath])
    assert.equal(logs[0], derivedSkipLog)
  }

  {
    const pending = manifestWith(derivedHash)
    pending.china.status = 'pending'
    const logs = []
    const { calls, readAsset } = reader(present)
    const result = await validateMapFromManifest(pending, [], { readAsset, log: (message) => logs.push(message) })
    assert.equal(result, undefined)
    assert.deepEqual(logs, [pendingSummary])
    assert.equal(calls.length, 0)
    await assert.rejects(
      () => validateMapFromManifest(pending, ['--require-verified'], { readAsset, log() {} }),
      /Official boundary trace is still pending validation\./,
    )
    await assert.rejects(
      () => validateMapFromManifest(pending, ['--require-verified', '--derived-only'], { readAsset, log() {} }),
      /Official boundary trace is still pending validation\./,
    )
    assert.equal(calls.length, 0)
  }

  {
    const wrongHash = 'ab'.repeat(32)
    const { calls, readAsset } = reader(missingReference)
    await assert.rejects(
      () => validateMapFromManifest(manifestWith(wrongHash), ['--derived-only'], { readAsset, log() {} }),
      /\/data\/china-approved\.geojson: SHA-256 mismatch\. Refusing untracked changes\./,
    )
    assert.deepEqual(calls, [{ localUrl: derivedPath, expectedHash: wrongHash, limit: assetByteLimit }])
  }

  const fieldCases = []
  {
    const manifest = manifestWith(derivedHash)
    delete manifest.china.reference.sha256
    fieldCases.push([manifest, /Official reference requires a SHA-256 digest\./])
  }
  {
    const manifest = manifestWith(derivedHash)
    manifest.china.reference.path = '/data/../../outside.eps'
    fieldCases.push([manifest, /Official reference must be a local EPS\/PDF\/image\./])
  }
  {
    const manifest = manifestWith(derivedHash)
    manifest.projection = 'Web Mercator'
    fieldCases.push([manifest, /Manifest projection must be Equal Earth\./])
  }
  {
    const manifest = manifestWith(derivedHash)
    manifest.coordinateSystem = 'GCJ-02'
    fieldCases.push([manifest, /Coordinates must be explicitly WGS84/])
  }
  {
    const manifest = manifestWith(derivedHash)
    manifest.china.path = '/tmp/china-approved.geojson'
    fieldCases.push([manifest, /China path must be a local \/data\/name\.geojson path\./])
  }
  {
    const manifest = manifestWith(derivedHash)
    manifest.china.source = 'https://example.com/map'
    fieldCases.push([manifest, /Source must identify an actual official MNR record\/API URL\./])
  }
  for (const [manifest, pattern] of fieldCases) {
    const { calls, readAsset } = reader(missingReference)
    await assert.rejects(
      () => validateMapFromManifest(manifest, ['--derived-only'], { readAsset, log() {} }),
      pattern,
    )
    assert.equal(calls.length, 0)
  }

  async function rejectGeometry(mutate, pattern) {
    const invalid = structuredClone(sample)
    mutate(invalid)
    const bytes = Buffer.from(JSON.stringify(invalid))
    const hash = createHash('sha256').update(bytes).digest('hex')
    const { calls, readAsset } = reader(new Map([[derivedPath, bytes]]))
    await assert.rejects(
      () => validateMapFromManifest(manifestWith(hash), ['--derived-only'], { readAsset, log() {} }),
      pattern,
    )
    assert.deepEqual(calls.map((call) => call.localUrl), [derivedPath])
  }
  await rejectGeometry((collection) => {
    collection.features[0].geometry.coordinates[0] = [181, 10]
  }, /outside WGS84 longitude\/latitude bounds/)
  await rejectGeometry((collection) => {
    collection.features[0].geometry.coordinates[0] = [Infinity, 10]
  }, /coordinates must be finite numbers/)
  await rejectGeometry((collection) => {
    collection.features[0].geometry = { type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0]]] }
  }, /polygon ring must be closed/)
  await rejectGeometry((collection) => {
    collection.features.pop()
  }, /Missing province boundary layer/)
  await rejectGeometry((collection) => {
    delete collection.chinaLandGeometry
  }, /chinaLandGeometry/)
}

async function selfTest() {
  const sample = acceptedBoundaryCollection()
  assert.deepEqual(validateGeoJson(sample), { national: 1, maritime: 1, province: 1 })
  for (const badPosition of [[Infinity, 10], [181, 10], [10, 91], ['100', 20], [100]]) {
    const invalid = structuredClone(sample)
    invalid.features[0].geometry.coordinates[0] = badPosition
    assert.throws(() => validateGeoJson(invalid))
  }
  const missing = structuredClone(sample)
  missing.features.pop()
  assert.throws(() => validateGeoJson(missing), /Missing province/)
  const projected = structuredClone(sample)
  projected.crs = { type: 'name', properties: { name: 'EPSG:3857' } }
  assert.throws(() => validateGeoJson(projected), /CRS/)
  const ring = structuredClone(sample)
  ring.features[0].geometry = { type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [1, 0]]] }
  assert.throws(() => validateGeoJson(ring), /closed/)
  for (const field of ['chinaMainlandCoastline', 'chinaLandGeometry', 'chinaIslandLandGeometry']) {
    const missingLand = structuredClone(sample)
    delete missingLand[field]
    assert.throws(() => validateGeoJson(missingLand), new RegExp(field))
    const override = structuredClone(sample)
    override[field].crs = { type: 'name', properties: { name: 'EPSG:3857' } }
    assert.throws(() => validateGeoJson(override), /CRS/)
  }
  for (const badPosition of [[Infinity, 19], [NaN, 19], [110, 19, 1], ['110', 19], [10, 19], [110, 2]]) {
    const invalidLand = structuredClone(sample)
    invalidLand.chinaIslandLandGeometry.coordinates[0][0][0] = badPosition
    assert.throws(() => validateGeoJson(invalidLand))
  }
  const wrongType = structuredClone(sample)
  wrongType.chinaLandGeometry.type = 'Polygon'
  assert.throws(() => validateGeoJson(wrongType), /MultiPolygon/)
  const openIsland = structuredClone(sample)
  openIsland.chinaIslandLandGeometry.coordinates[0][0].pop()
  assert.throws(() => validateGeoJson(openIsland), /closed/)
  const degenerateIsland = structuredClone(sample)
  degenerateIsland.chinaIslandLandGeometry.coordinates[0][0] = [[110, 19], [110, 19], [111, 19], [110, 19]]
  assert.throws(() => validateGeoJson(degenerateIsland), /degenerate/)
  const collinearIsland = structuredClone(sample)
  collinearIsland.chinaIslandLandGeometry.coordinates[0][0] = [[110, 19], [111, 19], [112, 19], [110, 19]]
  assert.throws(() => validateGeoJson(collinearIsland), /zero-area/)
  const reversedIsland = structuredClone(sample)
  reversedIsland.chinaIslandLandGeometry.coordinates[0][0].reverse()
  assert.throws(() => validateGeoJson(reversedIsland), /winding/)
  const duplicateIsland = structuredClone(sample)
  duplicateIsland.chinaIslandLandGeometry.coordinates.push(structuredClone(duplicateIsland.chinaIslandLandGeometry.coordinates[0]))
  assert.throws(() => validateGeoJson(duplicateIsland), /duplicate/)
  const rotatedDuplicate = structuredClone(sample)
  const exterior = rotatedDuplicate.chinaIslandLandGeometry.coordinates[0][0]
  const rotated = exterior.slice(1, -1).concat([exterior[0], exterior[1]])
  rotatedDuplicate.chinaIslandLandGeometry.coordinates.push([rotated])
  assert.throws(() => validateGeoJson(rotatedDuplicate), /duplicate/)
  const outsideHole = structuredClone(sample)
  outsideHole.chinaIslandLandGeometry.coordinates[0].push([[120, 20], [120, 21], [121, 21], [121, 20], [120, 20]])
  assert.throws(() => validateGeoJson(outsideHole), /outside its exterior/)
  const wrongHoleWinding = structuredClone(sample)
  wrongHoleWinding.chinaIslandLandGeometry.coordinates[0].push([[110.2, 18.7], [110.4, 18.7], [110.4, 18.9], [110.2, 18.9], [110.2, 18.7]])
  assert.throws(() => validateGeoJson(wrongHoleWinding), /winding/)
  const validHole = structuredClone(sample)
  validHole.chinaIslandLandGeometry.coordinates[0].push([[110.2, 18.7], [110.2, 18.9], [110.4, 18.9], [110.4, 18.7], [110.2, 18.7]])
  assert.deepEqual(validateGeoJson(validHole), { national: 1, maritime: 1, province: 1 })
  const outsideCoast = structuredClone(sample)
  outsideCoast.chinaMainlandCoastline.coordinates[1] = [140, 30]
  assert.throws(() => validateGeoJson(outsideCoast), /source-panel extent/)
  const degenerateCoast = structuredClone(sample)
  degenerateCoast.chinaMainlandCoastline.coordinates = [[108, 21], [108, 21]]
  assert.throws(() => validateGeoJson(degenerateCoast), /degenerate source coastline/)
  assert.equal(officialUrl('http://bzdt.ch.mnr.gov.cn/browse.html'), true)
  assert.equal(officialUrl('https://mnr.gov.cn.example.com/'), false)
  const traceManifest = {
    projection: 'Equal Earth', coordinateSystem: 'WGS84',
    china: {
      status: 'verified', source: 'http://bzdt.ch.mnr.gov.cn/browse.html',
      method: 'official-reference-trace', path: '/data/china-approved.geojson',
      sha256: 'a'.repeat(64), approvalNumber: null,
      reference: { path: '/data/china-official-reference.eps', sha256: 'b'.repeat(64) },
    },
  }
  assert.equal(validateManifestMetadata(traceManifest).method, 'official-reference-trace')
  const invalidReference = structuredClone(traceManifest)
  invalidReference.china.reference.path = '/data/../../outside.eps'
  assert.throws(() => validateManifestMetadata(invalidReference), /reference/)
  const nonTrace = structuredClone(traceManifest)
  nonTrace.china.method = 'authorised-vector-data'
  assert.throws(() => validateManifestMetadata(nonTrace), /approval number/)
  await assertDerivedOnlyContract(sample)
  console.log('Map validator self-test passed: required boundary/land fields, finite 2D WGS84, China panel extents, closed/nondegenerate rings, winding, duplicate islands, external holes and source host.')
}

async function main() {
  if (process.argv.includes('--self-test')) return selfTest()
  await selfTest()
  const manifest = JSON.parse(await readFile(path.join(publicDataRoot, 'map-manifest.json'), 'utf8'))
  await validateMapFromManifest(manifest, process.argv)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Map validation failed: ${error.message}`)
    process.exitCode = 1
  })
}
