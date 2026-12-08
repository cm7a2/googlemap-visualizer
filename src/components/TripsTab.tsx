import {
  ChevronDown,
  ChevronUp,
  Compass,
  Globe,
  Home,
  Map as MapIcon,
  MapPin,
  Route,
} from 'lucide-react';
import { useState } from 'react';
import {
  TRANSPORT_META,
  type ActivityRecord,
  type DetectedTrip,
  type TimelineAnalytics,
} from '../types/timeline';
import {
  formatDateJP,
  formatDateRangeJP,
  formatDistanceKm,
  formatDurationMin,
  formatTimeHM,
  formatTripDurationBadge,
} from '../utils/format';
import { TransportIcon } from './TransportIcon';
import { TransportTab } from './TransportTab';

interface TripsTabProps {
  analytics: TimelineAnalytics;
  tripThresholdKm: number;
  onChangeThresholdKm: (km: number) => void;
  onViewTripOnMap: (trip: DetectedTrip) => void;
  onFocusActivityOnMap: (activity: ActivityRecord) => void;
}

export function TripsTab({
  analytics,
  tripThresholdKm,
  onChangeThresholdKm,
  onViewTripOnMap,
  onFocusActivityOnMap,
}: TripsTabProps) {
  const [subView, setSubView] = useState<'trips' | 'transport'>('trips');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedPref, setSelectedPref] = useState<string | null>(null);

  const overseasCountries = analytics.visitedCountries.filter((c) => c !== '日本');
  const filteredTrips = selectedPref
    ? analytics.trips.filter(
        (t) =>
          t.prefectures.includes(selectedPref) ||
          t.countries.includes(selectedPref)
      )
    : analytics.trips;

  const totalTripDays = analytics.trips.reduce((sum, t) => sum + t.days, 0);
  const farthestTrip = analytics.trips.reduce<DetectedTrip | null>(
    (best, t) => (!best || t.maxDistanceFromHomeKm > best.maxDistanceFromHomeKm ? t : best),
    null
  );

  return (
    <div className="section-stack">
      {/* Sub-view switcher: 旅行一覧 / 移動詳細 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div className="segmented" role="tablist" aria-label="表示切替">
          <button
            id="subtab-trips"
            type="button"
            role="tab"
            aria-selected={subView === 'trips'}
            className={`segmented-btn ${subView === 'trips' ? 'active' : ''}`}
            onClick={() => setSubView('trips')}
          >
            旅行一覧 ({analytics.trips.length})
          </button>
          <button
            id="subtab-transport"
            type="button"
            role="tab"
            aria-selected={subView === 'transport'}
            className={`segmented-btn ${subView === 'transport' ? 'active' : ''}`}
            onClick={() => setSubView('transport')}
          >
            移動手段の詳細・長距離ランキング
          </button>
        </div>

        {subView === 'trips' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.78rem', color: 'var(--ink-muted)', fontWeight: 600 }}>
              旅行判定距離:
            </span>
            <div className="segmented" role="group" aria-label="旅行判定距離のしきい値">
              {[30, 50, 100].map((km) => (
                <button
                  key={km}
                  type="button"
                  className={`segmented-btn ${tripThresholdKm === km ? 'active' : ''}`}
                  style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.77rem' }}
                  onClick={() => onChangeThresholdKm(km)}
                >
                  {km}km+
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {subView === 'transport' ? (
        <TransportTab
          analytics={analytics}
          onFocusActivityOnMap={onFocusActivityOnMap}
        />
      ) : (
        <>
          {/* Travel KPI Row */}
          <section className="kpi-grid" aria-label="旅行のサマリー">
            <div className="kpi-card">
              <span className="kpi-label">旅行回数</span>
              <div className="kpi-value-row">
                <span className="kpi-value tabular">{analytics.trips.length}</span>
                <span className="kpi-unit">回</span>
              </div>
              <span className="kpi-note tabular">
                自宅から {tripThresholdKm}km以上の滞在
              </span>
            </div>

            <div className="kpi-card">
              <span className="kpi-label">総旅行日数</span>
              <div className="kpi-value-row">
                <span className="kpi-value tabular">{totalTripDays}</span>
                <span className="kpi-unit">日</span>
              </div>
              <span className="kpi-note tabular">
                海外旅行 {analytics.trips.filter((t) => t.isInternational).length}回
              </span>
            </div>

            <div className="kpi-card">
              <span className="kpi-label">訪問都道府県</span>
              <div className="kpi-value-row">
                <span className="kpi-value tabular">{analytics.visitedPrefectures.length}</span>
                <span className="kpi-unit">/ 47</span>
              </div>
              <span className="kpi-note">
                {overseasCountries.length > 0
                  ? `海外 ${overseasCountries.length}ヶ国・地域`
                  : '国内の訪問実績'}
              </span>
            </div>

            <div className="kpi-card">
              <span className="kpi-label">最遠の旅行先</span>
              <div className="kpi-value-row">
                <span className="kpi-value tabular">
                  {farthestTrip
                    ? Math.round(farthestTrip.maxDistanceFromHomeKm).toLocaleString('ja-JP')
                    : '—'}
                </span>
                {farthestTrip && <span className="kpi-unit">km</span>}
              </div>
              <span
                className="kpi-note"
                style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
              >
                {farthestTrip ? farthestTrip.title : 'データなし'}
              </span>
            </div>
          </section>

          {/* Prefecture Filter Chips */}
          <section className="surface-card" aria-label="エリア絞り込み">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h2 className="card-title">エリアで旅行を絞り込む</h2>
                <p className="card-subtitle">
                  {analytics.homeBase ? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Home size={13} aria-hidden="true" />
                      基準拠点: {analytics.homeBase.areaLabel}（{analytics.homeBase.source}）
                    </span>
                  ) : (
                    '自宅拠点が見つからないため旅行を判定できませんでした'
                  )}
                </p>
              </div>
            </div>

            <div className="pref-board">
              <button
                type="button"
                className={`pref-chip ${selectedPref === null ? 'active' : ''}`}
                onClick={() => setSelectedPref(null)}
              >
                すべて ({analytics.trips.length})
              </button>

              {analytics.visitedPrefectures.map((pref) => (
                <button
                  key={pref}
                  type="button"
                  className={`pref-chip visited ${selectedPref === pref ? 'active' : ''}`}
                  onClick={() => setSelectedPref((curr) => (curr === pref ? null : pref))}
                >
                  {pref}
                </button>
              ))}

              {overseasCountries.map((country) => (
                <button
                  key={country}
                  type="button"
                  className={`pref-chip visited ${selectedPref === country ? 'active' : ''}`}
                  style={
                    selectedPref === country
                      ? undefined
                      : { background: '#e0f2fe', borderColor: '#bae6fd', color: '#0369a1' }
                  }
                  onClick={() => setSelectedPref((curr) => (curr === country ? null : country))}
                >
                  <Globe size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} aria-hidden="true" />
                  {country}
                </button>
              ))}
            </div>
          </section>

          {/* Trips List */}
          <section aria-label="旅行先一覧">
            {filteredTrips.length === 0 ? (
              <div className="surface-card empty-state">
                この期間・条件に該当する旅行記録は見つかりませんでした。
                <br />
                旅行判定距離（現在 {tripThresholdKm}km以上）を 30km に下げると近場の小旅行も表示されます。
              </div>
            ) : (
              <div className="trips-list">
                {filteredTrips.map((trip) => {
                  const isExpanded = expandedId === trip.id;
                  return (
                    <article key={trip.id} className="trip-card">
                      <div className="trip-card-main">
                        <div className="trip-card-top">
                          <div>
                            <div className="trip-date-row">
                              <span className="trip-date tabular">
                                {formatDateRangeJP(trip.startDate, trip.endDate)}
                              </span>
                              <span className="trip-badge">
                                {formatTripDurationBadge(trip.days, trip.nights)}
                              </span>
                              {trip.isInternational && (
                                <span className="trip-badge intl">海外</span>
                              )}
                            </div>
                            <h3 className="trip-title">{trip.title}</h3>
                          </div>

                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => onViewTripOnMap(trip)}
                            >
                              <MapIcon size={14} aria-hidden="true" />
                              地図で表示
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              aria-expanded={isExpanded}
                              onClick={() => setExpandedId(isExpanded ? null : trip.id)}
                            >
                              行程
                              {isExpanded ? (
                                <ChevronUp size={15} aria-hidden="true" />
                              ) : (
                                <ChevronDown size={15} aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div className="trip-metrics tabular">
                          <span className="trip-metric">
                            <Compass size={15} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                            自宅から最大 約{Math.round(trip.maxDistanceFromHomeKm).toLocaleString('ja-JP')} km
                          </span>
                          <span className="trip-metric">
                            <Route size={15} style={{ color: 'var(--warm-accent)' }} aria-hidden="true" />
                            移動距離 {formatDistanceKm(trip.totalMoveDistanceKm)}
                          </span>
                          <span className="trip-metric">
                            <MapPin size={15} style={{ color: 'var(--ink-muted)' }} aria-hidden="true" />
                            {trip.uniqueSpotCount}市区町村（滞在 {trip.visitCount}回）
                          </span>
                        </div>

                        <div className="trip-footer">
                          <div className="trip-modes">
                            {trip.modesUsed.slice(0, 5).map((mode) => {
                              const meta = TRANSPORT_META[mode];
                              return (
                                <span
                                  key={mode}
                                  className="mode-pill"
                                  style={{ backgroundColor: meta.bgTint, color: meta.color }}
                                >
                                  <TransportIcon mode={mode} size={13} />
                                  {meta.shortLabel}
                                </span>
                              );
                            })}
                          </div>

                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {trip.prefectures.map((p) => (
                              <span
                                key={p}
                                style={{
                                  fontSize: '0.75rem',
                                  color: 'var(--ink-secondary)',
                                  fontWeight: 600,
                                }}
                              >
                                #{p}
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="trip-itinerary">
                          {trip.schedule.map((day, idx) => (
                            <div key={day.date}>
                              <div className="day-block-title tabular">
                                Day {idx + 1} — {formatDateJP(day.date)}
                              </div>
                              <div className="day-timeline">
                                {day.items.map((item, i) => (
                                  <div
                                    key={`${day.date}-${i}`}
                                    className={`day-item ${item.type}`}
                                  >
                                    <span className="day-item-time mono">
                                      {formatTimeHM(item.startMs)}–{formatTimeHM(item.endMs)}
                                    </span>
                                    <strong style={{ fontWeight: item.type === 'visit' ? 600 : 500 }}>
                                      {item.title}
                                    </strong>
                                    {item.type === 'visit' && item.subtitle && (
                                      <span
                                        style={{
                                          color: 'var(--ink-secondary)',
                                          fontSize: '0.76rem',
                                          marginLeft: 6,
                                        }}
                                      >
                                        （{item.subtitle}）
                                      </span>
                                    )}
                                    {item.type === 'visit' ? (
                                      <span style={{ color: 'var(--ink-muted)', marginLeft: 8 }} className="tabular">
                                        滞在 {formatDurationMin(item.durationMin)}
                                      </span>
                                    ) : (
                                      <span style={{ color: 'var(--ink-muted)', marginLeft: 8 }} className="tabular">
                                        {item.distanceKm !== undefined ? formatDistanceKm(item.distanceKm) : ''}
                                        {item.durationMin > 0 ? ` · ${formatDurationMin(item.durationMin)}` : ''}
                                      </span>
                                    )}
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
          </section>
        </>
      )}
    </div>
  );
}
