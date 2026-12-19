import type { CityPoint } from '../types'
import prefectureAnchors from './prefecture-anchors.json' with { type: 'json' }
import { tourCities } from './tour-cities.ts'

// Existing IDs and coordinates remain stable when the exhaustive catalog is extended.
// GeoNames IDs identify settlement anchors, not administrative division codes.
const rows: [string, string, string, string, number, number, number][] = [
  ['beijing', '北京', 'Beijing', '北京市', 39.9075, 116.39723, 1816670],
  ['shanghai', '上海', 'Shanghai', '上海市', 31.22222, 121.45806, 1796236],
  ['tianjin', '天津', 'Tianjin', '天津市', 39.14222, 117.17667, 1792947],
  ['chongqing', '重庆', 'Chongqing', '重庆市', 29.56026, 106.55771, 1814906],
  ['shijiazhuang', '石家庄', 'Shijiazhuang', '河北省', 38.04139, 114.47861, 1795270],
  ['taiyuan', '太原', 'Taiyuan', '山西省', 37.86944, 112.56028, 1793511],
  ['hohhot', '呼和浩特', 'Hohhot', '内蒙古自治区', 40.81056, 111.65222, 2036892],
  ['shenyang', '沈阳', 'Shenyang', '辽宁省', 41.79222, 123.43278, 2034937],
  ['changchun', '长春', 'Changchun', '吉林省', 43.88, 125.32278, 2038180],
  ['harbin', '哈尔滨', 'Harbin', '黑龙江省', 45.75, 126.65, 2037013],
  ['nanjing', '南京', 'Nanjing', '江苏省', 32.06167, 118.77778, 1799962],
  ['hangzhou', '杭州', 'Hangzhou', '浙江省', 30.29365, 120.16142, 1808926],
  ['hefei', '合肥', 'Hefei', '安徽省', 31.86389, 117.28083, 1808722],
  ['fuzhou', '福州', 'Fuzhou', '福建省', 26.06139, 119.30611, 1810821],
  ['nanchang', '南昌', 'Nanchang', '江西省', 28.68396, 115.85306, 1800163],
  ['jinan', '济南', 'Jinan', '山东省', 36.66833, 116.99722, 1805753],
  ['zhengzhou', '郑州', 'Zhengzhou', '河南省', 34.75778, 113.64861, 1784658],
  ['wuhan', '武汉', 'Wuhan', '湖北省', 30.58333, 114.26667, 1791247],
  ['changsha', '长沙', 'Changsha', '湖南省', 28.19874, 112.97087, 1815577],
  ['guangzhou', '广州', 'Guangzhou', '广东省', 23.11667, 113.25, 1809858],
  ['nanning', '南宁', 'Nanning', '广西壮族自治区', 22.81667, 108.31667, 1799869],
  ['haikou', '海口', 'Haikou', '海南省', 20.03421, 110.34651, 1809078],
  ['chengdu', '成都', 'Chengdu', '四川省', 30.66667, 104.06667, 1815286],
  ['guiyang', '贵阳', 'Guiyang', '贵州省', 26.58333, 106.71667, 1809461],
  ['kunming', '昆明', 'Kunming', '云南省', 25.03889, 102.71833, 1804651],
  ['lhasa', '拉萨', 'Lhasa', '西藏自治区', 29.65, 91.1, 1280737],
  ['xian', '西安', "Xi'an", '陕西省', 34.25833, 108.92861, 1790630],
  ['lanzhou', '兰州', 'Lanzhou', '甘肃省', 36.05701, 103.83987, 1804430],
  ['xining', '西宁', 'Xining', '青海省', 36.62554, 101.75739, 1788852],
  ['yinchuan', '银川', 'Yinchuan', '宁夏回族自治区', 38.46806, 106.27306, 1786657],
  ['urumqi', '乌鲁木齐', 'Urumqi', '新疆维吾尔自治区', 43.80096, 87.60046, 1529102],
  ['taipei', '台北', 'Taipei', '台湾省', 25.05306, 121.52639, 1668341],
  ['hong-kong', '香港', 'Hong Kong', '香港特别行政区', 22.27832, 114.17469, 1819729],
  ['macau', '澳门', 'Macau', '澳门特别行政区', 22.20056, 113.54611, 1821274],
  ['shenzhen', '深圳', 'Shenzhen', '广东省', 22.54554, 114.0683, 1795565],
  ['xiamen', '厦门', 'Xiamen', '福建省', 24.47979, 118.08187, 1790645],
  ['qingdao', '青岛', 'Qingdao', '山东省', 36.06488, 120.38042, 1797929],
  ['suzhou', '苏州', 'Suzhou', '江苏省', 31.30408, 120.59538, 1886760],
  ['suzhou-anhui', '宿州', 'Suzhou', '安徽省', 33.63611, 116.97889, 1793743],
  ['dali', '大理', 'Dali', '云南省', 25.58474, 100.21229, 1814093],
  ['guilin', '桂林', 'Guilin', '广西壮族自治区', 25.28022, 110.29639, 1809498],
  ['sanya', '三亚', 'Sanya', '海南省', 18.25435, 109.50947, 1796556],
]

const legacyCities: CityPoint[] = rows.map(([id, name, nameEn, province, lat, lng]) => ({
  id,
  name,
  nameEn,
  province,
  lat,
  lng,
  timezone: id === 'hong-kong' ? 'Asia/Hong_Kong' : id === 'macau' ? 'Asia/Macau' : id === 'taipei' ? 'Asia/Taipei' : 'Asia/Shanghai',
}))

const legacyByGeonamesId = new Map(rows.map(([id, , , , , , geonamesId]) => [geonamesId, legacyCities.find(city => city.id === id)!]))
const establishedTourCities = new Map(tourCities.map(city => [city.id, city]))
const exhaustiveCities: CityPoint[] = prefectureAnchors.entries.map(entry => {
  const established = legacyByGeonamesId.get(entry.geonamesId) ?? establishedTourCities.get(entry.anchorId)
  return established ? { ...established, name: entry.name } : {
    id: entry.anchorId, name: entry.name, nameEn: entry.nameEn, province: entry.province,
    lat: entry.lat, lng: entry.lng, timezone: entry.timezone,
  }
})

export const cities: CityPoint[] = [...new Map([...legacyCities, ...exhaustiveCities].map(city => [city.id, city])).values()]

export const PREFECTURE_ANCHOR_CATALOG = prefectureAnchors.entries.map(entry => ({
  ...entry,
  cityId: legacyByGeonamesId.get(entry.geonamesId)?.id ?? entry.anchorId,
}))

export const CITY_POINTS = cities
export const cityPoints = cities

export const CITY_POINT_METADATA = {
  source: 'GeoNames Gazetteer',
  downloads: ['CN', 'HK', 'MO', 'TW'].map((code) => `https://download.geonames.org/export/dump/${code}.zip`),
  attribution: 'Contains GeoNames data, licensed under Creative Commons Attribution 4.0.',
  licence: 'https://creativecommons.org/licenses/by/4.0/',
  retrievedAt: '2026-10-02',
  catalogGeneratedAt: prefectureAnchors.generatedAt,
  coordinateSystem: 'WGS84',
  coverage: prefectureAnchors.scope,
  counts: prefectureAnchors.counts,
  administrativeSource: prefectureAnchors.administrativeSource,
  coordinateSources: prefectureAnchors.coordinateSources,
  supplementalScopeSource: prefectureAnchors.supplementalScopeSource,
  precisionNote: prefectureAnchors.coordinatePrecision,
  geonamesIds: Object.fromEntries(PREFECTURE_ANCHOR_CATALOG.map(entry => [entry.cityId, entry.geonamesId])),
} as const
