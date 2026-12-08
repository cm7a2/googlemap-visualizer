import { ArrowRight, Compass, Map as MapIcon, MapPin } from 'lucide-react';
import { useState } from 'react';
import {
  TRANSPORT_META,
  type MunicipalityStat,
  type PeriodFilter,
  type TimelineAnalytics,
} from '../types/timeline';
import {
  formatDateJP,
  formatDistanceKm,
  formatDistanceNumber,
  formatDurationHours,
  formatDurationMin,
  formatPercent,
} from '../utils/format';
import { TimeSeriesChart } from './TimeSeriesChart';
import { TransportIcon } from './TransportIcon';

interface OverviewTabProps {
  analytics: TimelineAnalytics;
  period: PeriodFilter;
  onDrillDown: (year: number, month?: number) => void;
  onOpenTab: (tab: 'areas' | 'map' | 'trips') => void;
  onFocusMunicipalityOnMap: (muni: MunicipalityStat) => void;
}

type MetricSort = 'distance' | 'duration' | 'count';

export function OverviewTab({
  analytics,
  period,
  onDrillDown,
  onOpenTab,
  onFocusMunicipalityOnMap,
}: OverviewTabProps) {
  const [metric, setMetric] = useState<MetricSort>('distance');

  const distKpi = formatDistanceNumber(analytics.totalDistanceKm);
  const moveTimeKpi = formatDurationHours(analytics.totalMoveDurationMin);
  const earthLaps = analytics.totalDistanceKm / 40_075;
  const tokyoOsakaRoundTrips = analytics.totalDistanceKm / 1000;

  const sortedStats = [...analytics.transportStats].sort((a, b) => {
    if (metric === 'duration') return b.durationMin - a.durationMin;
    if (metric === 'count') return b.count - a.count;
    return b.distanceKm - a.distanceKm;
  });

  const totalCount = sortedStats.reduce((s, x) => s + x.count, 0);
  const maxVal = sortedStats.reduce((m, s) => {
    const v = metric === 'distance' ? s.distanceKm : metric === 'duration' ? s.durationMin : s.count;
    return Math.max(m, v);
  }, 1);

  // Top outing municipalities (excluding home & work)
  const topOutingMunis = [...analytics.municipalities]
    .filter((m) => m.outingVisitCount > 0)
    .sort((a, b) => b.outingDurationMin - a.outingDurationMin)
    .slice(0, 6);
  const maxOutingDur = Math.max(...topOutingMunis.map((m) => m.outingDurationMin), 1);

  const farthestMuni = analytics.municipalities.reduce<MunicipalityStat | null>((best, m) => {
    if (m.hasHome || m.distanceFromHomeKm === null) return best;
    if (!best || (best.distanceFromHomeKm ?? 0) < m.distanceFromHomeKm) return m;
    return best;
  }, null);

  const storyTitle =
    period.mode === 'year'
      ? `${period.year}年の軌跡`
      : period.mode === 'month'
        ? `${period.year}年${period.month}月の軌跡`
        : '全期間の軌跡';

  const domesticMuniCount = analytics.municipalities.filter((m) => m.isDomestic).length;
  const distanceComparison =
    earthLaps >= 0.25
      ? `地球 約${earthLaps.toFixed(2)}周分`
      : tokyoOsakaRoundTrips >= 1
        ? `東京〜大阪 約${tokyoOsakaRoundTrips.toFixed(1)}往復分`
        : `記録日数 ${analytics.activeDays}日`;

  const chartTitle =
    period.mode === 'all'
      ? '年別の移動距離推移'
      : period.mode === 'year'
        ? '月別の移動距離推移'
        : '日別の移動距離推移';

  const chartHint =
    period.mode === 'all'
      ? '棒グラフをタップするとその年の詳細に切り替えられます'
      : period.mode === 'year'
        ? '棒グラフをタップするとその月の詳細に切り替えられます'
        : '各日の移動距離と移動手段の内訳を表示しています';

  return (
    <div className="section-stack">
      {/* Year-in-Review Story Banner */}
      <section className="story-hero" aria-label={storyTitle}>
        <div className="story-hero-top">
          <div>
            <h1 className="story-title">{storyTitle}</h1>
            <p className="story-lead">
              {analytics.visitedPrefectures.length}都道府県・{domesticMuniCount}市区町村を巡り、合計{' '}
              <strong className="tabular">{formatDistanceKm(analytics.totalDistanceKm)}</strong>（
              {distanceComparison}）を移動しました。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => onOpenTab('map')}
            >
              <MapIcon size={15} aria-hidden="true" />
              軌跡マップを見る
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onOpenTab('areas')}
            >
              市区町村の滞在集計
            </button>
          </div>
        </div>

        <div className="story-kpi-grid">
          <div className="story-kpi">
            <span className="story-kpi-label">総移動距離</span>
            <div className="kpi-value-row">
              <span className="kpi-value tabular">{distKpi.value}</span>
              <span className="kpi-unit">{distKpi.unit}</span>
            </div>
            <span className="kpi-note tabular">{distanceComparison}</span>
          </div>

          <div className="story-kpi">
            <span className="story-kpi-label">総移動時間</span>
            <div className="kpi-value-row">
              <span className="kpi-value tabular">{moveTimeKpi.value}</span>
              <span className="kpi-unit">{moveTimeKpi.unit}</span>
            </div>
            <span className="kpi-note tabular">
              移動 {analytics.activities.length.toLocaleString('ja-JP')}回 · {analytics.activeDays}日間
            </span>
          </div>

          <div className="story-kpi">
            <span className="story-kpi-label">訪れたエリア</span>
            <div className="kpi-value-row">
              <span className="kpi-value tabular">{analytics.municipalities.length}</span>
              <span className="kpi-unit">市区町村</span>
            </div>
            <span className="kpi-note tabular">
              国内 {analytics.visitedPrefectures.length} / 47都道府県
              {analytics.trips.length > 0 ? ` · 旅行 ${analytics.trips.length}回` : ''}
            </span>
          </div>

          <div className="story-kpi">
            <span className="story-kpi-label">もっとも遠くへ行った街</span>
            <div className="kpi-value-row">
              <span
                className="kpi-value"
                style={{
                  fontSize: 'clamp(1rem, 2.2vw, 1.24rem)',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {farthestMuni ? farthestMuni.fullLabel : '—'}
              </span>
            </div>
            <span className="kpi-note tabular">
              {farthestMuni && farthestMuni.distanceFromHomeKm !== null
                ? `自宅から約 ${Math.round(farthestMuni.distanceFromHomeKm).toLocaleString('ja-JP')} km`
                : 'データなし'}
            </span>
          </div>
        </div>
      </section>

      {/* Main Grid: Time-Series Chart + Transport Mode Breakdown */}
      <div className="two-col-grid">
        <section className="surface-card" aria-label={chartTitle}>
          <div className="card-header">
            <div>
              <h2 className="card-title">{chartTitle}</h2>
              <p className="card-subtitle">{chartHint}</p>
            </div>
          </div>
          <TimeSeriesChart
            buckets={analytics.timeSeries}
            periodMode={period.mode}
            onDrillDown={onDrillDown}
          />
        </section>

        <section className="surface-card" aria-label="移動手段の内訳">
          <div className="card-header">
            <div>
              <h2 className="card-title">移動手段の集計</h2>
              <p className="card-subtitle">徒歩・電車・車などの構成比</p>
            </div>
            <div className="segmented" role="tablist" aria-label="集計指標の切り替え">
              {(
                [
                  ['distance', '距離'],
                  ['duration', '時間'],
                  ['count', '回数'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={metric === key}
                  className={`segmented-btn ${metric === key ? 'active' : ''}`}
                  style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.77rem' }}
                  onClick={() => setMetric(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {sortedStats.length === 0 ? (
            <div className="empty-state">この期間の移動記録がありません。</div>
          ) : (
            <>
              <div className="stacked-bar" aria-hidden="true">
                {sortedStats.map((s) => {
                  const share =
                    metric === 'distance'
                      ? s.distanceShare
                      : metric === 'duration'
                        ? s.durationShare
                        : totalCount > 0
                          ? s.count / totalCount
                          : 0;
                  if (share <= 0.005) return null;
                  return (
                    <div
                      key={s.mode}
                      className="stacked-bar-seg"
                      style={{
                        width: `${share * 100}%`,
                        backgroundColor: TRANSPORT_META[s.mode].color,
                      }}
                      title={`${s.label}: ${formatPercent(share)}`}
                    />
                  );
                })}
              </div>

              <div className="mode-list">
                {sortedStats.map((s) => {
                  const meta = TRANSPORT_META[s.mode];
                  const val =
                    metric === 'distance'
                      ? s.distanceKm
                      : metric === 'duration'
                        ? s.durationMin
                        : s.count;
                  const share =
                    metric === 'distance'
                      ? s.distanceShare
                      : metric === 'duration'
                        ? s.durationShare
                        : totalCount > 0
                          ? s.count / totalCount
                          : 0;

                  const primaryText =
                    metric === 'distance'
                      ? formatDistanceKm(s.distanceKm)
                      : metric === 'duration'
                        ? formatDurationMin(s.durationMin)
                        : `${s.count.toLocaleString('ja-JP')}回`;

                  const secondaryText =
                    metric === 'distance'
                      ? `${formatDurationMin(s.durationMin)} · ${s.count}回`
                      : `${formatDistanceKm(s.distanceKm)} · ${s.count}回`;

                  return (
                    <div key={s.mode} className="mode-row">
                      <div
                        className="mode-badge"
                        style={{ backgroundColor: meta.bgTint, color: meta.color }}
                      >
                        <TransportIcon mode={s.mode} size={18} />
                      </div>
                      <div className="mode-info">
                        <div className="mode-name-row">
                          <span className="mode-name">{meta.label}</span>
                          <span className="mode-share tabular">{formatPercent(share)}</span>
                        </div>
                        <div className="mode-bar-track">
                          <div
                            className="mode-bar-fill"
                            style={{
                              width: `${Math.max(2, (val / maxVal) * 100)}%`,
                              backgroundColor: meta.color,
                            }}
                          />
                        </div>
                      </div>
                      <div className="mode-metrics tabular">
                        <div className="mode-primary-val">{primaryText}</div>
                        <div className="mode-secondary-val">{secondaryText}</div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div style={{ marginTop: 14, display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ color: 'var(--accent)' }}
                  onClick={() => onOpenTab('trips')}
                >
                  旅行・移動詳細を見る
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Top Visited Municipalities Preview (Grouped by 都道府県 + 市区町村) */}
      <section className="surface-card" aria-label="よく滞在した市区町村トップ6">
        <div className="card-header">
          <div>
            <h2 className="card-title">よく滞在した街 トップ {topOutingMunis.length}（自宅・職場除く）</h2>
            <p className="card-subtitle">
              都道府県＋市区町村ごとに滞在時間を自動グルーピングして集計
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onOpenTab('areas')}
          >
            すべての市区町村を見る ({analytics.municipalities.length})
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>

        {topOutingMunis.length === 0 ? (
          <div className="empty-state">自宅・職場以外の滞在記録がありません。</div>
        ) : (
          <div className="top-muni-grid">
            {topOutingMunis.map((m, idx) => (
              <button
                key={m.code}
                type="button"
                className="top-muni-card"
                onClick={() => onFocusMunicipalityOnMap(m)}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span className="mono" style={{ fontSize: '0.75rem', color: 'var(--ink-muted)' }}>
                    #{idx + 1}
                  </span>
                  <span className="tabular" style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--accent-hover)' }}>
                    {formatDurationMin(m.outingDurationMin)}
                  </span>
                </div>
                <div className="top-muni-name">
                  <MapPin size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} aria-hidden="true" />
                  <span>{m.fullLabel}</span>
                </div>
                <div className="mode-bar-track" style={{ margin: '6px 0' }}>
                  <div
                    className="mode-bar-fill"
                    style={{
                      width: `${Math.max(4, (m.outingDurationMin / maxOutingDur) * 100)}%`,
                      backgroundColor: idx === 0 ? 'var(--accent)' : '#2b8a82',
                    }}
                  />
                </div>
                <div className="top-muni-meta tabular">
                  {m.outingVisitDays}日間 · 滞在 {m.outingVisitCount}回
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      {/* Highlights Row */}
      <section className="surface-card" aria-label="期間のハイライト">
        <div className="card-header" style={{ marginBottom: 12 }}>
          <div>
            <h2 className="card-title">行動ハイライト</h2>
          </div>
        </div>
        <div className="insight-grid">
          <div className="insight-item">
            <span className="insight-label">1回の最長移動</span>
            {analytics.longestActivity ? (
              <>
                <span className="insight-val tabular">
                  {formatDistanceKm(analytics.longestActivity.distanceMeters / 1000)}
                </span>
                <span className="insight-sub">
                  {formatDateJP(analytics.longestActivity.localDate)} ·{' '}
                  {TRANSPORT_META[analytics.longestActivity.mode].label}（
                  {formatDurationMin(analytics.longestActivity.durationMin)}）
                </span>
              </>
            ) : (
              <span className="insight-sub">データなし</span>
            )}
          </div>

          <div className="insight-item">
            <span className="insight-label">
              もっとも移動した{period.mode === 'all' ? '年' : period.mode === 'year' ? '月' : '日'}
            </span>
            {analytics.mostActiveBucket ? (
              <>
                <span className="insight-val tabular">
                  {analytics.mostActiveBucket.label}（
                  {formatDistanceKm(analytics.mostActiveBucket.totalDistanceKm)}）
                </span>
                <span className="insight-sub tabular">
                  移動時間 {formatDurationMin(analytics.mostActiveBucket.totalDurationMin)} · 滞在{' '}
                  {analytics.mostActiveBucket.visitCount}件
                </span>
              </>
            ) : (
              <span className="insight-sub">データなし</span>
            )}
          </div>

          <div className="insight-item">
            <span className="insight-label">平日と休日の移動バランス</span>
            {analytics.totalDistanceKm > 0 ? (
              <>
                <span className="insight-val tabular">
                  <Compass size={14} style={{ marginRight: 5, verticalAlign: '-2px', color: 'var(--accent)' }} aria-hidden="true" />
                  平日 {formatPercent(analytics.weekdayDistanceKm / analytics.totalDistanceKm)} ／
                  休日 {formatPercent(analytics.weekendDistanceKm / analytics.totalDistanceKm)}
                </span>
                <span className="insight-sub tabular">
                  平日 {formatDistanceKm(analytics.weekdayDistanceKm)} · 休日{' '}
                  {formatDistanceKm(analytics.weekendDistanceKm)}
                </span>
              </>
            ) : (
              <span className="insight-sub">データなし</span>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
