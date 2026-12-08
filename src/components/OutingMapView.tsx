import {
  Layers,
  Moon,
  Play,
  Sparkles,
  Sun,
} from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TRANSPORT_META,
  type DetectedTrip,
} from '../types/timeline';
import type { HomeBaseInfo, OutingAreaSummary } from '../utils/analytics';
import { formatDateRangeJP, formatDurationMin } from '../utils/format';
import {
  buildVisitedMunicipalitiesGeoJson,
  getAllJapanMunicipalitiesGeoJson,
} from '../utils/municipalityLookup';
import {
  buildCurvedArc,
  buildDistanceCircleGeoJson,
} from '../utils/routeAnimation';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

type MapTheme = 'light' | 'dark' | 'detail';

interface OutingMapViewProps {
  trips: DetectedTrip[];
  outingAreas: OutingAreaSummary[];
  homeBase: HomeBaseInfo | null;
  thresholdKm: number;
  selectedAreaCode: string | null;
  periodPlayLabel: string;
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
  selectedAreaCode,
  periodPlayLabel,
  onPlayPeriodTrack,
  onSelectAreaCode,
}: OutingMapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const styleReadyRef = useRef(false);

  const [theme, setTheme] = useState<MapTheme>('dark');
  const [showChoropleth, setShowChoropleth] = useState(true);
  const [showThresholdRing, setShowThresholdRing] = useState(true);
  const [styleLoadedTick, setStyleLoadedTick] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);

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
      routes: { type: 'FeatureCollection' as const, features: routeFeatures },
    };
  }, [outingAreas, trips, homeBase, selectedAreaCode]);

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

  const prevThemeRef = useRef<MapTheme>(theme);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;
    styleReadyRef.current = false;
    map.setStyle(buildBaseStyle(theme));
  }, [theme]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const isDark = theme === 'dark';

    const choroSrc = map.getSource('visited-munis') as maplibregl.GeoJSONSource | undefined;
    if (choroSrc) {
      choroSrc.setData(overviewGeo.choropleth);
    } else {
      map.addSource('visited-munis', { type: 'geojson', data: overviewGeo.choropleth });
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

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    popupRef.current?.remove();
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
  }, [outingAreas, homeBase]);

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
          <button
            id="map-toggle-ring"
            type="button"
            className={`filter-chip ${showThresholdRing ? 'active' : ''}`}
            onClick={() => setShowThresholdRing((v) => !v)}
          >
            自宅から{thresholdKm}km圏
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
      </div>

      <div className="spot-detail-bar" style={{ fontSize: '0.75rem', color: 'var(--ink-muted)' }}>
        <span>おでかけカードを選ぶか「{periodPlayLabel}」を押すと、全画面で光る軌跡を再生＆動画保存できます</span>
        <span>地図: OpenStreetMap / 行政区域: 国土数値情報</span>
      </div>
    </section>
  );
}
