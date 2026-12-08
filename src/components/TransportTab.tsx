import { MapPin } from 'lucide-react';
import {
  TRANSPORT_META,
  type ActivityRecord,
  type TimelineAnalytics,
} from '../types/timeline';
import {
  formatDateJP,
  formatDistanceKm,
  formatDurationMin,
  formatPercent,
  formatTimeHM,
} from '../utils/format';
import { lookupMunicipality } from '../utils/municipalityLookup';
import { TransportIcon } from './TransportIcon';

interface TransportTabProps {
  analytics: TimelineAnalytics;
  onFocusActivityOnMap: (activity: ActivityRecord) => void;
}

export function TransportTab({ analytics, onFocusActivityOnMap }: TransportTabProps) {
  const longestMoves = [...analytics.activities]
    .filter((a) => a.distanceMeters > 0)
    .sort((a, b) => b.distanceMeters - a.distanceMeters)
    .slice(0, 12);

  const walkStat = analytics.transportStats.find((s) => s.mode === 'walk');
  const approxSteps = walkStat ? Math.round((walkStat.distanceKm * 1000) / 0.72) : 0;

  return (
    <div className="section-stack">
      {/* Detailed Transport Mode Table */}
      <section className="surface-card" aria-label="移動手段別の詳細集計">
        <div className="card-header">
          <div>
            <h2 className="card-title">移動手段別の詳細レポート</h2>
            <p className="card-subtitle">
              距離・所要時間・回数・平均移動距離・平均速度を集約
            </p>
          </div>
          {walkStat && walkStat.distanceKm > 0 && (
            <span className="privacy-chip tabular" title="1歩=72cm換算の目安">
              徒歩換算 約 {approxSteps.toLocaleString('ja-JP')}歩
            </span>
          )}
        </div>

        {analytics.transportStats.length === 0 ? (
          <div className="empty-state">選択した期間に移動データがありません。</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>移動手段</th>
                  <th className="num">総距離</th>
                  <th className="num">構成比</th>
                  <th className="num">総時間</th>
                  <th className="num">回数</th>
                  <th className="num">平均距離</th>
                  <th className="num">平均速度</th>
                </tr>
              </thead>
              <tbody>
                {analytics.transportStats.map((s) => {
                  const meta = TRANSPORT_META[s.mode];
                  return (
                    <tr key={s.mode}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                          <span
                            className="mode-badge"
                            style={{
                              width: 30,
                              height: 30,
                              borderRadius: 8,
                              backgroundColor: meta.bgTint,
                              color: meta.color,
                            }}
                          >
                            <TransportIcon mode={s.mode} size={15} />
                          </span>
                          <span style={{ fontWeight: 600 }}>{meta.label}</span>
                        </div>
                      </td>
                      <td className="num" style={{ fontWeight: 700 }}>
                        {formatDistanceKm(s.distanceKm)}
                      </td>
                      <td className="num" style={{ color: 'var(--ink-secondary)' }}>
                        {formatPercent(s.distanceShare)}
                      </td>
                      <td className="num">{formatDurationMin(s.durationMin)}</td>
                      <td className="num">{s.count.toLocaleString('ja-JP')}回</td>
                      <td className="num">{formatDistanceKm(s.avgDistanceKm)}</td>
                      <td className="num" style={{ color: 'var(--ink-secondary)' }}>
                        {s.avgSpeedKmh > 0 && s.avgSpeedKmh < 1200
                          ? `${s.avgSpeedKmh.toFixed(1)} km/h`
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Longest Individual Journeys */}
      <section className="surface-card" aria-label="長距離移動ランキング">
        <div className="card-header">
          <div>
            <h2 className="card-title">長距離移動トップ {longestMoves.length}</h2>
            <p className="card-subtitle">
              1回の移動セグメントごとの距離ランキング（出発地・到着地はオフライン判定）
            </p>
          </div>
        </div>

        {longestMoves.length === 0 ? (
          <div className="empty-state">移動記録がありません。</div>
        ) : (
          <div className="mode-list">
            {longestMoves.map((act, index) => {
              const meta = TRANSPORT_META[act.mode];
              const startArea = act.start
                ? lookupMunicipality(act.start.lat, act.start.lng).fullLabel
                : null;
              const endArea = act.end
                ? lookupMunicipality(act.end.lat, act.end.lng).fullLabel
                : null;
              const routeLabel =
                startArea && endArea
                  ? startArea === endArea
                    ? `${startArea}エリア内`
                    : `${startArea} → ${endArea}`
                  : meta.label;

              return (
                <div
                  key={act.id}
                  className="mode-row"
                  style={{ gridTemplateColumns: 'auto minmax(0, 1fr) auto' }}
                >
                  <div
                    className="mode-badge"
                    style={{ backgroundColor: meta.bgTint, color: meta.color }}
                  >
                    <TransportIcon mode={act.mode} size={17} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: '0.88rem',
                        fontWeight: 600,
                        color: 'var(--ink-primary)',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={routeLabel}
                    >
                      <span
                        className="mono"
                        style={{ color: 'var(--ink-muted)', marginRight: 6, fontSize: '0.78rem' }}
                      >
                        #{index + 1}
                      </span>
                      {routeLabel}
                    </div>
                    <div style={{ fontSize: '0.77rem', color: 'var(--ink-muted)' }} className="tabular">
                      {formatDateJP(act.localDate)} {formatTimeHM(act.startMs)}〜
                      {formatTimeHM(act.endMs)} · {meta.label}（{formatDurationMin(act.durationMin)}）
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div className="mode-metrics tabular">
                      <div className="mode-primary-val">
                        {formatDistanceKm(act.distanceMeters / 1000)}
                      </div>
                    </div>
                    {(act.start || act.end) && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        title="地図で確認"
                        aria-label={`${routeLabel}を地図で確認`}
                        onClick={() => onFocusActivityOnMap(act)}
                      >
                        <MapPin size={15} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
