import { ExternalLink, Map as MapIcon, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { OutingAreaSummary } from '../utils/analytics';
import { formatDurationMin } from '../utils/format';
import {
  getPrefectureMunicipalityPolygons,
  type PrefectureMunicipalityPolygon,
} from '../utils/municipalityLookup';

interface PrefectureMapModalProps {
  prefecture: string;
  visitedCount: number;
  totalCount: number;
  visitedMunicipalities: OutingAreaSummary[];
  firstVisitCodes: Set<string>;
  onJumpToOutings: (filter: { kind: 'pref'; value: string } | { kind: 'muni'; value: string }) => void;
  onClose: () => void;
}

const SVG_W = 560;
const SVG_H = 420;
const PAD = 24;

function buildProjectedPaths(
  items: PrefectureMunicipalityPolygon[],
  focusMainArea: boolean
): {
  paths: Array<{ item: PrefectureMunicipalityPolygon; d: string }>;
  hasRemoteIslands: boolean;
} {
  if (items.length === 0) return { paths: [], hasRemoteIslands: false };

  // Compute median center of the prefecture so far-flung remote islands (e.g. Ogasawara, Yaeyama)
  // don't shrink the main body of the prefecture to a tiny speck unless the user chooses "離島含む全体"
  const sortedLngs = items.map((m) => m.center.lng).sort((a, b) => a - b);
  const sortedLats = items.map((m) => m.center.lat).sort((a, b) => a - b);
  const medLng = sortedLngs[Math.floor(sortedLngs.length / 2)];
  const medLat = sortedLats[Math.floor(sortedLats.length / 2)];

  const isRemote = (m: PrefectureMunicipalityPolygon) => {
    const dLat = Math.abs(m.center.lat - medLat);
    const dLng = Math.abs(m.center.lng - medLng);
    // Hokkaido naturally spans ~5°; Tokyo/Kagoshima/Okinawa remote islands jump > 2.2° in lat from median
    if (m.prefecture === '北海道') return false;
    return dLat > 2.2 || dLng > 3.2;
  };

  const hasRemoteIslands = items.some(isRemote);
  const frameItems =
    focusMainArea && hasRemoteIslands ? items.filter((m) => !isRemote(m)) : items;
  const boundsSource = frameItems.length > 0 ? frameItems : items;

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const m of boundsSource) {
    if (m.minLng < minLng) minLng = m.minLng;
    if (m.maxLng > maxLng) maxLng = m.maxLng;
    if (m.minLat < minLat) minLat = m.minLat;
    if (m.maxLat > maxLat) maxLat = m.maxLat;
  }

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const cosLat = Math.max(0.4, Math.cos(midLatRad));
  const spanX = Math.max(1e-4, (maxLng - minLng) * cosLat);
  const spanY = Math.max(1e-4, maxLat - minLat);

  const availW = SVG_W - PAD * 2;
  const availH = SVG_H - PAD * 2;
  const scale = Math.min(availW / spanX, availH / spanY);
  const drawW = spanX * scale;
  const drawH = spanY * scale;
  const offsetX = PAD + (availW - drawW) / 2;
  const offsetY = PAD + (availH - drawH) / 2;

  const projectX = (lng: number) => offsetX + (lng - minLng) * cosLat * scale;
  const projectY = (lat: number) => offsetY + (maxLat - lat) * scale;

  const paths = boundsSource.map((item) => {
    const segs: string[] = [];
    for (const poly of item.polygons) {
      for (const ring of poly) {
        if (ring.length < 3) continue;
        let cmd = `M${projectX(ring[0][0]).toFixed(1)},${projectY(ring[0][1]).toFixed(1)}`;
        for (let i = 1; i < ring.length; i++) {
          cmd += `L${projectX(ring[i][0]).toFixed(1)},${projectY(ring[i][1]).toFixed(1)}`;
        }
        cmd += 'Z';
        segs.push(cmd);
      }
    }
    return { item, d: segs.join(' ') };
  });

  return { paths, hasRemoteIslands };
}

export function PrefectureMapModal({
  prefecture,
  visitedCount,
  totalCount,
  visitedMunicipalities,
  firstVisitCodes,
  onJumpToOutings,
  onClose,
}: PrefectureMapModalProps) {
  const [focusMainArea, setFocusMainArea] = useState(true);
  const [activeCode, setActiveCode] = useState<string | null>(null);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const polygons = useMemo(
    () => getPrefectureMunicipalityPolygons(prefecture),
    [prefecture]
  );

  const visitedByCode = useMemo(() => {
    const map = new Map<string, OutingAreaSummary>();
    for (const m of visitedMunicipalities) {
      map.set(m.code, m);
    }
    return map;
  }, [visitedMunicipalities]);

  const { paths, hasRemoteIslands } = useMemo(
    () => buildProjectedPaths(polygons, focusMainArea),
    [polygons, focusMainArea]
  );

  const activePoly = activeCode ? polygons.find((p) => p.code === activeCode) ?? null : null;
  const activeVisit = activeCode ? visitedByCode.get(activeCode) ?? null : null;
  const activeIsFirst = activeCode ? firstVisitCodes.has(activeCode) : false;

  const pctStr =
    totalCount > 0
      ? ((visitedCount / totalCount) * 100).toLocaleString('ja-JP', {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        })
      : '0.0';

  return (
    <div
      id="prefecture-map-modal"
      className="pref-map-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${prefecture} の訪問済み市区町村マップ`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="pref-map-dialog">
        <div className="pref-map-header">
          <div>
            <h3 className="pref-map-title">
              <MapIcon size={17} style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <span>{prefecture}</span>
              <span className="summary-count-pill tabular">
                {visitedCount} / {totalCount}（{pctStr}%）
              </span>
            </h3>
            <p className="pref-map-subtitle">
              地図上の市区町村をタップ／ホバーして訪問状況を確認できます
            </p>
          </div>
          <button
            id="btn-close-pref-map"
            type="button"
            className="btn-icon-subtle"
            aria-label="マップを閉じる"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="pref-map-toolbar">
          <div className="pref-map-legend">
            <span className="pref-map-legend-item">
              <span className="pref-map-swatch visited" />
              訪問済み
            </span>
            {firstVisitCodes.size > 0 && (
              <span className="pref-map-legend-item">
                <span className="pref-map-swatch first" />
                この期間の初訪問
              </span>
            )}
            <span className="pref-map-legend-item">
              <span className="pref-map-swatch unvisited" />
              未訪問
            </span>
          </div>

          {hasRemoteIslands && (
            <div className="segmented" role="tablist" aria-label="離島表示切替">
              <button
                type="button"
                role="tab"
                aria-selected={focusMainArea}
                className={`segmented-btn ${focusMainArea ? 'active' : ''}`}
                style={{ padding: '3px 9px', minHeight: 26, fontSize: '0.72rem' }}
                onClick={() => setFocusMainArea(true)}
              >
                本土拡大
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={!focusMainArea}
                className={`segmented-btn ${!focusMainArea ? 'active' : ''}`}
                style={{ padding: '3px 9px', minHeight: 26, fontSize: '0.72rem' }}
                onClick={() => setFocusMainArea(false)}
              >
                離島含む全体
              </button>
            </div>
          )}
        </div>

        {/* Crisp Interactive SVG Choropleth Map */}
        <div className="pref-map-stage">
          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            className="pref-map-svg"
            role="img"
            aria-label={`${prefecture}の市区町村地図`}
          >
            {paths.map(({ item, d }) => {
              const isVisited = visitedByCode.has(item.code);
              const isFirst = isVisited && firstVisitCodes.has(item.code);
              const isActive = activeCode === item.code;
              const cls = isFirst
                ? 'muni-poly first'
                : isVisited
                  ? 'muni-poly visited'
                  : 'muni-poly unvisited';
              return (
                <path
                  key={item.code}
                  d={d}
                  className={`${cls} ${isActive ? 'active' : ''}`}
                  onMouseEnter={() => setActiveCode(item.code)}
                  onClick={() => setActiveCode(item.code)}
                >
                  <title>
                    {item.municipality}（{isVisited ? '訪問済み' : '未訪問'}）
                  </title>
                </path>
              );
            })}
          </svg>

          {/* Selected / hovered municipality info strip */}
          <div className="pref-map-info-bar">
            {activePoly || activeVisit ? (
              <>
                <div className="pref-map-info-main">
                  <strong>{activePoly?.municipality ?? activeVisit?.municipality}</strong>
                  {activeVisit ? (
                    <span className="pref-map-info-status visited tabular">
                      {activeIsFirst && <span className="first-badge">初</span>}
                      訪問 {activeVisit.outingCount}回 · 滞在 {formatDurationMin(activeVisit.durationMin)}
                    </span>
                  ) : (
                    <span className="pref-map-info-status unvisited">未訪問</span>
                  )}
                </div>
                {activeVisit && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      onClose();
                      onJumpToOutings({ kind: 'muni', value: activeVisit.code });
                    }}
                  >
                    <ExternalLink size={12} aria-hidden="true" />
                    お出かけを見る
                  </button>
                )}
              </>
            ) : (
              <span className="pref-map-info-placeholder">
                市区町村をタップすると詳細が表示されます
              </span>
            )}
          </div>
        </div>

        {/* Visited Municipalities List */}
        {visitedMunicipalities.length > 0 && (
          <div className="pref-map-visited-wrap">
            <div className="pref-map-visited-label">
              訪問済みの市区町村（{visitedMunicipalities.length}）
            </div>
            <div className="first-visit-muni-list pref-map-visited-chips">
              {visitedMunicipalities.map((m) => {
                const isFirst = firstVisitCodes.has(m.code);
                const isActive = activeCode === m.code;
                return (
                  <button
                    key={m.code}
                    type="button"
                    className={`first-visit-muni-chip ${isFirst ? 'is-first' : ''} ${isActive ? 'selected-ring' : ''}`}
                    onClick={() => setActiveCode(m.code)}
                  >
                    {isFirst && <span className="first-badge">初</span>}
                    <span>{m.municipality}</span>
                    <span className="first-visit-chip-date tabular">{m.outingCount}回</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="pref-map-footer">
          {visitedCount > 0 && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                onClose();
                onJumpToOutings({ kind: 'pref', value: prefecture });
              }}
            >
              <ExternalLink size={13} aria-hidden="true" />
              {prefecture}のお出かけ一覧を見る
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            閉じる
          </button>
        </div>
      </div>
    </div>
  );
}
