import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import type { GeoPermissibleObjects } from 'd3-geo';
import landUrl from 'world-atlas/land-110m.json?url';
import type { CityPoint } from '../types';
import {
  INITIAL_VIEW,
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  constrainView,
  createEqualEarthProjection,
  createHomeView,
  getHomeLongitude,
  getVisibleMapPoints,
  isHomeView,
  longitudeForScreenDelta,
  loadApprovedChina,
  loadWorldLand,
  normalizeLongitude,
  reframeView,
  zoomAt,
  type ApprovedChinaCollection,
  type ChinaLayerStatus,
  type MapDrawing,
  type MapSize,
  type MapView,
} from '../lib/map-geometry';
import { createCanvasFrameGeometry, createProjectionOnlyDrawing, copyTierForZoom } from '../lib/map-geometry';
import { drawMapFrame, readCanvasPalette, type CanvasPalette } from '../lib/map-canvas';
import {
  getCityFocusView, getSelectionResizeView, hitTestMapMarker, layoutMapMarkers, MapCameraSpring, MapSelectionMemory,
  restoreMapCamera,
  type MapFocusRequest, type MapMarker,
} from '../lib/map-interaction';
import { continentLabels, oceanLabels } from '../lib/map-labels';
import { isComposingMapKey, isMapMarkerActivationKey } from '../lib/map-keyboard';
import { formatMapReadout, invertMapScreenPoint } from '../lib/map-readout';

interface WorldMapProps {
  cities: CityPoint[];
  selectedCityId: string | null;
  onSelectCity: (city: CityPoint) => void;
  onDeselectCity?: () => void;
  onResetHome?: () => void;
  showCities: boolean;
  showProvinces: boolean;
  tourPoints?: CityPoint[];
  focusRequest?: MapFocusRequest;
  onReady?: (status: { chinaLayer: ChinaLayerStatus; projection: string }) => void;
  onUserNavigate?: () => void;
  layersOpen?: boolean;
  onToggleLayers?: (trigger: HTMLButtonElement) => void;
  readoutRef?: RefObject<HTMLOutputElement | null>;
}

type Point = [number, number];
const EMPTY_TOUR_POINTS: CityPoint[] = [];
type Gesture =
  | { type: 'pan'; point: Point; view: MapView; longitude: number; latitude: number; scale: number }
  | { type: 'pinch'; midpoint: Point; distance: number; view: MapView; longitude: number; latitude: number; scale: number };

function midpoint(a: Point, b: Point): Point {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}



export function WorldMap({
  cities,
  selectedCityId,
  onSelectCity,
  onDeselectCity,
  onResetHome,
  showCities,
  showProvinces,
  tourPoints = EMPTY_TOUR_POINTS,
  focusRequest,
  onReady,
  onUserNavigate,
  layersOpen = false,
  onToggleLayers,
  readoutRef,
}: WorldMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const canvasPaletteRef = useRef<CanvasPalette | null>(null);
  const animationRef = useRef<number | null>(null);
  const animationLastFrameRef = useRef(0);
  const animationCompleteRef = useRef<(() => void) | null>(null);
  const pendingMoveFrameRef = useRef<number | null>(null);
  const pendingMoveRef = useRef<{ view: MapView; longitude: number; rememberZoomK?: number } | null>(null);
  const viewRef = useRef<MapView>(INITIAL_VIEW);
  const longitudeRef = useRef(0);
  const drawingRef = useRef<MapDrawing | null>(null);
  const minimumZoomRef = useRef(MIN_ZOOM);
  const navigationModeRef = useRef<'home' | 'manual' | 'selection'>('home');
  const pointersRef = useRef(new Map<number, Point>());
  const gestureRef = useRef<Gesture | null>(null);
  const suppressClickRef = useRef(false);
  const pointerInsideRef = useRef(false);
  const selectionMemoryRef = useRef(new MapSelectionMemory());
  const markersRef = useRef<MapMarker[]>([]);
  const [size, setSize] = useState<MapSize>({ width: 1440, height: 900 });
  const sizeRef = useRef(size);
  const cameraSpringRef = useRef<MapCameraSpring | null>(null);
  cameraSpringRef.current ??= new MapCameraSpring({
    view: INITIAL_VIEW,
    longitude: 0,
    size: { width: 1440, height: 900 },
  }, MIN_ZOOM);
  const [view, setView] = useState<MapView>(INITIAL_VIEW);
  const [centerLongitude, setCenterLongitude] = useState(0);
  const [isPanning, setIsPanning] = useState(false);
  const [hoveredCityId, setHoveredCityId] = useState<string | null>(null);
  const [focusedCityId, setFocusedCityId] = useState<string | null>(null);
  const [land, setLand] = useState<GeoPermissibleObjects | null>(null);
  const [china, setChina] = useState<ApprovedChinaCollection | null>(null);
  const [chinaStatus, setChinaStatus] = useState<ChinaLayerStatus>('unconfigured');
  const [landError, setLandError] = useState(false);
  const previousLayoutRef = useRef<{ drawing: MapDrawing; size: MapSize; home: MapView; tourSignature: string } | null>(null);
  const previousFocusRef = useRef<{ nonce: number | undefined; cityId: string | null | undefined } | null>(null);
  const instanceId = useId().replaceAll(':', '');
  const oceanId = `map-ocean-${instanceId}`;
  const dotsId = `map-dots-${instanceId}`;
  const validTourPoints = useMemo(() => tourPoints.filter((point) => Number.isFinite(point.lng) && Number.isFinite(point.lat) &&
    Math.abs(point.lng) <= 180 && Math.abs(point.lat) <= 90), [tourPoints]);
  const tourCoordinates: Point[] = useMemo(() => validTourPoints.map((point) => [point.lng, point.lat]), [validTourPoints]);
  const tourSignature = useMemo(() => validTourPoints.map((point) => `${point.id}:${point.lng}:${point.lat}`).join('|'), [validTourPoints]);
  const homeLongitude = useMemo(() => getHomeLongitude(size, tourCoordinates), [size, tourCoordinates]);
  // 地理层改由 Canvas 绘制（见下方 effect），这里只保留投影与 copy 列表——标记布局、
  // 坐标反算与缩放基准都只需要 projection，不需要 SVG 路径字符串。
  // 原来每帧生成三份 world copy 的全部路径字符串（实测 133ms），现在完全不生成。
  const copyTier = copyTierForZoom(view.k);
  const drawing = useMemo(
    () => createProjectionOnlyDrawing(size, centerLongitude, copyTier === 3 ? [-1, 0, 1] : [0]),
    [size, centerLongitude, copyTier],
  );

  useLayoutEffect(() => { drawingRef.current = drawing; }, [drawing]);

  // Canvas 地理层：与 drawing 同步绘制。几何入口复用 SVG 版的 displayLand/outline 与
  // china copy 裁剪，但不走路径字符串——实测 3 份 copy 41.85ms → 16.41ms。
  const oceanOpacity = 0.6 * Math.max(0, 1 - Math.max(0, view.k - 1) * 2);
  const continentOpacity = Math.max(0, 1 - (view.k - 1) * 0.5);
  // 主题切换后要重读 CSS 变量，否则 canvas 会停在旧色板。
  // WorldMap 不持有 palette/theme props，只能监听祖先节点上的 data-palette / data-theme 变化，
  // 失效后 bump 一个计数让绘制 effect 重跑。
  const [paletteEpoch, setPaletteEpoch] = useState(0);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !land) return;
    const host = containerRef.current;
    if (!host) return;
    if (!canvasPaletteRef.current) canvasPaletteRef.current = readCanvasPalette(host);
    const geometry = createCanvasFrameGeometry(size, land, china, centerLongitude, copyTier === 3 ? [-1, 0, 1] : [0]);
    drawMapFrame(ctx, size, view, geometry, canvasPaletteRef.current, showProvinces);
  }, [size, land, china, centerLongitude, view, showProvinces, paletteEpoch, copyTier]);

  useEffect(() => {
    const host = containerRef.current?.closest('[data-palette], [data-theme]');
    if (!host) return;
    const observer = new MutationObserver(() => {
      canvasPaletteRef.current = null;
      setPaletteEpoch((value) => value + 1);
    });
    observer.observe(host, { attributes: true, attributeFilter: ['data-palette', 'data-theme'] });
    return () => observer.disconnect();
  }, []);

  function cancelPendingMove() {
    if (pendingMoveFrameRef.current !== null) {
      cancelAnimationFrame(pendingMoveFrameRef.current);
      pendingMoveFrameRef.current = null;
    }
    pendingMoveRef.current = null;
  }

  function flushPendingMove() {
    if (pendingMoveFrameRef.current !== null) {
      cancelAnimationFrame(pendingMoveFrameRef.current);
      pendingMoveFrameRef.current = null;
    }
    const pending = pendingMoveRef.current;
    if (!pending) return;
    pendingMoveRef.current = null;
    updateView(pending.view);
    updateLongitude(pending.longitude);
    if (pending.rememberZoomK !== undefined) {
      selectionMemoryRef.current.rememberZoom(pending.rememberZoomK, sizeRef.current);
    }
  }

  function scheduleGestureMove(nextView: MapView, nextLongitude: number, rememberZoomK?: number) {
    pendingMoveRef.current = { view: nextView, longitude: nextLongitude, rememberZoomK };
    if (pendingMoveFrameRef.current !== null) return;
    if (typeof requestAnimationFrame !== 'function') {
      flushPendingMove();
      return;
    }
    pendingMoveFrameRef.current = requestAnimationFrame(() => {
      pendingMoveFrameRef.current = null;
      flushPendingMove();
    });
  }

  function updateLongitude(longitude: number) {
    const normalized = normalizeLongitude(longitude);
    longitudeRef.current = normalized;
    setCenterLongitude(normalized);
  }

  function latitudeAt(point: Point): number {
    const current = viewRef.current;
    const coordinate = drawingRef.current?.projection.invert?.([
      (point[0] - current.x) / current.k, (point[1] - current.y) / current.k,
    ]);
    return coordinate && Number.isFinite(coordinate[1]) ? Math.max(-90, Math.min(90, coordinate[1])) : 0;
  }

  function coordinateAt(point: Point, viewport = viewRef.current): Point | null {
    return invertMapScreenPoint(drawingRef.current?.projection, viewport, point);
  }

  function writeReadout(coordinate: Point | null, prefix = '视图中心 ') {
    if (readoutRef?.current) readoutRef.current.textContent = formatMapReadout(coordinate, prefix);
  }

  function writeCenterReadout() {
    writeReadout(coordinateAt([sizeRef.current.width / 2, sizeRef.current.height / 2]));
  }

  function updateView(next: MapView) {
    const constrained = constrainView(next, sizeRef.current, minimumZoomRef.current);
    viewRef.current = constrained;
    setView(constrained);
  }

  function cancelAnimation() {
    cancelPendingMove();
    if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
    animationRef.current = null;
    animationCompleteRef.current = null;
    cameraSpringRef.current?.setCamera({
      view: { ...viewRef.current },
      longitude: longitudeRef.current,
      size: { ...sizeRef.current },
    }, minimumZoomRef.current);
  }

  function cameraForRetarget(): { view: MapView; longitude: number; size: MapSize } {
    const spring = cameraSpringRef.current!;
    if (!spring.hasTarget) {
      spring.setCamera({
        view: { ...viewRef.current },
        longitude: longitudeRef.current,
        size: { ...sizeRef.current },
      }, minimumZoomRef.current);
    }
    return spring.targetCamera ?? spring.camera;
  }

  function advanceCamera(now: number) {
    const elapsed = Math.max(0, (now - animationLastFrameRef.current) / 1000);
    animationLastFrameRef.current = now;
    const frame = cameraSpringRef.current!.step(elapsed, minimumZoomRef.current);
    updateView(frame.camera.view);
    updateLongitude(frame.camera.longitude);
    if (frame.settled) {
      animationRef.current = null;
      const complete = animationCompleteRef.current;
      animationCompleteRef.current = null;
      complete?.();
      return;
    }
    animationRef.current = requestAnimationFrame(advanceCamera);
  }

  function animateTo(next: MapView, targetLongitude = longitudeRef.current, onComplete?: () => void) {
    const target = constrainView(next, sizeRef.current, minimumZoomRef.current);
    const spring = cameraSpringRef.current!;
    const reducedMotion = typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion || typeof requestAnimationFrame !== 'function') {
      if (animationRef.current !== null) cancelAnimationFrame(animationRef.current);
      animationRef.current = null;
      animationCompleteRef.current = null;
      spring.setCamera({ view: target, longitude: targetLongitude, size: { ...sizeRef.current } },
        minimumZoomRef.current);
      updateView(target);
      updateLongitude(targetLongitude);
      onComplete?.();
      return;
    }
    if (!spring.hasTarget) {
      spring.setCamera({
        view: { ...viewRef.current },
        longitude: longitudeRef.current,
        size: { ...sizeRef.current },
      }, minimumZoomRef.current);
    }
    spring.retarget({ view: target, longitude: targetLongitude, size: { ...sizeRef.current } },
      true, minimumZoomRef.current);
    animationCompleteRef.current = onComplete ?? null;
    if (animationRef.current === null) {
      animationLastFrameRef.current = performance.now();
      animationRef.current = requestAnimationFrame(advanceCamera);
    }
  }

  function localPoint(clientX: number, clientY: number): Point {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return [0, 0];
    return [
      ((clientX - rect.left) / rect.width) * sizeRef.current.width,
      ((clientY - rect.top) / rect.height) * sizeRef.current.height,
    ];
  }

  function beginGesture() {
    const points = [...pointersRef.current.values()];
    const anchor = points.length >= 2 ? midpoint(points[0], points[1]) : points[0];
    const geographic = {
      longitude: longitudeRef.current, latitude: anchor ? latitudeAt(anchor) : 0,
      scale: drawingRef.current?.projection.scale() ?? createEqualEarthProjection(sizeRef.current).scale(),
    };
    if (points.length >= 2) {
      gestureRef.current = {
        type: 'pinch',
        midpoint: midpoint(points[0], points[1]),
        distance: Math.max(1, distance(points[0], points[1])),
        view: viewRef.current,
        ...geographic,
      };
    } else if (points.length === 1) {
      gestureRef.current = { type: 'pan', point: points[0], view: viewRef.current, ...geographic };
    } else {
      gestureRef.current = null;
      setIsPanning(false);
    }
  }

  function onPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    onUserNavigate?.();
    pointerInsideRef.current = event.pointerType === 'mouse';
    // Suppress SVG pointer focus, but still leave the previously focused control.
    event.preventDefault();
    const focused = document.activeElement;
    if (focused instanceof HTMLElement || focused instanceof SVGElement) focused.blur();
    navigationModeRef.current = 'manual';
    suppressClickRef.current = false;
    setFocusedCityId(null);
    setHoveredCityId(null);
    event.currentTarget.setPointerCapture(event.pointerId);
    pointersRef.current.set(event.pointerId, localPoint(event.clientX, event.clientY));
    if (pointersRef.current.size === 2) {
      cancelAnimation();
      suppressClickRef.current = true;
      setHoveredCityId(null);
    }
    beginGesture();
  }

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const point = localPoint(event.clientX, event.clientY);
    pointerInsideRef.current = event.pointerType === 'mouse';
    if (pointerInsideRef.current) writeReadout(coordinateAt(point), '');
    else writeCenterReadout();
    if (!pointersRef.current.has(event.pointerId)) {
      setHoveredCityId(pointerInsideRef.current ? hitTestMapMarker(markersRef.current, point)?.city.id ?? null : null);
      return;
    }
    pointersRef.current.set(event.pointerId, point);
    const points = [...pointersRef.current.values()];
    const gesture = gestureRef.current;
    if (!gesture) return;
    if (gesture.type === 'pan' && distance(points[0], gesture.point) < 4 && !suppressClickRef.current) return;
    if (!suppressClickRef.current) {
      cancelAnimation();
      beginGesture();
    }
    const activeGesture = gestureRef.current;
    if (!activeGesture) return;
    selectionMemoryRef.current.completeReturn();
    suppressClickRef.current = true;
    setHoveredCityId(null);
    setIsPanning(true);
    if (activeGesture.type === 'pinch' && points.length >= 2) {
      const center = midpoint(points[0], points[1]);
      const k = clampZoom(
        activeGesture.view.k * (distance(points[0], points[1]) / activeGesture.distance), minimumZoomRef.current,
      );
      scheduleGestureMove(
        {
          k,
          x: activeGesture.midpoint[0] - ((activeGesture.midpoint[0] - activeGesture.view.x) / activeGesture.view.k) * k,
          y: center[1] - ((activeGesture.midpoint[1] - activeGesture.view.y) / activeGesture.view.k) * k,
        },
        longitudeForScreenDelta(activeGesture.longitude, center[0] - activeGesture.midpoint[0],
          activeGesture.scale, k, activeGesture.latitude),
        k,
      );
    } else if (activeGesture.type === 'pan') {
      scheduleGestureMove(
        {
          ...activeGesture.view,
          y: activeGesture.view.y + points[0][1] - activeGesture.point[1],
        },
        longitudeForScreenDelta(activeGesture.longitude, points[0][0] - activeGesture.point[0],
          activeGesture.scale, activeGesture.view.k, activeGesture.latitude),
      );
    }
  }

  function onPointerEnd(event: PointerEvent<SVGSVGElement>) {
    flushPendingMove();
    pointersRef.current.delete(event.pointerId);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    beginGesture();
    if (pointersRef.current.size === 0 && event.pointerType !== 'mouse') {
      pointerInsideRef.current = false;
      writeCenterReadout();
    }
  }

  function controlZoom(factor: number) {
    onUserNavigate?.();
    selectionMemoryRef.current.completeReturn();
    navigationModeRef.current = 'manual';
    const base = cameraForRetarget();
    const next = zoomAt(base.view, factor, [sizeRef.current.width / 2, sizeRef.current.height / 2], minimumZoomRef.current);
    selectionMemoryRef.current.rememberZoom(next.k, sizeRef.current);
    animateTo(next, base.longitude);
  }

  function onMapDoubleClick(event: MouseEvent<SVGSVGElement>) {
    const target = event.target;
    const point = localPoint(event.clientX, event.clientY);
    if ((target instanceof Element && target.closest('.map-city-marker, .map-marker-target')) ||
      hitTestMapMarker(markersRef.current, point)) return;
    event.preventDefault();
    onUserNavigate?.();
    selectionMemoryRef.current.completeReturn();
    navigationModeRef.current = 'manual';
    setFocusedCityId(null);
    setHoveredCityId(null);
    const base = cameraForRetarget();
    const next = zoomAt(base.view, 2, point, minimumZoomRef.current);
    selectionMemoryRef.current.rememberZoom(next.k, sizeRef.current);
    animateTo(next, base.longitude);
  }

  function resetHome() {
    selectionMemoryRef.current.reset();
    navigationModeRef.current = 'home';
    const home = createHomeView(size, createEqualEarthProjection(size, homeLongitude), tourCoordinates);
    animateTo(home, homeLongitude);
  }

  function focusCityById(cityId: string | null | undefined): CityPoint | undefined {
    return validTourPoints.find((entry) => entry.id === cityId) ??
      cities.find((entry) => entry.id === cityId);
  }

  function onMapKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    if (event.target !== event.currentTarget) return;
    if (isComposingMapKey(event)) return;
    const navigationKey = event.key === '+' || event.key === '=' || event.key === '-' || event.key === 'Home'
      || event.key === '0' || event.key.startsWith('Arrow');
    if (!navigationKey) return;
    onUserNavigate?.();
    if (event.key === '+' || event.key === '=') controlZoom(1.5);
    else if (event.key === '-') controlZoom(1 / 1.5);
    else if (event.key === 'Home' || event.key === '0') { if (onResetHome) onResetHome(); else resetHome(); }
    else if (event.key.startsWith('Arrow')) {
      selectionMemoryRef.current.completeReturn();
      navigationModeRef.current = 'manual';
      cancelAnimation();
      const step = event.shiftKey ? 120 : 48;
      const next = { ...viewRef.current };
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const anchor: Point = [sizeRef.current.width * 0.5, sizeRef.current.height * 0.5];
        updateLongitude(longitudeForScreenDelta(longitudeRef.current, event.key === 'ArrowLeft' ? step : -step,
          drawingRef.current?.projection.scale() ?? 1, next.k, latitudeAt(anchor)));
      }
      if (event.key === 'ArrowUp') next.y += step;
      if (event.key === 'ArrowDown') next.y -= step;
      updateView(next);
    }
    event.preventDefault();
  }

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver(([entry]) => {
      const next = {
        width: Math.max(1, Math.round(entry.contentRect.width)),
        height: Math.max(1, Math.round(entry.contentRect.height)),
      };
      sizeRef.current = next;
      setSize((current) =>
        current.width === next.width && current.height === next.height ? current : next,
      );
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadWorldLand(landUrl, controller.signal)
      .then((geometry) => {
        if (!controller.signal.aborted) setLand(geometry);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLandError(true);
      });
    loadApprovedChina(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setChina(result.collection);
        setChinaStatus(result.status);
      })
      .catch(() => {
        if (!controller.signal.aborted) setChinaStatus('error');
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    onReady?.({ chinaLayer: chinaStatus, projection: 'Equal Earth' });
  }, [chinaStatus, onReady]);

  useEffect(() => {
    if (!pointerInsideRef.current) writeCenterReadout();
  }, [view.x, view.y, view.k, centerLongitude, size.width, size.height, drawing, readoutRef]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    function onWheel(event: WheelEvent) {
      event.preventDefault();
      onUserNavigate?.();
      selectionMemoryRef.current.completeReturn();
      navigationModeRef.current = 'manual';
      cancelAnimation();
      const point = localPoint(event.clientX, event.clientY);
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? sizeRef.current.height : 1;
      const horizontal = event.shiftKey ? (event.deltaX || event.deltaY) * units : event.deltaX * units;
      const horizontalOnly = event.shiftKey || (Math.abs(event.deltaX) > Math.abs(event.deltaY) && !event.ctrlKey);
      const factor = Math.exp(-event.deltaY * units * (event.ctrlKey ? 0.006 : 0.0015));
      const nextZoom = horizontalOnly ? viewRef.current.k : clampZoom(viewRef.current.k * factor, minimumZoomRef.current);
      if (horizontal !== 0) {
        updateLongitude(longitudeForScreenDelta(longitudeRef.current, -horizontal,
          drawingRef.current?.projection.scale() ?? 1, nextZoom, latitudeAt(point)));
      }
      if (horizontalOnly) return;
      updateView(
        zoomAt(
          viewRef.current,
          factor,
          point,
          minimumZoomRef.current,
        ),
      );
      selectionMemoryRef.current.rememberZoom(viewRef.current.k, sizeRef.current);
    }
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    if (!drawing?.size || drawing.size.width !== size.width || drawing.size.height !== size.height) return;
    if (drawing.centerLongitude !== centerLongitude) return;
    const home = createHomeView(size, createEqualEarthProjection(size, homeLongitude), tourCoordinates);
    minimumZoomRef.current = Math.min(MIN_ZOOM, home.k);
    const retainedLayout = previousLayoutRef.current;
    const previousLayout = retainedLayout?.size && typeof retainedLayout?.drawing?.projection === 'function' && retainedLayout?.home
      ? retainedLayout : null;
    if (!previousLayout) {
      updateView(home);
      updateLongitude(homeLongitude);
    } else if (previousLayout.size.width !== size.width || previousLayout.size.height !== size.height) {
      const selectedCity = navigationModeRef.current === 'selection' ? focusCityById(focusRequest?.cityId) : null;
      const selectedPoint = selectedCity
        ? createEqualEarthProjection(size, selectedCity.lng)([selectedCity.lng, selectedCity.lat])
        : null;
      if (selectedCity && selectedPoint) {
        const camera = cameraForRetarget();
        animateTo(getSelectionResizeView(selectedPoint, camera.view.k, viewRef.current.k, size), selectedCity.lng);
      } else {
        cancelAnimation();
        if (navigationModeRef.current === 'home') updateLongitude(homeLongitude);
        updateView(navigationModeRef.current === 'home' ? home :
          reframeView(viewRef.current, previousLayout.size, previousLayout.drawing.projection,
            previousLayout.home, size, drawing.projection, home, true));
      }
    } else if (previousLayout.tourSignature !== tourSignature &&
      (navigationModeRef.current === 'home' || (centerLongitude === homeLongitude && isHomeView(viewRef.current, previousLayout.home)))) {
      navigationModeRef.current = 'home';
      animateTo(home, homeLongitude);
    }
    const previousFocus = previousFocusRef.current;
    const focusChanged = !previousFocus || previousFocus.nonce !== focusRequest?.nonce ||
      previousFocus.cityId !== focusRequest?.cityId;
    if (focusRequest && focusChanged) {
      previousFocusRef.current = { nonce: focusRequest.nonce, cityId: focusRequest.cityId };
      if (!focusRequest.cityId) {
        const remembered = focusRequest.intent === 'restore' ? selectionMemoryRef.current.exit() : null;
        if (remembered) {
          navigationModeRef.current = 'manual';
          const camera = restoreMapCamera(remembered, size, minimumZoomRef.current);
          animateTo(camera.view, camera.longitude, () => selectionMemoryRef.current.completeReturn());
        } else if (previousLayout) resetHome();
        else selectionMemoryRef.current.reset();
      } else {
        const city = focusCityById(focusRequest.cityId);
        const point = city ? createEqualEarthProjection(size, city.lng)([city.lng, city.lat]) : null;
        if (point) {
          const camera = cameraForRetarget();
          const k = selectionMemoryRef.current.enter(city!.id, camera);
          navigationModeRef.current = 'selection';
          animateTo(getCityFocusView(point, k, size), city!.lng);
        }
      }
    }
    previousLayoutRef.current = { drawing, size, home, tourSignature };
    previousFocusRef.current = { nonce: focusRequest?.nonce, cityId: focusRequest?.cityId };
  }, [focusRequest?.nonce, focusRequest?.cityId, drawing, cities, size, tourSignature, centerLongitude, homeLongitude]);

  useEffect(() => () => { cancelPendingMove(); cancelAnimation(); }, []);

  const tourIds = useMemo(() => new Set(validTourPoints.map((point) => point.id)), [validTourPoints]);
  const visiblePoints = useMemo(
    () => getVisibleMapPoints(cities, validTourPoints, showCities, selectedCityId),
    [cities, validTourPoints, showCities, selectedCityId],
  );
  const worldCopies = useMemo(() => drawing?.copies ?? (drawing ? [drawing] : []), [drawing]);
  // 上一帧的标签位置：交给 layoutMapMarkers 做滞回，避免缩放/平移时标签在候选位之间反复跳。
  const previousLabelsRef = useRef<Map<string, { x: number; y: number }>>(new Map())
  const markers = useMemo(
    () => layoutMapMarkers(visiblePoints, worldCopies, view, size, tourIds, selectedCityId, focusedCityId ?? hoveredCityId, previousLabelsRef.current),
    [visiblePoints, worldCopies, view, size, tourIds, selectedCityId, focusedCityId, hoveredCityId],
  )
  // 提交后再记录，不在 useMemo 里写 ref：并发模式下 memo 可能重算，写进去会污染下一帧。
  useEffect(() => {
    const labels = new Map<string, { x: number; y: number }>()
    for (const marker of markers) {
      if (marker.label) labels.set(`${marker.copy}:${marker.city.id}`, marker.label)
    }
    previousLabelsRef.current = labels
  }, [markers]);
  // Keyboard order must not change when a visual marker is raised above its neighbours.
  const interactionMarkers = useMemo(
    () => [...markers].sort((a, b) => (a.city.id < b.city.id ? -1 : a.city.id > b.city.id ? 1 : 0) || a.copy - b.copy),
    [markers],
  );
  useLayoutEffect(() => { markersRef.current = markers; }, [markers]);
  const accessibleCopies = useMemo(() => new Map(visiblePoints.map((city) => {
    let closest = { index: 0, distance: Infinity };
    for (const copy of worldCopies) {
      const point = copy.projection([city.lng, city.lat]);
      if (!point) continue;
      const distance = Math.abs(point[0] * view.k + view.x - size.width * 0.5);
      if (distance < closest.distance) closest = { index: copy.index ?? 0, distance };
    }
    return [city.id, closest.index];
  })), [visiblePoints, worldCopies, view.k, view.x, size.width]);

  return (
    <div className={`map-canvas${isPanning ? ' is-panning' : ''}${selectedCityId ? ' has-selection' : ''}`} ref={containerRef}>
      <svg
        id="map-surface"
        ref={svgRef}
        className="world-map"
        viewBox={`0 0 ${size.width} ${size.height}`}
        role="group"
        aria-label="Equal Earth 世界地图。方向键平移，加减键缩放，Home 键重置。"
        tabIndex={0}
        data-center-longitude={centerLongitude.toFixed(6)}
        data-world-copies={worldCopies.map((copy) => copy.index).join(',')}
        data-zoom={view.k.toFixed(6)}
        data-camera-x={view.x.toFixed(6)}
        data-camera-y={view.y.toFixed(6)}
        onPointerDown={onPointerDown}
        onDragStart={(event) => event.preventDefault()}
        onPointerMove={onPointerMove}
        onPointerLeave={() => {
          pointerInsideRef.current = false;
          setHoveredCityId(null);
          writeCenterReadout();
        }}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onLostPointerCapture={onPointerEnd}
        onDoubleClick={onMapDoubleClick}
        onKeyDown={onMapKeyDown}
        onClick={(event) => {
          if (suppressClickRef.current) return;
          const marker = hitTestMapMarker(markersRef.current, localPoint(event.clientX, event.clientY));
          if (marker) onSelectCity(marker.city);
          else { selectionMemoryRef.current.completeReturn(); onDeselectCity?.(); }
        }}
      >
        <defs>
          <radialGradient id={oceanId} cx="54%" cy="44%" r="75%">
            <stop offset="0%" stopColor="var(--map-ocean-center, var(--lwc-md-sys-color-surface))" />
            <stop offset="100%" stopColor="var(--map-ocean-edge, var(--lwc-md-sys-color-surface))" />
          </radialGradient>
          <pattern id={dotsId} width="12" height="12" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="0.55" fill="var(--map-grain, var(--lwc-md-sys-color-outline))" opacity="0.15" />
          </pattern>
        </defs>
        <rect width={size.width} height={size.height} fill={`url(#${oceanId})`} />
        <rect width={size.width} height={size.height} fill={`url(#${dotsId})`} aria-hidden="true" />
        {/* 地理层改用 Canvas 绘制：geoPath(projection, ctx) 直接画，不生成 SVG 路径字符串。
            实测 3 份 copy 41.85ms → 16.41ms。SVG 继续承载海洋底、标签、标记与交互。 */}
        <foreignObject width={size.width} height={size.height} aria-hidden="true" style={{ pointerEvents: 'none' }}>
          <canvas
            ref={canvasRef}
            className="map-geography-canvas"
            width={size.width}
            height={size.height}
            style={{ display: 'block', inlineSize: '100%', blockSize: '100%' }}
          />
        </foreignObject>
        <g className="map-labels" data-marker-layer="labels" aria-hidden="true" pointerEvents="none">
          <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
            {worldCopies.map((copy) => (
              <g key={`labels-${copy.index ?? 0}`}>
                {oceanLabels.map((label) => {
                  const point = copy.projection(label.coordinate);
                  if (!point) return null;
                  return (
                    <text
                      key={label.name}
                      className="map-ocean-label"
                      transform={`translate(${point[0]},${point[1]})`}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      data-map-label={label.name}
                      data-label-kind="ocean"
                      data-label-longitude={label.coordinate[0]}
                      data-label-latitude={label.coordinate[1]}
                      style={{ opacity: oceanOpacity }}
                    >
                      <tspan x="0" dy="-9">{label.name}</tspan>
                      <tspan x="0" dy="18">OCEAN</tspan>
                    </text>
                  );
                })}
                {continentLabels.map((label) => {
                  const point = copy.projection(label.coordinate);
                  if (!point) return null;
                  return (
                    <text
                      key={label.name}
                      className="map-continent-label"
                      x={point[0]}
                      y={point[1]}
                      textAnchor="middle"
                      dominantBaseline="middle"
                      data-map-label={label.name}
                      data-label-kind="continent"
                      data-label-longitude={label.coordinate[0]}
                      data-label-latitude={label.coordinate[1]}
                      style={{ opacity: continentOpacity }}
                    >
                      {label.name}
                    </text>
                  );
                })}
              </g>
            ))}
          </g>
        </g>
        <g className="map-markers" data-marker-layer="screen">
            {markers.map((marker) => {
              const { city, selected, tourPoint, active, label } = marker;
              return (
                <g
                  key={`${marker.copy}:${city.id}`}
                  className={`map-city-marker${tourPoint ? ' is-tour-point' : ''}${selected ? ' is-selected' : ''}${active ? ' is-active' : ''}`}
                  transform={`translate(${marker.x},${marker.y})`}
                  data-city-id={city.id}
                  data-marker-priority={marker.priority}
                  aria-hidden="true"
                >
                  {focusedCityId === city.id && <circle className="map-city-focus-ring" r="9" />}
                  {selected && (
                    <>
                      <circle className="map-city-pulse" r="20" />
                      <circle className="map-city-ring" r="12" />
                    </>
                  )}
                  <circle className="map-city-dot" r={selected ? 5 : tourPoint ? 4.5 : 3.5} />
                  {label && (
                    <>
                      <text className="map-city-label" x={label.x} y={label.y} textAnchor="middle">{city.name}</text>
                    </>
                  )}
                  {selected && <text className="map-selected-caption" y="31" textAnchor="middle">{city.nameEn.toUpperCase()}</text>}
                </g>
              );
            })}
        </g>
        <g className="map-marker-targets">
          {interactionMarkers.map(({ city, copy, x, y, tourPoint, selected }) => {
            const accessible = accessibleCopies.get(city.id) === copy;
            return <g key={`${copy}:${city.id}`} className="map-marker-target"
              transform={`translate(${x},${y})`} data-marker-target={city.id}
              role="button" tabIndex={accessible ? 0 : -1} aria-hidden={accessible ? undefined : true}
              aria-label={`${tourPoint ? '巡演站点：' : ''}${city.name} ${city.nameEn}, ${city.province}`}
              aria-pressed={selected}
              onFocus={(event) => setFocusedCityId(event.currentTarget.matches(':focus-visible') ? city.id : null)}
              onBlur={() => setFocusedCityId(null)}
              onClick={(event) => {
                event.stopPropagation();
                if (event.detail !== 0 && suppressClickRef.current) return;
                const nearest = hitTestMapMarker(markersRef.current, localPoint(event.clientX, event.clientY));
                onSelectCity(event.detail === 0 ? city : nearest?.city ?? city);
              }}
              onKeyDown={(event) => {
                if (isMapMarkerActivationKey(event)) {
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectCity(city);
                }
              }}>
              <circle className="map-city-hit-target" r="24" fill="transparent" />
            </g>;
          })}
        </g>
      </svg>
      {!land && (
        <div className="map-loading" role="status">
          {landError ? '世界陆地数据加载失败，请刷新重试。' : '正在描绘世界…'}
        </div>
      )}
      <div className="map-controls" role="group" aria-label="地图导航与样式">
        <button type="button" className="map-control-button map-home-button" aria-label={tourCoordinates.length ? '适配全部巡演点' : '重置世界地图'} title={tourCoordinates.length ? '适配全部巡演点' : '重置世界地图'} onClick={onResetHome ?? resetHome}>
          <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.35" />
            <ellipse cx="12" cy="12" rx="3.5" ry="8.5" stroke="currentColor" strokeWidth="1.1" />
            <path d="M3.5 12h17" stroke="currentColor" strokeWidth="1.1" />
            <path d="m12 4.8 1.2 4.4-1.2 1.1-1.2-1.1L12 4.8Z" fill="var(--lwc-beacon, currentColor)" />
          </svg>
        </button>
        <button type="button" className="map-control-button" aria-label="放大地图" title="放大地图" disabled={view.k >= MAX_ZOOM} onClick={() => controlZoom(1.5)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
        <output className="map-zoom-level" aria-label="缩放倍率" aria-live="off">&times;{view.k.toFixed(1)}</output>
        <button type="button" className="map-control-button" aria-label="缩小地图" title="缩小地图" disabled={view.k <= minimumZoomRef.current} onClick={() => controlZoom(1 / 1.5)}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </button>
        <span className="map-control-separator" aria-hidden="true" />
        <button
          type="button"
          className={`map-control-button map-layers-button${layersOpen ? ' is-active' : ''}`}
          aria-label="地图样式"
          title="地图样式"
          aria-expanded={layersOpen}
          aria-controls="floating-panel"
          data-panel-trigger
          disabled={!onToggleLayers}
          onClick={event => onToggleLayers?.(event.currentTarget)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="m12 3.8 8 4.5-8 4.5-8-4.5 8-4.5Z" stroke="currentColor" strokeWidth="1.45" strokeLinejoin="round" />
            <path d="m4 12.3 8 4.5 8-4.5M4 16.2l8 4.4 8-4.4" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
    </div>
  );
}

export default WorldMap;
