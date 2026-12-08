import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import {
  TRANSPORT_META,
  type PeriodMode,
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
  periodMode: PeriodMode;
  onDrillDown: (year: number, month?: number) => void;
  onOpenTab: (tab: 'transport' | 'map' | 'trips') => void;
}

type MetricSort = 'distance' | 'duration' | 'count';

export function OverviewTab({
  analytics,
  periodMode,
  onDrillDown,
  onOpenTab,
}: OverviewTabProps) {
  const [metric, setMetric] = useState<MetricSort>('distance');

  const distKpi = formatDistanceNumber(analytics.totalDistanceKm);
  const moveTimeKpi = formatDurationHours(analytics.totalMoveDurationMin);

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

  const chartTitle =
    periodMode === 'all'
      ? '年別の移動距離推移'
      : periodMode === 'year'
        ? '月別の移動距離推移'
        : '日別の移動距離推移';

  const chartHint =
    periodMode === 'all'
      ? '棒グラフをタップするとその年の詳細に切り替えられます'
      : periodMode === 'year'
        ? '棒グラフをタップするとその月の詳細に切り替えられます'
        : '各日の移動距離と移動手段の内訳を表示しています';

  return (
    <div className="section-stack">
      {/* Hero KPI Row */}
      <section className="kpi-grid" aria-label="期間の主要指標">
        <div className="kpi-card">
          <span className="kpi-label">総移動距離</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{distKpi.value}</span>
            <span className="kpi-unit">{distKpi.unit}</span>
          </div>
          <span className="kpi-note tabular">
            記録日数 {analytics.activeDays.toLocaleString('ja-JP')}日
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">総移動時間</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{moveTimeKpi.value}</span>
            <span className="kpi-unit">{moveTimeKpi.unit}</span>
          </div>
          <span className="kpi-note tabular">
            移動回数 {analytics.activities.length.toLocaleString('ja-JP')}回
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">滞在スポット</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">
              {analytics.uniquePlacesCount.toLocaleString('ja-JP')}
            </span>
            <span className="kpi-unit">ヶ所</span>
          </div>
          <span className="kpi-note tabular">
            延べ滞在 {analytics.visits.length.toLocaleString('ja-JP')}回
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">検出された旅行</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{analytics.trips.length}</span>
            <span className="kpi-unit">回</span>
          </div>
          <span className="kpi-note tabular">
            訪問都道府県 {analytics.visitedPrefectures.length} / 47
          </span>
        </div>
      </section>

      {/* Main Grid: Transport Breakdown + Time Series */}
      <div className="two-col-grid">
        {/* Time-Series Chart */}
        <section className="surface-card" aria-label={chartTitle}>
          <div className="card-header">
            <div>
              <h2 className="card-title">{chartTitle}</h2>
              <p className="card-subtitle">{chartHint}</p>
            </div>
          </div>
          <TimeSeriesChart
            buckets={analytics.timeSeries}
            periodMode={periodMode}
            onDrillDown={onDrillDown}
          />
        </section>

        {/* Transport Mode Breakdown */}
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
                  onClick={() => onOpenTab('transport')}
                >
                  移動分析の詳細を見る
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Highlights & Quick Jump Strip */}
      <section className="surface-card" aria-label="期間のハイライト">
        <div className="card-header">
          <div>
            <h2 className="card-title">この期間のハイライト</h2>
            <p className="card-subtitle">移動と滞在の特徴を自動抽出</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onOpenTab('map')}
            >
              滞在マップを開く
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onOpenTab('trips')}
            >
              旅行一覧を見る ({analytics.trips.length})
            </button>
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
              もっとも移動した{periodMode === 'all' ? '年' : periodMode === 'year' ? '月' : '日'}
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
