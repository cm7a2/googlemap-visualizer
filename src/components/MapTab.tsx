import L from 'leaflet';
import {
  Check,
  ExternalLink,
  Flame,
  Layers,
  Loader2,
  MapPin,
  Route,
  Shield,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  TRANSPORT_META,
  type ActivityRecord,
  type AggregatedPlace,
  type DetectedTrip,
  type TimelineAnalytics,
} from '../types/timeline';
import {
  buildGoogleMapsLink,
  formatDateJP,
  formatDateRangeJP,
  formatDistanceKm,
  formatDurationMin,
} from '../utils/format';
import {
  isSafeToQueryOsm,
  type SpotLookupInput,
  type SpotLookupResult,
} from '../utils/overpass';

export type MapFocusTarget =
  | { kind: 'trip'; trip: DetectedTrip }
  | { kind: 'activity'; activity: ActivityRecord }
  | null;

interface MapTabProps {
  analytics: TimelineAnalytics;
  tripThresholdKm: number;
  focusTarget: MapFocusTarget;
  onClearFocus: () => void;
  onSavePlaceName: (placeId: string, name: string) => void;
  onLookupSpots: (
    spots: SpotLookupInput[],
    allowNominatimFallback?: boolean,
    onProgress?: (done: number, total: number) => void
  ) => Promise<SpotLookupResult>;
}

type PlaceCategoryFilter = 'all' | 'travel' | 'outing';
type SpotSortBy = 'visits' | 'duration';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function MapTab({
  analytics,
  tripThresholdKm,
  focusTarget,
  onClearFocus,
  onSavePlaceName,
  onLookupSpots,
}: MapTabProps) {
  const mapDivRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const overlaysRef = useRef<L.LayerGroup | null>(null);
  const markerByIdRef = useRef<Map<string, L.CircleMarker>>(new Map());

  const [showPins, setShowPins] = useState(true);
  const [showHeat, setShowHeat] = useState(false);
  const [showRoutes, setShowRoutes] = useState(true);
  const [tileStyle, setTileStyle] = useState<'osm' | 'pale'>('osm');
  const [category, setCategory] = useState<PlaceCategoryFilter>('all');
  const [sortBy, setSortBy] = useState<SpotSortBy>('visits');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState<{ placeId: string; value: string } | null>(null);
  const [isLookingUpSingle, setIsLookingUpSingle] = useState(false);
  const [batchStatus, setBatchStatus] = useState<{
    loading: boolean;
    message: string | null;
    isError?: boolean;
  }>({ loading: false, message: null });

  // Filtered places for map & ranked list
  const visiblePlaces = useMemo(() => {
    let list = analytics.places;

    if (focusTarget?.kind === 'trip') {
      const tripVisitIds = new Set(focusTarget.trip.visits.map((v) => v.id));
      list = list.filter((p) => p.visits.some((v) => tripVisitIds.has(v.id)));
    } else if (category === 'travel') {
      list = list.filter(
        (p) =>
          p.semanticType !== 'home' &&
          p.distanceFromHomeKm !== null &&
          p.distanceFromHomeKm >= tripThresholdKm
      );
    } else if (category === 'outing') {
      list = list.filter((p) => p.semanticType !== 'home' && p.semanticType !== 'work');
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (p) =>
          p.displayName.toLowerCase().includes(q) ||
          p.areaLabel.toLowerCase().includes(q) ||
          p.prefecture.toLowerCase().includes(q)
      );
    }

    const sorted = [...list];
    if (sortBy === 'duration') {
      sorted.sort((a, b) => b.totalDurationMin - a.totalDurationMin || b.visitCount - a.visitCount);
    } else {
      sorted.sort((a, b) => b.visitCount - a.visitCount || b.totalDurationMin - a.totalDurationMin);
    }
    return sorted;
  }, [analytics.places, focusTarget, category, tripThresholdKm, searchQuery, sortBy]);

  const selectedPlace: AggregatedPlace | null = useMemo(() => {
    if (!selectedPlaceId) return null;
    return analytics.places.find((p) => p.id === selectedPlaceId) ?? null;
  }, [analytics.places, selectedPlaceId]);

  const editingName =
    selectedPlace && editingDraft?.placeId === selectedPlace.id
      ? editingDraft.value
      : (selectedPlace?.customName ?? '');

  // Initialize Leaflet map once
  useEffect(() => {
    if (!mapDivRef.current || mapRef.current) return;

    const map = L.map(mapDivRef.current, {
      center: [35.6812, 139.7671],
      zoom: 11,
      preferCanvas: true,
      zoomControl: true,
    });

    const overlays = L.layerGroup().addTo(map);
    mapRef.current = map;
    overlaysRef.current = overlays;

    const timer = window.setTimeout(() => map.invalidateSize(), 180);

    return () => {
      window.clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      overlaysRef.current = null;
    };
  }, []);

  // Switch basemap tiles (always keyless OpenStreetMap; 'pale' applies a calm cartographic CSS filter)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!tileLayerRef.current) {
      tileLayerRef.current = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
        maxZoom: 19,
      }).addTo(map);
    }

    const tilePane = map.getPane('tilePane');
    if (tilePane) {
      tilePane.style.filter =
        tileStyle === 'pale' ? 'saturate(0.32) brightness(1.04) contrast(0.95)' : 'none';
    }
  }, [tileStyle]);

  // Render overlays (routes, heat density, pins) and fit bounds
  useEffect(() => {
    const map = mapRef.current;
    const overlays = overlaysRef.current;
    if (!map || !overlays) return;

    overlays.clearLayers();
    markerByIdRef.current.clear();

    const boundsPoints: L.LatLngExpression[] = [];

    // 1. Routes layer
    const shouldRenderRoutes = showRoutes || focusTarget !== null;
    if (shouldRenderRoutes) {
      let activitiesToDraw: ActivityRecord[] = analytics.activities;
      if (focusTarget?.kind === 'trip') {
        activitiesToDraw = focusTarget.trip.activities;
      } else if (focusTarget?.kind === 'activity') {
        activitiesToDraw = [focusTarget.activity];
      } else if (activitiesToDraw.length > 900) {
        // Keep mobile canvas smooth on multi-year All-Time views by sampling long moves first
        const step = Math.ceil(activitiesToDraw.length / 900);
        activitiesToDraw = activitiesToDraw.filter(
          (a, idx) => a.distanceMeters >= 5000 || idx % step === 0
        );
      }

      for (const act of activitiesToDraw) {
        const pts: L.LatLngExpression[] = [];
        if (act.waypoints && act.waypoints.length >= 2) {
          for (const wp of act.waypoints) pts.push([wp.lat, wp.lng]);
        } else if (act.start && act.end) {
          pts.push([act.start.lat, act.start.lng], [act.end.lat, act.end.lng]);
        }
        if (pts.length < 2) continue;

        const meta = TRANSPORT_META[act.mode];
        const isFlight = act.mode === 'flight';
        const line = L.polyline(pts, {
          color: meta.color,
          weight: focusTarget ? 3.5 : isFlight ? 1.8 : 2.2,
          opacity: focusTarget ? 0.85 : isFlight ? 0.55 : 0.45,
          dashArray: isFlight ? '6 6' : undefined,
        });

        line.bindPopup(
          `<div><strong>${escapeHtml(meta.label)}</strong><br/>` +
            `${escapeHtml(formatDateJP(act.localDate))}<br/>` +
            `距離: ${escapeHtml(formatDistanceKm(act.distanceMeters / 1000))} / 時間: ${escapeHtml(formatDurationMin(act.durationMin))}</div>`
        );
        line.addTo(overlays);

        if (focusTarget) {
          boundsPoints.push(...pts);
        }
      }

      // Draw fine-grained timelinePath trajectories when not too numerous
      if (!focusTarget && analytics.paths.length > 0 && analytics.paths.length <= 400) {
        for (const seg of analytics.paths) {
          if (seg.points.length < 2) continue;
          const pts = seg.points.map((p): L.LatLngExpression => [p.lat, p.lng]);
          L.polyline(pts, {
            color: '#0f766e',
            weight: 2,
            opacity: 0.35,
          }).addTo(overlays);
        }
      }
    }

    // 2. Heat / Stay Density Layer
    if (showHeat) {
      const maxDur = Math.max(...visiblePlaces.map((p) => p.totalDurationMin), 60);
      for (const place of visiblePlaces) {
        const intensity = Math.sqrt(Math.max(place.totalDurationMin, 15) / maxDur);
        L.circleMarker([place.lat, place.lng], {
          radius: 14 + intensity * 26,
          fillColor: '#c85a32',
          fillOpacity: 0.14 + intensity * 0.24,
          stroke: false,
          interactive: false,
        }).addTo(overlays);
      }
    }

    // 3. Stayed Spots Pins
    if (showPins || focusTarget?.kind === 'trip') {
      const placesToDraw =
        visiblePlaces.length > 1500 ? visiblePlaces.slice(0, 1500) : visiblePlaces;

      for (const place of placesToDraw) {
        const isTripSpot =
          place.semanticType !== 'home' &&
          place.distanceFromHomeKm !== null &&
          place.distanceFromHomeKm >= tripThresholdKm;

        let fillColor = '#0d9488';
        if (place.semanticType === 'home') fillColor = '#0f766e';
        else if (place.semanticType === 'work') fillColor = '#2563eb';
        else if (isTripSpot) fillColor = '#c85a32';

        const radius = Math.min(15, 5.5 + Math.log2(place.visitCount + 1) * 2.1);

        const marker = L.circleMarker([place.lat, place.lng], {
          radius,
          fillColor,
          color: '#ffffff',
          weight: 2,
          opacity: 1,
          fillOpacity: 0.9,
        });

        const mapsUrl = buildGoogleMapsLink(place.lat, place.lng, place.placeId);
        const distLine =
          place.distanceFromHomeKm !== null && place.semanticType !== 'home'
            ? `<div style="color:#64748b;font-size:12px;">自宅から約 ${escapeHtml(formatDistanceKm(place.distanceFromHomeKm))}</div>`
            : '';

        marker.bindPopup(
          `<div style="min-width:185px;">
            <div style="font-weight:700;font-size:14px;color:#16202c;margin-bottom:2px;">${escapeHtml(place.displayName)}</div>
            <div style="color:#515e6e;font-size:12px;margin-bottom:6px;">${escapeHtml(place.areaLabel)}</div>
            <div style="font-size:12px;margin-bottom:4px;">
              滞在 <strong>${place.visitCount}回</strong> · 計 <strong>${escapeHtml(formatDurationMin(place.totalDurationMin))}</strong>
            </div>
            <div style="color:#64748b;font-size:11px;margin-bottom:4px;">
              ${escapeHtml(formatDateRangeJP(place.firstVisitDate, place.lastVisitDate))}
            </div>
            ${distLine}
            <div style="margin-top:8px;">
              <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="color:#0f766e;font-weight:600;text-decoration:none;font-size:12px;">
                Googleマップで確認 ↗
              </a>
            </div>
          </div>`
        );

        marker.on('click', () => {
          setSelectedPlaceId(place.id);
        });

        marker.addTo(overlays);
        markerByIdRef.current.set(place.id, marker);
        boundsPoints.push([place.lat, place.lng]);
      }
    }

    // Fit map bounds gracefully
    if (boundsPoints.length > 0) {
      const bounds = L.latLngBounds(boundsPoints);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: focusTarget ? 14 : 13 });
      }
    }
  }, [
    analytics.activities,
    analytics.paths,
    visiblePlaces,
    showPins,
    showHeat,
    showRoutes,
    focusTarget,
    tripThresholdKm,
  ]);

  const handleSelectSpot = (place: AggregatedPlace) => {
    setSelectedPlaceId(place.id);
    const map = mapRef.current;
    if (map) {
      map.flyTo([place.lat, place.lng], Math.max(map.getZoom(), 13), { duration: 0.55 });
      const marker = markerByIdRef.current.get(place.id);
      if (marker) {
        marker.openPopup();
      }
    }
  };

  return (
    <div className="map-layout">
      {/* Main Interactive Map Stage */}
      <section className="map-stage" aria-label="滞在場所マップ">
        <div className="map-toolbar">
          <div className="chip-group" role="group" aria-label="マップ表示レイヤー">
            <button
              id="map-toggle-pins"
              type="button"
              className={`filter-chip ${showPins ? 'active' : ''}`}
              onClick={() => setShowPins((v) => !v)}
            >
              <MapPin size={14} aria-hidden="true" />
              滞在ピン
            </button>
            <button
              id="map-toggle-heat"
              type="button"
              className={`filter-chip ${showHeat ? 'active' : ''}`}
              onClick={() => setShowHeat((v) => !v)}
            >
              <Flame size={14} aria-hidden="true" />
              滞在密度
            </button>
            <button
              id="map-toggle-routes"
              type="button"
              className={`filter-chip ${showRoutes ? 'active' : ''}`}
              onClick={() => setShowRoutes((v) => !v)}
            >
              <Route size={14} aria-hidden="true" />
              移動ルート
            </button>
          </div>

          <div className="chip-group">
            {!focusTarget && (
              <>
                <button
                  type="button"
                  className={`filter-chip ${category === 'all' ? 'active' : ''}`}
                  onClick={() => setCategory('all')}
                >
                  すべて
                </button>
                <button
                  type="button"
                  className={`filter-chip ${category === 'travel' ? 'active' : ''}`}
                  onClick={() => setCategory('travel')}
                >
                  旅行先のみ
                </button>
                <button
                  type="button"
                  className={`filter-chip ${category === 'outing' ? 'active' : ''}`}
                  onClick={() => setCategory('outing')}
                >
                  自宅・職場を除く
                </button>
              </>
            )}
            <button
              type="button"
              className="filter-chip"
              title="背景地図のトーンを切り替え"
              onClick={() => setTileStyle((t) => (t === 'osm' ? 'pale' : 'osm'))}
            >
              <Layers size={14} aria-hidden="true" />
              {tileStyle === 'osm' ? '標準地図' : '淡色地図'}
            </button>
          </div>
        </div>

        {focusTarget && (
          <div className="focus-banner">
            <span>
              {focusTarget.kind === 'trip'
                ? `旅行フォーカス中: ${focusTarget.trip.title}（${formatDateRangeJP(focusTarget.trip.startDate, focusTarget.trip.endDate)}）`
                : `移動ルート表示中: ${formatDateJP(focusTarget.activity.localDate)} · ${TRANSPORT_META[focusTarget.activity.mode].label}（${formatDistanceKm(focusTarget.activity.distanceMeters / 1000)}）`}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onClearFocus}
            >
              <X size={14} aria-hidden="true" />
              解除
            </button>
          </div>
        )}

        <div ref={mapDivRef} id="timeline-leaflet-map" className="leaflet-container-box" />

        {/* Selected Spot Local Label Editor + Overpass Lookup */}
        {selectedPlace ? (
          <div className="spot-detail-bar">
            <div style={{ minWidth: 160 }}>
              <div style={{ fontSize: '0.86rem', fontWeight: 700 }}>{selectedPlace.displayName}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--ink-muted)' }} className="tabular">
                滞在 {selectedPlace.visitCount}回 · 計 {formatDurationMin(selectedPlace.totalDurationMin)}
                {selectedPlace.osmName && !selectedPlace.customName ? ' · OSM取得済' : ''}
              </div>
            </div>
            <form
              className="nickname-form"
              onSubmit={(e) => {
                e.preventDefault();
                onSavePlaceName(selectedPlace.id, editingName.trim());
                setEditingDraft(null);
              }}
            >
              <Tag size={15} style={{ color: 'var(--ink-muted)', flexShrink: 0 }} aria-hidden="true" />
              <input
                type="text"
                className="search-input"
                style={{ height: 32 }}
                placeholder="メモ名を付ける（端末内のみ保存）"
                value={editingName}
                onChange={(e) =>
                  setEditingDraft({ placeId: selectedPlace.id, value: e.target.value })
                }
              />
              <button type="submit" className="btn btn-primary btn-sm">
                <Check size={14} aria-hidden="true" />
                保存
              </button>
            </form>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              {isSafeToQueryOsm(
                {
                  key: selectedPlace.id,
                  lat: selectedPlace.lat,
                  lng: selectedPlace.lng,
                  semanticType: selectedPlace.semanticType,
                },
                analytics.homeBase
              ) ? (
                <button
                  id="btn-lookup-single-spot"
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={isLookingUpSingle || batchStatus.loading}
                  title="OpenStreetMap Overpass APIで周辺の施設名・PA名を取得します"
                  onClick={async () => {
                    setIsLookingUpSingle(true);
                    setBatchStatus({ loading: false, message: null });
                    try {
                      const res = await onLookupSpots(
                        [
                          {
                            key: selectedPlace.id,
                            lat: selectedPlace.lat,
                            lng: selectedPlace.lng,
                            semanticType: selectedPlace.semanticType,
                          },
                        ],
                        true
                      );
                      const resolvedName = res.resolved[selectedPlace.id];
                      setBatchStatus({
                        loading: false,
                        message: resolvedName
                          ? `「${resolvedName}」を取得しました（端末にキャッシュ保存）`
                          : '周辺に該当するOSM施設名が見つかりませんでした',
                      });
                    } catch (err) {
                      setBatchStatus({
                        loading: false,
                        isError: true,
                        message:
                          err instanceof Error
                            ? err.message
                            : 'Overpass APIの取得に失敗しました',
                      });
                    } finally {
                      setIsLookingUpSingle(false);
                    }
                  }}
                >
                  {isLookingUpSingle ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : (
                    <Sparkles size={14} aria-hidden="true" />
                  )}
                  施設名を取得
                </button>
              ) : (
                <span
                  className="privacy-chip"
                  style={{ fontSize: '0.73rem' }}
                  title="プライバシー保護のため自宅・職場の座標は外部APIへ送信しません"
                >
                  <Shield size={12} aria-hidden="true" />
                  自宅・職場は送信除外
                </span>
              )}

              <a
                href={buildGoogleMapsLink(selectedPlace.lat, selectedPlace.lng, selectedPlace.placeId)}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-secondary btn-sm"
                style={{ textDecoration: 'none' }}
              >
                Googleマップ
                <ExternalLink size={13} aria-hidden="true" />
              </a>
            </div>
          </div>
        ) : (
          <div
            className="spot-detail-bar"
            style={{ fontSize: '0.77rem', color: 'var(--ink-muted)' }}
          >
            <span>
              <span style={{ color: '#0f766e', fontWeight: 700 }}>●</span> 自宅{' '}
              <span style={{ color: '#2563eb', fontWeight: 700, marginLeft: 8 }}>●</span> 職場{' '}
              <span style={{ color: '#c85a32', fontWeight: 700, marginLeft: 8 }}>●</span> 旅行先（自宅から{tripThresholdKm}km以上）{' '}
              <span style={{ color: '#0d9488', fontWeight: 700, marginLeft: 8 }}>●</span> 通常スポット
            </span>
            <span>ピンをタップすると詳細表示・施設名取得・メモ登録ができます</span>
          </div>
        )}
      </section>

      {/* Ranked Stayed Spots Drawer / Side Panel */}
      <aside className="spots-panel" aria-label="滞在スポット一覧">
        <div className="spots-panel-head">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <strong style={{ fontSize: '0.94rem' }}>
              滞在スポット ({visiblePlaces.length.toLocaleString('ja-JP')})
            </strong>
            <div className="segmented">
              <button
                type="button"
                className={`segmented-btn ${sortBy === 'visits' ? 'active' : ''}`}
                style={{ padding: '3px 9px', minHeight: 26, fontSize: '0.75rem' }}
                onClick={() => setSortBy('visits')}
              >
                回数順
              </button>
              <button
                type="button"
                className={`segmented-btn ${sortBy === 'duration' ? 'active' : ''}`}
                style={{ padding: '3px 9px', minHeight: 26, fontSize: '0.75rem' }}
                onClick={() => setSortBy('duration')}
              >
                時間順
              </button>
            </div>
          </div>

          <input
            id="map-spot-search"
            type="search"
            className="search-input"
            placeholder="都道府県・施設名・メモ名で絞り込み..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <button
              id="btn-lookup-batch-spots"
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ width: '100%' }}
              disabled={batchStatus.loading || isLookingUpSingle}
              onClick={async () => {
                const unresolved = visiblePlaces
                  .filter(
                    (p) =>
                      !p.customName &&
                      !p.osmName &&
                      isSafeToQueryOsm(
                        {
                          key: p.id,
                          lat: p.lat,
                          lng: p.lng,
                          semanticType: p.semanticType,
                        },
                        analytics.homeBase
                      )
                  )
                  .slice(0, 28);

                if (unresolved.length === 0) {
                  setBatchStatus({
                    loading: false,
                    message: '表示中の対象スポットはすでに取得済（または自宅・職場）です',
                  });
                  return;
                }

                setBatchStatus({
                  loading: true,
                  message: `Overpass APIで施設名を取得中 (0/${unresolved.length})...`,
                });
                try {
                  const res = await onLookupSpots(
                    unresolved.map((p) => ({
                      key: p.id,
                      lat: p.lat,
                      lng: p.lng,
                      semanticType: p.semanticType,
                    })),
                    false,
                    (done, total) => {
                      setBatchStatus({
                        loading: true,
                        message: `Overpass APIで施設名を取得中 (${done}/${total})...`,
                      });
                    }
                  );
                  setBatchStatus({
                    loading: false,
                    message: `${res.queriedCount}件中 ${res.foundCount}件の施設名を取得しました（端末にキャッシュ済）`,
                  });
                } catch (err) {
                  setBatchStatus({
                    loading: false,
                    isError: true,
                    message:
                      err instanceof Error
                        ? err.message
                        : 'Overpass APIの取得に失敗しました',
                  });
                }
              }}
            >
              {batchStatus.loading ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : (
                <Sparkles size={14} aria-hidden="true" />
              )}
              上位スポットの施設名を取得（無料OSM）
            </button>

            <div style={{ fontSize: '0.71rem', color: 'var(--ink-muted)', lineHeight: 1.35 }}>
              座標のみをOverpass APIへ送信（自宅・職場は自動除外・結果は端末にキャッシュ）
            </div>

            {batchStatus.message && (
              <div className={`osm-status-note ${batchStatus.isError ? 'error' : ''}`}>
                {batchStatus.message}
              </div>
            )}
          </div>
        </div>

        <div className="spots-list">
          {visiblePlaces.length === 0 ? (
            <div className="empty-state" style={{ padding: '28px 12px' }}>
              該当する滞在スポットがありません。
            </div>
          ) : (
            visiblePlaces.slice(0, 120).map((place) => (
              <button
                key={place.id}
                type="button"
                className={`spot-item ${selectedPlaceId === place.id ? 'selected' : ''}`}
                onClick={() => handleSelectSpot(place)}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="spot-title">{place.displayName}</div>
                  <div className="spot-meta">
                    {place.areaLabel}
                    {place.distanceFromHomeKm !== null && place.semanticType !== 'home'
                      ? ` · ${formatDistanceKm(place.distanceFromHomeKm)}`
                      : ''}
                  </div>
                </div>
                <div className="spot-stats tabular">
                  <div className="spot-count">{place.visitCount}回</div>
                  <div className="spot-dur">{formatDurationMin(place.totalDurationMin)}</div>
                </div>
              </button>
            ))
          )}
          {visiblePlaces.length > 120 && (
            <p style={{ textAlign: 'center', fontSize: '0.75rem', color: 'var(--ink-muted)', margin: '8px 0' }}>
              上位120件を表示中（検索ボックスで絞り込めます）
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}
