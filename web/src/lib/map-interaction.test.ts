import { describe, expect, it } from 'vitest';
import type { CityPoint } from '../types';
import { createEqualEarthProjection, createMapDrawing, INITIAL_VIEW, MAX_ZOOM, normalizeLongitude } from './map-geometry';
import { getCityFocusView, getSelectionResizeView, hitTestMapMarker, interpolateMapCamera, labelsOverlap, layoutMapMarkers, placedLabelRect,
  MAP_CAMERA_SPRING, MapCameraSpring, MapSelectionMemory, restoreMapCamera, type MapCamera, type MapMarker } from './map-interaction';

const size = { width: 1440, height: 900 };
const city = (id: string, lng = 116.4, lat = 39.9): CityPoint => ({ id, lng, lat, name: `${id}市`,
  nameEn: id, province: '示例省', timezone: 'Asia/Shanghai' });
const camera = (zoom = 5, longitude = 110): MapCamera => ({ view: { x: -2700, y: -900, k: zoom }, longitude, size: { ...size } });
const marker = (id: string, x: number, y: number, overrides: Partial<MapMarker> = {}): MapMarker => ({
  city: city(id), x, y, copy: 0, selected: false, active: false, tourPoint: false, priority: 0, label: null, ...overrides,
});

describe('point selection camera memory', () => {
  it('zooms in by 45 percent from the browse camera and restores its exact phase and translation', () => {
    const memory = new MapSelectionMemory();
    const before = camera();
    expect(memory.enter('beijing', before)).toBeCloseTo(7.25);
    expect(memory.exit()).toEqual(before);
    expect(memory.exit()).toBeNull();
  });

  it('retains the original browse view when switching or reselecting points without cumulative zoom', () => {
    const memory = new MapSelectionMemory();
    const before = camera();
    const zoom = memory.enter('beijing', before);
    expect(memory.enter('shanghai', camera(zoom, 121.5))).toBe(zoom);
    expect(memory.enter('shanghai', camera(zoom, 121.5))).toBe(zoom);
    expect(memory.exit()).toEqual(before);
  });

  it('does not zoom out to a city preference saved before the browse map was enlarged', () => {
    const memory = new MapSelectionMemory();
    memory.enter('beijing', camera(3));
    memory.rememberZoom(4, size);
    memory.exit();
    memory.completeReturn();
    const before = camera(12);
    expect(memory.enter('beijing', before)).toBe(12);
    expect(memory.exit()).toEqual(before);
  });

  it('does not zoom out when switching cities after manually enlarging a selected point', () => {
    const memory = new MapSelectionMemory();
    memory.enter('beijing', camera(5));
    memory.rememberZoom(15, size);
    expect(memory.enter('shanghai', camera(15))).toBe(15);
    expect(memory.enter('guangzhou', camera(15))).toBe(15);
    expect(memory.exit()).toEqual(camera(5));
  });

  it('remembers only intentional per-city zoom and does not overwrite another city preference', () => {
    const memory = new MapSelectionMemory();
    memory.enter('beijing', camera());
    memory.rememberZoom(10, size);
    expect(memory.enter('shanghai', camera(10))).toBeCloseTo(10);
    memory.rememberZoom(8, size);
    expect(memory.enter('beijing', camera(8))).toBeCloseTo(10);
    expect(memory.enter('shanghai', camera(10))).toBeCloseTo(10);
    memory.exit();
    memory.completeReturn();
    expect(memory.enter('shanghai', camera(4))).toBeCloseTo(8);
    expect(memory.enter('beijing', camera(4))).toBeCloseTo(10);
  });

  it('does not persist browse zoom or non-finite values as a city preference', () => {
    const memory = new MapSelectionMemory();
    memory.rememberZoom(15, size);
    expect(memory.enter('beijing', camera(4))).toBeCloseTo(5.8);
    memory.rememberZoom(NaN, size);
    expect(memory.enter('beijing', camera(20))).toBeCloseTo(20);
    memory.exit();
    memory.completeReturn();
    expect(memory.enter('beijing', camera(4))).toBeCloseTo(5.8);
  });

  it('takes a detached snapshot and reset discards return state without erasing city preferences', () => {
    const memory = new MapSelectionMemory();
    const before = camera();
    memory.enter('beijing', before);
    before.view.x = 100;
    before.size.width = 800;
    expect(memory.exit()?.view.x).toBe(-2700);
    memory.enter('beijing', camera());
    memory.rememberZoom(9, size);
    memory.reset();
    expect(memory.exit()).toBeNull();
    expect(memory.enter('beijing', camera(3))).toBeCloseTo(9);
  });

  it('provides useful lower and upper zoom limits including a fitted mobile home above 12x', () => {
    const memory = new MapSelectionMemory();
    expect(memory.enter('beijing', camera(1))).toBe(3.3);
    memory.exit();
    memory.completeReturn();
    expect(memory.enter('beijing', camera(12))).toBeCloseTo(17.4);
    memory.exit();
    memory.completeReturn();
    expect(memory.enter('beijing', camera(MAX_ZOOM))).toBe(MAX_ZOOM);
  });

  it('retains the browse baseline when another city is opened during the return animation', () => {
    const memory = new MapSelectionMemory();
    memory.enter('beijing', camera(5));
    expect(memory.exit()).toEqual(camera(5));
    expect(memory.enter('shanghai', camera(6.5))).toBeCloseTo(7.25);
    memory.completeReturn();
    expect(memory.exit()).toEqual(camera(5));
    memory.completeReturn();
    expect(memory.enter('shanghai', camera(4))).toBeCloseTo(5.8);
  });

  it('starts a new browse snapshot after the user interrupts a return by navigating', () => {
    const memory = new MapSelectionMemory();
    memory.enter('beijing', camera(5));
    memory.exit();
    memory.completeReturn();
    expect(memory.enter('shanghai', camera(8))).toBeCloseTo(11.6);
    expect(memory.exit()).toEqual(camera(8));
  });

  it('retains a remembered physical map scale when the viewport changes', () => {
    const memory = new MapSelectionMemory();
    const mobile = { width: 390, height: 844 };
    memory.enter('beijing', camera());
    memory.rememberZoom(4, size);
    const next = memory.enter('beijing', { ...camera(), size: mobile });
    expect(next * createEqualEarthProjection(mobile).scale()).toBeCloseTo(4 * createEqualEarthProjection(size).scale());
  });

  it('restores the saved geographic center after resizing without using the current selection camera', () => {
    const mobile = { width: 390, height: 844 };
    const point = createEqualEarthProjection(size, 110)([116, 33])!;
    const before = { view: { k: 5, x: size.width / 2 - point[0] * 5, y: size.height / 2 - point[1] * 5 }, longitude: 110, size };
    const restored = restoreMapCamera(before, mobile, 0.8);
    const nextPoint = createEqualEarthProjection(mobile, 110)([116, 33])!;
    expect(restored.longitude).toBe(110);
    expect(restored.view.k).toBe(5);
    expect(nextPoint[0] * restored.view.k + restored.view.x).toBeCloseTo(mobile.width / 2);
    expect(nextPoint[1] * restored.view.k + restored.view.y).toBeCloseTo(mobile.height / 2);
    expect(restoreMapCamera(before, size, 0.8)).toEqual(before);
  });
});

describe('atomic periodic Equal Earth camera transitions', () => {
  it('has exact endpoints and takes the short route across the antimeridian', () => {
    const start = { view: { ...INITIAL_VIEW }, longitude: 179, size };
    const target = { view: { ...INITIAL_VIEW, k: 2 }, longitude: -179, size };
    expect(interpolateMapCamera(start, target, 0, 0.8)).toEqual(start);
    expect(interpolateMapCamera(start, target, 1, 0.8)).toEqual(target);
    const middle = interpolateMapCamera(start, target, 0.5, 0.8);
    expect(middle.longitude).toBe(-180);
    expect(middle.view.k).toBeCloseTo(Math.SQRT2);
  });

  it('interpolates zoom and camera together while preserving finite frames', () => {
    const point = createEqualEarthProjection(size, 121.5)([121.5, 31.2])!;
    const start = { view: { ...INITIAL_VIEW }, longitude: 105, size };
    const target = { view: { k: 7, x: size.width * 0.5 - point[0] * 7, y: size.height * 0.48 - point[1] * 7 }, longitude: 121.5, size };
    for (let step = 0; step <= 20; step++) {
      const frame = interpolateMapCamera(start, target, step / 20, 0.8);
      expect([frame.view.k, frame.view.x, frame.view.y, frame.longitude].every(Number.isFinite)).toBe(true);
      expect(frame.view.k).toBeCloseTo(Math.exp(Math.log(7) * step / 20));
    }
  });

  it('does not introduce camera drift for same-phase zoom transitions', () => {
    const start = { view: { x: -100, y: -100, k: 2 }, longitude: 105, size };
    const target = { view: { x: -200, y: -200, k: 3 }, longitude: 105, size };
    const middle = interpolateMapCamera(start, target, 0.5, 0.8);
    expect(middle.view.x).toBe(-150);
    expect(middle.view.y).toBe(-150);
    expect(middle.view.k).toBeCloseTo(Math.sqrt(6));
    expect(middle.longitude).toBe(105);
    expect(middle.size).toEqual(size);
  });
});

describe('critical-damped nautical camera spring', () => {
  it('uses zeta 1, K 380 and 240 Hz substeps in logarithmic zoom space', () => {
    expect(MAP_CAMERA_SPRING).toEqual({ damping: 1, stiffness: 380, rate: 240, maxStep: 0.05 });
    const spring = new MapCameraSpring({ view: { x: 0, y: 0, k: 2 }, longitude: 105, size });
    spring.retarget({ view: { x: 0, y: 0, k: 8 }, longitude: 105, size }, false);
    const h = 1 / MAP_CAMERA_SPRING.rate;
    const target = Math.log(8);
    const start = Math.log(2);
    const velocity = -MAP_CAMERA_SPRING.stiffness * (start - target) * h;
    const expected = Math.exp(start + velocity * h);
    expect(spring.step(h).camera.view.k).toBeCloseTo(expected, 10);
  });

  it('inherits live velocity when retargeted and can be reset for a manual interruption', () => {
    const spring = new MapCameraSpring({ view: { x: 0, y: 0, k: 2 }, longitude: 105, size });
    spring.retarget({ view: { x: 80, y: -40, k: 8 }, longitude: 120, size }, false);
    spring.step(1 / 60);
    const inherited = spring.currentVelocity;
    expect(Math.abs(inherited.logK)).toBeGreaterThan(0);
    spring.retarget({ view: { x: -30, y: 25, k: 4 }, longitude: 98, size }, true);
    expect(spring.currentVelocity).toEqual(inherited);
    spring.retarget({ view: { x: 0, y: 0, k: 3 }, longitude: 100, size }, false);
    expect(spring.currentVelocity).toEqual({ x: 0, y: 0, logK: 0, longitude: 0 });
  });

  it('settles exactly on the accumulated target and releases the animation state', () => {
    const spring = new MapCameraSpring({ view: { x: 0, y: 0, k: 2 }, longitude: 105, size });
    spring.retarget({ view: { x: 80, y: -40, k: 8 }, longitude: 120, size }, false);
    spring.step(1 / 30);
    spring.retarget({ view: { x: -30, y: 25, k: 4 }, longitude: 98, size }, true);
    let settled = false;
    for (let frame = 0; frame < 240 && !settled; frame += 1) {
      settled = spring.step(1 / 60).settled;
    }
    expect(settled).toBe(true);
    expect(spring.hasTarget).toBe(false);
    expect(spring.camera.view).toEqual({ x: -30, y: 25, k: 4 });
    expect(spring.camera.longitude).toBe(98);
  });

  it('takes the shortest periodic longitude route without a world-copy detour', () => {
    const spring = new MapCameraSpring({ view: { x: 0, y: 0, k: 1 }, longitude: 179, size });
    spring.retarget({ view: { x: 0, y: 0, k: 1 }, longitude: -179, size }, false);
    const frame = spring.step(1 / 60);
    const remaining = Math.abs(normalizeLongitude(-179 - frame.camera.longitude));
    expect(remaining).toBeGreaterThan(0);
    expect(remaining).toBeLessThan(2);
  });

  it('anchors wide selections at 40 percent and narrow selections at 27 percent', () => {
    const point: [number, number] = [100, 50];
    expect(getCityFocusView(point, 2, size)).toEqual({ k: 2, x: size.width * 0.4 - 200, y: size.height * 0.5 - 100 });
    const narrow = { width: 390, height: 844 };
    expect(getCityFocusView(point, 2, narrow)).toEqual({
      k: 2,
      x: narrow.width * 0.5 - 200,
      y: narrow.height * 0.27 - 100,
    });
    expect(getCityFocusView(point, 2, { width: 720, height: 800 })).toEqual({ k: 2, x: 160, y: 116 });
    expect(getCityFocusView(point, 2, { width: 721, height: 800 })).toEqual({ k: 2, x: 721 * 0.4 - 200, y: 300 });
  });

  it('keeps a selected target anchored on resize without zooming back out', () => {
    const point: [number, number] = [100, 50];
    expect(getSelectionResizeView(point, 7, 9, size)).toEqual({
      k: 9,
      x: size.width * 0.4 - 900,
      y: size.height * 0.5 - 450,
    });
    const narrow = { width: 390, height: 844 };
    expect(getSelectionResizeView(point, 7, 5, narrow)).toEqual({
      k: 7,
      x: narrow.width * 0.5 - 700,
      y: narrow.height * 0.27 - 350,
    });
  });
});

describe('deterministic marker overlap', () => {
  it('hits the nearest dot even if a selected marker disk covers its area', () => {
    const points = [marker('near', 100, 100), marker('selected', 120, 100, { selected: true, priority: 3 })];
    expect(hitTestMapMarker(points, [101, 100])?.city.id).toBe('near');
    expect(hitTestMapMarker(points, [119, 100])?.city.id).toBe('selected');
    expect(hitTestMapMarker(points, [200, 100])).toBeNull();
  });

  it('resolves coincident dots as selected, then tour, then stable id regardless of array or hover order', () => {
    const seed = marker('seed', 100, 100, { active: true, priority: 2 });
    const tour = marker('tour', 100, 100, { tourPoint: true, priority: 1 });
    expect(hitTestMapMarker([tour, seed], [100, 100])?.city.id).toBe('tour');
    expect(hitTestMapMarker([seed, { ...tour, selected: true }], [100, 100])?.city.id).toBe('tour');
    const a = marker('a', 100, 100), b = marker('b', 100, 100);
    expect(hitTestMapMarker([b, a], [100, 100])?.city.id).toBe('a');
    expect(hitTestMapMarker([a, { ...b, active: true, priority: 2 }], [100, 100])?.city.id).toBe('a');
  });

  it('keeps a 48px hit area and rejects points just outside it', () => {
    expect(hitTestMapMarker([marker('a', 100, 100)], [124, 100])?.city.id).toBe('a');
    expect(hitTestMapMarker([marker('a', 100, 100)], [124.01, 100])).toBeNull();
  });

  it('paints selected above active, tour and seeds with stable order independent of the feed', () => {
    const drawing = createMapDrawing(size, null, null, 116.4);
    const cities = [city('selected'), city('tour'), city('hovered'), city('seed')];
    const args = [drawing.copies, INITIAL_VIEW, size, new Set(['tour']), 'selected', 'hovered'] as const;
    const markers = layoutMapMarkers(cities, ...args).filter(point => point.copy === 0);
    expect(markers.map(point => point.city.id)).toEqual(['seed', 'tour', 'hovered', 'selected']);
    expect(markers.map(point => point.priority)).toEqual([0, 1, 2, 3]);
    expect(layoutMapMarkers([...cities].reverse(), ...args)).toEqual(layoutMapMarkers(cities, ...args));
  });

  it('declutters labels without removing dot hit targets in a dense cluster', () => {
    const drawing = createMapDrawing(size, null, null, 116.4);
    const anchor = drawing.projection([116.4, 39.9])!;
    const zoom = { x: size.width * 0.5 - anchor[0] * 3, y: size.height * 0.5 - anchor[1] * 3, k: 3 };
    const markers = layoutMapMarkers(Array.from({ length: 15 }, (_, i) => city(`city-${i}`)), drawing.copies,
      zoom, size, new Set(), 'city-0', null).filter(point => point.copy === 0);
    expect(markers).toHaveLength(15);
    expect(markers.filter(point => point.label).length).toBeLessThan(15);
    expect(markers.find(point => point.selected)?.label).not.toBeNull();
  });

  it('keeps a settled label position and stays visible inside the zoom hysteresis band', () => {
    const drawing = createMapDrawing(size, null, null, 116.4);
    const anchor = drawing.projection([116.4, 39.9])!;
    const zoomAt = (k: number) => ({ x: size.width * 0.5 - anchor[0] * k, y: size.height * 0.5 - anchor[1] * k, k });
    const cities = Array.from({ length: 15 }, (_, i) => city(`city-${i}`));

    // 先在 k=3 放稳一帧
    const settled = layoutMapMarkers(cities, drawing.copies, zoomAt(3), size, new Set(), 'city-0', null)
      .filter(point => point.copy === 0)
    const previous = new Map(settled.filter(point => point.label)
      .map(point => [`${point.copy}:${point.city.id}`, point.label!] as const))
    expect(previous.size).toBeGreaterThan(0)

    // 缩到滞回带内（2.3 < k ≤ 2.5）：上一帧有标签的仍显示，且位置不变
    const held = layoutMapMarkers(cities, drawing.copies, zoomAt(2.4), size, new Set(), 'city-0', null, previous)
      .filter(point => point.copy === 0)
    for (const marker of held) {
      const before = previous.get(`${marker.copy}:${marker.city.id}`)
      if (!before) continue
      expect(marker.label).toEqual(before)
    }

    // 没有任何历史时，2.4 仍然不显示普通城市标签（阈值没被放宽）
    const fresh = layoutMapMarkers(cities, drawing.copies, zoomAt(2.4), size, new Set(), 'city-0', null)
      .filter(point => point.copy === 0 && !point.selected)
    expect(fresh.every(point => point.label === null)).toBe(true)

    // 低于 KEEP（2.3）时全部收起
    const dropped = layoutMapMarkers(cities, drawing.copies, zoomAt(2.2), size, new Set(), 'city-0', null, previous)
      .filter(point => point.copy === 0 && !point.selected)
    expect(dropped.every(point => point.label === null)).toBe(true)
  })

  it('shows low zoom labels only for active and selected points and culls offscreen copies', () => {
    const drawing = createMapDrawing(size, null, null, 116.4);
    const markers = layoutMapMarkers([city('selected'), city('active', 70), city('ordinary', 90)], drawing.copies,
      INITIAL_VIEW, size, new Set(), 'selected', 'active');
    expect(markers.find(point => point.city.id === 'ordinary' && point.copy === 0)?.label).toBeNull();
    expect(markers.find(point => point.city.id === 'selected' && point.copy === 0)?.label).not.toBeNull();
    expect(markers.find(point => point.city.id === 'active' && point.copy === 0)?.label).not.toBeNull();
    expect(markers.every(point => point.x >= -120 && point.x <= size.width + 120)).toBe(true);
  });

  it('keeps visible city labels from occupying the same box in a dense cluster', () => {
    const drawing = createMapDrawing(size, null, null, 116.4);
    const anchor = drawing.projection([116.4, 39.9])!;
    const zoom = { x: size.width * 0.5 - anchor[0] * 3, y: size.height * 0.5 - anchor[1] * 3, k: 3 };
    const markers = layoutMapMarkers(Array.from({ length: 15 }, (_, i) => city(`city-${i}`)), drawing.copies,
      zoom, size, new Set(), 'city-0', null).filter(point => point.copy === 0 && point.label);
    const boxes = markers.map(point => placedLabelRect(point)!);
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(labelsOverlap(boxes[i], boxes[j]), `${markers[i].city.id} vs ${markers[j].city.id}`).toBe(false);
      }
    }
  });
});
