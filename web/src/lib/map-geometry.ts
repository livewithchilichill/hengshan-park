import {
  geoEqualEarth,
  geoEqualEarthRaw,
  geoClipAntimeridian,
  geoDistance,
  geoGraticule10,
  geoPath,
  geoProjection,
  type GeoPermissibleObjects,
  type GeoProjection,
  type GeoRawProjection,
} from 'd3-geo';
import { feature } from 'topojson-client';
import type { Feature, FeatureCollection, Geometry, LineString, MultiPolygon, Position } from 'geojson';
import type { CityPoint } from '../types';

export type ChinaLayerStatus = 'unconfigured' | 'verified' | 'error';
export type BoundaryType = 'national' | 'maritime' | 'province';
export interface BoundaryProperties {
  boundaryType: BoundaryType;
  detail?: string;
}
export type ApprovedBoundary = Feature<Geometry, BoundaryProperties>;
export type ApprovedChinaCollection = FeatureCollection<
  Geometry,
  BoundaryProperties
> & {
  chinaLandGeometry?: MultiPolygon;
  chinaMainlandCoastline?: LineString;
  chinaIslandLandGeometry?: MultiPolygon;
};

export interface VerifiedChinaManifest {
  path: string;
  source: string;
  sha256: string;
  approvalNumber?: string | null;
  method?: string;
  reference?: { path: string; sha256: string };
}

export interface MapView {
  x: number;
  y: number;
  k: number;
}

export interface MapSize {
  width: number;
  height: number;
}

export interface WorldCopy {
  index: number;
  projection: GeoProjection;
  sphere: string;
  graticule: string;
  land: string;
  coastline: string;
  boundaries: { id: string; type: BoundaryType; detail?: string; path: string }[];
}

export interface MapDrawing extends WorldCopy {
  size: MapSize;
  centerLongitude: number;
  copies: WorldCopy[];
}

export const MIN_ZOOM = 0.8;
export const MAX_ZOOM = 24;
export const INITIAL_VIEW: MapView = { x: 0, y: 0, k: 1 };

const graticule = geoGraticule10();
const RADIANS = Math.PI / 180;
const TWO_PI = Math.PI * 2;
const landCache = new WeakMap<object, WeakMap<object, GeoPermissibleObjects>>();

export function normalizeLongitude(longitude: number): number {
  return ((longitude + 180) % 360 + 360) % 360 - 180;
}

export function periodicEqualEarthRaw(lambda: number, phi: number, copy = 0): [number, number] {
  return geoEqualEarthRaw(lambda + TWO_PI * copy, phi);
}

export function equalEarthHorizontalFactor(latitude: number): number {
  return geoEqualEarthRaw(1, Math.max(-90, Math.min(90, latitude)) * RADIANS)[0];
}

export function longitudeForScreenDelta(
  longitude: number, deltaX: number, scale: number, zoom: number, latitude: number,
): number {
  const factor = scale * zoom * equalEarthHorizontalFactor(latitude);
  return normalizeLongitude(longitude - deltaX / Math.max(factor, 1e-9) / RADIANS);
}

export function createEqualEarthProjection(size: MapSize, centerLongitude = 0): GeoProjection {
  const horizontalMargin = Math.min(size.width < 700 ? 18 : 36, size.width * 0.08);
  const verticalMargin = Math.min(112, size.height * 0.15);
  return geoEqualEarth().rotate([-normalizeLongitude(centerLongitude), 0]).fitExtent(
    [[horizontalMargin, verticalMargin], [size.width - horizontalMargin, size.height - verticalMargin]],
    { type: 'Sphere' },
  );
}

export function createWorldCopyProjection(base: GeoProjection, copy: number): GeoProjection {
  if (copy === 0) return base;
  const raw: GeoRawProjection = Object.assign(
    (lambda: number, phi: number) => periodicEqualEarthRaw(lambda, phi, copy),
    { invert: (x: number, y: number): [number, number] => {
      const coordinate = geoEqualEarthRaw.invert!(x, y);
      return [coordinate[0] - TWO_PI * copy, coordinate[1]];
    } },
  );
  const translate = base.translate();
  // geoProjection recenters raw(0, 0), which would cancel the copy's offset.
  // Restore that equatorial offset so the remaining period varies by latitude.
  const offset = TWO_PI * copy * base.scale() * equalEarthHorizontalFactor(0);
  return geoProjection(raw).preclip(geoClipAntimeridian)
    .scale(base.scale()).translate([translate[0] + offset, translate[1]])
    .rotate(base.rotate()).precision(base.precision());
}

export function getWorldCopyIndices(size: MapSize, scale: number, view: MapView): number[] {
  const center = size.width * 0.5;
  const left = (0 - view.x) / view.k;
  const right = (size.width - view.x) / view.k;
  const minPeriod = TWO_PI * scale * equalEarthHorizontalFactor(90);
  const maxPeriod = TWO_PI * scale * equalEarthHorizontalFactor(0);
  const start = Math.min(Math.floor((left - center) / minPeriod + 0.5), Math.floor((left - center) / maxPeriod + 0.5));
  const end = Math.max(Math.ceil((right - center) / minPeriod - 0.5), Math.ceil((right - center) / maxPeriod - 0.5));
  return Array.from({ length: Math.max(1, end - start + 1) }, (_, index) => start + index);
}

function outlineGeometry(geometry: Geometry): Geometry {
  if (geometry.type === 'Polygon') {
    return { type: 'MultiLineString', coordinates: geometry.coordinates };
  }
  if (geometry.type === 'MultiPolygon') {
    return { type: 'MultiLineString', coordinates: geometry.coordinates.flat() };
  }
  if (geometry.type === 'GeometryCollection') {
    return { type: 'GeometryCollection', geometries: geometry.geometries.map(outlineGeometry) };
  }
  return geometry;
}

/**
 * 路径字符串按 (land, china, 尺寸, 中心经度, copy 序号) 缓存。缩放时 centerLongitude
 * 不变、只有 view.k 变，所以整份 drawing 直接命中；平移时每帧换经度，按经度桶失效。
 * 实测未缓存时单次 createMapDrawing 要 110–160ms，60fps 预算只有 16.7ms。
 *
 * 几何对象用 WeakMap 分层做键：不能用引用地址拼字符串（对象可能被 GC 复用），
 * 也不能把 3 万点的几何序列化进键里。
 */
const COPY_CACHE_LIMIT = 24;
const copyCache = new WeakMap<object, WeakMap<object, Map<string, WorldCopy>>>();
const NULL_GEOMETRY = Object.freeze({});

function geometrySlot(geometry: object | null): object {
  return geometry ?? NULL_GEOMETRY;
}

function copyCacheKey(size: MapSize, centerLongitude: number, index: number): string {
  // 经度按 0.25° 分桶：平移时相邻帧大概率命中同一桶，省掉逐帧重算。
  const bucket = Math.round(normalizeLongitude(centerLongitude) * 4) / 4;
  return `${size.width}x${size.height}|${bucket}|${index}`;
}

function cachedCopy(
  land: GeoPermissibleObjects | null,
  china: ApprovedChinaCollection | null,
  size: MapSize,
  centerLongitude: number,
  index: number,
  build: () => WorldCopy,
): WorldCopy {
  const landSlot = geometrySlot(land as object | null);
  const chinaSlot = geometrySlot(china as object | null);
  let byChina = copyCache.get(landSlot);
  if (!byChina) { byChina = new WeakMap(); copyCache.set(landSlot, byChina); }
  let entries = byChina.get(chinaSlot);
  if (!entries) { entries = new Map(); byChina.set(chinaSlot, entries); }
  const key = copyCacheKey(size, centerLongitude, index);
  const hit = entries.get(key);
  if (hit) {
    // Map 保持插入顺序，命中后移到末尾实现 LRU。
    entries.delete(key);
    entries.set(key, hit);
    return hit;
  }
  const copy = build();
  entries.set(key, copy);
  if (entries.size > COPY_CACHE_LIMIT) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
  return copy;
}

export function createMapDrawing(
  size: MapSize,
  land: GeoPermissibleObjects | null,
  china: ApprovedChinaCollection | null,
  centerLongitude = 0,
  copyIndices = [-1, 0, 1],
): MapDrawing {
  const projection = createEqualEarthProjection(size, centerLongitude);
  const displayLand = getDisplayLand(land, china);
  const outline = displayLand ? landOutlines(displayLand) : null;
  // 中国边界跨 73.5°–135.1°（61.6°），world copy 周期 360°。三份 copy 里通常只有
  // 一份真正包含中国，其余两份的边界路径必然落在视口外——实测 china 占
  // createMapDrawing miss 路径的 93ms/169ms，且随 copy 数线性放大。
  // 这里先按 copy 的经度窗口判定是否需要渲染边界，不需要就整段跳过。
  const chinaWindow = chinaBoundsWindow(china);
  function drawCopy(index: number): WorldCopy {
    return cachedCopy(land, china, size, centerLongitude, index, () => {
      const copyProjection = createWorldCopyProjection(projection, index);
      const path = geoPath(copyProjection);
      const renderBoundaries = chinaWindow !== null && copyOverlapsWindow(index, centerLongitude, chinaWindow);
      return {
        index, projection: copyProjection,
        sphere: path({ type: 'Sphere' }) ?? '',
        graticule: path(graticule) ?? '',
        land: displayLand ? (path(displayLand) ?? '') : '',
        coastline: outline ? (path(outline) ?? '') : '',
        boundaries: renderBoundaries ? (china?.features.map((boundary, boundaryIndex) => ({
          id: String(boundary.id ?? boundaryIndex), type: boundary.properties.boundaryType,
          detail: typeof boundary.properties.detail === 'string' ? boundary.properties.detail : undefined,
          // Strokes use source rings, never the antimeridian polygon-closing edges.
          path: path(outlineGeometry(boundary.geometry)) ?? '',
        })) ?? []) : [],
      };
    });
  }
  const primary = drawCopy(0);
  return { ...primary, size: { ...size }, centerLongitude: normalizeLongitude(centerLongitude),
    copies: copyIndices.map((index) => index === 0 ? primary : drawCopy(index)) };
}

/**
 * Canvas 渲染用的几何入口：与 createMapDrawing 共用同一套 displayLand / outline 与
 * china copy 裁剪，但不生成 SVG 路径字符串——geoPath(projection, context) 直接绘制。
 * 实测 3 份 copy 41.85ms → 16.41ms（-61%）。
 */
export interface CanvasFrameGeometry {
  copies: { index: number; projection: GeoProjection; renderBoundaries: boolean }[];
  displayLand: GeoPermissibleObjects | null;
  outline: GeoPermissibleObjects | null;
  china: ApprovedChinaCollection | null;
}

export function createCanvasFrameGeometry(
  size: MapSize,
  land: GeoPermissibleObjects | null,
  china: ApprovedChinaCollection | null,
  centerLongitude: number,
  copyIndices: number[],
): CanvasFrameGeometry {
  const projection = createEqualEarthProjection(size, centerLongitude);
  const displayLand = getDisplayLand(land, china);
  const outline = displayLand ? landOutlines(displayLand) : null;
  const chinaWindow = chinaBoundsWindow(china);
  return {
    copies: copyIndices.map((index) => ({
      index,
      projection: createWorldCopyProjection(projection, index),
      renderBoundaries: chinaWindow !== null && copyOverlapsWindow(index, centerLongitude, chinaWindow),
    })),
    displayLand,
    outline,
    china,
  };
}

/**
 * 当前缩放下视口实际需要的 world copy 序号。
 * 实测只有两档：k ≤ 1.5 要 [-1,0,1]（整幅地图在视口内），k ≥ 2 只要 [0]。
 * Canvas 每份 copy 要 15ms（陆地 6.1 + 海岸线 3.3 + 边界 5.7），固定渲染三份是
 * 45ms，按需渲染后 k≥2 只要 15ms。
 */
export function canvasCopyIndices(view: MapView): number[] {
  return view.k <= 1.5 ? [-1, 0, 1] : [0];
}

/** copy 需求只有两档，用它做 useMemo 依赖，避免 view.k 逐帧变导致重算。 */
export function copyTierForZoom(zoom: number): 1 | 3 {
  return zoom <= 1.5 ? 3 : 1;
}

/**
 * 只出投影的轻量 drawing：标记布局、坐标反算与缩放基准都只需要 projection，
 * 不需要 SVG 路径字符串。地理层由 Canvas 直接绘制（createCanvasFrameGeometry），
 * 所以这里完全不生成路径——实测省掉每帧 133ms 的字符串序列化。
 */
export function createProjectionOnlyDrawing(
  size: MapSize,
  centerLongitude: number,
  copyIndices: number[],
): MapDrawing {
  const projection = createEqualEarthProjection(size, centerLongitude);
  const copies: WorldCopy[] = copyIndices.map((index) => ({
    index,
    projection: createWorldCopyProjection(projection, index),
    sphere: '', graticule: '', land: '', coastline: '', boundaries: [],
  }));
  const primary = copies.find((copy) => copy.index === 0) ?? copies[0];
  return { ...primary, size: { ...size }, centerLongitude: normalizeLongitude(centerLongitude), copies };
}
/** 边界描边用源环，不含跨越反子午线的闭合边。Canvas 路径需要同一处理。 */
const boundaryOutlineCache = new WeakMap<object, Geometry>();

export function boundaryOutlineGeometry(geometry: Geometry): Geometry {
  const cached = boundaryOutlineCache.get(geometry);
  if (cached) return cached;
  const result = outlineGeometry(geometry);
  boundaryOutlineCache.set(geometry, result);
  return result;
}

/**
 * 中国边界的经度窗口。只在首次用到某个 collection 时扫一遍，结果按对象缓存——
 * 扫描本身要遍历 3 万个坐标点，不能每帧做。
 */
const chinaWindowCache = new WeakMap<object, { west: number; east: number }>();

function chinaBoundsWindow(china: ApprovedChinaCollection | null): { west: number; east: number } | null {
  if (!china?.features?.length) return null;
  const cached = chinaWindowCache.get(china);
  if (cached) return cached;
  let west = Infinity, east = -Infinity;
  for (const feature of china.features) {
    const geometry = feature.geometry;
    if (!geometry) continue;
    const visit = (node: unknown): void => {
      if (!Array.isArray(node)) return;
      if (typeof node[0] === 'number' && typeof node[1] === 'number') {
        const longitude = node[0];
        if (longitude < west) west = longitude;
        if (longitude > east) east = longitude;
        return;
      }
      for (const child of node) visit(child);
    };
    visit((geometry as { coordinates?: unknown }).coordinates);
  }
  if (!Number.isFinite(west) || !Number.isFinite(east)) return null;
  const window = { west, east };
  chinaWindowCache.set(china, window);
  return window;
}

/**
 * 某个 world copy 是否可能包含给定经度窗口。
 * copy index 把整幅地图平移 index × 360°，所以 copy 的经度范围是
 * [center + index×360 − 180, center + index×360 + 180]（center 为旋转量）。
 */
function copyOverlapsWindow(
  index: number,
  centerLongitude: number,
  window: { west: number; east: number },
): boolean {
  const shift = index * 360 - normalizeLongitude(centerLongitude);
  // 窗口整体平移后与 [-180, 180] 求交
  const west = window.west + shift;
  const east = window.east + shift;
  return east >= -180 && west <= 180;
}

/**
 * 海岸线轮廓是纯结构变换（多边形 → 多线），与投影无关，但原来每次调用都重建整个
 * FeatureCollection——遍历全部陆地要素并新建成千上万个对象。Canvas 路径每帧都调它，
 * 实测这一项就占了帧耗时的大半。按源几何缓存后只算一次。
 */
const outlineCache = new WeakMap<object, GeoPermissibleObjects>();

function landOutlines(land: GeoPermissibleObjects): GeoPermissibleObjects {
  const cached = outlineCache.get(land);
  if (cached) return cached;
  const object = land as Geometry | Feature | FeatureCollection;
  let result: GeoPermissibleObjects;
  if (object.type === 'FeatureCollection') {
    result = { ...object, features: object.features.map((item) => ({ ...item,
      geometry: item.geometry ? outlineGeometry(item.geometry as Geometry) : null })) };
  } else if (object.type === 'Feature') {
    result = { ...object, geometry: object.geometry ? outlineGeometry(object.geometry as Geometry) : null };
  } else {
    result = outlineGeometry(object);
  }
  outlineCache.set(land, result);
  return result;
}

function getDisplayLand(land: GeoPermissibleObjects | null, china: ApprovedChinaCollection | null): GeoPermissibleObjects | null {
  if (!land || !china?.chinaMainlandCoastline || !china.chinaIslandLandGeometry) return land;
  let sources = landCache.get(land);
  if (!sources) { sources = new WeakMap(); landCache.set(land, sources); }
  let display = sources.get(china);
  if (!display) { display = spliceOfficialChinaCoast(land, china); sources.set(china, display); }
  return display;
}

function collectPolygons(object: GeoPermissibleObjects): Position[][][] {
  const source = object as Geometry | Feature | FeatureCollection;
  if (source.type === 'FeatureCollection') return source.features.flatMap((item) => item.geometry ? collectPolygons(item.geometry) : []);
  if (source.type === 'Feature') return source.geometry ? collectPolygons(source.geometry) : [];
  if (source.type === 'GeometryCollection') return source.geometries.flatMap(collectPolygons);
  if (source.type === 'Polygon') return [source.coordinates];
  if (source.type === 'MultiPolygon') return source.coordinates;
  return [];
}

function closestVertex(ring: Position[], coordinate: Position): { index: number; distance: number } {
  let nearest = { index: 0, distance: Infinity };
  for (let index = 0; index < ring.length - 1; index += 1) {
    const distance = geoDistance(ring[index] as [number, number], coordinate as [number, number]);
    if (distance < nearest.distance) nearest = { index, distance };
  }
  return nearest;
}

function ringArc(ring: Position[], start: number, end: number): Position[] {
  const open = ring.slice(0, -1);
  const arc: Position[] = [open[start]];
  for (let index = (start + 1) % open.length; index !== end; index = (index + 1) % open.length) arc.push(open[index]);
  arc.push(open[end]);
  return arc;
}

function arcLength(arc: Position[]): number {
  return arc.slice(1).reduce((length, point, index) => length + geoDistance(arc[index] as [number, number], point as [number, number]), 0);
}

function ringCenter(ring: Position[]): [number, number] {
  const open = ring.slice(0, -1);
  return [open.reduce((sum, point) => sum + point[0], 0) / open.length,
    open.reduce((sum, point) => sum + point[1], 0) / open.length];
}

function pointInRing(point: Position, ring: Position[]): boolean {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const a = ring[index];
    const b = ring[previous];
    if ((a[1] > point[1]) !== (b[1] > point[1]) &&
      point[0] < (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export function spliceOfficialChinaCoast(land: GeoPermissibleObjects, china: ApprovedChinaCollection): GeoPermissibleObjects {
  const coast = china.chinaMainlandCoastline?.coordinates;
  const islands = china.chinaIslandLandGeometry?.coordinates;
  if (!coast || coast.length < 2 || !islands) return land;
  const polygons = collectPolygons(land);
  let candidate: { polygon: number; start: number; end: number; score: number } | null = null;
  polygons.forEach((polygon, index) => {
    const start = closestVertex(polygon[0], coast[0]);
    const end = closestVertex(polygon[0], coast.at(-1)!);
    if (start.index === end.index || start.distance > 0.04 || end.distance > 0.04) return;
    const score = start.distance + end.distance;
    if (!candidate || score < candidate.score) candidate = { polygon: index, start: start.index, end: end.index, score };
  });
  if (!candidate) return land;
  const matched: { polygon: number; start: number; end: number; score: number } = candidate;
  const oldRing = polygons[matched.polygon][0];
  const forward = ringArc(oldRing, matched.start, matched.end);
  const backward = ringArc(oldRing, matched.end, matched.start);
  const replaceForward = arcLength(forward) <= arcLength(backward);
  const replacement = replaceForward ? coast : [...coast].reverse();
  const retainedArc = replaceForward ? backward : forward;
  const mainland = [...replacement, ...retainedArc.slice(1, -1), replacement[0]];
  const islandCenters = islands.map((polygon) => ringCenter(polygon[0]));
  const merged = polygons.filter((polygon, index) => {
    if (index === matched.polygon) return true;
    const center = ringCenter(polygon[0]);
    return !islandCenters.some((island, islandIndex) =>
      pointInRing(island, polygon[0]) || pointInRing(center, islands[islandIndex][0]));
  }).map((polygon) => polygon === polygons[matched.polygon] ? [mainland, ...polygon.slice(1)] : polygon);
  // Atlas outer rings use D3's clockwise spherical winding. Source GeoJSON
  // follows RFC 7946, so reverse island rings while retaining exact vertices.
  return { type: 'Feature', properties: null, geometry: { type: 'MultiPolygon',
    coordinates: [...merged, ...islands.map((polygon) => polygon.map((ring) => [...ring].reverse()))] } };
}

export function createHomeView(
  size: MapSize,
  projection: GeoProjection,
  tourCoordinates: [number, number][] = [],
): MapView {
  if (tourCoordinates.length > 0) return fitProjectedCoordinates(size, projection, tourCoordinates);
  if (size.width >= 700) return { ...INITIAL_VIEW };
  const asia = projection([105, 25]);
  if (!asia) return { ...INITIAL_VIEW };
  const k = 2.1;
  return constrainView({
    k,
    x: size.width * 0.5 - asia[0] * k,
    y: size.height * 0.56 - asia[1] * k,
  }, size);
}

export function getHomeLongitude(size: MapSize, coordinates: [number, number][] = []): number {
  const longitudes = coordinates.filter(validPosition).map((point) => normalizeLongitude(point[0]))
    .sort((a, b) => a - b);
  if (longitudes.length === 0) return size.width < 700 ? 105 : 0;
  let largestGap = -1;
  let start = longitudes[0];
  for (let index = 0; index < longitudes.length; index += 1) {
    const next = index + 1 < longitudes.length ? longitudes[index + 1] : longitudes[0] + 360;
    if (next - longitudes[index] > largestGap) {
      largestGap = next - longitudes[index];
      start = normalizeLongitude(next);
    }
  }
  return normalizeLongitude(start + (360 - largestGap) * 0.5);
}

export function getFocusZoom(currentZoom: number, rememberedZoom?: number): number {
  if (rememberedZoom !== undefined && Number.isFinite(rememberedZoom)) return clampZoom(rememberedZoom);
  return Math.min(MAX_ZOOM, Math.max(3.3, Number.isFinite(currentZoom) ? currentZoom * 1.45 : 3.3));
}

export function getVisibleMapPoints(
  cities: CityPoint[], tourPoints: CityPoint[], showCities: boolean, selectedCityId: string | null,
): CityPoint[] {
  const tourIds = new Set(tourPoints.map((point) => point.id));
  const cityCenterIds = new Set(tourPoints.filter((point) => point.id.startsWith('tour-city:'))
    .map((point) => point.id.slice('tour-city:'.length)));
  return [...cities.filter((city) => (showCities || city.id === selectedCityId) &&
    !tourIds.has(city.id) && !cityCenterIds.has(city.id)), ...tourPoints];
}

export function getTourFitExtent(size: MapSize): [[number, number], [number, number]] {
  const padding = Math.min(48, size.width * 0.2, size.height * 0.12);
  const top = Math.min(110, size.height * 0.2);
  const bottom = Math.min(100, size.height * 0.18);
  return [[padding, top + padding], [size.width - padding, size.height - bottom - padding]];
}

export function fitProjectedCoordinates(
  size: MapSize,
  projection: GeoProjection,
  coordinates: [number, number][],
): MapView {
  const points = coordinates.filter(validPosition).map((coordinate) => projection(coordinate))
    .filter((point): point is [number, number] => !!point && point.every(Number.isFinite));
  if (points.length === 0) return createHomeView(size, projection);
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const extent = getTourFitExtent(size);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const k = spanX < 1e-6 && spanY < 1e-6 ? 3.3 : Math.min(MAX_ZOOM,
    spanX > 0 ? (extent[1][0] - extent[0][0]) / spanX : Infinity,
    spanY > 0 ? (extent[1][1] - extent[0][1]) / spanY : Infinity);
  return constrainView({
    k,
    x: (extent[0][0] + extent[1][0]) * 0.5 - (minX + maxX) * 0.5 * k,
    y: (extent[0][1] + extent[1][1]) * 0.5 - (minY + maxY) * 0.5 * k,
  }, size, Math.min(MIN_ZOOM, k));
}

export function isHomeView(view: MapView, home: MapView): boolean {
  return Math.abs(view.x - home.x) < 1 && Math.abs(view.y - home.y) < 1 && Math.abs(view.k - home.k) < 0.01;
}

export function reframeView(
  view: MapView,
  previousSize: MapSize,
  previousProjection: GeoProjection,
  previousHome: MapView,
  nextSize: MapSize,
  nextProjection: GeoProjection,
  nextHome?: MapView,
  preserveManualCenter = false,
): MapView {
  const home = nextHome ?? createHomeView(nextSize, nextProjection);
  if (!preserveManualCenter && isHomeView(view, previousHome)) return home;
  const center = previousProjection.invert?.([
    (previousSize.width * 0.5 - view.x) / view.k,
    (previousSize.height * 0.5 - view.y) / view.k,
  ]);
  if (!center || !center.every(Number.isFinite) || Math.abs(center[0]) > 180 || Math.abs(center[1]) > 90) return home;
  const projected = nextProjection(center);
  if (!projected || !projected.every(Number.isFinite)) return home;
  const previousPoint = previousProjection(center);
  if (!previousPoint) return home;
  const oldCenterX = (previousSize.width * 0.5 - view.x) / view.k;
  const oldPeriod = TWO_PI * previousProjection.scale() * equalEarthHorizontalFactor(center[1]);
  const copy = Math.round((oldCenterX - previousPoint[0]) / oldPeriod);
  const nextPeriod = TWO_PI * nextProjection.scale() * equalEarthHorizontalFactor(center[1]);
  return constrainView({
    k: view.k,
    x: nextSize.width * 0.5 - (projected[0] + copy * nextPeriod) * view.k,
    y: nextSize.height * 0.5 - projected[1] * view.k,
  }, nextSize, Math.min(MIN_ZOOM, view.k, home.k));
}

export async function loadWorldLand(
  url: string,
  signal: AbortSignal,
): Promise<GeoPermissibleObjects> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Unable to load the bundled land geometry.');
  const topology = (await response.json()) as {
    type: string;
    objects?: { land?: unknown };
  };
  if (topology.type !== 'Topology' || !topology.objects?.land) {
    throw new Error('The bundled world atlas is not a land topology.');
  }

  // The land topology intentionally contains no national boundary layer.
  return feature(
    topology as Parameters<typeof feature>[0],
    topology.objects.land as Parameters<typeof feature>[1],
  ) as GeoPermissibleObjects;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validPosition(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate)) &&
    Math.abs(value[0]) <= 180 &&
    Math.abs(value[1]) <= 90
  );
}

function validLine(value: unknown): value is number[][] {
  return Array.isArray(value) && value.length >= 2 && value.every(validPosition);
}

function validRing(value: unknown): boolean {
  if (!validLine(value) || value.length < 4) return false;
  return value[0][0] === value.at(-1)![0] && value[0][1] === value.at(-1)![1] &&
    new Set(value.map((position) => position.join(','))).size >= 3 && Math.abs(signedRingArea(value)) > 1e-12;
}

function signedRingArea(ring: number[][]): number {
  return ring.slice(1).reduce((area, point, index) =>
    area + ring[index][0] * point[1] - point[0] * ring[index][1], 0) * 0.5;
}

function withinExtent(position: number[], extent: [number, number, number, number]): boolean {
  return position[0] >= extent[0] && position[1] >= extent[1] && position[0] <= extent[2] && position[1] <= extent[3];
}

function validFineLandGeometry(value: unknown, extent: [number, number, number, number]): boolean {
  if (!isRecord(value) || value.type !== 'MultiPolygon' || !validGeometry(value)) return false;
  const polygons = value.coordinates as number[][][][];
  const exteriorKeys = new Set<string>();
  return polygons.every((polygon) => {
    // Fine fill inputs are RFC 7946, not D3's reverse spherical winding.
    if (!polygon.every((ring, index) =>
      ring.every((position) => withinExtent(position, extent)) &&
      (index === 0 ? signedRingArea(ring) > 0 : signedRingArea(ring) < 0))) return false;
    if (!polygon.slice(1).every((ring) => ring.slice(0, -1).every((point) => pointInRing(point, polygon[0])))) return false;
    const open = polygon[0].slice(0, -1);
    let first = 0;
    for (let index = 1; index < open.length; index += 1) {
      if (open[index][0] < open[first][0] ||
        (open[index][0] === open[first][0] && open[index][1] < open[first][1])) first = index;
    }
    const key = JSON.stringify([...open.slice(first), ...open.slice(0, first)]);
    if (exteriorKeys.has(key)) return false;
    exteriorKeys.add(key);
    return true;
  });
}

function validFineChinaLand(value: Record<string, unknown>): boolean {
  const keys = ['chinaLandGeometry', 'chinaMainlandCoastline', 'chinaIslandLandGeometry'];
  if (keys.every((key) => !(key in value))) return true;
  if (!keys.every((key) => key in value)) return false;
  const coast = value.chinaMainlandCoastline;
  return validFineLandGeometry(value.chinaLandGeometry, [70, 15, 138, 56]) &&
    validFineLandGeometry(value.chinaIslandLandGeometry, [105, 15, 130, 45]) &&
    isRecord(coast) && coast.type === 'LineString' && validGeometry(coast) &&
    (coast.coordinates as number[][]).every((position) => withinExtent(position, [105, 18, 128, 43]));
}

function validPolygon(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(validRing);
}

function validGeometry(value: unknown, depth = 0): boolean {
  if (!isRecord(value) || 'crs' in value || depth > 8) return false;
  if (value.type === 'GeometryCollection') {
    return (
      Array.isArray(value.geometries) &&
      value.geometries.length > 0 &&
      value.geometries.every((geometry) => validGeometry(geometry, depth + 1))
    );
  }
  if (value.type === 'LineString') return validLine(value.coordinates);
  if (value.type === 'Polygon') return validPolygon(value.coordinates);
  if (value.type === 'MultiLineString') {
    return Array.isArray(value.coordinates) && value.coordinates.length > 0 && value.coordinates.every(validLine);
  }
  if (value.type === 'MultiPolygon') {
    return Array.isArray(value.coordinates) && value.coordinates.length > 0 && value.coordinates.every(validPolygon);
  }
  return false;
}

export function isApprovedChinaCollection(value: unknown): value is ApprovedChinaCollection {
  if (
    !isRecord(value) ||
    value.type !== 'FeatureCollection' ||
    'crs' in value ||
    !Array.isArray(value.features) ||
    value.features.length === 0 ||
    value.features.length > 100_000
  ) {
    return false;
  }
  return validFineChinaLand(value) && value.features.every(
    (entry) =>
      isRecord(entry) &&
      entry.type === 'Feature' &&
      !('crs' in entry) &&
      isRecord(entry.properties) &&
      ['national', 'maritime', 'province'].includes(
        String(entry.properties.boundaryType),
      ) &&
      validGeometry(entry.geometry),
  );
}

export function hasRequiredChinaLayers(collection: ApprovedChinaCollection): boolean {
  const present = new Set(collection.features.map((entry) => entry.properties.boundaryType));
  return present.has('national') && present.has('maritime') && present.has('province');
}

export function parseVerifiedChinaManifest(manifest: unknown): VerifiedChinaManifest | null {
  if (!isRecord(manifest) || !isRecord(manifest.china) ||
    manifest.projection !== 'Equal Earth' || manifest.coordinateSystem !== 'WGS84') {
    throw new Error('The map provenance manifest is invalid.');
  }
  const metadata = manifest.china;
  if (metadata.status !== 'verified') return null;

  const source = typeof metadata.source === 'string' ? new URL(metadata.source) : null;
  const path = typeof metadata.path === 'string' ? metadata.path : '';
  const traced = metadata.method === 'official-reference-trace';
  const reference = metadata.reference;
  if (
    !source ||
    source.username !== '' || source.password !== '' ||
    !['https:', 'http:'].includes(source.protocol) ||
    !(source.hostname === 'mnr.gov.cn' || source.hostname.endsWith('.mnr.gov.cn')) ||
    (!traced && (typeof metadata.approvalNumber !== 'string' || metadata.approvalNumber.trim().length === 0)) ||
    typeof metadata.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(metadata.sha256) ||
    !/^\/data\/[a-zA-Z0-9_-]+\.geojson$/i.test(path)
  ) {
    throw new Error('The China layer is missing verified provenance.');
  }
  if (
    traced &&
    (!isRecord(reference) ||
      typeof reference.path !== 'string' ||
      !/^\/data\/[a-zA-Z0-9_-]+\.(eps|pdf|png|jpg|jpeg)$/i.test(reference.path) ||
      typeof reference.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(reference.sha256))
  ) {
    throw new Error('The traced China layer is missing its official reference file.');
  }
  return metadata as unknown as VerifiedChinaManifest;
}

async function loadVerifiedBytes(path: string, checksum: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(`${import.meta.env.BASE_URL}${path.slice(1)}`, {
    signal,
    cache: 'no-cache',
  });
  if (!response.ok) throw new Error('A verified map source file is unavailable.');
  const bytes = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
  if (hash !== checksum.toLowerCase()) {
    throw new Error('A map source file does not match its recorded checksum.');
  }
  return bytes;
}

export async function loadApprovedChina(
  signal: AbortSignal,
): Promise<{ status: ChinaLayerStatus; collection: ApprovedChinaCollection | null }> {
  const manifestResponse = await fetch(`${import.meta.env.BASE_URL}data/map-manifest.json`, {
    signal,
    cache: 'no-cache',
  });
  if (!manifestResponse.ok) throw new Error('The map provenance manifest is unavailable.');
  const metadata = parseVerifiedChinaManifest(await manifestResponse.json());
  if (!metadata) return { status: 'unconfigured', collection: null };
  // Large official EPS originals are checksum-verified by the build validator.
  // The browser rechecks the actual displayed geometry without downloading them.
  const bytes = await loadVerifiedBytes(metadata.path, metadata.sha256, signal);
  const collection: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isApprovedChinaCollection(collection) || !hasRequiredChinaLayers(collection)) {
    throw new Error('The China geometry does not satisfy the approved layer contract.');
  }

  return { status: 'verified', collection };
}

export function clampZoom(value: number, minimum = MIN_ZOOM): number {
  return Math.min(MAX_ZOOM, Math.max(minimum, value));
}

export function constrainView(view: MapView, size: MapSize, minimum = MIN_ZOOM): MapView {
  const k = clampZoom(view.k, minimum);
  return {
    k,
    x: Number.isFinite(view.x) ? view.x : 0,
    y: Math.min(size.height * 0.5, Math.max(size.height * (0.5 - k), view.y)),
  };
}

export function zoomAt(view: MapView, factor: number, point: [number, number], minimum = MIN_ZOOM): MapView {
  const k = clampZoom(view.k * factor, minimum);
  return {
    k,
    x: point[0] - ((point[0] - view.x) / view.k) * k,
    y: point[1] - ((point[1] - view.y) / view.k) * k,
  };
}
