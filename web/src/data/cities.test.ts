import { describe, expect, it } from 'vitest'
import { cities, cityPoints, CITY_POINTS, CITY_POINT_METADATA, PREFECTURE_ANCHOR_CATALOG } from './cities'
import registry from './city-registry.json'
import anchors from './prefecture-anchors.json'
import { getVisibleMapPoints } from '../lib/map-geometry'
import { tourCities } from './tour-cities'
import { runTerminalCommand } from '../lib/terminal'

const expectedProvinceCounts: Record<string, number> = {
  '河北省': 11, '山西省': 11, '内蒙古自治区': 12, '辽宁省': 14, '吉林省': 9, '黑龙江省': 13,
  '江苏省': 13, '浙江省': 11, '安徽省': 16, '福建省': 9, '江西省': 11, '山东省': 16,
  '河南省': 17, '湖北省': 13, '湖南省': 14, '广东省': 21, '广西壮族自治区': 14, '海南省': 4,
  '四川省': 21, '贵州省': 9, '云南省': 16, '西藏自治区': 7, '陕西省': 10, '甘肃省': 14,
  '青海省': 8, '宁夏回族自治区': 5, '新疆维吾尔自治区': 14,
}

const originalCoordinates: [string, number, number][] = [
  ['beijing', 39.9075, 116.39723], ['shanghai', 31.22222, 121.45806], ['tianjin', 39.14222, 117.17667],
  ['chongqing', 29.56026, 106.55771], ['shijiazhuang', 38.04139, 114.47861], ['taiyuan', 37.86944, 112.56028],
  ['hohhot', 40.81056, 111.65222], ['shenyang', 41.79222, 123.43278], ['changchun', 43.88, 125.32278],
  ['harbin', 45.75, 126.65], ['nanjing', 32.06167, 118.77778], ['hangzhou', 30.29365, 120.16142],
  ['hefei', 31.86389, 117.28083], ['fuzhou', 26.06139, 119.30611], ['nanchang', 28.68396, 115.85306],
  ['jinan', 36.66833, 116.99722], ['zhengzhou', 34.75778, 113.64861], ['wuhan', 30.58333, 114.26667],
  ['changsha', 28.19874, 112.97087], ['guangzhou', 23.11667, 113.25], ['nanning', 22.81667, 108.31667],
  ['haikou', 20.03421, 110.34651], ['chengdu', 30.66667, 104.06667], ['guiyang', 26.58333, 106.71667],
  ['kunming', 25.03889, 102.71833], ['lhasa', 29.65, 91.1], ['xian', 34.25833, 108.92861],
  ['lanzhou', 36.05701, 103.83987], ['xining', 36.62554, 101.75739], ['yinchuan', 38.46806, 106.27306],
  ['urumqi', 43.80096, 87.60046], ['taipei', 25.05306, 121.52639], ['hong-kong', 22.27832, 114.17469],
  ['macau', 22.20056, 113.54611], ['shenzhen', 22.54554, 114.0683], ['xiamen', 24.47979, 118.08187],
  ['qingdao', 36.06488, 120.38042], ['suzhou', 31.30408, 120.59538], ['suzhou-anhui', 33.63611, 116.97889],
  ['dali', 25.58474, 100.21229], ['guilin', 25.28022, 110.29639], ['sanya', 18.25435, 109.50947],
]

const originalEnglishNames: Record<string, string> = {
  beijing: 'Beijing', shanghai: 'Shanghai', tianjin: 'Tianjin', chongqing: 'Chongqing',
  shijiazhuang: 'Shijiazhuang', taiyuan: 'Taiyuan', hohhot: 'Hohhot', shenyang: 'Shenyang',
  changchun: 'Changchun', harbin: 'Harbin', nanjing: 'Nanjing', hangzhou: 'Hangzhou', hefei: 'Hefei',
  fuzhou: 'Fuzhou', nanchang: 'Nanchang', jinan: 'Jinan', zhengzhou: 'Zhengzhou', wuhan: 'Wuhan',
  changsha: 'Changsha', guangzhou: 'Guangzhou', nanning: 'Nanning', haikou: 'Haikou', chengdu: 'Chengdu',
  guiyang: 'Guiyang', kunming: 'Kunming', lhasa: 'Lhasa', xian: "Xi'an", lanzhou: 'Lanzhou',
  xining: 'Xining', yinchuan: 'Yinchuan', urumqi: 'Urumqi', taipei: 'Taipei', 'hong-kong': 'Hong Kong',
  macau: 'Macau', shenzhen: 'Shenzhen', xiamen: 'Xiamen', qingdao: 'Qingdao', suzhou: 'Suzhou',
  'suzhou-anhui': 'Suzhou', dali: 'Dali', guilin: 'Guilin', sanya: 'Sanya',
}

describe('nationwide hidden city anchor catalog', () => {
  it('covers every mainland prefecture in the sourced administrative registry exactly once', () => {
    const registryCodes = registry.entries.filter(entry => entry.kind === 'prefecture').map(entry => entry.code).sort()
    const mainland = PREFECTURE_ANCHOR_CATALOG.filter(entry => ['prefecture-city', 'autonomous-prefecture', 'prefecture', 'league'].includes(entry.kind))
    expect(mainland).toHaveLength(333)
    expect(mainland.map(entry => entry.code).sort()).toEqual(registryCodes)
    expect(new Set(mainland.map(entry => entry.code)).size).toBe(333)
    expect(mainland.filter(entry => entry.kind === 'prefecture-city')).toHaveLength(293)
    expect(mainland.filter(entry => entry.kind === 'autonomous-prefecture')).toHaveLength(30)
    expect(mainland.filter(entry => entry.kind === 'prefecture')).toHaveLength(7)
    expect(mainland.filter(entry => entry.kind === 'league')).toHaveLength(3)
  })

  it.each(Object.entries(expectedProvinceCounts))('covers all %s prefectures (%i)', (province, count) => {
    const entries = PREFECTURE_ANCHOR_CATALOG.filter(entry => entry.province === province)
    expect(entries).toHaveLength(count)
    for (const entry of entries) {
      const point = cities.find(city => city.id === entry.cityId)
      expect(point, `${entry.code} ${entry.name}`).toBeDefined()
      expect(point?.province).toBe(province)
    }
  })

  it('keeps municipalities, SARs and Taiwan supplementary seats separate from mainland prefecture counts', () => {
    expect(PREFECTURE_ANCHOR_CATALOG.filter(entry => entry.kind === 'municipality')).toHaveLength(4)
    expect(PREFECTURE_ANCHOR_CATALOG.filter(entry => entry.kind === 'special-administrative-region')).toHaveLength(2)
    expect(PREFECTURE_ANCHOR_CATALOG.filter(entry => entry.kind === 'taiwan-city-county')).toHaveLength(22)
    expect(PREFECTURE_ANCHOR_CATALOG).toHaveLength(361)
    expect(cities).toHaveLength(361)
    expect(new Set(cities.map(city => city.province)).size).toBe(34)
    expect(PREFECTURE_ANCHOR_CATALOG.some(entry => entry.kind === 'county-container')).toBe(false)
  })

  it('has no missing coordinates, duplicate application IDs, codes or Gazetteer records', () => {
    expect(new Set(cities.map(city => city.id)).size).toBe(cities.length)
    expect(new Set(PREFECTURE_ANCHOR_CATALOG.map(entry => entry.code)).size).toBe(361)
    expect(new Set(PREFECTURE_ANCHOR_CATALOG.map(entry => entry.cityId)).size).toBe(361)
    expect(new Set(PREFECTURE_ANCHOR_CATALOG.map(entry => entry.geonamesId)).size).toBe(361)
    for (const point of cities) {
      expect(point.id).toMatch(/^[a-z0-9-]+$/)
      expect(point.name.trim()).not.toBe('')
      expect(point.nameEn.trim()).not.toBe('')
      expect(point.province.trim()).not.toBe('')
      expect(Number.isFinite(point.lat)).toBe(true)
      expect(Number.isFinite(point.lng)).toBe(true)
      expect(Math.abs(point.lat)).toBeLessThanOrEqual(90)
      expect(Math.abs(point.lng)).toBeLessThanOrEqual(180)
      expect(point.lat).toBeGreaterThan(15)
      expect(point.lat).toBeLessThan(54)
      expect(point.lng).toBeGreaterThan(73)
      expect(point.lng).toBeLessThan(136)
      expect(() => new Intl.DateTimeFormat('en', { timeZone: point.timezone })).not.toThrow()
    }
  })

  it.each(originalCoordinates)('retains established %s ID and exact coordinates', (id, lat, lng) => {
    expect(cities.find(city => city.id === id)).toMatchObject({ id, lat, lng, nameEn: originalEnglishNames[id] })
  })

  it('uses the complete sourced administrative name for every one of the 361 exported anchors', () => {
    expect(cities).toHaveLength(361)
    for (const entry of PREFECTURE_ANCHOR_CATALOG) {
      const point = cities.find(city => city.id === entry.cityId)
      expect(point?.name, `${entry.cityId} / ${entry.code}`).toBe(entry.name)
      if (entry.kind === 'prefecture-city' || entry.kind === 'municipality') expect(point?.name.endsWith('市')).toBe(true)
      if (entry.kind === 'autonomous-prefecture') expect(point?.name.endsWith('自治州')).toBe(true)
      if (entry.kind === 'prefecture') expect(point?.name.endsWith('地区')).toBe(true)
      if (entry.kind === 'league') expect(point?.name.endsWith('盟')).toBe(true)
      if (entry.kind === 'special-administrative-region') expect(point?.name.endsWith('特别行政区')).toBe(true)
      if (entry.kind === 'taiwan-city-county') expect(point?.name).toMatch(/[市县]$/)
    }
    expect(cities.find(city => city.id === 'dali')?.name).toBe('大理白族自治州')
    expect(cities.find(city => city.id === 'hong-kong')?.name).toBe('香港特别行政区')
    expect(cities.find(city => city.id === 'macau')?.name).toBe('澳门特别行政区')
    expect(tourCities.find(city => city.id === 'foshan')?.name).toBe('佛山市')
  })

  it.each([
    ['goto 成都', 'chengdu'], ['goto 成都市', 'chengdu'], ['goto Beijing', 'beijing'],
    ['goto 北京', 'beijing'], ['goto 北京市', 'beijing'], ['goto 秦皇岛', 'qinhuangdao'],
    ['goto Dali', 'dali'], ['goto "Hong Kong"', 'hong-kong'], ['goto Macau', 'macau'],
  ])('keeps the established terminal lookup %s', (command, id) => {
    const result = runTerminalCommand(command, cities)
    expect(result.action).toMatchObject({ type: 'select-city', city: { id } })
  })

  it.each([
    ['成都', 'chengdu'], ['Beijing', 'beijing'], ['秦皇岛', 'qinhuangdao'],
    ['大理', 'dali'], ['香港', 'hong-kong'], ['澳门', 'macau'],
  ])('keeps the short/English map search %s after formal display-name normalization', (query, id) => {
    const matches = cities.filter(city => `${city.name} ${city.nameEn} ${city.province}`.toLowerCase().includes(query.toLowerCase()))
    expect(matches.some(city => city.id === id)).toBe(true)
  })

  it('retains established sourced-tour city IDs and coordinates without duplicate exported points', () => {
    for (const point of tourCities) {
      expect(cities.find(city => city.id === point.id)).toEqual(point)
      expect(cities.filter(city => city.id === point.id)).toHaveLength(1)
    }
    expect(CITY_POINTS).toBe(cities)
    expect(cityPoints).toBe(cities)
  })

  it('includes Qinhuangdao as a hidden seed independently of performance history', () => {
    expect(cities.find(city => city.id === 'qinhuangdao')).toMatchObject({ name: '秦皇岛市', province: '河北省', lat: 39.94104, lng: 119.58936 })
    expect(PREFECTURE_ANCHOR_CATALOG.find(entry => entry.code === '130300')).toMatchObject({ cityId: 'qinhuangdao', geonamesId: 1797595 })
    expect(getVisibleMapPoints(cities, [], false, null)).toEqual([])
    expect(getVisibleMapPoints(cities, [], false, 'qinhuangdao')).toEqual([cities.find(city => city.id === 'qinhuangdao')])
    expect(getVisibleMapPoints(cities, [], true, null)).toHaveLength(361)
  })

  it('preserves full names for unlike-named prefectures rather than labelling a county as a prefecture city', () => {
    const unlikeNamedSeats = [
      ['152200', '兴安盟', 'Ulanhot'], ['232700', '大兴安岭地区', 'Jiagedaqi'],
      ['522700', '黔南布依族苗族自治州', 'Duyun'], ['632800', '海西蒙古族藏族自治州', 'Delingha'],
    ]
    for (const [code, name, nameEn] of unlikeNamedSeats) {
      const entry = PREFECTURE_ANCHOR_CATALOG.find(point => point.code === code)
      expect(entry).toMatchObject({ name, nameEn, matchMethod: 'explicit-prefecture-seat' })
      expect(cities.find(city => city.id === entry?.cityId)?.name).toBe(name)
    }
  })

  it('records public provenance, coordinate licence and the actual historical administrative snapshot', () => {
    expect(anchors.coordinateSystem).toBe('WGS84')
    expect(CITY_POINT_METADATA.administrativeSource.snapshotAsOf).toBe('2023-06-30')
    expect(CITY_POINT_METADATA.administrativeSource.currentReviewStatus).toBe('historical-snapshot-not-2026-certified')
    expect(CITY_POINT_METADATA.coordinateSources).toHaveLength(4)
    for (const source of CITY_POINT_METADATA.coordinateSources) {
      expect(source.url).toMatch(/^https:\/\/download\.geonames\.org\/export\/dump\/(CN|TW|HK|MO)\.zip$/)
      expect(source.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(source.licence).toBe('https://creativecommons.org/licenses/by/4.0/')
    }
    for (const entry of PREFECTURE_ANCHOR_CATALOG) {
      expect(entry.sourceUrl).toBe(`https://www.geonames.org/${entry.geonamesId}/`)
      expect(entry.sourceModifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(CITY_POINT_METADATA.geonamesIds[entry.cityId]).toBe(entry.geonamesId)
    }
  })
})
