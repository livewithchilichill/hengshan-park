import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { feature } from 'topojson-client';
import type { Feature, FeatureCollection, MultiPolygon } from 'geojson';
import type { CityPoint } from '../types';
import {
  INITIAL_VIEW,
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  constrainView,
  createMapDrawing,
  createEqualEarthProjection,
  createHomeView,
  createWorldCopyProjection,
  equalEarthHorizontalFactor,
  fitProjectedCoordinates,
  getTourFitExtent,
  getFocusZoom,
  getHomeLongitude,
  getVisibleMapPoints,
  getWorldCopyIndices,
  hasRequiredChinaLayers,
  isApprovedChinaCollection,
  loadApprovedChina,
  longitudeForScreenDelta,
  normalizeLongitude,
  parseVerifiedChinaManifest,
  periodicEqualEarthRaw,
  reframeView,
  spliceOfficialChinaCoast,
  zoomAt,
} from './map-geometry';

const size = { width: 1440, height: 900 };
const checksum = 'a'.repeat(64);

function boundary(geometry: unknown, boundaryType = 'national') {
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: { boundaryType }, geometry }],
  };
}

function manifest(overrides: Record<string, unknown> = {}) {
  return {
    projection: 'Equal Earth',
    coordinateSystem: 'WGS84',
    china: {
      status: 'verified',
      path: '/data/china-approved.geojson',
      source: 'https://bzdt.ch.mnr.gov.cn/',
      sha256: checksum,
      approvalNumber: 'GS(2026)1234',
      ...overrides,
    },
  };
}

describe('Equal Earth map geometry', () => {
  it('fits the full sphere and reverses geographic coordinates accurately', () => {
    const drawing = createMapDrawing(size, null, null);
    expect(drawing.sphere).toMatch(/^M/);
    expect(drawing.graticule).toMatch(/^M/);
    expect(drawing.land).toBe('');
    expect(drawing.boundaries).toEqual([]);
    const coordinate: [number, number] = [116.4, 39.9];
    const projected = drawing.projection(coordinate)!;
    expect(projected[0]).toBeGreaterThan(0);
    expect(projected[0]).toBeLessThan(size.width);
    expect(projected[1]).toBeGreaterThan(0);
    expect(projected[1]).toBeLessThan(size.height);
    const inverted = drawing.projection.invert!(projected)!;
    expect(inverted[0]).toBeCloseTo(coordinate[0], 8);
    expect(inverted[1]).toBeCloseTo(coordinate[1], 8);
  });

  it('renders official polygon rings without spherical winding artifacts', () => {
    const polygon = {
      type: 'Polygon',
      coordinates: [[[100, 20], [110, 20], [110, 30], [100, 20]]],
    };
    const collection = boundary(polygon);
    expect(isApprovedChinaCollection(collection)).toBe(true);
    if (!isApprovedChinaCollection(collection)) throw new Error('Invalid test geometry');
    const drawing = createMapDrawing(size, null, collection);
    expect(drawing.boundaries).toHaveLength(1);
    expect(drawing.boundaries[0].type).toBe('national');
    expect(drawing.boundaries[0].path.split('M')).toHaveLength(2);
    expect(drawing.boundaries[0].path).not.toContain(drawing.sphere);
  });

  it('renders boundaries only in the world copies whose longitude window covers them', () => {
    // 边界跨 100°–110°，world copy 周期 360°：三份 copy 里只有一份该有边界。
    const polygon = {
      type: 'Polygon',
      coordinates: [[[100, 20], [110, 20], [110, 30], [100, 20]]],
    };
    const collection = boundary(polygon);
    if (!isApprovedChinaCollection(collection)) throw new Error('Invalid test geometry');
    for (const center of [-180, -120, -60, 0, 60, 120, 180]) {
      const drawing = createMapDrawing(size, null, collection, center, [-1, 0, 1]);
      const rendered = drawing.copies.filter((copy) => copy.boundaries.length > 0);
      // 任何中心经度下都至少有一份 copy 渲染边界——不能因为裁剪漏掉中国。
      expect(rendered.length, `center=${center} 至少一份 copy 应有边界`).toBeGreaterThanOrEqual(1);
      // 且不应三份全渲染（裁剪生效）。
      expect(rendered.length, `center=${center} 不应三份全渲染`).toBeLessThan(3);
    }
  });

  it('supports compact viewport dimensions without invalid paths', () => {
    for (const compact of [{ width: 320, height: 640 }, { width: 390, height: 240 }, { width: 1, height: 1 }]) {
      const drawing = createMapDrawing(compact, null, null);
      expect(drawing.sphere).not.toMatch(/NaN|Infinity/);
      expect(drawing.size).toEqual(compact);
    }
  });

  it('centers Asia substantially in the mobile home view', () => {
    const mobileSize = { width: 390, height: 844 };
    const drawing = createMapDrawing(mobileSize, null, null);
    const home = createHomeView(mobileSize, drawing.projection);
    const asia = drawing.projection([105, 25])!;
    expect(home.k).toBe(2.1);
    expect(asia[0] * home.k + home.x).toBeCloseTo(mobileSize.width * 0.5);
    expect(asia[1] * home.k + home.y).toBeCloseTo(mobileSize.height * 0.56);
  });

  it('keeps the full-world desktop home at the responsive breakpoint', () => {
    const desktopSize = { width: 700, height: 844 };
    const drawing = createMapDrawing(desktopSize, null, null);
    expect(createHomeView(desktopSize, drawing.projection)).toEqual(INITIAL_VIEW);
    expect(createHomeView(size, createMapDrawing(size, null, null).projection)).toEqual(INITIAL_VIEW);
  });
});

describe('periodic 2D Equal Earth world', () => {
  it('joins the curved antimeridian exactly at every latitude and world copy', () => {
    const base = createEqualEarthProjection(size);
    for (let latitude = -90; latitude <= 90; latitude += 5) {
      for (let copy = -6; copy <= 6; copy += 1) {
        const east = periodicEqualEarthRaw(Math.PI, latitude * Math.PI / 180, copy);
        const west = periodicEqualEarthRaw(-Math.PI, latitude * Math.PI / 180, copy + 1);
        expect(east[0]).toBeCloseTo(west[0], 12);
        expect(east[1]).toBe(west[1]);
        const eastPoint = createWorldCopyProjection(base, copy)([180, latitude])!;
        const westPoint = createWorldCopyProjection(base, copy + 1)([-180, latitude])!;
        expect(eastPoint[0]).toBeCloseTo(westPoint[0], 8);
        expect(eastPoint[1]).toBeCloseTo(westPoint[1], 8);
      }
    }
  });

  it('uses the actual latitude-dependent period instead of translating ellipse copies', () => {
    const period = (latitude: number) => periodicEqualEarthRaw(0, latitude * Math.PI / 180, 1)[0];
    expect(period(0)).toBeGreaterThan(period(60));
    expect(period(60)).toBeGreaterThan(period(90));
    expect(period(-60)).toBeCloseTo(period(60), 12);
    expect(period(0) / period(90)).toBeGreaterThan(1.5);
  });

  it('keeps repeated or enormous horizontal drags normalized and preserves local grabbed-pixel movement', () => {
    const projection = createEqualEarthProjection(size, 100);
    for (const latitude of [-90, -45, 0, 40, 90]) {
      const next = longitudeForScreenDelta(100, 48, projection.scale(), 3, latitude);
      const actualDx = (100 - next) * Math.PI / 180 * projection.scale() * 3 * equalEarthHorizontalFactor(latitude);
      expect(actualDx).toBeCloseTo(48, 8);
    }
    let phase = 0;
    for (let step = 0; step < 10000; step += 1) {
      phase = longitudeForScreenDelta(phase, 1000000, projection.scale(), 0.8, 70);
      expect(phase).toBeGreaterThanOrEqual(-180);
      expect(phase).toBeLessThan(180);
    }
    expect(normalizeLongitude(540)).toBe(-180);
    expect(normalizeLongitude(-721)).toBe(-1);
  });

  it('covers the viewport at all latitude periods, including short wide screens', () => {
    for (const viewport of [size, { width: 2400, height: 180 }, { width: 390, height: 844 }]) {
      const projection = createEqualEarthProjection(viewport);
      for (const view of [INITIAL_VIEW, { x: -700, y: 0, k: 0.4 }, { x: 600, y: -150, k: 12 }]) {
        const copies = getWorldCopyIndices(viewport, projection.scale(), view);
        expect(copies.length).toBeGreaterThan(0);
        for (let latitude = -90; latitude <= 90; latitude += 5) {
          const period = Math.PI * 2 * projection.scale() * equalEarthHorizontalFactor(latitude);
          const left = (viewport.width * 0.5 + (copies[0] - 0.5) * period) * view.k + view.x;
          const right = (viewport.width * 0.5 + (copies.at(-1)! + 0.5) * period) * view.k + view.x;
          expect(left).toBeLessThanOrEqual(1e-7);
          expect(right).toBeGreaterThanOrEqual(viewport.width - 1e-7);
        }
      }
    }
  });

  it('retains exact longitude/latitude inverse coordinates in every projected copy', () => {
    const base = createEqualEarthProjection(size, 124);
    for (const index of [-4, -1, 0, 1, 4]) {
      const projection = createWorldCopyProjection(base, index);
      for (const coordinate of [[116.4, 39.9], [-179, 0], [179, -70], [0, 89]] as [number, number][]) {
        const point = projection(coordinate)!;
        const inverse = projection.invert!(point)!;
        expect(normalizeLongitude(inverse[0] - coordinate[0])).toBeCloseTo(0, 8);
        expect(inverse[1]).toBeCloseTo(coordinate[1], 8);
      }
    }
    const drawing = createMapDrawing(size, null, null, 390, [-2, -1, 0, 1, 2]);
    expect(drawing.centerLongitude).toBe(30);
    expect(drawing.copies.map((copy) => copy.index)).toEqual([-2, -1, 0, 1, 2]);
    expect(drawing.copies.every((copy) => !/NaN|Infinity/.test(copy.graticule + copy.sphere))).toBe(true);
  });

  it('preserves a high-latitude adjacent-copy geographic anchor after a viewport resize', () => {
    const mobile = { width: 390, height: 844 };
    const previous = createEqualEarthProjection(size, 40);
    const next = createEqualEarthProjection(mobile, 40);
    const coordinate: [number, number] = [-110, 85];
    const previousPoint = createWorldCopyProjection(previous, 1)(coordinate)!;
    const view = { k: 3, x: size.width * 0.5 - previousPoint[0] * 3, y: size.height * 0.5 - previousPoint[1] * 3 };
    const reframed = reframeView(view, size, previous, INITIAL_VIEW, mobile, next);
    const nextPoint = createWorldCopyProjection(next, 1)(coordinate)!;
    expect(nextPoint[0] * reframed.k + reframed.x).toBeCloseTo(mobile.width * 0.5, 8);
    expect(nextPoint[1] * reframed.k + reframed.y).toBeCloseTo(mobile.height * 0.5, 8);
  });

  it('preserves the actual grabbed anchor through drag, normalized dateline crossing, zoom and pinch translation', () => {
    for (const longitude of [-179, -20, 110, 179]) {
      for (const latitude of [-75, 0, 35, 85]) {
        const coordinate: [number, number] = [longitude, latitude];
        const phase = 175;
        const previous = createEqualEarthProjection(size, phase);
        const start = previous(coordinate)!;
        const view = constrainView({ k: 2, x: size.width * 0.5 - start[0] * 2,
          y: size.height * 0.5 - start[1] * 2 }, size);
        const anchor: [number, number] = [start[0] * view.k + view.x, start[1] * view.k + view.y];
        for (const deltaX of [-350, -48, 48, 350]) {
          const zoom = 2.8;
          const zoomed = zoomAt(view, zoom / view.k, anchor);
          const nextView = constrainView({ ...zoomed, y: zoomed.y + 30 }, size);
          const nextPhase = longitudeForScreenDelta(phase, deltaX, previous.scale(), zoom, latitude);
          const nextProjection = createEqualEarthProjection(size, nextPhase);
          const positions = Array.from({ length: 9 }, (_, index) => {
            const point = createWorldCopyProjection(nextProjection, index - 4)(coordinate)!;
            return [point[0] * zoom + nextView.x, point[1] * zoom + nextView.y];
          });
          const actual = positions.sort((a, b) => Math.abs(a[0] - anchor[0] - deltaX) - Math.abs(b[0] - anchor[0] - deltaX))[0];
          expect(actual[0]).toBeCloseTo(anchor[0] + deltaX, 8);
          expect(actual[1]).toBeCloseTo(anchor[1] + 30, 8);
        }
      }
    }
  });

  it('does not confuse a horizontally rotated home-shaped camera with untouched home on resize', () => {
    const nextSize = { width: 390, height: 844 };
    const previous = createEqualEarthProjection(size, 100);
    const next = createEqualEarthProjection(nextSize, 100);
    const center = previous.invert!([size.width * 0.5, size.height * 0.5])!;
    const reframed = reframeView(INITIAL_VIEW, size, previous, INITIAL_VIEW, nextSize, next, undefined, true);
    const point = next(center)!;
    expect(point[0] * reframed.k + reframed.x).toBeCloseTo(nextSize.width * 0.5, 8);
    expect(point[1] * reframed.k + reframed.y).toBeCloseTo(nextSize.height * 0.5, 8);
    expect(reframed.k).toBe(1);
  });
});

describe('actual fine official China land fill', () => {
  const official: unknown = JSON.parse(readFileSync(new URL('../../public/data/china-approved.geojson', import.meta.url), 'utf8'));

  it('accepts the bundled official source geometry with sane extents and RFC 7946 winding', () => {
    expect(isApprovedChinaCollection(official)).toBe(true);
    if (!isApprovedChinaCollection(official)) throw new Error('Invalid bundled source');
    expect(official.chinaMainlandCoastline?.coordinates.length).toBeGreaterThan(1900);
    expect(official.chinaIslandLandGeometry?.coordinates.length).toBeGreaterThan(160);
  });

  it('replaces the actual atlas China coast with every official source vertex, without territorial masks', () => {
    if (!isApprovedChinaCollection(official)) throw new Error('Invalid bundled source');
    const topology = JSON.parse(readFileSync(new URL('../../../node_modules/world-atlas/land-110m.json', import.meta.url), 'utf8'));
    const world = feature(topology, topology.objects.land) as unknown as FeatureCollection<MultiPolygon>;
    const merged = spliceOfficialChinaCoast(world, official) as Feature<MultiPolygon>;
    const coastKeys = new Set(merged.geometry.coordinates.flat(2).map((point) => point.join(',')));
    for (const coordinate of official.chinaMainlandCoastline!.coordinates) {
      expect(coastKeys.has(coordinate.join(','))).toBe(true);
    }
    for (const polygon of official.chinaIslandLandGeometry!.coordinates) {
      expect(merged.geometry.coordinates).toContainEqual(polygon.map((ring) => [...ring].reverse()));
    }
    const originalRings = world.features.flatMap((entry) => entry.geometry.coordinates);
    const retainedKeys = new Set(merged.geometry.coordinates.map((polygon) => JSON.stringify(polygon)));
    const removed = originalRings.filter((polygon) => !retainedKeys.has(JSON.stringify(polygon)));
    // One Eurasian outer ring is spliced; only islands actually containing a
    // fine source island may be replaced. There is no rectangular China mask.
    expect(removed.length).toBeLessThanOrEqual(6);
    for (const polygon of removed.filter((entry) => entry[0].length < 100)) {
      expect(polygon[0].every((point) => point[0] > 108 && point[0] < 125 && point[1] > 18 && point[1] < 42)).toBe(true);
    }
    const drawing = createMapDrawing(size, world, official, 110);
    expect(drawing.land).not.toMatch(/NaN|Infinity/);
    expect(drawing.coastline).toMatch(/^M/);
    expect(drawing.coastline).not.toContain(drawing.sphere);
  });

  it('rejects incomplete or malformed fine-fill geometries instead of silently rendering them', () => {
    const changed = (change: (value: Record<string, any>) => void) => {
      const value = structuredClone(official) as Record<string, any>;
      change(value);
      return value;
    };
    expect(isApprovedChinaCollection(changed((value) => delete value.chinaMainlandCoastline))).toBe(false);
    expect(isApprovedChinaCollection(changed((value) => value.chinaMainlandCoastline.coordinates[0].push(1)))).toBe(false);
    expect(isApprovedChinaCollection(changed((value) => value.chinaIslandLandGeometry.coordinates[0][0].reverse()))).toBe(false);
    expect(isApprovedChinaCollection(changed((value) => value.chinaIslandLandGeometry.coordinates[0][0][0][1] = 5))).toBe(false);
    expect(isApprovedChinaCollection(changed((value) => value.chinaIslandLandGeometry.coordinates.push(value.chinaIslandLandGeometry.coordinates[0])))).toBe(false);
    expect(isApprovedChinaCollection(changed((value) => value.chinaLandGeometry.coordinates[0][0].pop()))).toBe(false);
    expect(isApprovedChinaCollection(changed((value) => value.chinaMainlandCoastline.coordinates[0][0] = Infinity))).toBe(false);
  });

  it('splices only the matching coastline/islands and preserves neighboring foreign land exactly', () => {
    const originalMainland = [[108, 22], [70, 0], [140, 60], [124, 40], [116, 35], [108, 23], [108, 22]];
    const foreignIsland = [[[130, 20], [130, 22], [132, 22], [132, 20], [130, 20]]];
    const coarseIsland = [[[119, 22], [119, 24], [121, 24], [121, 22], [119, 22]]];
    const fineIsland = [[[119.2, 22.2], [120.8, 22.2], [120.8, 23.8], [119.2, 23.8], [119.2, 22.2]]];
    const world: Feature<MultiPolygon> = { type: 'Feature', properties: null, geometry: {
      type: 'MultiPolygon', coordinates: [[originalMainland], coarseIsland, foreignIsland],
    } };
    const base = boundary({ type: 'LineString', coordinates: [[100, 20], [101, 21]] });
    const source = { ...base,
      chinaMainlandCoastline: { type: 'LineString', coordinates: [[108, 22], [110, 25], [119, 29], [124, 40]] },
      chinaLandGeometry: { type: 'MultiPolygon', coordinates: [fineIsland] },
      chinaIslandLandGeometry: { type: 'MultiPolygon', coordinates: [fineIsland] },
    };
    if (!isApprovedChinaCollection(source)) throw new Error('Invalid fixture');
    const merged = spliceOfficialChinaCoast(world, source) as Feature<MultiPolygon>;
    expect(merged.geometry.coordinates).toHaveLength(3);
    expect(merged.geometry.coordinates).toContainEqual(foreignIsland);
    expect(merged.geometry.coordinates).not.toContainEqual(coarseIsland);
    expect(merged.geometry.coordinates).toContainEqual(fineIsland.map((ring) => [...ring].reverse()));
    const ring = merged.geometry.coordinates[0][0];
    expect(ring).toContainEqual([70, 0]);
    expect(ring).toContainEqual([140, 60]);
    expect(ring).toContainEqual([110, 25]);
    expect(ring).toContainEqual([119, 29]);
    expect(ring).not.toContainEqual([116, 35]);
    expect(world.geometry.coordinates[0][0]).toEqual(originalMainland);
  });
});

describe('seed and tour marker visibility', () => {
  const beijing: CityPoint = { id: 'beijing', name: '北京', nameEn: 'Beijing', province: '北京',
    lng: 116.4, lat: 39.9, timezone: 'Asia/Shanghai' };
  const shanghai: CityPoint = { ...beijing, id: 'shanghai', name: '上海', nameEn: 'Shanghai',
    province: '上海', lng: 121.5, lat: 31.2 };
  const cityCenter: CityPoint = { ...beijing, id: 'tour-city:beijing' };
  const venue: CityPoint = { ...beijing, id: 'tour:beijing-venue-2024', lng: 116.42, lat: 39.94 };

  it('replaces a city-center seed with its uniquely identified tour point when cities are shown', () => {
    expect(getVisibleMapPoints([beijing, shanghai], [cityCenter], true, null)).toEqual([shanghai, cityCenter]);
  });

  it('preserves a city seed alongside distinct venue points in the same city', () => {
    expect(getVisibleMapPoints([beijing], [venue], true, null)).toEqual([beijing, venue]);
    const secondVenue = { ...venue, id: 'tour:beijing-second-venue-2025', lng: 116.46 };
    expect(getVisibleMapPoints([beijing], [venue, secondVenue], true, null)).toEqual([beijing, venue, secondVenue]);
  });

  it('retains both city-center and venue tour anchors without stacking the seed city button', () => {
    expect(getVisibleMapPoints([beijing], [cityCenter, venue], true, beijing.id)).toEqual([cityCenter, venue]);
  });

  it('always displays tours while keeping only a selected non-tour city when seed points are hidden', () => {
    expect(getVisibleMapPoints([beijing, shanghai], [cityCenter, venue], false, null)).toEqual([cityCenter, venue]);
    expect(getVisibleMapPoints([beijing, shanghai], [cityCenter], false, shanghai.id)).toEqual([shanghai, cityCenter]);
    expect(getVisibleMapPoints([beijing, shanghai], [cityCenter], false, beijing.id)).toEqual([cityCenter]);
  });

  it('keeps legacy matching-ID deduplication without deduplicating unrelated places by display name', () => {
    expect(getVisibleMapPoints([beijing], [beijing], true, null)).toEqual([beijing]);
    const otherCity = { ...beijing, id: 'different-city', lng: 110, province: '不同省' };
    expect(getVisibleMapPoints([beijing, otherCity], [cityCenter], true, null)).toEqual([otherCity, cityCenter]);
  });
});

describe('map navigation', () => {
  it('keeps the geographic anchor fixed when zooming', () => {
    const view = { x: -80, y: 40, k: 2 };
    const anchor: [number, number] = [600, 400];
    const next = zoomAt(view, 1.5, anchor);
    expect((anchor[0] - next.x) / next.k).toBeCloseTo((anchor[0] - view.x) / view.k);
    expect((anchor[1] - next.y) / next.k).toBeCloseTo((anchor[1] - view.y) / view.k);
  });

  it('enforces zoom/vertical limits without clamping the periodic horizontal camera', () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(100)).toBe(MAX_ZOOM);
    expect(constrainView(INITIAL_VIEW, size)).toEqual(INITIAL_VIEW);
    const next = constrainView({ x: 999999, y: -999999, k: 3 }, size);
    expect(next.x).toBe(999999);
    expect(next.y).toBe(size.height * (0.5 - 3));
    expect(constrainView({ x: NaN, y: 0, k: 1 }, size).x).toBe(0);
  });

  it('changes an untouched desktop home into the mobile Asia home', () => {
    const mobileSize = { width: 390, height: 844 };
    const previous = createMapDrawing(size, null, null);
    const next = createMapDrawing(mobileSize, null, null);
    expect(reframeView(INITIAL_VIEW, size, previous.projection, INITIAL_VIEW, mobileSize, next.projection))
      .toEqual(createHomeView(mobileSize, next.projection));
  });

  it('preserves a navigated geographic center and zoom across viewport changes', () => {
    const previous = createMapDrawing(size, null, null);
    const mobileSize = { width: 390, height: 844 };
    const next = createMapDrawing(mobileSize, null, null);
    const coordinate: [number, number] = [50, 15];
    const previousPoint = previous.projection(coordinate)!;
    const view = { k: 4, x: size.width * 0.5 - previousPoint[0] * 4, y: size.height * 0.5 - previousPoint[1] * 4 };
    const reframed = reframeView(view, size, previous.projection, INITIAL_VIEW, mobileSize, next.projection);
    const nextPoint = next.projection(coordinate)!;
    expect(reframed.k).toBe(4);
    expect(nextPoint[0] * reframed.k + reframed.x).toBeCloseTo(mobileSize.width * 0.5);
    expect(nextPoint[1] * reframed.k + reframed.y).toBeCloseTo(mobileSize.height * 0.5);
  });
});

describe('filled tour stop framing', () => {
  const stops: [number, number][] = [[87.6, 43.8], [121.5, 31.2], [104.1, 30.7], [114.2, 22.3]];

  it('chooses a local central meridian for supplied stops and wraps dateline-spanning tours tightly', () => {
    expect(getHomeLongitude(size, stops)).toBeCloseTo((87.6 + 121.5) * 0.5, 8);
    expect(getHomeLongitude(size, [[179, 30], [-179, 40]])).toBe(-180);
    expect(getHomeLongitude(size, [[116.4, 39.9]])).toBeCloseTo(116.4, 8);
    expect(getHomeLongitude(size)).toBe(0);
    expect(getHomeLongitude({ width: 390, height: 844 })).toBe(105);
    const projection = createEqualEarthProjection(size, getHomeLongitude(size, [[179, 30], [-179, 40]]));
    expect(Math.abs(projection([179, 30])![0] - projection([-179, 40])![0])).toBeLessThan(20);
  });

  it('does not zoom out when focusing a city from an already closer fitted tour view', () => {
    expect(getFocusZoom(7.1)).toBeCloseTo(7.1 * 1.45);
    expect(getFocusZoom(1)).toBe(3.3);
    expect(getFocusZoom(100)).toBe(MAX_ZOOM);
    expect(getFocusZoom(NaN)).toBe(3.3);
  });

  function expectAllStopsInside(viewport: { width: number; height: number }, coordinates = stops) {
    const drawing = createMapDrawing(viewport, null, null);
    const view = fitProjectedCoordinates(viewport, drawing.projection, coordinates);
    const extent = getTourFitExtent(viewport);
    for (const coordinate of coordinates) {
      const point = drawing.projection(coordinate)!;
      const x = point[0] * view.k + view.x;
      const y = point[1] * view.k + view.y;
      expect(x).toBeGreaterThanOrEqual(extent[0][0] - 1e-6);
      expect(x).toBeLessThanOrEqual(extent[1][0] + 1e-6);
      expect(y).toBeGreaterThanOrEqual(extent[0][1] - 1e-6);
      expect(y).toBeLessThanOrEqual(extent[1][1] + 1e-6);
    }
    return { view, drawing, extent };
  }

  it('fits every supplied venue anchor on wide and tall displays', () => {
    expectAllStopsInside({ width: 1440, height: 900 });
    expectAllStopsInside({ width: 390, height: 844 });
  });

  it('does not clip world-spanning stops on a short landscape screen', () => {
    const { view } = expectAllStopsInside({ width: 1200, height: 240 }, [[-160, 50], [160, -50], [0, 60]]);
    expect(view.k).toBeLessThan(MIN_ZOOM);
    expect(clampZoom(view.k, view.k)).toBe(view.k);
  });

  it('gives a single filled location a finite useful zoom and safe center', () => {
    const { view, drawing, extent } = expectAllStopsInside({ width: 390, height: 844 }, [[104.1, 30.7]]);
    const point = drawing.projection([104.1, 30.7])!;
    expect(view.k).toBe(3.3);
    expect(point[0] * view.k + view.x).toBeCloseTo((extent[0][0] + extent[1][0]) * 0.5);
    expect(point[1] * view.k + view.y).toBeCloseTo((extent[0][1] + extent[1][1]) * 0.5);
  });

  it('retains the existing desktop/mobile fallback with no valid filled locations', () => {
    for (const viewport of [size, { width: 390, height: 844 }]) {
      const drawing = createMapDrawing(viewport, null, null);
      expect(fitProjectedCoordinates(viewport, drawing.projection, [])).toEqual(createHomeView(viewport, drawing.projection));
      expect(fitProjectedCoordinates(viewport, drawing.projection, [[NaN, 30], [120, 95]])).toEqual(createHomeView(viewport, drawing.projection));
      expect(createHomeView(viewport, drawing.projection, stops)).toEqual(fitProjectedCoordinates(viewport, drawing.projection, stops));
    }
  });

  it('uses updated tour bounds for a home viewport resize', () => {
    const nextSize = { width: 390, height: 844 };
    const previous = createMapDrawing(size, null, null);
    const next = createMapDrawing(nextSize, null, null);
    const previousHome = createHomeView(size, previous.projection, stops);
    const nextHome = createHomeView(nextSize, next.projection, stops);
    expect(reframeView(previousHome, size, previous.projection, previousHome, nextSize, next.projection, nextHome)).toEqual(nextHome);
  });
});

describe('approved geometry contract', () => {
  it('retains source boundary detail for independent coastline, reef, and maritime styling', () => {
    const base = boundary({ type: 'LineString', coordinates: [[100, 20], [101, 21]] });
    const collection = { ...base, features: [{ ...base.features[0], properties: { boundaryType: 'national', detail: 'coastline' } }] };
    if (!isApprovedChinaCollection(collection)) throw new Error('Invalid fixture');
    expect(createMapDrawing(size, null, collection).boundaries[0].detail).toBe('coastline');
  });
  it('accepts WGS84 lines with explicit approved boundary semantics', () => {
    expect(isApprovedChinaCollection(boundary({ type: 'LineString', coordinates: [[100, 20], [101, 21]] }))).toBe(true);
    expect(isApprovedChinaCollection(boundary({ type: 'MultiLineString', coordinates: [[[100, 20], [101, 21]]] }, 'maritime'))).toBe(true);
  });

  it('rejects unidentified, empty, projected, and malformed geometry', () => {
    expect(isApprovedChinaCollection(boundary({ type: 'LineString', coordinates: [[100, 20], [101, 21]] }, 'country'))).toBe(false);
    expect(isApprovedChinaCollection({ type: 'FeatureCollection', features: [] })).toBe(false);
    expect(isApprovedChinaCollection(boundary({ type: 'LineString', coordinates: [[100000, 20000], [101000, 21000]] }))).toBe(false);
    expect(isApprovedChinaCollection(boundary({ type: 'LineString', coordinates: [[100, 20]] }))).toBe(false);
    expect(isApprovedChinaCollection(boundary({ type: 'LineString', coordinates: [[[100, 20], [101, 21]]] }))).toBe(false);
    expect(isApprovedChinaCollection(boundary({ type: 'Polygon', coordinates: [[[100, 20], [110, 20], [110, 30], [100, 21]]] }))).toBe(false);
    expect(isApprovedChinaCollection({ ...boundary({ type: 'LineString', coordinates: [[100, 20], [101, 21]] }), crs: { name: 'EPSG:3857' } })).toBe(false);
    expect(isApprovedChinaCollection(boundary({ type: 'LineString', coordinates: [[100, 20, 30], [101, 21, 30]] }))).toBe(false);
    expect(isApprovedChinaCollection(boundary({ type: 'Polygon', coordinates: [[[100, 20], [101, 21], [100, 20], [101, 21], [100, 20]]] }))).toBe(false);
  });

  it('requires every displayed Chinese boundary category', () => {
    const line = { type: 'LineString', coordinates: [[100, 20], [101, 21]] };
    const national = boundary(line);
    if (!isApprovedChinaCollection(national)) throw new Error('Invalid fixture');
    expect(hasRequiredChinaLayers(national)).toBe(false);
    const complete = { type: 'FeatureCollection', features: ['national', 'maritime', 'province'].flatMap((type) => boundary(line, type).features) };
    if (!isApprovedChinaCollection(complete)) throw new Error('Invalid fixture');
    expect(hasRequiredChinaLayers(complete)).toBe(true);
  });
});

describe('source manifest contract', () => {
  it('does not fetch an unconfigured boundary file', () => {
    expect(parseVerifiedChinaManifest(manifest({ status: 'pending', sha256: null, approvalNumber: null }))).toBeNull();
  });

  it('requires an official source, same-origin data path and complete checksum', () => {
    expect(parseVerifiedChinaManifest(manifest())?.sha256).toBe(checksum);
    expect(() => parseVerifiedChinaManifest(manifest({ source: 'https://mnr.gov.cn.example.com/map' }))).toThrow();
    expect(() => parseVerifiedChinaManifest(manifest({ path: 'https://example.com/map.geojson' }))).toThrow();
    expect(() => parseVerifiedChinaManifest(manifest({ sha256: 'abc' }))).toThrow();
    expect(() => parseVerifiedChinaManifest(manifest({ approvalNumber: null }))).toThrow();
    expect(() => parseVerifiedChinaManifest(manifest({ source: 'https://user:password@bzdt.ch.mnr.gov.cn/' }))).toThrow();
    expect(() => parseVerifiedChinaManifest({ ...manifest(), coordinateSystem: 'GCJ-02' })).toThrow();
    expect(() => parseVerifiedChinaManifest({ ...manifest(), projection: 'Web Mercator' })).toThrow();
  });

  it('allows an actual official-reference trace only with a local reference checksum', () => {
    const trace = {
      method: 'official-reference-trace',
      source: 'http://bzdt.ch.mnr.gov.cn/official-reference',
      approvalNumber: null,
      reference: { path: '/data/china-official-reference.eps', sha256: checksum },
    };
    expect(parseVerifiedChinaManifest(manifest(trace))?.reference?.path).toBe('/data/china-official-reference.eps');
    expect(() => parseVerifiedChinaManifest(manifest({ ...trace, reference: null }))).toThrow();
    expect(() => parseVerifiedChinaManifest(manifest({ ...trace, reference: { path: '/data/reference.eps', sha256: 'wrong' } }))).toThrow();
  });
});

describe('runtime boundary integrity', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('verifies displayed geometry without downloading the large original reference', async () => {
    const line = { type: 'LineString', coordinates: [[100, 20], [101, 21]] };
    const collection = { type: 'FeatureCollection', features: ['national', 'maritime', 'province'].flatMap((type) => boundary(line, type).features) };
    const bytes = new TextEncoder().encode(JSON.stringify(collection));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const sha256 = Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, '0')).join('');
    const metadata = manifest({
      method: 'official-reference-trace', sha256, approvalNumber: null,
      reference: { path: '/data/china-official-reference.eps', sha256: checksum },
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('map-manifest.json')) return new Response(JSON.stringify(metadata));
      if (String(input).endsWith('china-approved.geojson')) return new Response(bytes);
      throw new Error('The browser must not request the original reference.');
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await loadApprovedChina(new AbortController().signal);
    expect(result.status).toBe('verified');
    expect(result.collection?.features).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects changed boundary bytes instead of rendering an integrity fallback', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith('map-manifest.json')
        ? new Response(JSON.stringify(manifest()))
        : new Response('{"type":"FeatureCollection","features":[]}'),
    ));
    await expect(loadApprovedChina(new AbortController().signal)).rejects.toThrow(/checksum/);
  });
});
