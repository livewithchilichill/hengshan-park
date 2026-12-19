import type { CityPoint } from '../types';
import {
  clampZoom, constrainView, createEqualEarthProjection, getFocusZoom, MIN_ZOOM, normalizeLongitude, reframeView,
  type MapSize, type MapView, type WorldCopy,
} from './map-geometry';

export interface MapFocusRequest {
  cityId: string | null;
  nonce: number;
  intent?: 'home' | 'restore';
}

export interface MapCamera {
  view: MapView;
  longitude: number;
  size: MapSize;
}

export interface MapCameraVelocity {
  x: number;
  y: number;
  logK: number;
  longitude: number;
}

export interface MapCameraSpringFrame {
  camera: MapCamera;
  velocity: MapCameraVelocity;
  settled: boolean;
}

interface SpringPosition {
  x: number;
  y: number;
  logK: number;
  longitude: number;
}

interface SpringAxis {
  x: number;
  v: number;
}

export const MAP_CAMERA_SPRING = {
  damping: 1,
  stiffness: 380,
  rate: 240,
  maxStep: 0.05,
} as const;

function integrateSpring(axis: SpringAxis, target: number, step: number): void {
  axis.v += (-MAP_CAMERA_SPRING.stiffness * (axis.x - target)
    - 2 * MAP_CAMERA_SPRING.damping * Math.sqrt(MAP_CAMERA_SPRING.stiffness) * axis.v) * step;
  axis.x += axis.v * step;
}

function zeroVelocity(): MapCameraVelocity {
  return { x: 0, y: 0, logK: 0, longitude: 0 };
}

export class MapCameraSpring {
  private position: SpringPosition;
  private velocity = zeroVelocity();
  private target: SpringPosition | null = null;
  private size: MapSize;
  private minimum: number;

  constructor(camera: MapCamera, minimum = MIN_ZOOM) {
    this.size = { ...camera.size };
    this.minimum = minimum;
    this.position = { x: 0, y: 0, logK: 0, longitude: 0 };
    this.setCamera(camera, minimum);
  }

  get camera(): MapCamera {
    return this.cameraFromPosition(this.position);
  }

  get targetCamera(): MapCamera | null {
    return this.target ? this.cameraFromPosition(this.target) : null;
  }

  get hasTarget(): boolean {
    return this.target !== null;
  }

  get currentVelocity(): MapCameraVelocity {
    return { ...this.velocity };
  }

  setCamera(camera: MapCamera, minimum = this.minimum): void {
    this.minimum = minimum;
    this.size = { ...camera.size };
    const view = constrainView(camera.view, camera.size, minimum);
    this.position = {
      x: view.x,
      y: view.y,
      logK: Math.log(view.k),
      longitude: normalizeLongitude(camera.longitude),
    };
    this.velocity = zeroVelocity();
    this.target = null;
  }

  retarget(camera: MapCamera, inheritVelocity = true, minimum = this.minimum): void {
    this.minimum = minimum;
    this.size = { ...camera.size };
    const view = constrainView(camera.view, camera.size, minimum);
    const longitudeDelta = normalizeLongitude(camera.longitude - normalizeLongitude(this.position.longitude));
    this.target = {
      x: view.x,
      y: view.y,
      logK: Math.log(view.k),
      longitude: this.position.longitude + longitudeDelta,
    };
    if (!inheritVelocity) this.velocity = zeroVelocity();
  }

  step(elapsedSeconds: number, minimum = this.minimum): MapCameraSpringFrame {
    this.minimum = minimum;
    const target = this.target;
    if (!target) return { camera: this.camera, velocity: this.currentVelocity, settled: true };

    const elapsed = Number.isFinite(elapsedSeconds)
      ? Math.min(MAP_CAMERA_SPRING.maxStep, Math.max(0, elapsedSeconds))
      : 0;
    if (elapsed === 0) return { camera: this.camera, velocity: this.currentVelocity, settled: false };

    const substeps = Math.max(1, Math.ceil(elapsed * MAP_CAMERA_SPRING.rate));
    const step = elapsed / substeps;
    const x = { x: this.position.x, v: this.velocity.x };
    const y = { x: this.position.y, v: this.velocity.y };
    const logK = { x: this.position.logK, v: this.velocity.logK };
    const longitude = { x: this.position.longitude, v: this.velocity.longitude };
    for (let index = 0; index < substeps; index += 1) {
      integrateSpring(x, target.x, step);
      integrateSpring(y, target.y, step);
      integrateSpring(logK, target.logK, step);
      integrateSpring(longitude, target.longitude, step);
    }

    const constrained = constrainView({ x: x.x, y: y.x, k: Math.exp(logK.x) }, this.size, minimum);
    this.position = {
      x: constrained.x,
      y: constrained.y,
      logK: Math.log(constrained.k),
      longitude: longitude.x,
    };
    this.velocity = { x: x.v, y: y.v, logK: logK.v, longitude: longitude.v };

    const settled = Math.abs(this.position.x - target.x) < 0.3 &&
      Math.abs(this.position.y - target.y) < 0.3 &&
      Math.abs(this.position.logK - target.logK) < 0.002 &&
      Math.abs(this.position.longitude - target.longitude) < 0.002 &&
      Math.abs(this.velocity.x) + Math.abs(this.velocity.y) +
        Math.abs(this.velocity.logK) + Math.abs(this.velocity.longitude) < 0.5;
    if (settled) {
      this.position = { ...target };
      this.velocity = zeroVelocity();
      this.target = null;
    }
    return { camera: this.camera, velocity: this.currentVelocity, settled };
  }

  private cameraFromPosition(position: SpringPosition): MapCamera {
    const view = constrainView({
      x: position.x,
      y: position.y,
      k: Math.exp(position.logK),
    }, this.size, this.minimum);
    return {
      view,
      longitude: normalizeLongitude(position.longitude),
      size: { ...this.size },
    };
  }
}

export function getCityFocusView(point: [number, number], zoom: number, size: MapSize): MapView {
  // Keep the camera anchor in step with the city sheet breakpoint in nautical-map.css.
  const narrow = size.width <= 720;
  const anchorX = narrow ? size.width * 0.5 : size.width * 0.4;
  const anchorY = narrow ? size.height * 0.27 : size.height * 0.5;
  return {
    k: zoom,
    x: anchorX - point[0] * zoom,
    y: anchorY - point[1] * zoom,
  };
}

export function getSelectionResizeView(
  point: [number, number],
  targetZoom: number,
  currentZoom: number,
  size: MapSize,
): MapView {
  return getCityFocusView(point, Math.max(targetZoom, currentZoom), size);
}

export class MapSelectionMemory {
  private origin: MapCamera | null = null;
  private activeCityId: string | null = null;
  private zooms = new Map<string, number>();

  enter(cityId: string, camera: MapCamera): number {
    this.origin ??= { view: { ...camera.view }, longitude: camera.longitude, size: { ...camera.size } };
    this.activeCityId = cityId;
    const scale = createEqualEarthProjection(camera.size).scale();
    const baseline = this.origin.view.k * createEqualEarthProjection(this.origin.size).scale() / scale;
    const remembered = this.zooms.get(cityId);
    const target = getFocusZoom(baseline, remembered === undefined ? undefined : remembered / scale);
    const current = Number.isFinite(camera.view.k) ? clampZoom(camera.view.k) : 0;
    // A saved preference may raise the zoom, but must never undo the user's enlargement.
    return Math.max(current, target);
  }

  rememberZoom(zoom: number, size: MapSize): void {
    if (this.activeCityId && Number.isFinite(zoom)) {
      this.zooms.set(this.activeCityId, zoom * createEqualEarthProjection(size).scale());
    }
  }

  exit(): MapCamera | null {
    if (!this.activeCityId) return null;
    this.activeCityId = null;
    return this.origin;
  }

  completeReturn(): void {
    // Reopening during the return animation must reuse the original browse scale.
    if (!this.activeCityId) this.origin = null;
  }

  reset(): void {
    this.origin = null;
    this.activeCityId = null;
  }
}

export function restoreMapCamera(camera: MapCamera, size: MapSize, minimum: number): MapCamera {
  const sameSize = camera.size.width === size.width && camera.size.height === size.height;
  const view = sameSize ? { ...camera.view } : reframeView(camera.view, camera.size,
    createEqualEarthProjection(camera.size, camera.longitude), camera.view, size,
    createEqualEarthProjection(size, camera.longitude), camera.view, true);
  return { view: constrainView(view, size, minimum), longitude: camera.longitude, size: { ...size } };
}

export function interpolateMapCamera(start: MapCamera, target: MapCamera, progress: number, minimum: number): MapCamera {
  if (progress <= 0) return start;
  if (progress >= 1) return target;
  const size = target.size;
  const logStart = Math.log(Math.max(start.view.k, 1e-9));
  const logTarget = Math.log(Math.max(target.view.k, 1e-9));
  const k = Math.exp(logStart + (logTarget - logStart) * progress);
  const longitude = normalizeLongitude(start.longitude + normalizeLongitude(target.longitude - start.longitude) * progress);
  let view = { k, x: start.view.x + (target.view.x - start.view.x) * progress,
    y: start.view.y + (target.view.y - start.view.y) * progress };
  if (start.longitude !== target.longitude) {
    const center = (camera: MapCamera) => createEqualEarthProjection(size, camera.longitude).invert?.([
      (size.width * 0.5 - camera.view.x) / camera.view.k,
      (size.height * 0.5 - camera.view.y) / camera.view.k,
    ]);
    const from = center(start);
    const to = center(target);
    if (from?.every(Number.isFinite) && to?.every(Number.isFinite)) {
      const coordinate: [number, number] = [
        normalizeLongitude(from[0] + normalizeLongitude(to[0] - from[0]) * progress),
        from[1] + (to[1] - from[1]) * progress,
      ];
      const point = createEqualEarthProjection(size, longitude)(coordinate);
      if (point) view = { k, x: size.width * 0.5 - point[0] * k, y: size.height * 0.5 - point[1] * k };
    }
  }
  return { view: constrainView(view, size, minimum), longitude, size };
}

export interface MapMarker {
  city: CityPoint;
  copy: number;
  x: number;
  y: number;
  selected: boolean;
  active: boolean;
  tourPoint: boolean;
  priority: number;
  label: { x: number; y: number } | null;
}

interface Rect { left: number; top: number; right: number; bottom: number }
const HIT_RADIUS = 24;
const DOT_CLEARANCE = 9;
// 标签整体显隐的缩放阈值：越过 SHOW 才出现，低于 KEEP 才消失，中间是滞回带。
const LABEL_ZOOM_SHOW = 2.5;
const LABEL_ZOOM_KEEP = 2.3;

function intersects(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function labelWidth(text: string): number {
  return [...text].reduce((width, character) => width + (/[^\x00-\x7f]/.test(character) ? 12 : 8), 0) + 8;
}

function paintOrder(a: MapMarker, b: MapMarker): number {
  return a.priority - b.priority || (a.city.id < b.city.id ? -1 : a.city.id > b.city.id ? 1 : 0) || a.copy - b.copy;
}

export function layoutMapMarkers(
  cities: CityPoint[], copies: WorldCopy[], view: MapView, size: MapSize,
  tourIds: Set<string>, selectedCityId: string | null, activeCityId: string | null,
  previousLabels?: ReadonlyMap<string, { x: number; y: number }>,
): MapMarker[] {
  const markers: MapMarker[] = [];
  for (const copy of copies) for (const city of cities) {
    const point = copy.projection([city.lng, city.lat]);
    if (!point?.every(Number.isFinite)) continue;
    const x = point[0] * view.k + view.x;
    const y = point[1] * view.k + view.y;
    if (x < -120 || x > size.width + 120 || y < -80 || y > size.height + 80) continue;
    const selected = city.id === selectedCityId;
    const active = city.id === activeCityId;
    const tourPoint = tourIds.has(city.id);
    markers.push({ city, copy: copy.index, x, y, selected, active, tourPoint,
      priority: selected ? 3 : active ? 2 : tourPoint ? 1 : 0, label: null });
  }
  markers.sort(paintOrder);
  const occupied: Rect[] = markers.filter(marker => marker.selected).map(marker => ({
    left: marker.x - labelWidth(marker.city.nameEn) * 0.5, right: marker.x + labelWidth(marker.city.nameEn) * 0.5,
    top: marker.y + 19, bottom: marker.y + 35,
  }));
  for (const marker of [...markers].reverse()) {
    // 缩放阈值也加滞回：原本 k 一过 2.5 就整体显隐，缩放停在阈值附近时标签会忽隐忽现。
    // 上一帧已有标签的城市在 2.3 以上就继续显示，新出现的仍要过 2.5。
    const held = previousLabels?.get(`${marker.copy}:${marker.city.id}`);
    const threshold = held ? LABEL_ZOOM_KEEP : LABEL_ZOOM_SHOW;
    if (!marker.selected && !marker.active && view.k <= threshold) continue;
    const width = labelWidth(marker.city.name);
    const candidates = [
      { x: 0, y: -36 }, { x: 0, y: -24 },
      { x: width * 0.5 + 16, y: -20 }, { x: -width * 0.5 - 16, y: -20 },
      { x: width * 0.5 + 16, y: 4 }, { x: -width * 0.5 - 16, y: 4 },
      { x: 0, y: 42 },
    ];
    // 滞回：上一帧已经放稳的候选位优先保留。缩放或平移时相邻城市会互相挤占，
    // 不加这一条的话标签会在 7 个候选位之间反复跳，看起来就是频繁闪烁。
    const ordered = held
      ? [...candidates.filter(c => c.x === held.x && c.y === held.y), ...candidates.filter(c => c.x !== held.x || c.y !== held.y)]
      : candidates;
    for (const candidate of ordered) {
      const rect = { left: marker.x + candidate.x - width * 0.5, right: marker.x + candidate.x + width * 0.5,
        top: marker.y + candidate.y - 15, bottom: marker.y + candidate.y + 5 };
      if (rect.left < 4 || rect.right > size.width - 4 || rect.top < 4 || rect.bottom > size.height - 4) continue;
      const dotCollision = markers.some(other => intersects(rect, { left: other.x - DOT_CLEARANCE,
        right: other.x + DOT_CLEARANCE, top: other.y - DOT_CLEARANCE, bottom: other.y + DOT_CLEARANCE }));
      if (!dotCollision && !occupied.some(other => intersects(rect, other))) {
        marker.label = candidate;
        occupied.push(rect);
        break;
      }
    }
    // The selected city must remain identifiable even in a dense cluster.
    if (!marker.label && marker.selected) {
      marker.label = candidates[0];
      occupied.push({ left: marker.x - width * 0.5, right: marker.x + width * 0.5,
        top: marker.y - 39, bottom: marker.y - 19 });
    }
  }
  return markers;
}

export interface MapLabelRect { left: number; top: number; right: number; bottom: number }

export function placedLabelRect(marker: MapMarker): MapLabelRect | null {
  if (!marker.label) return null
  const width = labelWidth(marker.city.name)
  return {
    left: marker.x + marker.label.x - width * 0.5,
    right: marker.x + marker.label.x + width * 0.5,
    top: marker.y + marker.label.y - 15,
    bottom: marker.y + marker.label.y + 5,
  }
}

export function labelsOverlap(a: MapLabelRect, b: MapLabelRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

export function hitTestMapMarker(markers: MapMarker[], point: [number, number]): MapMarker | null {
  let closest: MapMarker | null = null;
  let bestDistance = HIT_RADIUS * HIT_RADIUS;
  for (const marker of markers) {
    const distance = (marker.x - point[0]) ** 2 + (marker.y - point[1]) ** 2;
    if (distance > HIT_RADIUS * HIT_RADIUS) continue;
    // Hover cannot feed back into hit priority and make coincident points flicker.
    const priority = marker.selected ? 2 : marker.tourPoint ? 1 : 0;
    const previousPriority = closest?.selected ? 2 : closest?.tourPoint ? 1 : 0;
    if (!closest || distance < bestDistance - 1e-6 ||
      (Math.abs(distance - bestDistance) <= 1e-6 && (priority > previousPriority ||
        (priority === previousPriority && marker.city.id < closest.city.id)))) {
      closest = marker;
      bestDistance = distance;
    }
  }
  return closest;
}
