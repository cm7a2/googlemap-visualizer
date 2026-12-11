import {
  Layers,
  Lock,
  Moon,
  Play,
  Sparkles,
  Sun,
  Unlock,
} from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TRANSPORT_META,
  type DetectedTrip,
} from '../types/timeline';
import type { HomeBaseInfo, OutingAreaSummary } from '../utils/analytics';
import { formatDateRangeJP, formatDurationMin, formatStayWindowJP } from '../utils/format';
import {
  buildMapBaseStyle,
  findFirstSymbolLayerId,
  loadMapStyle,
  type MapTheme,
} from '../utils/mapStyles';
import {
  buildVisitedMunicipalitiesGeoJson,
  getMunicipalityBounds,
} from '../utils/municipalityLookup';
import {
  buildCurvedArc,
  buildDistanceCircleGeoJson,
  clipPolylineOutsideRadius,
} from '../utils/routeAnimation';

interface OutingMapViewProps {
  trips: DetectedTrip[];
  outingAreas: OutingAreaSummary[];
  homeBase: HomeBaseInfo | null;
  hideHomeVicinity: boolean;
  thresholdKm: number;
  selectedAreaCode: string | null;
  periodPlayLabel: string;
  theme?: MapTheme;
  onThemeChange?: (next: MapTheme) => void;
  onPlayPeriodTrack: () => void;
  onSelectAreaCode?: (code: string | null) => void;
}

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function OutingMapView({
  trips,
  outingAreas,
  homeBase,
  hideHomeVicinity,
  thresholdKm,
  selectedAreaCode,
  periodPlayLabel,
  theme: controlledTheme,
  onThemeChange,
  onPlayPeriodTrack,
  onSelectAreaCode,
}: OutingMapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const styleReadyRef = useRef(false);

  const [localTheme, setLocalTheme] = useState<MapTheme>(controlledTheme ?? 'dark');
  const theme = controlledTheme ?? localTheme;
  const setTheme = (next: MapTheme) => {
    setLocalTheme(next);
    onThemeChange?.(next);
  };
  const [showChoropleth, setShowChoropleth] = useState(true);
  const [showThresholdRing, setShowThresholdRing] = useState(true);
  const [isMapUnlocked, setIsMapUnlocked] = useState(false);
  const [styleLoadedTick, setStyleLoadedTick] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);

  const homeRingGeo = useMemo(
    () =>
      homeBase && !hideHomeVicinity ? buildDistanceCircleGeoJson(homeBase, thresholdKm) : EMPTY_FC,
    [homeBase, hideHomeVicinity, thresholdKm]
  );

  const homePointGeo = useMemo<GeoJSON.FeatureCollection>(
    () =>
      homeBase && !hideHomeVicinity
        ? {
            type: 'FeatureCollection',
            features: [
              {
                type: 'Feature',
                properties: { label: `自宅エリア（${homeBase.areaLabel}）` },
                geometry: { type: 'Point', coordinates: [homeBase.lng, homeBase.lat] },
              },
            ],
          }
        : EMPTY_FC,
    [homeBase, hideHomeVicinity]
  );

  const overviewGeo = useMemo(() => {
    const maxLog = Math.max(
      ...outingAreas.map((m) => Math.log10(Math.max(m.durationMin, 20) + 10)),
      1.5
    );

    const choropleth = buildVisitedMunicipalitiesGeoJson(
      outingAreas
        .filter((m) => m.isDomestic)
        .map((m) => ({
          code: m.code,
          fullLabel: m.fullLabel,
          prefecture: m.prefecture,
          municipality: m.municipality,
          durationMin: m.durationMin,
          visitDays: m.outingCount,
          visitCount: m.visitCount,
          intensity: Math.min(1, Math.log10(Math.max(m.durationMin, 20) + 10) / maxLog),
          isHomeOrWork: false,
        }))
    );

    // Keep ALL visited destination pins permanently visible (day-visit teal pins + larger overnight orange pins on top)
    const sortedAreasForPins = [...outingAreas].sort(
      (a, b) => Number(a.isOvernight) - Number(b.isOvernight)
    );
    const bubbles: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: sortedAreasForPins.map((m) => {
        const weight = Math.min(1, Math.log10(Math.max(m.durationMin, 20) + 10) / maxLog);
        return {
          type: 'Feature',
          properties: {
            code: m.code,
            fullLabel: m.fullLabel,
            durationMin: Math.round(m.durationMin),
            visitCount: m.visitCount,
            outingCount: m.outingCount,
            dateRange: formatDateRangeJP(m.firstDate, m.lastDate),
            radius: m.isOvernight ? 6.8 + weight * 6.2 : 4.2 + weight * 2.6,
            isSelected: m.code === selectedAreaCode,
            isOvernight: m.isOvernight,
            isIntl: !m.isDomestic,
          },
          geometry: { type: 'Point', coordinates: [m.center.lng, m.center.lat] },
        };
      }),
    };

    const pushRouteCoords = (coords: [number, number][], color: string, isFlight: boolean) => {
      const pieces =
        homeBase && hideHomeVicinity
          ? clipPolylineOutsideRadius(coords, homeBase, 5)
          : [coords];
      for (const piece of pieces) {
        if (piece.length < 2) continue;
        routeFeatures.push({
          type: 'Feature',
          properties: { color, isFlight },
          geometry: { type: 'LineString', coordinates: piece },
        });
      }
    };

    const routeFeatures: GeoJSON.Feature[] = [];
    for (const trip of trips.slice(0, 120)) {
      if (trip.activities.length > 0) {
        for (const act of trip.activities) {
          if (!act.start || !act.end) continue;
          if (act.distanceMeters < 1500 && act.mode !== 'flight') continue;
          const coords =
            act.mode === 'flight'
              ? buildCurvedArc(act.start, act.end, 28)
              : act.waypoints && act.waypoints.length >= 2
                ? act.waypoints.map((w): [number, number] => [w.lng, w.lat])
                : [
                    [act.start.lng, act.start.lat] as [number, number],
                    [act.end.lng, act.end.lat] as [number, number],
                  ];
          const meta = TRANSPORT_META[act.mode];
          pushRouteCoords(coords, meta.color, act.mode === 'flight');
        }
      } else if (homeBase) {
        const isFlight = trip.maxDistanceFromHomeKm > 450;
        const coords: [number, number][] = isFlight
          ? buildCurvedArc(homeBase, trip.center, 28)
          : [
              [homeBase.lng, homeBase.lat],
              [trip.center.lng, trip.center.lat],
            ];
        pushRouteCoords(coords, '#0f766e', isFlight);
      }
    }

    return {
      choropleth,
      bubbles,
      routes: { type: 'FeatureCollection' as const, features: routeFeatures },
    };
  }, [outingAreas, trips, homeBase, hideHomeVicinity, selectedAreaCode]);

  const outingAreasByCodeRef = useRef<Map<string, OutingAreaSummary>>(new Map());
  useEffect(() => {
    outingAreasByCodeRef.current = new Map(outingAreas.map((a) => [a.code, a]));
  }, [outingAreas]);

  const themeRef = useRef<MapTheme>(theme);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);
  const fallbackAppliedRef = useRef(false);

  // Initialize MapLibre GL once with OpenFreeMap vector tiles (+ automatic GSI fallback)
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    const abortController = new AbortController();
    let disposed = false;
    let map: maplibregl.Map | null = null;

    const initMap = async () => {
      try {
        const initialStyle = await loadMapStyle(themeRef.current, 'overview', abortController.signal);
        if (disposed || !containerRef.current) return;

        styleReadyRef.current = false;
        fallbackAppliedRef.current = false;
        const instance = new maplibregl.Map({
          container: containerRef.current,
          style: initialStyle,
          center: [137.8, 36.2],
          zoom: 5.2,
          pitch: 36,
          bearing: -6,
          maxPitch: 60,
          attributionControl: false,
        });
        map = instance;

        instance.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
        instance.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

        instance.on('style.load', () => {
          styleReadyRef.current = true;
          setStyleLoadedTick((n) => n + 1);
        });

        const buildStaysPopupHtml = (code: string, fallbackRange: string) => {
          const area = outingAreasByCodeRef.current.get(code);
          if (!area || area.stays.length === 0) {
            return fallbackRange
              ? `<div class="ml-popup-date">${escapeHtml(fallbackRange)}</div>`
              : '';
          }
          const preferred = area.stays.filter((s) => s.isOvernight);
          const list = (preferred.length > 0 ? preferred : area.stays).slice(0, 4);
          const rows = list
            .map(
              (s) =>
                `<div class="ml-popup-date">${escapeHtml(formatStayWindowJP(s.startMs, s.endMs))}（${escapeHtml(formatDurationMin(s.durationMin))}）</div>`
            )
            .join('');
          const more =
            area.stays.length > list.length
              ? `<div class="ml-popup-date" style="opacity:0.75;">ほか ${area.stays.length - list.length}件の滞在</div>`
              : '';
          return rows + more;
        };

        instance.on('click', 'muni-bubbles-core', (e) => {
          const feat = e.features?.[0];
          if (!feat || !feat.properties) return;
          const p = feat.properties as Record<string, unknown>;
          const geom = feat.geometry as GeoJSON.Point;
          const coords = geom.coordinates as [number, number];
          const code = String(p.code ?? '');

          if (onSelectAreaCode && code) {
            onSelectAreaCode(code);
          }

          const stayBadge = p.isOvernight
            ? `<span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:rgba(249,115,22,0.16);color:#ea580c;font-size:0.7rem;font-weight:700;vertical-align:middle;">宿泊</span>`
            : `<span style="display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:rgba(15,118,110,0.14);color:#0f766e;font-size:0.7rem;font-weight:700;vertical-align:middle;">滞在</span>`;

          popupRef.current?.remove();
          popupRef.current = new maplibregl.Popup({ offset: 14, closeButton: true })
            .setLngLat(coords)
            .setHTML(
              `<div class="ml-popup">
                <div class="ml-popup-title">${escapeHtml(String(p.fullLabel ?? ''))}${stayBadge}</div>
                <div class="ml-popup-metrics">
                  滞在合計 <strong>${escapeHtml(formatDurationMin(Number(p.durationMin ?? 0)))}</strong>
                  · おでかけ ${Number(p.outingCount ?? 1)}回
                </div>
                ${buildStaysPopupHtml(code, String(p.dateRange ?? ''))}
              </div>`
            )
            .addTo(instance);
        });

        instance.on('click', 'visited-munis-fill', (e) => {
          if (
            instance.getLayer('muni-bubbles-core') &&
            instance.queryRenderedFeatures(e.point, { layers: ['muni-bubbles-core'] }).length > 0
          ) {
            return;
          }
          const feat = e.features?.[0];
          if (!feat || !feat.properties) return;
          const p = feat.properties as Record<string, unknown>;
          const code = String(p.code ?? '');
          popupRef.current?.remove();
          popupRef.current = new maplibregl.Popup({ offset: 12, closeButton: true })
            .setLngLat(e.lngLat)
            .setHTML(
              `<div class="ml-popup">
                <div class="ml-popup-title">${escapeHtml(String(p.fullLabel ?? ''))}</div>
                <div class="ml-popup-metrics">
                  滞在 <strong>${escapeHtml(formatDurationMin(Number(p.durationMin ?? 0)))}</strong>
                  · ${Number(p.visitCount ?? 0)}回訪問
                </div>
                ${buildStaysPopupHtml(code, '')}
              </div>`
            )
            .addTo(instance);
        });

        const setPointer = () => {
          instance.getCanvas().style.cursor = 'pointer';
        };
        const clearPointer = () => {
          instance.getCanvas().style.cursor = '';
        };
        instance.on('mouseenter', 'visited-munis-fill', setPointer);
        instance.on('mouseleave', 'visited-munis-fill', clearPointer);
        instance.on('mouseenter', 'muni-bubbles-core', setPointer);
        instance.on('mouseleave', 'muni-bubbles-core', clearPointer);

        instance.on('error', (e) => {
          const msg = e.error ? String(e.error.message ?? e.error) : '';
          if (/webgl/i.test(msg)) {
            setMapError('WebGL地図の初期化に失敗しました。ブラウザ設定をご確認ください。');
            return;
          }
          const sourceId = (e as { sourceId?: string }).sourceId;
          if (!fallbackAppliedRef.current && sourceId === 'openmaptiles') {
            fallbackAppliedRef.current = true;
            styleReadyRef.current = false;
            instance.setStyle(buildMapBaseStyle(themeRef.current, 'overview'));
          }
        });

        mapRef.current = instance;
      } catch {
        if (!disposed) {
          setMapError('お使いのブラウザ環境ではWebGLマップを表示できませんでした。');
        }
      }
    };

    void initMap();

    return () => {
      disposed = true;
      abortController.abort();
      styleReadyRef.current = false;
      popupRef.current?.remove();
      map?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const prevThemeRef = useRef<MapTheme>(theme);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;
    const abortController = new AbortController();
    let cancelled = false;

    void loadMapStyle(theme, 'overview', abortController.signal).then((styleSpec) => {
      if (cancelled || mapRef.current !== map) return;
      styleReadyRef.current = false;
      fallbackAppliedRef.current = false;
      map.setStyle(styleSpec);
    });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [theme]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const isDark = theme === 'dark';
    const firstSymbolId = findFirstSymbolLayerId(map);

    const choroSrc = map.getSource('visited-munis') as maplibregl.GeoJSONSource | undefined;
    if (choroSrc) {
      choroSrc.setData(overviewGeo.choropleth);
    } else {
      map.addSource('visited-munis', { type: 'geojson', data: overviewGeo.choropleth });
      map.addLayer(
        {
          id: 'visited-munis-fill',
          type: 'fill',
          source: 'visited-munis',
          paint: {
            'fill-color': isDark ? '#14b8a6' : '#0d9488',
            'fill-opacity': isDark ? 0.4 : 0.3,
          },
        },
        firstSymbolId
      );
      map.addLayer(
        {
          id: 'visited-munis-outline',
          type: 'line',
          source: 'visited-munis',
          paint: {
            'line-color': isDark ? '#2dd4bf' : '#0f766e',
            'line-width': isDark ? 1.4 : 1.2,
            'line-opacity': isDark ? 0.85 : 0.68,
          },
        },
        firstSymbolId
      );
    }

    const ringSrc = map.getSource('home-ring') as maplibregl.GeoJSONSource | undefined;
    if (ringSrc) {
      ringSrc.setData(homeRingGeo);
    } else {
      map.addSource('home-ring', { type: 'geojson', data: homeRingGeo });
      map.addLayer({
        id: 'home-ring-fill',
        type: 'fill',
        source: 'home-ring',
        paint: {
          'fill-color': isDark ? '#38bdf8' : '#0f766e',
          'fill-opacity': isDark ? 0.06 : 0.05,
        },
      });
      map.addLayer({
        id: 'home-ring-outline',
        type: 'line',
        source: 'home-ring',
        paint: {
          'line-color': isDark ? '#38bdf8' : '#0f766e',
          'line-width': 1.5,
          'line-opacity': isDark ? 0.52 : 0.44,
          'line-dasharray': [4, 4],
        },
      });
    }

    const ovSrc = map.getSource('overview-routes') as maplibregl.GeoJSONSource | undefined;
    if (ovSrc) {
      ovSrc.setData(overviewGeo.routes);
    } else {
      map.addSource('overview-routes', { type: 'geojson', data: overviewGeo.routes });
      map.addLayer({
        id: 'overview-routes-glow',
        type: 'line',
        source: 'overview-routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['case', ['get', 'isFlight'], isDark ? '#38bdf8' : '#0284c7', ['get', 'color']],
          'line-width': ['case', ['get', 'isFlight'], 6.5, 4.8],
          'line-opacity': isDark ? 0.32 : 0.16,
          'line-blur': 3,
        },
      });
      map.addLayer({
        id: 'overview-routes-core',
        type: 'line',
        source: 'overview-routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['case', ['get', 'isFlight'], isDark ? '#38bdf8' : '#0284c7', ['get', 'color']],
          'line-width': 1.9,
          'line-opacity': isDark ? 0.82 : 0.58,
        },
      });
    }

    const bubblesSrc = map.getSource('muni-bubbles') as maplibregl.GeoJSONSource | undefined;
    if (bubblesSrc) {
      bubblesSrc.setData(overviewGeo.bubbles);
    } else {
      map.addSource('muni-bubbles', { type: 'geojson', data: overviewGeo.bubbles });
      map.addLayer({
        id: 'muni-bubbles-halo',
        type: 'circle',
        source: 'muni-bubbles',
        paint: {
          'circle-radius': ['+', ['get', 'radius'], 6],
          'circle-color': [
            'case',
            ['get', 'isSelected'],
            '#f59e0b',
            ['get', 'isOvernight'],
            '#fb923c',
            ['get', 'isIntl'],
            '#38bdf8',
            isDark ? '#2dd4bf' : '#0f766e',
          ],
          'circle-opacity': isDark ? 0.42 : 0.26,
          'circle-blur': 0.55,
        },
      });
      map.addLayer({
        id: 'muni-bubbles-core',
        type: 'circle',
        source: 'muni-bubbles',
        paint: {
          'circle-radius': ['get', 'radius'],
          'circle-color': [
            'case',
            ['get', 'isSelected'],
            '#f59e0b',
            ['get', 'isOvernight'],
            '#f97316',
            ['get', 'isIntl'],
            '#0284c7',
            isDark ? '#14b8a6' : '#0f766e',
          ],
          'circle-opacity': 0.96,
          'circle-stroke-color': [
            'case',
            ['get', 'isOvernight'],
            '#ffffff',
            isDark ? '#0b1220' : '#ffffff',
          ],
          'circle-stroke-width': ['case', ['get', 'isOvernight'], 2.2, 2],
        },
      });
    }

    const homeSrc = map.getSource('home-point') as maplibregl.GeoJSONSource | undefined;
    if (homeSrc) {
      homeSrc.setData(homePointGeo);
    } else {
      map.addSource('home-point', { type: 'geojson', data: homePointGeo });
      map.addLayer({
        id: 'home-point-outer',
        type: 'circle',
        source: 'home-point',
        paint: {
          'circle-radius': 9,
          'circle-color': '#1c242b',
          'circle-opacity': 0.18,
        },
      });
      map.addLayer({
        id: 'home-point-core',
        type: 'circle',
        source: 'home-point',
        paint: {
          'circle-radius': 5.5,
          'circle-color': isDark ? '#f8fafc' : '#1c242b',
          'circle-stroke-color': isDark ? '#0f766e' : '#ffffff',
          'circle-stroke-width': 2.2,
        },
      });
    }

    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
      }
    };

    setVis('visited-munis-fill', showChoropleth);
    setVis('visited-munis-outline', showChoropleth);
    setVis('home-ring-fill', showThresholdRing);
    setVis('home-ring-outline', showThresholdRing);
  }, [
    styleLoadedTick,
    theme,
    overviewGeo,
    homeRingGeo,
    homePointGeo,
    showChoropleth,
    showThresholdRing,
  ]);

  // Lock/unlock map camera interactions so page scrolling never accidentally moves the map
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const handlers = [
      map.scrollZoom,
      map.boxZoom,
      map.dragRotate,
      map.dragPan,
      map.keyboard,
      map.doubleClickZoom,
      map.touchZoomRotate,
      map.touchPitch,
    ];
    for (const h of handlers) {
      if (!h) continue;
      if (isMapUnlocked) {
        h.enable();
      } else {
        h.disable();
      }
    }

    const touchVal = isMapUnlocked ? 'none' : 'pan-y';
    map.getCanvas().style.touchAction = touchVal;
    map.getCanvasContainer().style.touchAction = touchVal;
  }, [isMapUnlocked, styleLoadedTick]);

  const hasInitialFitRef = useRef(false);
  const lastFitDataRef = useRef<{
    outingAreas: OutingAreaSummary[];
    trips: DetectedTrip[];
    homeBase: HomeBaseInfo | null;
  } | null>(null);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleLoadedTick === 0) return;

    const prev = lastFitDataRef.current;
    const dataChanged =
      !prev ||
      prev.outingAreas !== outingAreas ||
      prev.trips !== trips ||
      prev.homeBase !== homeBase;
    if (hasInitialFitRef.current && !dataChanged) {
      return;
    }
    lastFitDataRef.current = { outingAreas, trips, homeBase };

    popupRef.current?.remove();
    const b = new maplibregl.LngLatBounds();
    for (const m of outingAreas) {
      b.extend([m.center.lng, m.center.lat]);
      if (m.isDomestic) {
        const muniBounds = getMunicipalityBounds(m.code);
        if (muniBounds) {
          b.extend(muniBounds[0]);
          b.extend(muniBounds[1]);
        }
      }
    }
    for (const trip of trips.slice(0, 120)) {
      b.extend([trip.center.lng, trip.center.lat]);
      if (!hideHomeVicinity) {
        for (const act of trip.activities) {
          if (act.start) b.extend([act.start.lng, act.start.lat]);
          if (act.end) b.extend([act.end.lng, act.end.lat]);
        }
      }
    }
    if (homeBase && !hideHomeVicinity && (outingAreas.length > 0 || trips.length > 0)) {
      b.extend([homeBase.lng, homeBase.lat]);
    }

    const OVERVIEW_PITCH = 36;
    const OVERVIEW_BEARING = -6;
    const isFirstFit = !hasInitialFitRef.current;

    if (!b.isEmpty()) {
      hasInitialFitRef.current = true;
      const isNarrow = typeof window !== 'undefined' && window.innerWidth < 640;
      const pad = isNarrow
        ? { top: 48, bottom: 48, left: 32, right: 32 }
        : { top: 56, bottom: 56, left: 56, right: 56 };

      const cam = map.cameraForBounds(b, { padding: pad, maxZoom: 10.4 });
      if (cam && cam.center) {
        const target = {
          center: cam.center,
          zoom: Math.max(2.2, (cam.zoom ?? 5.5) - 0.28),
          pitch: OVERVIEW_PITCH,
          bearing: OVERVIEW_BEARING,
        };
        if (isFirstFit) {
          map.jumpTo(target);
        } else {
          map.easeTo({ ...target, duration: 700 });
        }
      } else {
        map.fitBounds(b, {
          padding: pad,
          maxZoom: 10.4,
          pitch: OVERVIEW_PITCH,
          bearing: OVERVIEW_BEARING,
          duration: isFirstFit ? 0 : 700,
        });
      }
    } else if (homeBase && !hideHomeVicinity) {
      hasInitialFitRef.current = true;
      const target = {
        center: [homeBase.lng, homeBase.lat] as [number, number],
        zoom: 9.0,
        pitch: OVERVIEW_PITCH,
        bearing: OVERVIEW_BEARING,
      };
      if (isFirstFit) {
        map.jumpTo(target);
      } else {
        map.flyTo({ ...target, duration: 650 });
      }
    }
  }, [outingAreas, trips, homeBase, hideHomeVicinity, styleLoadedTick]);

  return (
    <section className="map-stage outing-map-stage" aria-label="おでかけ全体マップ">
      <div className="map-toolbar">
        <div className="chip-group" role="group" aria-label="マップ表示設定">
          {trips.length > 0 && (
            <button
              id="btn-play-period-cinema"
              type="button"
              className="btn btn-primary btn-sm period-play-cta"
              onClick={onPlayPeriodTrack}
            >
              <Play size={13} aria-hidden="true" />
              {periodPlayLabel}
            </button>
          )}
          <button
            id="map-toggle-choro"
            type="button"
            className={`filter-chip ${showChoropleth ? 'active' : ''}`}
            onClick={() => setShowChoropleth((v) => !v)}
          >
            <Sparkles size={14} aria-hidden="true" />
            市区町村ハイライト
          </button>
          {!hideHomeVicinity && (
            <button
              id="map-toggle-ring"
              type="button"
              className={`filter-chip ${showThresholdRing ? 'active' : ''}`}
              onClick={() => setShowThresholdRing((v) => !v)}
            >
              自宅から{thresholdKm}km圏
            </button>
          )}
          <button
            id="map-toggle-lock"
            type="button"
            className={`filter-chip ${isMapUnlocked ? 'active' : ''}`}
            title={isMapUnlocked ? 'クリックで地図を固定（スクロール優先）' : 'クリックで地図の拡大・移動を許可'}
            onClick={() => setIsMapUnlocked((v) => !v)}
          >
            {isMapUnlocked ? <Unlock size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
            {isMapUnlocked ? '地図操作中' : '地図固定中'}
          </button>
        </div>

        <div className="segmented" role="tablist" aria-label="地図スタイル">
          <button
            id="map-theme-dark"
            type="button"
            role="tab"
            aria-selected={theme === 'dark'}
            className={`segmented-btn ${theme === 'dark' ? 'active' : ''}`}
            style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}
            onClick={() => setTheme('dark')}
          >
            <Moon size={12} aria-hidden="true" />
            ナイト
          </button>
          <button
            id="map-theme-light"
            type="button"
            role="tab"
            aria-selected={theme === 'light'}
            className={`segmented-btn ${theme === 'light' ? 'active' : ''}`}
            style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}
            onClick={() => setTheme('light')}
          >
            <Sun size={12} aria-hidden="true" />
            ライト
          </button>
          <button
            id="map-theme-detail"
            type="button"
            role="tab"
            aria-selected={theme === 'detail'}
            className={`segmented-btn ${theme === 'detail' ? 'active' : ''}`}
            style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}
            onClick={() => setTheme('detail')}
          >
            <Layers size={12} aria-hidden="true" />
            詳細
          </button>
        </div>
      </div>

      <div className={`outing-map-canvas-wrap ${isMapUnlocked ? '' : 'map-locked'}`}>
        {mapError ? (
          <div className="empty-state" style={{ minHeight: 380, display: 'grid', placeItems: 'center' }}>
            {mapError}
          </div>
        ) : (
          <div
            ref={containerRef}
            id="outing-modern-map"
            className="modern-map-canvas"
          />
        )}
      </div>

      <div className="spot-detail-bar" style={{ fontSize: '0.75rem', color: 'var(--ink-muted)' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: '#f97316',
                border: '1.5px solid #ffffff',
                boxShadow: '0 0 0 1px rgba(249, 115, 22, 0.45)',
                display: 'inline-block',
              }}
            />
            宿泊ピン
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                background: '#14b8a6',
                border: '1.5px solid #ffffff',
                boxShadow: '0 0 0 1px rgba(20, 184, 166, 0.45)',
                display: 'inline-block',
              }}
            />
            滞在ピン（タップで日時表示）
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 3,
                background: 'rgba(20, 184, 166, 0.55)',
                border: '1px solid #14b8a6',
                display: 'inline-block',
              }}
            />
            滞在した市区町村
          </span>
        </span>
        <span>地図: OpenFreeMap (OSM) / 行政区域: 国土数値情報</span>
      </div>
    </section>
  );
}
