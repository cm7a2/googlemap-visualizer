import {
  Flame,
  Home,
  Layers,
  MapPin,
  Moon,
  Route,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TRANSPORT_META,
  type ActivityRecord,
  type DetectedTrip,
  type LatLng,
  type MunicipalityStat,
  type TimelineAnalytics,
} from '../types/timeline';
import {
  formatDateJP,
  formatDateRangeJP,
  formatDistanceKm,
  formatDurationMin,
} from '../utils/format';
import {
  buildVisitedMunicipalitiesGeoJson,
  getAllJapanMunicipalitiesGeoJson,
} from '../utils/municipalityLookup';

// Ensure MapLibre GL v6 always locates its worker script cleanly under Vite dev & GitHub Pages subpath builds
maplibregl.setWorkerUrl(maplibreWorkerUrl);

export type MapFocusTarget =
  | { kind: 'trip'; trip: DetectedTrip }
  | { kind: 'activity'; activity: ActivityRecord }
  | { kind: 'municipality'; municipality: MunicipalityStat }
  | null;

interface ModernMapViewProps {
  analytics: TimelineAnalytics;
  focusTarget: MapFocusTarget;
  onClearFocus: () => void;
}

type MapTheme = 'light' | 'dark' | 'detail';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getMuniDur(m: MunicipalityStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? m.outingDurationMin : m.totalDurationMin;
}

function getMuniDays(m: MunicipalityStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? m.outingVisitDays : m.visitDays;
}

function getMuniCount(m: MunicipalityStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? m.outingVisitCount : m.visitCount;
}

/**
 * Generates a smooth curved arc between two coordinates (used for flights)
 * so long-distance journeys look like a modern aviation/travel graphic.
 */
function buildCurvedArc(start: LatLng, end: LatLng, steps = 28): [number, number][] {
  const dx = end.lng - start.lng;
  const dy = end.lat - start.lat;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.05) {
    return [
      [start.lng, start.lat],
      [end.lng, end.lat],
    ];
  }

  const midLng = (start.lng + end.lng) / 2;
  const midLat = (start.lat + end.lat) / 2;
  const lift = Math.min(dist * 0.22, 4.5);
  let perpLng = -dy / dist;
  let perpLat = dx / dist;
  if (perpLat < 0) {
    perpLng = -perpLng;
    perpLat = -perpLat;
  }
  const ctrlLng = midLng + perpLng * lift;
  const ctrlLat = midLat + perpLat * lift;

  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const inv = 1 - t;
    const lng = inv * inv * start.lng + 2 * inv * t * ctrlLng + t * t * end.lng;
    const lat = inv * inv * start.lat + 2 * inv * t * ctrlLat + t * t * end.lat;
    coords.push([lng, lat]);
  }
  return coords;
}

/**
 * Self-contained MapLibre GL StyleSpecification that boots instantaneously
 * without external style JSON dependencies, combining GPU-styled OpenStreetMap
 * tiles with our bundled 1,751-municipality Japan vector landmass.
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
            'raster-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0.14, 11, 0.26],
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
              'raster-saturation': -0.1,
            },
    },
  ];

  // In Dark mode, render crisp charcoal vector landmass & subtle borders for all 1,751 Japanese municipalities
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

export function ModernMapView({
  analytics,
  focusTarget,
  onClearFocus,
}: ModernMapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const styleReadyRef = useRef(false);

  const [theme, setTheme] = useState<MapTheme>('light');
  const [showChoropleth, setShowChoropleth] = useState(true);
  const [showBubbles, setShowBubbles] = useState(true);
  const [showHeat, setShowHeat] = useState(false);
  const [showRoutes, setShowRoutes] = useState(true);
  const [excludeHomeWork, setExcludeHomeWork] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [clickedMuniCode, setClickedMuniCode] = useState<string | null>(null);
  const [styleLoadedTick, setStyleLoadedTick] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);

  const selectedMuniCode =
    clickedMuniCode ?? (focusTarget?.kind === 'municipality' ? focusTarget.municipality.code : null);

  const baseMunis = useMemo(
    () =>
      excludeHomeWork
        ? analytics.municipalities.filter((m) => m.outingVisitCount > 0)
        : analytics.municipalities,
    [analytics.municipalities, excludeHomeWork]
  );

  const visibleMunicipalities = useMemo(() => {
    let list = baseMunis;

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (m) =>
          m.fullLabel.toLowerCase().includes(q) ||
          m.prefecture.toLowerCase().includes(q) ||
          m.municipality.toLowerCase().includes(q)
      );
    }

    return [...list].sort(
      (a, b) =>
        getMuniDur(b, excludeHomeWork) - getMuniDur(a, excludeHomeWork) ||
        getMuniDays(b, excludeHomeWork) - getMuniDays(a, excludeHomeWork)
    );
  }, [baseMunis, excludeHomeWork, searchQuery]);

  // Build GeoJSON sources for MapLibre GL
  const mapGeoData = useMemo(() => {
    const maxLog = Math.max(
      ...baseMunis.map((m) => Math.log10(Math.max(getMuniDur(m, excludeHomeWork), 15) + 10)),
      1.5
    );

    const choropleth = buildVisitedMunicipalitiesGeoJson(
      baseMunis
        .filter((m) => m.isDomestic)
        .map((m) => {
          const dur = getMuniDur(m, excludeHomeWork);
          const intensity = Math.min(1, Math.log10(Math.max(dur, 15) + 10) / maxLog);
          return {
            code: m.code,
            fullLabel: m.fullLabel,
            prefecture: m.prefecture,
            municipality: m.municipality,
            durationMin: dur,
            visitDays: getMuniDays(m, excludeHomeWork),
            visitCount: getMuniCount(m, excludeHomeWork),
            intensity,
            isHomeOrWork: m.hasHome || m.hasWork,
          };
        })
    );

    const bubbles: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: baseMunis.map((m) => {
        const dur = getMuniDur(m, excludeHomeWork);
        const weight = Math.min(1, Math.log10(Math.max(dur, 15) + 10) / maxLog);
        const radius = 5.5 + weight * 11;
        return {
          type: 'Feature',
          properties: {
            code: m.code,
            fullLabel: m.fullLabel,
            durationMin: Math.round(dur),
            visitDays: getMuniDays(m, excludeHomeWork),
            visitCount: getMuniCount(m, excludeHomeWork),
            dateRange: formatDateRangeJP(m.firstVisitDate, m.lastVisitDate),
            weight,
            radius,
            isSelected: m.code === selectedMuniCode,
            isIntl: !m.isDomestic,
            isHome: !excludeHomeWork && m.hasHome,
          },
          geometry: {
            type: 'Point',
            coordinates: [m.center.lng, m.center.lat],
          },
        };
      }),
    };

    let acts = analytics.activities;
    if (focusTarget?.kind === 'trip') {
      acts = focusTarget.trip.activities;
    } else if (focusTarget?.kind === 'activity') {
      acts = [focusTarget.activity];
    } else if (acts.length > 900) {
      const step = Math.ceil(acts.length / 900);
      acts = acts.filter((a, idx) => a.distanceMeters >= 8000 || idx % step === 0);
    }

    const routeFeatures: GeoJSON.Feature[] = [];
    for (const act of acts) {
      let coords: [number, number][] = [];
      if (act.mode === 'flight' && act.start && act.end) {
        coords = buildCurvedArc(act.start, act.end, 32);
      } else if (act.waypoints && act.waypoints.length >= 2) {
        coords = act.waypoints.map((w) => [w.lng, w.lat]);
      } else if (act.start && act.end) {
        coords = [
          [act.start.lng, act.start.lat],
          [act.end.lng, act.end.lat],
        ];
      }
      if (coords.length < 2) continue;

      const meta = TRANSPORT_META[act.mode];
      routeFeatures.push({
        type: 'Feature',
        properties: {
          mode: act.mode,
          modeLabel: meta.label,
          color: meta.color,
          isFlight: act.mode === 'flight',
          date: act.localDate,
          distanceKm: act.distanceMeters / 1000,
          durationMin: act.durationMin,
        },
        geometry: {
          type: 'LineString',
          coordinates: coords,
        },
      });
    }

    const routes: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: routeFeatures,
    };

    return { choropleth, bubbles, routes };
  }, [baseMunis, analytics.activities, excludeHomeWork, focusTarget, selectedMuniCode]);

  // Initialize MapLibre GL with instant local StyleSpecification
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    try {
      styleReadyRef.current = false;
      const map = new maplibregl.Map({
        container: containerRef.current,
        style: buildBaseStyle(theme),
        center: [137.8, 36.2],
        zoom: 5.2,
        attributionControl: { compact: true },
      });

      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

      // Fires on initial load AND after every map.setStyle() theme switch (without waiting for external raster tiles)
      map.on('style.load', () => {
        styleReadyRef.current = true;
        setStyleLoadedTick((n) => n + 1);
      });

      // Register layer interactions once on the map instance so they persist cleanly across theme switches
      map.on('click', 'muni-bubbles-core', (e) => {
        const feat = e.features?.[0];
        if (!feat || !feat.properties) return;
        const p = feat.properties as Record<string, unknown>;
        setClickedMuniCode(String(p.code ?? ''));
        const geom = feat.geometry as GeoJSON.Point;
        const coords = geom.coordinates as [number, number];

        popupRef.current?.remove();
        popupRef.current = new maplibregl.Popup({ offset: 14, closeButton: true })
          .setLngLat(coords)
          .setHTML(
            `<div class="ml-popup">
              <div class="ml-popup-title">${escapeHtml(String(p.fullLabel ?? ''))}</div>
              <div class="ml-popup-metrics">
                滞在 <strong>${escapeHtml(formatDurationMin(Number(p.durationMin ?? 0)))}</strong>
                · ${Number(p.visitDays ?? 0)}日間（${Number(p.visitCount ?? 0)}回）
              </div>
              <div class="ml-popup-date">${escapeHtml(String(p.dateRange ?? ''))}</div>
            </div>`
          )
          .addTo(map);
      });

      map.on('click', 'visited-munis-fill', (e) => {
        // Prefer bubble popup if a bubble overlaps the clicked point
        if (
          map.getLayer('muni-bubbles-core') &&
          map.queryRenderedFeatures(e.point, { layers: ['muni-bubbles-core'] }).length > 0
        ) {
          return;
        }
        const feat = e.features?.[0];
        if (!feat || !feat.properties) return;
        const p = feat.properties as Record<string, unknown>;
        setClickedMuniCode(String(p.code ?? ''));
        popupRef.current?.remove();
        popupRef.current = new maplibregl.Popup({ offset: 12, closeButton: true })
          .setLngLat(e.lngLat)
          .setHTML(
            `<div class="ml-popup">
              <div class="ml-popup-title">${escapeHtml(String(p.fullLabel ?? ''))}</div>
              <div class="ml-popup-metrics">
                滞在 <strong>${escapeHtml(formatDurationMin(Number(p.durationMin ?? 0)))}</strong>
                · ${Number(p.visitDays ?? 0)}日間（${Number(p.visitCount ?? 0)}回）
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

  // Switch map theme cleanly (style.load listener above re-syncs custom layers automatically)
  const prevThemeRef = useRef<MapTheme>(theme);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;

    styleReadyRef.current = false;
    map.setStyle(buildBaseStyle(theme));
  }, [theme]);

  // Synchronize custom data layers onto the MapLibre style
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const isDark = theme === 'dark';

    // --- 1. Visited Municipalities Choropleth ---
    const choroSrc = map.getSource('visited-munis') as maplibregl.GeoJSONSource | undefined;
    if (choroSrc) {
      choroSrc.setData(mapGeoData.choropleth);
    } else {
      map.addSource('visited-munis', {
        type: 'geojson',
        data: mapGeoData.choropleth,
      });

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
          'fill-opacity': isDark ? 0.56 : 0.4,
        },
      });

      map.addLayer({
        id: 'visited-munis-outline',
        type: 'line',
        source: 'visited-munis',
        paint: {
          'line-color': isDark ? '#2dd4bf' : '#0f766e',
          'line-width': isDark ? 1.4 : 1.25,
          'line-opacity': isDark ? 0.88 : 0.72,
        },
      });
    }

    // --- 2. Routes & Curved Flight Arcs ---
    const routesSrc = map.getSource('travel-routes') as maplibregl.GeoJSONSource | undefined;
    if (routesSrc) {
      routesSrc.setData(mapGeoData.routes);
    } else {
      map.addSource('travel-routes', {
        type: 'geojson',
        data: mapGeoData.routes,
      });

      map.addLayer({
        id: 'travel-routes-glow',
        type: 'line',
        source: 'travel-routes',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['case', ['get', 'isFlight'], isDark ? '#38bdf8' : '#0284c7', ['get', 'color']],
          'line-width': ['case', ['get', 'isFlight'], 7, 5.5],
          'line-opacity': isDark ? 0.36 : 0.22,
          'line-blur': 3,
        },
      });

      map.addLayer({
        id: 'travel-routes-core',
        type: 'line',
        source: 'travel-routes',
        filter: ['!', ['get', 'isFlight']],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': focusTarget ? 3.2 : 2.3,
          'line-opacity': isDark ? 0.92 : 0.78,
        },
      });

      map.addLayer({
        id: 'travel-routes-flights',
        type: 'line',
        source: 'travel-routes',
        filter: ['get', 'isFlight'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': isDark ? '#38bdf8' : '#0284c7',
          'line-width': focusTarget ? 3.2 : 2.4,
          'line-opacity': isDark ? 0.96 : 0.86,
          'line-dasharray': [2.2, 2.2],
        },
      });
    }

    // --- 3. Municipality Bubbles + GPU Heatmap ---
    const bubblesSrc = map.getSource('muni-bubbles') as maplibregl.GeoJSONSource | undefined;
    if (bubblesSrc) {
      bubblesSrc.setData(mapGeoData.bubbles);
    } else {
      map.addSource('muni-bubbles', {
        type: 'geojson',
        data: mapGeoData.bubbles,
      });

      map.addLayer({
        id: 'muni-heatmap',
        type: 'heatmap',
        source: 'muni-bubbles',
        paint: {
          'heatmap-weight': ['interpolate', ['linear'], ['get', 'weight'], 0, 0.25, 1, 1],
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 3, 1.15, 12, 2.3],
          'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 3, 24, 12, 50],
          'heatmap-opacity': 0.78,
          'heatmap-color': [
            'interpolate',
            ['linear'],
            ['heatmap-density'],
            0,
            'rgba(15, 118, 110, 0)',
            0.25,
            'rgba(20, 184, 166, 0.48)',
            0.55,
            'rgba(245, 158, 11, 0.75)',
            1,
            'rgba(200, 90, 50, 0.94)',
          ],
        },
      });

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
            ['get', 'isHome'],
            '#0d5e58',
            isDark ? '#14b8a6' : '#0f766e',
          ],
          'circle-opacity': 0.94,
          'circle-stroke-color': isDark ? '#0b1220' : '#ffffff',
          'circle-stroke-width': 2,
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
    setVis('muni-bubbles-halo', showBubbles);
    setVis('muni-bubbles-core', showBubbles);
    setVis('muni-heatmap', showHeat);
    setVis('travel-routes-glow', showRoutes || focusTarget !== null);
    setVis('travel-routes-core', showRoutes || focusTarget !== null);
    setVis('travel-routes-flights', showRoutes || focusTarget !== null);
  }, [
    styleLoadedTick,
    theme,
    mapGeoData,
    showChoropleth,
    showBubbles,
    showHeat,
    showRoutes,
    focusTarget,
  ]);

  // Fit camera smoothly when focusTarget or period data changes (NOT when selecting from sidebar)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (focusTarget?.kind === 'municipality') {
      const m = focusTarget.municipality;
      map.flyTo({
        center: [m.center.lng, m.center.lat],
        zoom: 11.0,
        duration: 850,
      });
      return;
    }

    if (focusTarget?.kind === 'trip') {
      const b = new maplibregl.LngLatBounds();
      for (const v of focusTarget.trip.visits) {
        b.extend([v.lng, v.lat]);
      }
      if (!b.isEmpty()) {
        map.fitBounds(b, { padding: 56, maxZoom: 11.5, duration: 850 });
      }
      return;
    }

    if (focusTarget?.kind === 'activity') {
      const b = new maplibregl.LngLatBounds();
      if (focusTarget.activity.start) {
        b.extend([focusTarget.activity.start.lng, focusTarget.activity.start.lat]);
      }
      if (focusTarget.activity.end) {
        b.extend([focusTarget.activity.end.lng, focusTarget.activity.end.lat]);
      }
      if (!b.isEmpty()) {
        map.fitBounds(b, { padding: 64, maxZoom: 11, duration: 850 });
      }
      return;
    }

    if (baseMunis.length > 0) {
      const b = new maplibregl.LngLatBounds();
      for (const m of baseMunis) {
        b.extend([m.center.lng, m.center.lat]);
      }
      if (!b.isEmpty()) {
        map.fitBounds(b, { padding: 48, maxZoom: 10.5, duration: 650 });
      }
    }
  }, [focusTarget, baseMunis]);

  const handleSelectMunicipality = (m: MunicipalityStat) => {
    setClickedMuniCode(m.code);
    const map = mapRef.current;
    if (map) {
      map.flyTo({
        center: [m.center.lng, m.center.lat],
        zoom: Math.max(map.getZoom(), 10.5),
        duration: 750,
      });
      popupRef.current?.remove();
      popupRef.current = new maplibregl.Popup({ offset: 14, closeButton: true })
        .setLngLat([m.center.lng, m.center.lat])
        .setHTML(
          `<div class="ml-popup">
            <div class="ml-popup-title">${escapeHtml(m.fullLabel)}</div>
            <div class="ml-popup-metrics">
              滞在 <strong>${escapeHtml(formatDurationMin(getMuniDur(m, excludeHomeWork)))}</strong>
              · ${getMuniDays(m, excludeHomeWork)}日間（${getMuniCount(m, excludeHomeWork)}回）
            </div>
            <div class="ml-popup-date">${escapeHtml(formatDateRangeJP(m.firstVisitDate, m.lastVisitDate))}</div>
          </div>`
        )
        .addTo(map);
    }
  };

  return (
    <div className="map-layout">
      {/* Main WebGL Map Stage */}
      <section className="map-stage" aria-label="1年の軌跡ベクターマップ">
        <div className="map-toolbar">
          <div className="chip-group" role="group" aria-label="マップレイヤー切替">
            <button
              id="map-toggle-choro"
              type="button"
              className={`filter-chip ${showChoropleth ? 'active' : ''}`}
              onClick={() => setShowChoropleth((v) => !v)}
            >
              <Sparkles size={14} aria-hidden="true" />
              市区町村ハイライト
            </button>
            <button
              id="map-toggle-bubbles"
              type="button"
              className={`filter-chip ${showBubbles ? 'active' : ''}`}
              onClick={() => setShowBubbles((v) => !v)}
            >
              <MapPin size={14} aria-hidden="true" />
              滞在バブル
            </button>
            <button
              id="map-toggle-heat"
              type="button"
              className={`filter-chip ${showHeat ? 'active' : ''}`}
              onClick={() => setShowHeat((v) => !v)}
            >
              <Flame size={14} aria-hidden="true" />
              ヒートマップ
            </button>
            <button
              id="map-toggle-routes"
              type="button"
              className={`filter-chip ${showRoutes ? 'active' : ''}`}
              onClick={() => setShowRoutes((v) => !v)}
            >
              <Route size={14} aria-hidden="true" />
              移動軌跡
            </button>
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

        {focusTarget && (
          <div className="focus-banner">
            <span>
              {focusTarget.kind === 'trip'
                ? `旅行フォーカス中: ${focusTarget.trip.title}（${formatDateRangeJP(focusTarget.trip.startDate, focusTarget.trip.endDate)}）`
                : focusTarget.kind === 'municipality'
                  ? `エリア表示中: ${focusTarget.municipality.fullLabel}（滞在 ${formatDurationMin(getMuniDur(focusTarget.municipality, excludeHomeWork))}）`
                  : `移動ルート表示中: ${formatDateJP(focusTarget.activity.localDate)} · ${TRANSPORT_META[focusTarget.activity.mode].label}（${formatDistanceKm(focusTarget.activity.distanceMeters / 1000)}）`}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setClickedMuniCode(null);
                onClearFocus();
              }}
            >
              <X size={14} aria-hidden="true" />
              解除
            </button>
          </div>
        )}

        {mapError ? (
          <div className="empty-state" style={{ minHeight: 380, display: 'grid', placeItems: 'center' }}>
            {mapError}
          </div>
        ) : (
          <div
            ref={containerRef}
            id="timeline-modern-map"
            className="modern-map-canvas"
          />
        )}

        <div
          className="spot-detail-bar"
          style={{ fontSize: '0.75rem', color: 'var(--ink-muted)' }}
        >
          <span>
            <span style={{ color: '#0f766e', fontWeight: 700 }}>■</span> 訪問した市区町村（濃いほど長時間滞在）
            <span style={{ color: '#0284c7', fontWeight: 700, marginLeft: 10 }}>┄</span> 飛行機
            <span style={{ color: '#2563EB', fontWeight: 700, marginLeft: 8 }}>━</span> 電車
            <span style={{ color: '#D97706', fontWeight: 700, marginLeft: 8 }}>━</span> 車
          </span>
          <span>地図: OpenStreetMap / 行政区域: 国土数値情報</span>
        </div>
      </section>

      {/* Grouped Municipalities Quick-Jump Panel */}
      <aside className="spots-panel" aria-label="訪れた市区町村一覧">
        <div className="spots-panel-head">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong style={{ fontSize: '0.94rem' }}>
              訪れた市区町村 ({visibleMunicipalities.length})
            </strong>
            <button
              type="button"
              className={`filter-chip ${excludeHomeWork ? 'active' : ''}`}
              style={{ padding: '4px 9px', fontSize: '0.73rem' }}
              onClick={() => setExcludeHomeWork((v) => !v)}
            >
              <Home size={12} aria-hidden="true" />
              自宅・職場除く
            </button>
          </div>

          <input
            id="map-muni-search"
            type="search"
            className="search-input"
            placeholder="都道府県・市区町村で絞り込み..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="spots-list">
          {visibleMunicipalities.length === 0 ? (
            <div className="empty-state" style={{ padding: '28px 12px' }}>
              該当する市区町村がありません。
            </div>
          ) : (
            visibleMunicipalities.map((m) => (
              <button
                key={m.code}
                type="button"
                className={`spot-item ${selectedMuniCode === m.code ? 'selected' : ''}`}
                onClick={() => handleSelectMunicipality(m)}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="spot-title">{m.fullLabel}</div>
                  <div className="spot-meta tabular">
                    {getMuniDays(m, excludeHomeWork)}日間 · 滞在 {getMuniCount(m, excludeHomeWork)}回
                    {!excludeHomeWork && m.hasHome ? ' · 自宅' : ''}
                    {!excludeHomeWork && m.hasWork ? ' · 職場' : ''}
                  </div>
                </div>
                <div className="spot-stats tabular">
                  <div className="spot-count">{formatDurationMin(getMuniDur(m, excludeHomeWork))}</div>
                </div>
              </button>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
