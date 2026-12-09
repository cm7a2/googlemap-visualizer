import {
  Building2,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  EyeOff,
  Globe,
  MapPin,
  Moon,
  Play,
} from 'lucide-react';
import { useState } from 'react';
import type { DetectedTrip, OutingAreaFilter } from '../types/timeline';
import {
  getVisitPlaceKey,
  type OutingAreaSummary,
  type OutingPlaceSummary,
  type OutingPrefectureSummary,
} from '../utils/analytics';
import {
  formatDateJP,
  formatDateRangeJP,
  formatDurationMin,
  formatTimeHM,
  formatTripDurationBadge,
} from '../utils/format';

interface OutingListProps {
  trips: DetectedTrip[];
  filteredTrips: DetectedTrip[];
  prefectures: OutingPrefectureSummary[];
  overseasCountries: OutingPrefectureSummary[];
  municipalities: OutingAreaSummary[];
  places: OutingPlaceSummary[];
  customNames?: Record<string, string>;
  thresholdKm: number;
  selectedTripId: string | null;
  areaFilter: OutingAreaFilter | null;
  overnightOnly: boolean;
  overnightTripCount: number;
  onToggleOvernightOnly: () => void;
  onSelectTrip: (trip: DetectedTrip) => void;
  onChangeAreaFilter: (next: OutingAreaFilter | null) => void;
  onExcludeArea: (code: string, label: string) => void;
}

export function OutingList({
  trips,
  filteredTrips,
  prefectures,
  overseasCountries,
  municipalities,
  places,
  customNames,
  thresholdKm,
  selectedTripId,
  areaFilter,
  overnightOnly,
  overnightTripCount,
  onToggleOvernightOnly,
  onSelectTrip,
  onChangeAreaFilter,
  onExcludeArea,
}: OutingListProps) {
  const [areaMode, setAreaMode] = useState<'pref' | 'muni' | 'place'>(() =>
    areaFilter?.kind === 'place'
      ? 'place'
      : areaFilter?.kind === 'muni'
        ? 'muni'
        : 'pref'
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const effectiveAreaMode = areaMode === 'place' && places.length === 0 ? 'pref' : areaMode;

  return (
    <section className="outing-list-panel outing-list-page" aria-label="おでかけ先一覧">
      {/* Area Grouping Filter (都道府県 / 市区町村 / 場所名) + 宿泊のみ */}
      <div className="outing-area-filter">
        <div className="outing-panel-head">
          <strong style={{ fontSize: '0.96rem' }}>
            おでかけ先 ({filteredTrips.length}件)
          </strong>
          <div className="segmented" role="tablist" aria-label="エリア集計単位">
            <button
              id="area-filter-mode-pref"
              type="button"
              role="tab"
              aria-selected={effectiveAreaMode === 'pref'}
              className={`segmented-btn ${effectiveAreaMode === 'pref' ? 'active' : ''}`}
              style={{ padding: '3px 9px', minHeight: 26, fontSize: '0.74rem' }}
              onClick={() => setAreaMode('pref')}
            >
              都道府県 ({prefectures.length + overseasCountries.length})
            </button>
            <button
              id="area-filter-mode-muni"
              type="button"
              role="tab"
              aria-selected={effectiveAreaMode === 'muni'}
              className={`segmented-btn ${effectiveAreaMode === 'muni' ? 'active' : ''}`}
              style={{ padding: '3px 9px', minHeight: 26, fontSize: '0.74rem' }}
              onClick={() => setAreaMode('muni')}
            >
              市区町村 ({municipalities.length})
            </button>
            {places.length > 0 && (
              <button
                id="area-filter-mode-place"
                type="button"
                role="tab"
                aria-selected={effectiveAreaMode === 'place'}
                className={`segmented-btn ${effectiveAreaMode === 'place' ? 'active' : ''}`}
                style={{ padding: '3px 9px', minHeight: 26, fontSize: '0.74rem' }}
                onClick={() => setAreaMode('place')}
              >
                場所名 ({places.length})
              </button>
            )}
          </div>
        </div>

        <div className="pref-board outing-chip-scroll">
          <button
            type="button"
            className={`pref-chip ${areaFilter === null ? 'active' : ''}`}
            onClick={() => onChangeAreaFilter(null)}
          >
            すべて ({trips.length})
          </button>

          {effectiveAreaMode === 'pref' ? (
            <>
              {prefectures.map((p) => {
                const isActive = areaFilter?.kind === 'pref' && areaFilter.value === p.prefecture;
                return (
                  <button
                    key={p.prefecture}
                    type="button"
                    className={`pref-chip visited ${isActive ? 'active' : ''}`}
                    onClick={() =>
                      onChangeAreaFilter(isActive ? null : { kind: 'pref', value: p.prefecture })
                    }
                  >
                    {p.prefecture}
                    <span className="chip-count tabular">{p.outingCount}</span>
                  </button>
                );
              })}
              {overseasCountries.map((c) => {
                const isActive = areaFilter?.kind === 'pref' && areaFilter.value === c.country;
                return (
                  <button
                    key={c.country}
                    type="button"
                    className={`pref-chip visited ${isActive ? 'active' : ''}`}
                    style={
                      isActive
                        ? undefined
                        : { background: '#e0f2fe', borderColor: '#bae6fd', color: '#0369a1' }
                    }
                    onClick={() =>
                      onChangeAreaFilter(isActive ? null : { kind: 'pref', value: c.country })
                    }
                  >
                    <Globe size={11} style={{ marginRight: 3, verticalAlign: '-1px' }} aria-hidden="true" />
                    {c.country}
                    <span className="chip-count tabular">{c.outingCount}</span>
                  </button>
                );
              })}
            </>
          ) : effectiveAreaMode === 'muni' ? (
            municipalities.map((m) => {
              const isActive = areaFilter?.kind === 'muni' && areaFilter.value === m.code;
              return (
                <button
                  key={m.code}
                  type="button"
                  className={`pref-chip visited ${isActive ? 'active' : ''}`}
                  onClick={() =>
                    onChangeAreaFilter(isActive ? null : { kind: 'muni', value: m.code })
                  }
                >
                  {m.fullLabel}
                  <span className="chip-count tabular">{m.outingCount}</span>
                </button>
              );
            })
          ) : (
            places.map((p) => {
              const isActive = areaFilter?.kind === 'place' && areaFilter.value === p.key;
              return (
                <button
                  key={p.key}
                  type="button"
                  className={`pref-chip visited ${isActive ? 'active' : ''}`}
                  title={`${p.placeName}（${p.areaLabel}）`}
                  onClick={() =>
                    onChangeAreaFilter(
                      isActive ? null : { kind: 'place', value: p.key, label: p.placeName }
                    )
                  }
                >
                  <Building2
                    size={11}
                    style={{ marginRight: 3, verticalAlign: '-1px' }}
                    aria-hidden="true"
                  />
                  {p.placeName}
                  <span className="chip-count tabular">{p.outingCount}</span>
                </button>
              );
            })
          )}
        </div>

        <div className="work-exclude-bar" role="group" aria-label="おでかけフィルタ">
          <button
            id="toggle-overnight-only"
            type="button"
            role="switch"
            aria-checked={overnightOnly}
            className={`privacy-toggle-chip overnight-filter-chip ${overnightOnly ? 'active' : ''}`}
            title="宿泊を伴うおでかけのみを表示します"
            onClick={onToggleOvernightOnly}
          >
            <Moon size={12} aria-hidden="true" />
            <span className="tabular">宿泊のみ ({overnightTripCount})</span>
            <span className="toggle-track" aria-hidden="true">
              <span className="toggle-thumb" />
            </span>
          </button>
        </div>
      </div>

      {/* Outing Cards List */}
      <div className="outing-cards-scroll">
        {filteredTrips.length === 0 ? (
          <div className="empty-state" style={{ padding: '32px 16px' }}>
            この条件に該当するおでかけ記録が見つかりませんでした。
            <br />
            {overnightOnly
              ? '「宿泊のみ」フィルタを解除するか、期間を変更してみてください。'
              : `設定タブで判定距離（現在 ${thresholdKm}km+）を変更するか、期間を変更してみてください。`}
          </div>
        ) : (
          <div className="outing-cards-grid">
            {filteredTrips.map((trip) => {
              const isSelected = selectedTripId === trip.id;
              const isExpanded = expandedId === trip.id;
              const isOvernight =
                trip.nights > 0 || trip.municipalities.some((m) => m.isOvernight);
              const namedSpots = Array.from(
                new Set(
                  trip.visits
                    .filter((v) => v.semanticType !== 'home')
                    .map((v) => customNames?.[getVisitPlaceKey(v)]?.trim() || v.placeName?.trim() || '')
                    .filter((name) => name.length > 0)
                )
              );
              return (
                <article
                  key={trip.id}
                  id={`outing-card-${trip.id}`}
                  className={`outing-card ${isSelected ? 'selected' : ''}`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    className="outing-card-trigger"
                    aria-pressed={isSelected}
                    onClick={() => onSelectTrip(trip)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectTrip(trip);
                      }
                    }}
                  >
                    <div className="outing-card-head">
                      <div className="trip-date-row">
                        <span className="trip-date tabular">
                          {formatDateRangeJP(trip.startDate, trip.endDate)}
                        </span>
                        <span className={`trip-badge ${isOvernight ? 'overnight' : ''}`}>
                          {formatTripDurationBadge(trip.days, trip.nights)}
                        </span>
                        {trip.isInternational && (
                          <span className="trip-badge intl">海外</span>
                        )}
                      </div>

                      <span className={`outing-play-pill ${isSelected ? 'playing' : ''}`}>
                        <Play size={11} aria-hidden="true" />
                        {isSelected ? '軌跡を表示中' : '軌跡を見る'}
                      </span>
                    </div>

                    <h3 className="outing-card-title">{trip.title}</h3>

                    <div className="outing-card-metrics tabular">
                      <span>
                        <Compass size={13} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                        自宅から {Math.round(trip.maxDistanceFromHomeKm).toLocaleString('ja-JP')}km
                      </span>
                      <span>
                        <Clock size={13} style={{ color: 'var(--warm-accent)' }} aria-hidden="true" />
                        滞在 {formatDurationMin(trip.totalStayDurationMin)}
                      </span>
                      <span>
                        <MapPin size={13} style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />
                        {trip.municipalities.length}市区町村
                      </span>
                    </div>

                    {/* Grouped 都道府県・市区町村 pills with stay duration */}
                    <div className="outing-muni-pills">
                      {trip.municipalities.slice(0, 4).map((m) => (
                        <span key={m.code} className="outing-muni-pill tabular">
                          {m.fullLabel}
                          <small>{formatDurationMin(m.durationMin)}</small>
                        </span>
                      ))}
                      {trip.municipalities.length > 4 && (
                        <span className="outing-muni-pill muted">
                          +{trip.municipalities.length - 4}エリア
                        </span>
                      )}
                    </div>

                    {namedSpots.length > 0 && (
                      <div className="outing-place-pills">
                        {namedSpots.slice(0, 3).map((spot) => (
                          <span key={spot} className="outing-place-pill">
                            <Building2 size={10} aria-hidden="true" />
                            {spot}
                          </span>
                        ))}
                        {namedSpots.length > 3 && (
                          <span className="outing-place-pill muted">
                            +{namedSpots.length - 3}スポット
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Secondary expandable itinerary drawer */}
                  <div className="outing-card-footer-bar">
                    <button
                      type="button"
                      className="outing-expand-btn"
                      aria-expanded={isExpanded}
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedId(isExpanded ? null : trip.id);
                      }}
                    >
                      <span>滞在エリア・行程の詳細</span>
                      {isExpanded ? (
                        <ChevronUp size={14} aria-hidden="true" />
                      ) : (
                        <ChevronDown size={14} aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  {isExpanded && (
                    <div className="trip-itinerary outing-itinerary">
                      {trip.municipalities.length > 0 && (
                        <div className="outing-muni-breakdown">
                          <div className="day-block-title">訪れた市区町村（滞在時間）</div>
                          {trip.municipalities.map((m) => (
                            <div key={m.code} className="outing-muni-row tabular">
                              <span>{m.fullLabel}</span>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <strong>{formatDurationMin(m.durationMin)}</strong>
                                <span style={{ color: 'var(--ink-muted)' }}>
                                  （{m.visitCount}回）
                                </span>
                                <button
                                  type="button"
                                  className="exclude-muni-btn"
                                  title={`${m.fullLabel}を職場・通勤先としておでかけ一覧から除外`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onExcludeArea(m.code, m.fullLabel);
                                  }}
                                >
                                  <EyeOff size={11} aria-hidden="true" />
                                  除外
                                </button>
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {trip.schedule.map((day, idx) => (
                        <div key={day.date}>
                          <div className="day-block-title tabular">
                            Day {idx + 1} — {formatDateJP(day.date)}
                          </div>
                          <div className="day-timeline">
                            {day.items
                              .filter((item) => item.type === 'visit')
                              .map((item, i) => (
                                <div key={`${day.date}-${i}`} className="day-item visit">
                                  <span className="day-item-time mono">
                                    {formatTimeHM(item.startMs)}–{formatTimeHM(item.endMs)}
                                  </span>
                                  <strong style={{ fontWeight: 600 }}>{item.title}</strong>
                                  <span
                                    style={{ color: 'var(--ink-muted)', marginLeft: 8 }}
                                    className="tabular"
                                  >
                                    {formatDurationMin(item.durationMin)}
                                  </span>
                                </div>
                              ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
