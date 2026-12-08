import {
  Layers,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  TRANSPORT_META,
  type DetectedTrip,
} from '../types/timeline';
import type { HomeBaseInfo, OutingAreaSummary } from '../utils/analytics';
import { formatDateRangeJP, formatDurationMin, formatTimeHM } from '../utils/format';
import {
  buildVisitedMunicipalitiesGeoJson,
  getAllJapanMunicipalitiesGeoJson,
} from '../utils/municipalityLookup';
import {
  buildCurvedArc,
  buildDistanceCircleGeoJson,
  buildFullTrackGeoJson,
  buildOutingRouteTrack,
  sampleTrackAtProgress,
} from '../utils/routeAnimation';

// Ensure MapLibre GL v6 always locates its worker script cleanly under Vite dev & GitHub Pages subpath builds
maplibregl.setWorkerUrl(maplibreWorkerUrl);

type MapTheme = 'light' | 'dark' | 'detail';

interface OutingMapViewProps {
  trips: DetectedTrip[];
  outingAreas: OutingAreaSummary[];
  homeBase: HomeBaseInfo | null;
  thresholdKm: number;
  selectedTrip: DetectedTrip | null;
  selectedAreaCode: string | null;
  onClearSelectedTrip: () => void;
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

function formatMonthDayTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()} ${formatTimeHM(ms)}`;
}

/**
 * Self-contained MapLibre GL StyleSpecification with instant load (no external style JSON)
 * combining GPU-styled OpenStreetMap tiles with our bundled 1,751-municipality Japan vector mesh.
 */
function buildBaseStyle(theme: MapTheme): maplibregl.StyleSpecification {
  const isDark = theme === 'dark';
  const isLight = theme === 'light';

  const layers: maplibregl.LayerSpecification[] = [
    {
      id: 'bg-ocean',
      type: 'background',
      paint: {
        'background-color': isDark ? '#0b1220' : '#eaeff3',
      },
    },
    {
      id: 'osm-tiles',
      type: 'raster',
      source: 'osm-raster',
      paint: isDark
        ? {
            'raster-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0.14, 11, 0.28],
            'raster-saturation': -0.95,
            'raster-brightness-min': 0.0,
            'raster-brightness-max': 0.36,
            'raster-contrast': 0.25,
          }
        : isLight
          ? {
              'raster-opacity': 0.78,
              'raster-saturation': -0.78,
              'raster-brightness-min': 0.18,
              'raster-contrast': -0.14,
            }
          : {
              'raster-opacity': 0.96,
              'raster-saturation': -0.08,
            },
    },
  ];

  if (isDark) {
    layers.push(
      {
        id: 'japan-land-dark-fill',
        type: 'fill',
        source: 'japan-land',
        paint: {
          'fill-color': '#162030',
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0.88, 10, 0.55, 13, 0.25],
        },
      },
      {
        id: 'japan-land-dark-border',
        type: 'line',
        source: 'japan-land',
        paint: {
          'line-color': '#26354a',
          'line-width': 0.6,
          'line-opacity': 0.65,
        },
      }
    );
  }

  return {
    version: 8,
    sources: {
      'osm-raster': {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '&copy; OpenStreetMap contributors',
      },
      'japan-land': {
        type: 'geojson',
        data: getAllJapanMunicipalitiesGeoJson(),
      },
    },
    layers,
  };
}

export function OutingMapView({
  trips,
  outingAreas,
  homeBase,
  thresholdKm,
  selectedTrip,
  selectedAreaCode,
  onClearSelectedTrip,
  onSelectAreaCode,
}: OutingMapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const styleReadyRef = useRef(false);

  const [theme, setTheme] = useState<MapTheme>('light');
  const [showChoropleth, setShowChoropleth] = useState(true);
  const [showThresholdRing, setShowThresholdRing] = useState(true);
  const [styleLoadedTick, setStyleLoadedTick] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);

  // Playback state for selected outing trajectory animation
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [hudProgress, setHudProgress] = useState(0);
  const [hudAreaLabel, setHudAreaLabel] = useState('');
  const [hudTimeMs, setHudTimeMs] = useState(0);

  const progressRef = useRef(0);
  const isPlayingRef = useRef(false);
  const speedRef = useRef<1 | 2>(1);
  const rafRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef<number>(0);
  const lastHudSyncMsRef = useRef<number>(0);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  // Build animated track whenever a specific outing card is selected
  const activeTrack = useMemo(
    () => (selectedTrip ? buildOutingRouteTrack(selectedTrip, homeBase) : null),
    [selectedTrip, homeBase]
  );

  // Build geodesic distance threshold circle around homeBase
  const homeRingGeo = useMemo(
    () => (homeBase ? buildDistanceCircleGeoJson(homeBase, thresholdKm) : EMPTY_FC),
    [homeBase, thresholdKm]
  );

  const homePointGeo = useMemo<GeoJSON.FeatureCollection>(
    () =>
      homeBase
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
    [homeBase]
  );

  // Build municipality choropleth + bubbles (switches smoothly between all outings vs selected outing)
  const staticMapGeo = useMemo(() => {
    if (selectedTrip && activeTrack) {
      const maxDur = Math.max(...selectedTrip.municipalities.map((m) => m.durationMin), 60);
      const choropleth = buildVisitedMunicipalitiesGeoJson(
        selectedTrip.municipalities
          .filter((m) => m.isDomestic)
          .map((m) => ({
            code: m.code,
            fullLabel: m.fullLabel,
            prefecture: m.prefecture,
            municipality: m.municipality,
            durationMin: m.durationMin,
            visitDays: selectedTrip.days,
            visitCount: m.visitCount,
            intensity: Math.min(1, Math.max(0.25, m.durationMin / maxDur)),
            isHomeOrWork: false,
          }))
      );

      const ghostTrack = buildFullTrackGeoJson(activeTrack);

      const stopBubbles: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: activeTrack.stops.map((s) => ({
          type: 'Feature',
          properties: {
            code: s.code,
            fullLabel: s.fullLabel,
            durationMin: Math.round(s.durationMin),
            visitCount: s.visitCount,
            outingCount: 1,
            dateRange: formatDateRangeJP(selectedTrip.startDate, selectedTrip.endDate),
            radius: 7.5,
            isSelected: false,
            isIntl: !selectedTrip.municipalities.find((m) => m.code === s.code)?.isDomestic,
            reachProgress: s.reachProgress,
          },
          geometry: { type: 'Point', coordinates: [s.center.lng, s.center.lat] },
        })),
      };

      return { choropleth, bubbles: stopBubbles, overviewRoutes: EMPTY_FC, ghostTrack };
    }

    // Overview mode: all outing areas + subtle overview arcs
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

    const bubbles: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: outingAreas.map((m) => {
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
            radius: 6 + weight * 10,
            isSelected: m.code === selectedAreaCode,
            isIntl: !m.isDomestic,
          },
          geometry: { type: 'Point', coordinates: [m.center.lng, m.center.lat] },
        };
      }),
    };

    // Subtle overview trajectories connecting homeBase / trip routes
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
          routeFeatures.push({
            type: 'Feature',
            properties: {
              color: meta.color,
              isFlight: act.mode === 'flight',
            },
            geometry: { type: 'LineString', coordinates: coords },
          });
        }
      } else if (homeBase) {
        routeFeatures.push({
          type: 'Feature',
          properties: {
            color: '#0f766e',
            isFlight: trip.maxDistanceFromHomeKm > 450,
          },
          geometry: {
            type: 'LineString',
            coordinates:
              trip.maxDistanceFromHomeKm > 450
                ? buildCurvedArc(homeBase, trip.center, 28)
                : [
                    [homeBase.lng, homeBase.lat],
                    [trip.center.lng, trip.center.lat],
                  ],
          },
        });
      }
    }

    return {
      choropleth,
      bubbles,
      overviewRoutes: { type: 'FeatureCollection' as const, features: routeFeatures },
      ghostTrack: EMPTY_FC,
    };
  }, [selectedTrip, activeTrack, outingAreas, trips, homeBase, selectedAreaCode]);

  // Apply an animation frame directly to MapLibre GeoJSON sources (zero React re-render overhead!)
  const pushTrackFrameToMap = useCallback(
    (progress: number, forceHudSync = false) => {
      const map = mapRef.current;
      if (!activeTrack) return;

      const sample = sampleTrackAtProgress(activeTrack, progress);

      if (map && styleReadyRef.current) {
        const animSrc = map.getSource('anim-route') as maplibregl.GeoJSONSource | undefined;
        animSrc?.setData(sample.completedRoutes);

        const headSrc = map.getSource('anim-head') as maplibregl.GeoJSONSource | undefined;
        headSrc?.setData({
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {
                isFlight: sample.currentMode === 'flight',
                areaLabel: sample.currentAreaLabel,
              },
              geometry: { type: 'Point', coordinates: sample.headPoint },
            },
          ],
        });

        // Highlight reached stops as the moving marker reaches each municipality
        const bubblesSrc = map.getSource('muni-bubbles') as maplibregl.GeoJSONSource | undefined;
        if (bubblesSrc && selectedTrip) {
          bubblesSrc.setData({
            type: 'FeatureCollection',
            features: activeTrack.stops.map((s) => ({
              type: 'Feature',
              properties: {
                code: s.code,
                fullLabel: s.fullLabel,
                durationMin: Math.round(s.durationMin),
                visitCount: s.visitCount,
                outingCount: 1,
                dateRange: formatDateRangeJP(selectedTrip.startDate, selectedTrip.endDate),
                radius: sample.reachedStopCodes.has(s.code) ? 9.5 : 6.0,
                isSelected: sample.reachedStopCodes.has(s.code),
                isIntl: !selectedTrip.municipalities.find((m) => m.code === s.code)?.isDomestic,
              },
              geometry: { type: 'Point', coordinates: [s.center.lng, s.center.lat] },
            })),
          });
        }
      }

      const now = performance.now();
      if (forceHudSync || now - lastHudSyncMsRef.current > 65) {
        lastHudSyncMsRef.current = now;
        setHudProgress(sample.progress);
        setHudAreaLabel(sample.currentAreaLabel);
        setHudTimeMs(sample.currentTimeMs);
      }
    },
    [activeTrack, selectedTrip]
  );

  // Reset playback UI state cleanly whenever selected outing changes (React-recommended pattern, 0 lint warnings)
  const trackId = activeTrack?.tripId ?? null;
  const [prevTrackId, setPrevTrackId] = useState<string | null>(null);
  if (trackId !== prevTrackId) {
    setPrevTrackId(trackId);
    const reduced =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    setIsPlaying(Boolean(trackId) && !reduced);
    setHudProgress(trackId && reduced ? 1 : 0);
    setHudAreaLabel(activeTrack?.stops[0]?.fullLabel ?? '');
    setHudTimeMs(activeTrack?.startMs ?? 0);
  }

  // Sync imperative animation refs & initial MapLibre frame whenever activeTrack changes
  useEffect(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }

    if (!activeTrack) {
      progressRef.current = 0;
      isPlayingRef.current = false;
      return;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

    if (prefersReducedMotion) {
      progressRef.current = 1;
      isPlayingRef.current = false;
      pushTrackFrameToMap(1, false);
    } else {
      progressRef.current = 0;
      isPlayingRef.current = true;
      lastFrameMsRef.current = performance.now();
      pushTrackFrameToMap(0, false);
    }
  }, [activeTrack, pushTrackFrameToMap]);

  // 60fps requestAnimationFrame loop while playing
  useEffect(() => {
    if (!isPlaying || !activeTrack) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    // Smooth visual duration: 5.5s–8.5s scaled lightly by number of legs
    const baseDurationMs = Math.min(8500, Math.max(5200, 4400 + activeTrack.legs.length * 450));
    lastFrameMsRef.current = performance.now();

    const tick = (now: number) => {
      if (!isPlayingRef.current) return;
      const dt = Math.min(80, Math.max(0, now - lastFrameMsRef.current));
      lastFrameMsRef.current = now;

      const next = Math.min(1, progressRef.current + (dt * speedRef.current) / baseDurationMs);
      progressRef.current = next;
      pushTrackFrameToMap(next, next >= 1);

      if (next >= 1) {
        isPlayingRef.current = false;
        setIsPlaying(false);
        rafRef.current = null;
        return;
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying, activeTrack, pushTrackFrameToMap]);

  // Initialize MapLibre GL once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    try {
      styleReadyRef.current = false;
      const map = new maplibregl.Map({
        container: containerRef.current,
        style: buildBaseStyle(theme),
        center: [137.8, 36.2],
        zoom: 5.2,
        attributionControl: false,
      });

      map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

      map.on('style.load', () => {
        styleReadyRef.current = true;
        setStyleLoadedTick((n) => n + 1);
      });

      map.on('click', 'muni-bubbles-core', (e) => {
        const feat = e.features?.[0];
        if (!feat || !feat.properties) return;
        const p = feat.properties as Record<string, unknown>;
        const geom = feat.geometry as GeoJSON.Point;
        const coords = geom.coordinates as [number, number];

        if (onSelectAreaCode && p.code) {
          onSelectAreaCode(String(p.code));
        }

        popupRef.current?.remove();
        popupRef.current = new maplibregl.Popup({ offset: 14, closeButton: true })
          .setLngLat(coords)
          .setHTML(
            `<div class="ml-popup">
              <div class="ml-popup-title">${escapeHtml(String(p.fullLabel ?? ''))}</div>
              <div class="ml-popup-metrics">
                滞在 <strong>${escapeHtml(formatDurationMin(Number(p.durationMin ?? 0)))}</strong>
                · おでかけ ${Number(p.outingCount ?? 1)}回（滞在 ${Number(p.visitCount ?? 0)}回）
              </div>
              <div class="ml-popup-date">${escapeHtml(String(p.dateRange ?? ''))}</div>
            </div>`
          )
          .addTo(map);
      });

      map.on('click', 'visited-munis-fill', (e) => {
        if (
          map.getLayer('muni-bubbles-core') &&
          map.queryRenderedFeatures(e.point, { layers: ['muni-bubbles-core'] }).length > 0
        ) {
          return;
        }
        const feat = e.features?.[0];
        if (!feat || !feat.properties) return;
        const p = feat.properties as Record<string, unknown>;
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
            </div>`
          )
          .addTo(map);
      });

      const setPointer = () => {
        map.getCanvas().style.cursor = 'pointer';
      };
      const clearPointer = () => {
        map.getCanvas().style.cursor = '';
      };
      map.on('mouseenter', 'visited-munis-fill', setPointer);
      map.on('mouseleave', 'visited-munis-fill', clearPointer);
      map.on('mouseenter', 'muni-bubbles-core', setPointer);
      map.on('mouseleave', 'muni-bubbles-core', clearPointer);

      map.on('error', (e) => {
        if (e.error && /webgl/i.test(String(e.error.message))) {
          setMapError('WebGL地図の初期化に失敗しました。ブラウザ設定をご確認ください。');
        }
      });

      mapRef.current = map;
      return () => {
        styleReadyRef.current = false;
        popupRef.current?.remove();
        map.remove();
        mapRef.current = null;
      };
    } catch {
      queueMicrotask(() =>
        setMapError('お使いのブラウザ環境ではWebGLマップを表示できませんでした。')
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch map theme cleanly
  const prevThemeRef = useRef<MapTheme>(theme);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;
    styleReadyRef.current = false;
    map.setStyle(buildBaseStyle(theme));
  }, [theme]);

  // Sync all MapLibre sources & layers cleanly after style.load or data updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const isDark = theme === 'dark';

    // 1. Visited Municipalities Choropleth
    const choroSrc = map.getSource('visited-munis') as maplibregl.GeoJSONSource | undefined;
    if (choroSrc) {
      choroSrc.setData(staticMapGeo.choropleth);
    } else {
      map.addSource('visited-munis', { type: 'geojson', data: staticMapGeo.choropleth });
      map.addLayer({
        id: 'visited-munis-fill',
        type: 'fill',
        source: 'visited-munis',
        paint: {
          'fill-color': [
            'interpolate',
            ['linear'],
            ['get', 'intensity'],
            0.0,
            isDark ? '#115e59' : '#5eead4',
            0.55,
            isDark ? '#14b8a6' : '#0d9488',
            1.0,
            isDark ? '#f59e0b' : '#0f766e',
          ],
          'fill-opacity': isDark ? 0.56 : 0.38,
        },
      });
      map.addLayer({
        id: 'visited-munis-outline',
        type: 'line',
        source: 'visited-munis',
        paint: {
          'line-color': isDark ? '#2dd4bf' : '#0f766e',
          'line-width': isDark ? 1.4 : 1.2,
          'line-opacity': isDark ? 0.85 : 0.68,
        },
      });
    }

    // 2. Home Threshold Geodesic Ring (10 / 30 / 50 / 100km)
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

    // 3. Overview Routes (when no outing is selected)
    const ovSrc = map.getSource('overview-routes') as maplibregl.GeoJSONSource | undefined;
    if (ovSrc) {
      ovSrc.setData(staticMapGeo.overviewRoutes);
    } else {
      map.addSource('overview-routes', { type: 'geojson', data: staticMapGeo.overviewRoutes });
      map.addLayer({
        id: 'overview-routes-glow',
        type: 'line',
        source: 'overview-routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['case', ['get', 'isFlight'], isDark ? '#38bdf8' : '#0284c7', ['get', 'color']],
          'line-width': ['case', ['get', 'isFlight'], 6, 4.5],
          'line-opacity': isDark ? 0.28 : 0.16,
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
          'line-width': 1.8,
          'line-opacity': isDark ? 0.78 : 0.56,
        },
      });
    }

    // 4. Selected Outing Ghost Preview Track
    const ghostSrc = map.getSource('ghost-route') as maplibregl.GeoJSONSource | undefined;
    if (ghostSrc) {
      ghostSrc.setData(staticMapGeo.ghostTrack);
    } else {
      map.addSource('ghost-route', { type: 'geojson', data: staticMapGeo.ghostTrack });
      map.addLayer({
        id: 'ghost-route-line',
        type: 'line',
        source: 'ghost-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#94a3b8' : '#64748b',
          'line-width': 2.2,
          'line-opacity': isDark ? 0.28 : 0.3,
          'line-dasharray': [2.5, 2.5],
        },
      });
    }

    // 5. Animated Selected Outing Trajectory (updated at 60fps!)
    const animSrc = map.getSource('anim-route') as maplibregl.GeoJSONSource | undefined;
    if (!animSrc) {
      map.addSource('anim-route', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'anim-route-glow',
        type: 'line',
        source: 'anim-route',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['case', ['get', 'isFlight'], '#38bdf8', '#14b8a6'],
          'line-width': 9,
          'line-opacity': isDark ? 0.5 : 0.32,
          'line-blur': 4,
        },
      });
      map.addLayer({
        id: 'anim-route-core',
        type: 'line',
        source: 'anim-route',
        filter: ['!', ['get', 'isFlight']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 3.6,
          'line-opacity': 0.96,
        },
      });
      map.addLayer({
        id: 'anim-route-flight',
        type: 'line',
        source: 'anim-route',
        filter: ['get', 'isFlight'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#38bdf8' : '#0284c7',
          'line-width': 3.4,
          'line-opacity': 0.98,
          'line-dasharray': [2.4, 2.0],
        },
      });
    } else if (!activeTrack) {
      animSrc.setData(EMPTY_FC);
    }

    // 6. Municipality Destination Bubbles
    const bubblesSrc = map.getSource('muni-bubbles') as maplibregl.GeoJSONSource | undefined;
    if (bubblesSrc) {
      bubblesSrc.setData(staticMapGeo.bubbles);
    } else {
      map.addSource('muni-bubbles', { type: 'geojson', data: staticMapGeo.bubbles });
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
            ['get', 'isIntl'],
            '#38bdf8',
            isDark ? '#2dd4bf' : '#0f766e',
          ],
          'circle-opacity': isDark ? 0.36 : 0.22,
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
            ['get', 'isIntl'],
            '#0284c7',
            isDark ? '#14b8a6' : '#0f766e',
          ],
          'circle-opacity': 0.95,
          'circle-stroke-color': isDark ? '#0b1220' : '#ffffff',
          'circle-stroke-width': 2,
        },
      });
    }

    // 7. Home Base Marker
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

    // 8. Animated Leading Marker Head (glowing pulse dot!)
    const headSrc = map.getSource('anim-head') as maplibregl.GeoJSONSource | undefined;
    if (!headSrc) {
      map.addSource('anim-head', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'anim-head-pulse',
        type: 'circle',
        source: 'anim-head',
        paint: {
          'circle-radius': 14,
          'circle-color': ['case', ['get', 'isFlight'], '#38bdf8', '#f59e0b'],
          'circle-opacity': 0.35,
          'circle-blur': 0.55,
        },
      });
      map.addLayer({
        id: 'anim-head-core',
        type: 'circle',
        source: 'anim-head',
        paint: {
          'circle-radius': 6.5,
          'circle-color': ['case', ['get', 'isFlight'], '#0284c7', '#f59e0b'],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 2.5,
        },
      });
    } else if (!activeTrack) {
      headSrc.setData(EMPTY_FC);
    }

    // Re-sync current animation frame immediately after a theme switch!
    if (activeTrack) {
      pushTrackFrameToMap(progressRef.current, true);
    }

    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
      }
    };

    const isAnimatingTrip = activeTrack !== null;
    setVis('visited-munis-fill', showChoropleth);
    setVis('visited-munis-outline', showChoropleth);
    setVis('home-ring-fill', showThresholdRing && !isAnimatingTrip);
    setVis('home-ring-outline', showThresholdRing && !isAnimatingTrip);
    setVis('overview-routes-glow', !isAnimatingTrip);
    setVis('overview-routes-core', !isAnimatingTrip);
    setVis('ghost-route-line', isAnimatingTrip);
    setVis('anim-route-glow', isAnimatingTrip);
    setVis('anim-route-core', isAnimatingTrip);
    setVis('anim-route-flight', isAnimatingTrip);
    setVis('anim-head-pulse', isAnimatingTrip);
    setVis('anim-head-core', isAnimatingTrip);
  }, [
    styleLoadedTick,
    theme,
    staticMapGeo,
    homeRingGeo,
    homePointGeo,
    showChoropleth,
    showThresholdRing,
    activeTrack,
    pushTrackFrameToMap,
  ]);

  // Smooth camera framing when switching selected outing or period/threshold
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    popupRef.current?.remove();

    if (activeTrack) {
      const [[minLng, minLat], [maxLng, maxLat]] = activeTrack.bounds;
      const b = new maplibregl.LngLatBounds([minLng, minLat], [maxLng, maxLat]);
      if (!b.isEmpty()) {
        map.fitBounds(b, {
          padding: { top: 48, right: 48, bottom: 112, left: 48 },
          maxZoom: 11.2,
          duration: 850,
        });
      }
      return;
    }

    const b = new maplibregl.LngLatBounds();
    for (const m of outingAreas) {
      b.extend([m.center.lng, m.center.lat]);
    }
    if (homeBase && outingAreas.length > 0) {
      b.extend([homeBase.lng, homeBase.lat]);
    }
    if (!b.isEmpty()) {
      map.fitBounds(b, { padding: 52, maxZoom: 10.5, duration: 700 });
    } else if (homeBase) {
      map.flyTo({ center: [homeBase.lng, homeBase.lat], zoom: 9.2, duration: 650 });
    }
  }, [activeTrack, outingAreas, homeBase]);

  const handleTogglePlay = () => {
    if (!activeTrack) return;
    if (isPlaying) {
      isPlayingRef.current = false;
      setIsPlaying(false);
    } else {
      if (progressRef.current >= 0.995) {
        progressRef.current = 0;
        pushTrackFrameToMap(0, true);
      }
      isPlayingRef.current = true;
      setIsPlaying(true);
    }
  };

  const handleReplay = () => {
    if (!activeTrack) return;
    progressRef.current = 0;
    pushTrackFrameToMap(0, true);
    isPlayingRef.current = true;
    setIsPlaying(true);
  };

  const handleScrub = (rawVal: number) => {
    const t = Math.max(0, Math.min(1, rawVal / 1000));
    isPlayingRef.current = false;
    setIsPlaying(false);
    progressRef.current = t;
    pushTrackFrameToMap(t, true);
  };

  return (
    <section className="map-stage outing-map-stage" aria-label="おでかけ軌跡マップ">
      <div className="map-toolbar">
        <div className="chip-group" role="group" aria-label="マップ表示設定">
          <button
            id="map-toggle-choro"
            type="button"
            className={`filter-chip ${showChoropleth ? 'active' : ''}`}
            onClick={() => setShowChoropleth((v) => !v)}
          >
            <Sparkles size={14} aria-hidden="true" />
            市区町村ハイライト
          </button>
          {!selectedTrip && (
            <button
              id="map-toggle-ring"
              type="button"
              className={`filter-chip ${showThresholdRing ? 'active' : ''}`}
              onClick={() => setShowThresholdRing((v) => !v)}
            >
              自宅から{thresholdKm}km圏
            </button>
          )}
        </div>

        <div className="segmented" role="tablist" aria-label="地図スタイル">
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

      <div className="outing-map-canvas-wrap">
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

        {/* Floating Trajectory Animation Playback HUD when an outing card is selected */}
        {selectedTrip && activeTrack && (
          <div className="playback-hud" role="region" aria-label="移動軌跡アニメーション操作">
            <div className="playback-hud-top">
              <div style={{ minWidth: 0 }}>
                <div className="playback-hud-title">{selectedTrip.title}</div>
                <div className="playback-hud-sub tabular">
                  <span className="live-dot" aria-hidden="true" />
                  <span>{hudAreaLabel || selectedTrip.municipalities[0]?.fullLabel || '移動中'}</span>
                  {hudTimeMs > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{formatMonthDayTime(hudTimeMs)}</span>
                    </>
                  )}
                </div>
              </div>

              <button
                id="btn-close-animation"
                type="button"
                className="playback-close-btn"
                title="全体表示に戻る"
                aria-label="全体表示に戻る"
                onClick={onClearSelectedTrip}
              >
                <X size={15} aria-hidden="true" />
                <span>全体へ</span>
              </button>
            </div>

            <div className="playback-controls">
              <button
                id="btn-anim-play-pause"
                type="button"
                className="playback-icon-btn primary"
                aria-label={isPlaying ? '一時停止' : '再生'}
                onClick={handleTogglePlay}
              >
                {isPlaying ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
              </button>

              <button
                id="btn-anim-replay"
                type="button"
                className="playback-icon-btn"
                title="最初から再生"
                aria-label="最初から再生"
                onClick={handleReplay}
              >
                <RotateCcw size={14} aria-hidden="true" />
              </button>

              <input
                id="anim-progress-slider"
                type="range"
                className="playback-slider"
                aria-label="移動軌跡の再生位置"
                min={0}
                max={1000}
                value={Math.round(hudProgress * 1000)}
                onChange={(e) => handleScrub(Number(e.target.value))}
              />

              <button
                id="btn-anim-speed"
                type="button"
                className="playback-speed-btn tabular"
                title="再生速度を切り替え"
                onClick={() => setSpeed((s) => (s === 1 ? 2 : 1))}
              >
                {speed}x
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="spot-detail-bar" style={{ fontSize: '0.75rem', color: 'var(--ink-muted)' }}>
        <span>
          {selectedTrip
            ? `軌跡アニメーション中: ${formatDateRangeJP(selectedTrip.startDate, selectedTrip.endDate)}（スライダーで好きな時点へ移動可）`
            : 'おでかけカードを選択すると、地図上で移動軌跡をアニメーション再生します'}
        </span>
        <span>地図: OpenStreetMap / 行政区域: 国土数値情報</span>
      </div>
    </section>
  );
}
