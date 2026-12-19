import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import path from 'node:path'

const root = process.argv.find(argument => argument.startsWith('--geonames-root='))?.split('=').slice(1).join('=')
if (!root) throw new Error('Usage: node src/data/import-prefecture-anchors.mjs --geonames-root=directory-containing-chilichill-geonames-folders')
const registry = JSON.parse(await readFile(new URL('./city-registry.json', import.meta.url), 'utf8'))
const provinceMap = { 11: '22', 12: '28', 13: '10', 14: '24', 15: '20', 21: '19', 22: '05', 23: '08', 31: '23', 32: '04', 33: '02', 34: '01', 35: '07', 36: '03', 37: '25', 41: '09', 42: '12', 43: '11', 44: '30', 45: '16', 46: '31', 50: '33', 51: '32', 52: '18', 53: '29', 54: '14', 61: '26', 62: '15', 63: '06', 64: '21', 65: '13' }

// Prefectures whose official seat has a different name from the administrative region.
const seatOverrides = {
  152200: [2034312, 'Ulanhot'], 152900: [1816821, 'Bayan Hot'],
  232700: [2036597, 'Jiagedaqi'], 460400: [1800234, 'Nada'],
  522300: [1807566, 'Xingyi'], 522700: [1811764, 'Duyun'],
  532800: [1785710, 'Jinghong'], 533100: [12358512, 'Mangshi'],
  622900: [1803331, 'Linxia'], 623000: [1808181, 'Hezuo'],
  630200: [1799471, 'Ledu (Nianbo)'], 632800: [1281378, 'Delingha'],
  652700: [8521718, 'Bole'], 653200: [1281019, 'Hotan'], 654300: [1529651, 'Altay'],
}
const taiwanSeats = [
  ['taipei', '台北市', 1668341], ['new-taipei', '新北市', 1670029], ['taoyuan', '桃园市', 6696918],
  ['taichung', '台中市', 1668399], ['tainan', '台南市', 1668355], ['kaohsiung', '高雄市', 1673820],
  ['keelung', '基隆市', 1678228], ['hsinchu-city', '新竹市', 1675151], ['chiayi-city', '嘉义市', 1678836],
  ['hsinchu-county', '新竹县', 1677112], ['miaoli', '苗栗县', 1671971], ['changhua', '彰化县', 1679136],
  ['nantou', '南投县', 1671566], ['yunlin', '云林县', 1665196], ['chiayi-county', '嘉义县', 1668347],
  ['pingtung', '屏东县', 1670481], ['yilan', '宜兰县', 1674199], ['hualien', '花莲县', 1674504],
  ['taitung', '台东县', 1668295], ['penghu', '澎湖县', 1672228], ['kinmen', '金门县', 1678008],
  ['lienchiang', '连江县', 7552914],
]

async function readGazetteer(code) {
  const file = path.join(root, code === 'CN' ? 'chilichill-geonames' : `chilichill-geonames-${code}`, `${code}.txt`)
  const records = []
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    const fields = line.split('\t')
    if (fields[6] === 'P') records.push(fields)
  }
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file)) hash.update(bytes)
  return { records, hash: hash.digest('hex') }
}

const cn = await readGazetteer('CN')
const tw = await readGazetteer('TW')
const hk = await readGazetteer('HK')
const mo = await readGazetteer('MO')
if (cn.hash !== registry.coordinateSource.sha256) throw new Error('GeoNames CN snapshot does not match the registry provenance hash')
const byId = new Map(cn.records.map(fields => [Number(fields[0]), fields]))

function anchor(fields, administrative, method, seatName) {
  if (!fields) throw new Error(`No sourced seat for ${administrative.name}`)
  const lat = Number(fields[4])
  const lng = Number(fields[5])
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error(`Invalid coordinate for ${administrative.name}`)
  return {
    ...administrative, nameEn: seatName ?? fields[2] ?? fields[1], lat, lng,
    timezone: administrative.province === '台湾省' ? 'Asia/Taipei' : administrative.province === '香港特别行政区' ? 'Asia/Hong_Kong' : administrative.province === '澳门特别行政区' ? 'Asia/Macau' : 'Asia/Shanghai',
    geonamesId: Number(fields[0]), sourceUrl: `https://www.geonames.org/${fields[0]}/`,
    sourceFeatureCode: fields[7], sourceModifiedAt: fields[18], matchMethod: method,
  }
}

const entries = registry.entries.filter(entry => entry.kind !== 'county-container').map(entry => {
  const administrative = {
    code: entry.code, anchorId: entry.code === '130300' ? 'qinhuangdao' : entry.code === '440600' ? 'foshan' : `cn-${entry.code}`,
    name: entry.name, province: entry.province, provinceCode: entry.provinceCode,
    kind: entry.kind === 'municipality' ? 'municipality' : entry.name.endsWith('自治州') ? 'autonomous-prefecture' : entry.name.endsWith('盟') ? 'league' : entry.name.endsWith('地区') ? 'prefecture' : 'prefecture-city',
  }
  const override = seatOverrides[entry.code]
  if (override) return anchor(byId.get(override[0]), administrative, 'explicit-prefecture-seat', override[1])
  if (entry.kind === 'municipality') return anchor(byId.get(entry.seat.geonamesId), administrative, 'explicit-municipality-seat')
  const names = new Set([entry.name, entry.name.replace(/市$/, '')])
  const matches = cn.records.filter(fields => fields[10] === provinceMap[entry.provinceCode]
    && [fields[1], ...fields[3].split(',')].some(name => names.has(name)))
    .sort((first, second) => Number(second[14]) - Number(first[14]) || Number(first[0]) - Number(second[0]))
  const fields = matches[0] ?? byId.get(entry.seat?.geonamesId)
  return anchor(fields, administrative, matches.length ? 'province-and-exact-name-ranked-by-population' : 'registry-province-and-admin2-seat')
})
for (const [id, name, geonamesId] of taiwanSeats) entries.push(anchor(tw.records.find(fields => Number(fields[0]) === geonamesId), {
  code: `tw-${id}`, anchorId: id === 'taipei' ? 'taipei' : `tw-${id}`, name, province: '台湾省', provinceCode: '71', kind: 'taiwan-city-county',
}, 'explicit-supplementary-city-county-seat'))
for (const [code, id, name, data, geonamesId] of [
  ['810000', 'hong-kong', '香港特别行政区', hk, 1819729], ['820000', 'macau', '澳门特别行政区', mo, 1821274],
]) entries.push(anchor(data.records.find(fields => Number(fields[0]) === geonamesId), {
  code, anchorId: id, name, province: name, provinceCode: code.slice(0, 2), kind: 'special-administrative-region',
}, 'existing-special-administrative-region-seat'))

const counts = Object.fromEntries([...new Set(entries.map(entry => entry.kind))].map(kind => [kind, entries.filter(entry => entry.kind === kind).length]))
if (counts['prefecture-city'] !== 293 || counts['autonomous-prefecture'] !== 30 || counts.prefecture !== 7 || counts.league !== 3 || counts.municipality !== 4 || counts['taiwan-city-county'] !== 22) throw new Error(`Unexpected coverage: ${JSON.stringify(counts)}`)
const snapshot = {
  schemaVersion: 1, generatedAt: '2026-10-03', counts,
  scope: 'All 333 mainland prefecture-level divisions and 4 municipalities; 22 Taiwan city/county seats and 2 SAR anchors are supplementary, not mainland prefectures. Province-administered county-level units are outside prefecture coverage.',
  administrativeSource: registry.administrativeSource,
  coordinateSystem: 'WGS84', coordinatePrecision: 'Named settlement/city-seat anchors; not administrative polygon centroids, surveyed venue positions or authoritative boundaries.',
  supplementalScopeSource: 'https://en.wikipedia.org/wiki/Administrative_divisions_of_Taiwan',
  coordinateSources: ['CN', 'TW', 'HK', 'MO'].map((code, index) => ({
    code, url: `https://download.geonames.org/export/dump/${code}.zip`, snapshotRetrievedAt: '2026-10-02',
    sha256: [cn, tw, hk, mo][index].hash, licence: 'https://creativecommons.org/licenses/by/4.0/',
  })),
  matchingNote: 'Province plus exact Chinese alias with population tie-break; explicit official-seat name links for unlike-named prefectures. Jiagedaqi is the Daxinganling seat even though its settlement record is geographically in Inner Mongolia. Existing application anchor IDs/coordinates are retained at runtime.',
  entries,
}
await writeFile(new URL('./prefecture-anchors.json', import.meta.url), `${JSON.stringify(snapshot, null, 2)}\n`)
console.log(JSON.stringify(counts))
