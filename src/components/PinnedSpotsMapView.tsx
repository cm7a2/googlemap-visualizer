import { ChevronLeft, ChevronRight, MapPin, X } from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatDurationMin, formatStayWindowJP } from '../utils/format';
import { buildMapBaseStyle, loadMapStyle } from '../utils/mapStyles';
import type { PinnedSpotItem } from '../utils/routeAnimation';
import type { CinemaOutingNav } from './TrajectoryCinemaModal';

interface PinnedSpotsMapViewProps {
  spots: PinnedSpotItem[];
  title: string;
  outingNav?: CinemaOutingNav;
}

const EMPTY_FC: GeoJSON.FeatureCollection = {
  type: 'FeatureCollection',
  features: [],
};

export function PinnedSpotsMapView({ spots, title, outingNav }: PinnedSpotsMapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef(false);
  const fallbackAppliedRef = useRef(false);

  const [styleLoadedTick, setStyleLoadedTick] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);
  const [selectedSpotId, setSelectedSpotId] = useState<string | null>(null);
  const [popupPos, setPopupPos] = useState<{
    x: number;
    y: number;
    stageW: number;
    stageH: number;
  } | null>(null);

  const spotsById = useMemo(() => new Map(spots.map((s) => [s.id, s])), [spots]);
  const spotsByIdRef = useRef(spotsById);
  useEffect(() => {
    spotsByIdRef.current = spotsById;
  }, [spotsById]);

  const selectedSpot = selectedSpotId ? (spotsById.get(selectedSpotId) ?? null) : null;
  const selectedSpotRef = useRef<PinnedSpotItem | null>(selectedSpot);
  useEffect(() => {
    selectedSpotRef.current = selectedSpot;
  }, [selectedSpot]);

  const syncPopupPosition = useCallback((spot: PinnedSpotItem | null) => {
    const map = mapRef.current;
    const container = containerRef.current;
    if (!map || !container || !spot) {
      setPopupPos(null);
      return;
    }
    const pt = map.project([spot.center.lng, spot.center.lat]);
    setPopupPos({
      x: pt.x,
      y: pt.y,
      stageW: container.clientWidth || window.innerWidth,
      stageH: container.clientHeight || window.innerHeight,
    });
  }, []);

  // Build label-free pin GeoJSON (day stays first, overnight orange pins on top, selected pin topmost)
  const pinsGeo = useMemo<GeoJSON.FeatureCollection>(() => {
    if (spots.length === 0) return EMPTY_FC;
    const ordered = [...spots].sort((a, b) => {
      const aSel = a.id === selectedSpotId ? 1 : 0;
      const bSel = b.id === selectedSpotId ? 1 : 0;
      if (aSel !== bSel) return aSel - bSel;
      return Number(a.isOvernight) - Number(b.isOvernight);
    });

    return {
      type: 'FeatureCollection',
      features: ordered.map((s) => ({
        type: 'Feature',
        properties: {
          id: s.id,
          isOvernight: s.isOvernight,
          isDomestic: s.isDomestic,
          isSelected: s.id === selectedSpotId,
        },
        geometry: {
          type: 'Point',
          coordinates: [s.center.lng, s.center.lat],
        },
      })),
    };
  }, [spots, selectedSpotId]);

  // Escape key closes active callout bubble
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedSpotId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Initialize MapLibre GL once with OpenFreeMap dark vector tiles (+ automatic GSI fallback)
  useEffect(() => {
    const container = containerRef.current;
    if (!container || mapRef.current) return;

    const abortController = new AbortController();
    let disposed = false;
    let map: maplibregl.Map | null = null;

    const initMap = async () => {
      try {
        const initialStyle = await loadMapStyle('dark', 'overview', abortController.signal);
        if (disposed || !containerRef.current) return;

        styleReadyRef.current = false;
        fallbackAppliedRef.current = false;

        const instance = new maplibregl.Map({
          container: containerRef.current,
          style: initialStyle,
          center: [137.8, 36.2],
          zoom: 5.2,
          pitch: 20,
          bearing: 0,
          maxPitch: 60,
          attributionControl: false,
        });
        map = instance;

        instance.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
        instance.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');

        instance.on('style.load', () => {
          styleReadyRef.current = true;
          setStyleLoadedTick((n) => n + 1);
        });

        instance.on('move', () => {
          if (selectedSpotRef.current) {
            syncPopupPosition(selectedSpotRef.current);
          }
        });

        const handlePinClick = (e: maplibregl.MapLayerMouseEvent) => {
          const feats = e.features ?? [];
          if (feats.length === 0) return;
          // Prefer overnight pin if multiple overlap at the exact tap point
          const picked =
            feats.find((f) => Boolean((f.properties as Record<string, unknown> | undefined)?.isOvernight)) ??
            feats[0];
          const id = String((picked.properties as Record<string, unknown> | undefined)?.id ?? '');
          const spot = spotsByIdRef.current.get(id);
          if (!spot) return;
          setSelectedSpotId(spot.id);
          syncPopupPosition(spot);
        };

        instance.on('click', 'pinned-spots-hit', handlePinClick);
        instance.on('click', (e) => {
          if (
            instance.getLayer('pinned-spots-hit') &&
            instance.queryRenderedFeatures(e.point, { layers: ['pinned-spots-hit'] }).length > 0
          ) {
            return;
          }
          setSelectedSpotId(null);
        });

        const setPointer = () => {
          instance.getCanvas().style.cursor = 'pointer';
        };
        const clearPointer = () => {
          instance.getCanvas().style.cursor = '';
        };
        instance.on('mouseenter', 'pinned-spots-hit', setPointer);
        instance.on('mouseleave', 'pinned-spots-hit', clearPointer);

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
            instance.setStyle(buildMapBaseStyle('dark', 'overview'));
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
      map?.remove();
      mapRef.current = null;
    };
  }, [syncPopupPosition]);

  // Add/update pin layers (label-free!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const src = map.getSource('pinned-spots') as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(pinsGeo);
    } else {
      map.addSource('pinned-spots', { type: 'geojson', data: pinsGeo });
      map.addLayer({
        id: 'pinned-spots-halo',
        type: 'circle',
        source: 'pinned-spots',
        paint: {
          'circle-radius': [
            'case',
            ['get', 'isSelected'],
            17,
            ['get', 'isOvernight'],
            13.5,
            10,
          ],
          'circle-color': [
            'case',
            ['get', 'isSelected'],
            '#fbbf24',
            ['get', 'isOvernight'],
            '#fb923c',
            ['get', 'isDomestic'],
            '#2dd4bf',
            '#38bdf8',
          ],
          'circle-opacity': ['case', ['get', 'isSelected'], 0.56, ['get', 'isOvernight'], 0.44, 0.32],
          'circle-blur': 0.6,
        },
      });
      map.addLayer({
        id: 'pinned-spots-core',
        type: 'circle',
        source: 'pinned-spots',
        paint: {
          'circle-radius': [
            'case',
            ['get', 'isSelected'],
            8.2,
            ['get', 'isOvernight'],
            6.6,
            4.8,
          ],
          'circle-color': [
            'case',
            ['get', 'isSelected'],
            '#f59e0b',
            ['get', 'isOvernight'],
            '#f97316',
            ['get', 'isDomestic'],
            '#14b8a6',
            '#0284c7',
          ],
          'circle-opacity': 0.98,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': ['case', ['get', 'isSelected'], 2.5, ['get', 'isOvernight'], 2, 1.7],
        },
      });
      // Generous invisible touch target so tapping pins is effortless on mobile & desktop
      map.addLayer({
        id: 'pinned-spots-hit',
        type: 'circle',
        source: 'pinned-spots',
        paint: {
          'circle-radius': 18,
          'circle-opacity': 0,
        },
      });
    }
  }, [styleLoadedTick, pinsGeo]);

  // Fit bounds when spot list changes
  const lastFitSigRef = useRef<string>('');
  useEffect(() => {
    const map = mapRef.current;
    if (!map || styleLoadedTick === 0 || spots.length === 0) return;

    const sig = `${title}:${spots.length}:${spots[0]?.id ?? ''}:${spots[spots.length - 1]?.id ?? ''}`;
    if (lastFitSigRef.current === sig) return;
    const isFirst = lastFitSigRef.current === '';
    lastFitSigRef.current = sig;

    const b = new maplibregl.LngLatBounds();
    for (const s of spots) {
      b.extend([s.center.lng, s.center.lat]);
    }
    if (b.isEmpty()) return;

    const isNarrow = window.innerWidth < 640;
    const pad = isNarrow
      ? { top: 136, bottom: 72, left: 40, right: 40 }
      : { top: 96, bottom: 72, left: 84, right: 84 };

    const cam = map.cameraForBounds(b, { padding: pad, maxZoom: 11.2 });
    if (cam && cam.center) {
      const target = {
        center: cam.center,
        zoom: Math.max(2.2, (cam.zoom ?? 5.5) - 0.22),
        pitch: 20,
        bearing: 0,
      };
      if (isFirst) {
        map.jumpTo(target);
      } else {
        map.easeTo({ ...target, duration: 550 });
      }
    }
  }, [spots, title, styleLoadedTick]);

  const overnightCount = useMemo(() => spots.filter((s) => s.isOvernight).length, [spots]);
  const navUnit = outingNav?.unitLabel ?? '期間';

  return (
    <div
      id="pinned-spots-map-view"
      className="cinema-tab-shell"
      role="region"
      aria-label={`${title} の滞在地ピンマップ`}
    >
      <div className="cinema-stage">
        <div ref={containerRef} id="pinned-map-canvas" className="cinema-map-layer" />

        {mapError && (
          <div className="cinema-toast err" role="alert">
            <span>{mapError}</span>
          </div>
        )}

        {/* Top-Left Compact Info Pill */}
        <div id="pinned-map-hud" className="cinema-telemetry-hud pinned-map-hud">
          <div className="cinema-hud-tag">
            <MapPin size={13} aria-hidden="true" />
            <span>{title}</span>
            <span className="cinema-hud-counter tabular">{spots.length}地点</span>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: '0.7rem',
              color: '#cbd5e1',
            }}
          >
            {overnightCount > 0 && (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: '#f97316',
                    boxShadow: '0 0 6px rgba(249, 115, 22, 0.75)',
                    display: 'inline-block',
                  }}
                />
                宿泊 ({overnightCount})
              </span>
            )}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  background: '#2dd4bf',
                  boxShadow: '0 0 5px rgba(45, 212, 191, 0.7)',
                  display: 'inline-block',
                }}
              />
              滞在
            </span>
            <span style={{ opacity: 0.8 }}>ピンをタップで詳細</span>
          </div>
        </div>

        {/* Period Navigation Arrows (昔 / 最近) */}
        {outingNav && (
          <>
            <button
              id="pinned-nav-prev"
              type="button"
              className="cinema-nav-arrow prev"
              aria-label={
                outingNav.prevTitle
                  ? `前の${navUnit}（昔）: ${outingNav.prevTitle}`
                  : `これより前の${navUnit}はありません`
              }
              title={outingNav.prevTitle ? `昔へ: ${outingNav.prevTitle}` : undefined}
              disabled={!outingNav.prevTitle}
              onClick={() => {
                setSelectedSpotId(null);
                outingNav.onPrev();
              }}
            >
              <ChevronLeft size={22} aria-hidden="true" />
            </button>
            <button
              id="pinned-nav-next"
              type="button"
              className="cinema-nav-arrow next"
              aria-label={
                outingNav.nextTitle
                  ? `次の${navUnit}（最近）: ${outingNav.nextTitle}`
                  : `これより新しい${navUnit}はありません`
              }
              title={outingNav.nextTitle ? `最近へ: ${outingNav.nextTitle}` : undefined}
              disabled={!outingNav.nextTitle}
              onClick={() => {
                setSelectedSpotId(null);
                outingNav.onNext();
              }}
            >
              <ChevronRight size={22} aria-hidden="true" />
            </button>
          </>
        )}

        {/* Selected Pin Detail Callout Bubble (場所名 + 訪れた日時・滞在詳細) */}
        {selectedSpot && popupPos && (() => {
          const vw = popupPos.stageW || 390;
          const vh = popupPos.stageH || 780;
          const popupW = Math.min(300, vw - 24);
          const left = Math.max(12, Math.min(vw - popupW - 12, popupPos.x - popupW / 2));
          const minTop = vw <= 860 ? 132 : 76;
          const preferAbove = popupPos.y - 168 >= minTop;
          const top = preferAbove
            ? Math.max(minTop, popupPos.y - 164)
            : Math.min(Math.max(minTop, vh - 220), Math.max(minTop, popupPos.y + 18));

          const singlePlaceName =
            selectedSpot.placeNames.length === 1 ? selectedSpot.placeNames[0] : selectedSpot.primaryPlaceName;
          const displayStays = selectedSpot.stays.slice(0, 6);

          return (
            <div
              id="pinned-spot-popup"
              className="cinema-pin-popup"
              role="dialog"
              aria-label={`${singlePlaceName ?? selectedSpot.fullLabel} の滞在詳細`}
              style={{ left, top, width: popupW }}
            >
              <div className="cinema-pin-popup-head">
                <div className="cinema-pin-popup-title-wrap">
                  <div className="cinema-pin-popup-title">
                    <span>{singlePlaceName ?? selectedSpot.fullLabel}</span>
                    <span
                      className={`cinema-pin-popup-badge ${selectedSpot.isOvernight ? 'overnight' : 'day'}`}
                    >
                      {selectedSpot.isOvernight ? '宿泊' : '滞在'}
                    </span>
                  </div>
                  {singlePlaceName && (
                    <div className="cinema-pin-popup-sub">{selectedSpot.fullLabel}</div>
                  )}
                  <div className="cinema-pin-popup-sub tabular" style={{ marginTop: 2 }}>
                    滞在合計 {formatDurationMin(selectedSpot.durationMin)} · {selectedSpot.visitCount}回訪問
                  </div>
                </div>
                <button
                  type="button"
                  className="cinema-toast-close"
                  aria-label="吹き出しを閉じる"
                  onClick={() => setSelectedSpotId(null)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              <div className="cinema-pin-popup-stays">
                {displayStays.map((s, idx) => (
                  <div key={`${s.startMs}-${idx}`} className="cinema-pin-popup-stay-row tabular">
                    {s.placeName && s.placeName !== singlePlaceName && (
                      <span className="cinema-pin-popup-stay-place">{s.placeName}</span>
                    )}
                    <span>{formatStayWindowJP(s.startMs, s.endMs)}</span>
                    <span className="cinema-pin-popup-stay-dur">
                      滞在 {formatDurationMin(s.durationMin)}
                      {s.isOvernight ? '（宿泊）' : ''}
                    </span>
                  </div>
                ))}
                {selectedSpot.stays.length > displayStays.length && (
                  <div className="cinema-pin-popup-stay-dur" style={{ paddingLeft: 4 }}>
                    ほか {selectedSpot.stays.length - displayStays.length}件の滞在
                  </div>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
