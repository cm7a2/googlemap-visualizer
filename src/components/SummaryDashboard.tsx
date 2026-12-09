import {
  Award,
  Calendar,
  Compass,
  Flag,
  Globe,
  MapPin,
  Navigation,
  Sparkles,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import { useState } from 'react';
import {
  TRANSPORT_META,
  type DetectedTrip,
  type PeriodFilter,
  type TimeSeriesBucket,
  type TransportModeStat,
} from '../types/timeline';
import type {
  FirstTimeVisitsSummary,
  OutingAreaSummary,
  OutingPrefectureSummary,
  SummaryInsights,
} from '../utils/analytics';
import { formatDistanceKm, formatDurationMin } from '../utils/format';
import { TimeSeriesChart } from './TimeSeriesChart';

interface SummaryDashboardProps {
  period: PeriodFilter;
  periodMonthCount: number;
  summaryTotalDistanceKm: number;
  totalTimeSeriesDistanceKm: number;
  scopedTrips: DetectedTrip[];
  totalOutingDays: number;
  prefectures: OutingPrefectureSummary[];
  overseasCountries: OutingPrefectureSummary[];
  municipalities: OutingAreaSummary[];
  firstTimeVisits: FirstTimeVisitsSummary;
  insights: SummaryInsights;
  transportStats: TransportModeStat[];
  timeSeries: TimeSeriesBucket[];
  onDrillDownPeriod: (year: number, month?: number) => void;
  onJumpToArea: (filter: { kind: 'pref'; value: string } | { kind: 'muni'; value: string }) => void;
  onSelectTrip: (trip: DetectedTrip) => void;
}

function formatShortDate(ymd: string, periodMode: PeriodFilter['mode']): string {
  const parts = ymd.split('-');
  if (parts.length !== 3) return ymd;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const dd = String(Number(parts[2])).padStart(2, '0');
  if (periodMode === 'all') return `${y}年${m}月${dd}日`;
  return `${m}月${dd}日`;
}

function formatAvgOneDecimal(value: number): string {
  return value.toLocaleString('ja-JP', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

function formatCoveragePct(visited: number, total: number, decimals = 1): string {
  if (total <= 0) return '0';
  const pct = (visited / total) * 100;
  if (decimals === 0) return String(Math.round(pct));
  return pct.toLocaleString('ja-JP', {
    minimumFractionDigits: pct > 0 && pct < 10 ? 1 : 1,
    maximumFractionDigits: 1,
  });
}

export function SummaryDashboard({
  period,
  periodMonthCount,
  summaryTotalDistanceKm,
  totalTimeSeriesDistanceKm,
  scopedTrips,
  totalOutingDays,
  prefectures,
  overseasCountries,
  municipalities,
  firstTimeVisits,
  insights,
  transportStats,
  timeSeries,
  onDrillDownPeriod,
  onJumpToArea,
  onSelectTrip,
}: SummaryDashboardProps) {
  const [rankingMode, setRankingMode] = useState<'muni' | 'pref'>('muni');
  const [coverageMode, setCoverageMode] = useState<'pref' | 'muni'>('pref');

  const showMonthlyRate = period.mode === 'all' || period.mode === 'year';
  const safeMonths = Math.max(1, periodMonthCount);
  const avgMonthlyDistanceKm = summaryTotalDistanceKm / safeMonths;
  const avgMonthlyOutings = scopedTrips.length / safeMonths;
  const avgMonthlyDays = totalOutingDays / safeMonths;

  const periodNoun =
    period.mode === 'year'
      ? `${period.year}年`
      : period.mode === 'month'
        ? `${period.year}年${period.month}月`
        : '全期間';

  const coveragePct = Math.round((prefectures.length / 47) * 100);
  const muniCoveragePctStr = formatCoveragePct(
    insights.visitedDomesticMunicipalityCount,
    insights.totalDomesticMunicipalities,
    1
  );
  const topMunicipalities = municipalities.slice(0, 10);
  const topPrefectures = [...prefectures, ...overseasCountries]
    .sort((a, b) => b.outingCount - a.outingCount || b.durationMin - a.durationMin)
    .slice(0, 10);

  const maxMuniCount = Math.max(1, topMunicipalities[0]?.outingCount ?? 1);
  const maxPrefCount = Math.max(1, topPrefectures[0]?.outingCount ?? 1);
  const maxWeekdayCount = Math.max(1, ...insights.weekdays.map((w) => w.count));
  const maxSeasonCount = Math.max(1, ...insights.seasons.map((s) => s.count));

  const visibleTransports = transportStats.filter((t) => t.distanceKm >= 0.5).slice(0, 6);
  const overnightPct =
    scopedTrips.length > 0 ? Math.round((insights.overnightCount / scopedTrips.length) * 100) : 0;

  return (
    <div className="section-stack" role="tabpanel" aria-label="サマリ">
      {/* 5 Equal-Status Top KPI Cards */}
      <section className="kpi-grid kpi-grid-5" aria-label="おでかけサマリー">
        <div className="kpi-card">
          <span className="kpi-label">移動距離</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">
              {Math.round(summaryTotalDistanceKm).toLocaleString('ja-JP')}
            </span>
            <span className="kpi-unit">km</span>
          </div>
          <span
            className="kpi-note tabular"
            title={showMonthlyRate ? `収録期間（${safeMonths}ヶ月）あたり` : undefined}
          >
            {showMonthlyRate
              ? `${Math.round(avgMonthlyDistanceKm).toLocaleString('ja-JP')} km/月`
              : scopedTrips.length > 0
                ? `${Math.round(insights.avgTripDistanceKm).toLocaleString('ja-JP')} km/回`
                : 'おでかけ移動の合計'}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">お出かけ回数</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{scopedTrips.length}</span>
            <span className="kpi-unit">回</span>
          </div>
          <span
            className="kpi-note tabular"
            title={showMonthlyRate ? `収録期間（${safeMonths}ヶ月）あたり` : undefined}
          >
            {showMonthlyRate
              ? `${formatAvgOneDecimal(avgMonthlyOutings)} 回/月 · 宿泊 ${insights.overnightCount} / 日帰り ${insights.dayTripCount}`
              : `宿泊 ${insights.overnightCount}回 · 日帰り ${insights.dayTripCount}回`}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">おでかけ日数</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{totalOutingDays}</span>
            <span className="kpi-unit">日</span>
          </div>
          <span
            className="kpi-note tabular"
            title={showMonthlyRate ? `収録期間（${safeMonths}ヶ月）あたり` : undefined}
          >
            {showMonthlyRate
              ? `${formatAvgOneDecimal(avgMonthlyDays)} 日/月 · 総宿泊 ${insights.totalNights}泊`
              : `総宿泊 ${insights.totalNights}泊 · ${formatAvgOneDecimal(insights.avgTripDays)} 日/回`}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">訪れた都道府県</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{prefectures.length}</span>
            <span className="kpi-unit">/ 47</span>
          </div>
          <span className="kpi-note tabular">
            {period.mode !== 'all' && firstTimeVisits.prefectures.length > 0
              ? `初訪問 +${firstTimeVisits.prefectures.length} · 制覇率 ${coveragePct}%`
              : overseasCountries.length > 0
                ? `制覇率 ${coveragePct}% · 海外 ${overseasCountries.length}ヶ国`
                : `全国制覇率 ${coveragePct}%`}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">訪れた市区町村</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{insights.visitedDomesticMunicipalityCount}</span>
            <span className="kpi-unit tabular">
              / {insights.totalDomesticMunicipalities.toLocaleString('ja-JP')}
            </span>
          </div>
          <span className="kpi-note tabular">
            {period.mode !== 'all' && firstTimeVisits.totalMunicipalityCount > 0
              ? `初訪問 +${firstTimeVisits.totalMunicipalityCount} · 制覇率 ${muniCoveragePctStr}%`
              : `全国制覇率 ${muniCoveragePctStr}%`}
          </span>
        </div>
      </section>

      {/* First-Time Visited Prefectures & Municipalities Cards */}
      <div className="summary-two-col">
        {/* First-time Prefectures */}
        <section
          id="card-first-time-prefectures"
          className="surface-card"
          aria-label="初めて訪れた都道府県"
        >
          <div className="card-header">
            <div>
              <h2 className="card-title summary-card-heading">
                <Sparkles size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                {period.mode === 'all'
                  ? '訪れた都道府県（初回訪問順・都道府県別）'
                  : `${periodNoun}に初めて訪れた都道府県`}
              </h2>
              <p className="card-subtitle">
                {period.mode === 'all'
                  ? '年単位・月単位に切り替えると、その期間に初訪問した都道府県を抽出できます'
                  : 'それ以前のおでかけ履歴にない初訪問の都道府県（北→南順）'}
              </p>
            </div>
            <span className="summary-count-pill tabular">
              {firstTimeVisits.prefectures.length}件
            </span>
          </div>

          {firstTimeVisits.prefectures.length === 0 ? (
            <div className="summary-empty-note">
              {scopedTrips.length === 0
                ? 'この期間のおでかけ記録はありません。'
                : `${periodNoun}に初めて訪れた都道府県はありません（すべてリピート訪問です）。`}
            </div>
          ) : (
            <div className="first-visit-chip-grid">
              {firstTimeVisits.prefectures.map((item) => (
                <button
                  key={item.prefecture}
                  type="button"
                  className={`first-visit-chip ${item.isDomestic ? '' : 'overseas'}`}
                  title={`${item.prefecture}のおでかけ一覧を見る（初回: ${item.firstVisitDate}）`}
                  onClick={() => onJumpToArea({ kind: 'pref', value: item.prefecture })}
                >
                  {!item.isDomestic && <Globe size={12} aria-hidden="true" />}
                  <span className="first-visit-chip-name">{item.prefecture}</span>
                  <span className="first-visit-chip-date tabular">
                    {formatShortDate(item.firstVisitDate, period.mode)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* First-time Municipalities grouped & sorted by Prefecture */}
        <section
          id="card-first-time-municipalities"
          className="surface-card"
          aria-label="初めて訪れた市区町村"
        >
          <div className="card-header">
            <div>
              <h2 className="card-title summary-card-heading">
                <Flag size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                {period.mode === 'all'
                  ? '訪れた市区町村（都道府県別）'
                  : `${periodNoun}に初めて訪れた市区町村`}
              </h2>
              <p className="card-subtitle">
                都道府県単位（北海道→沖縄順）で見やすく整理しています
              </p>
            </div>
            <span className="summary-count-pill tabular">
              {firstTimeVisits.totalMunicipalityCount}エリア
            </span>
          </div>

          {firstTimeVisits.municipalityGroups.length === 0 ? (
            <div className="summary-empty-note">
              {scopedTrips.length === 0
                ? 'この期間のおでかけ記録はありません。'
                : `${periodNoun}に初めて訪れた市区町村はありません（すべてリピート訪問です）。`}
            </div>
          ) : (
            <div className="first-visit-pref-groups">
              {firstTimeVisits.municipalityGroups.map((group) => (
                <div key={group.prefecture} className="first-visit-pref-group">
                  <div className="first-visit-pref-header">
                    <button
                      type="button"
                      className="first-visit-pref-label"
                      onClick={() => onJumpToArea({ kind: 'pref', value: group.prefecture })}
                    >
                      {!group.isDomestic && <Globe size={12} aria-hidden="true" />}
                      <span>{group.prefecture}</span>
                      <span className="first-visit-pref-count tabular">{group.items.length}</span>
                    </button>
                  </div>
                  <div className="first-visit-muni-list">
                    {group.items.map((m) => (
                      <button
                        key={m.code}
                        type="button"
                        className="first-visit-muni-chip"
                        title={`${m.fullLabel}（初回: ${m.firstVisitDate}）のおでかけ一覧を見る`}
                        onClick={() => onJumpToArea({ kind: 'muni', value: m.code })}
                      >
                        <span>{m.municipality}</span>
                        <span className="first-visit-chip-date tabular">
                          {formatShortDate(m.firstVisitDate, period.mode)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Ranking Card + Highlights Card */}
      <div className="summary-two-col">
        {/* Most Visited Ranking Card */}
        <section
          id="card-visit-ranking"
          className="surface-card"
          aria-label="訪れた回数が多いランキング"
        >
          <div className="card-header">
            <div>
              <h2 className="card-title summary-card-heading">
                <Trophy size={16} style={{ color: '#f59e0b' }} aria-hidden="true" />
                よく訪れるおでかけ先ランキング
              </h2>
              <p className="card-subtitle">
                おでかけ回数が多い上位エリア（タップでお出かけ先一覧へ）
              </p>
            </div>
            <div className="segmented" role="tablist" aria-label="ランキング単位">
              <button
                id="ranking-mode-muni"
                type="button"
                role="tab"
                aria-selected={rankingMode === 'muni'}
                className={`segmented-btn ${rankingMode === 'muni' ? 'active' : ''}`}
                style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                onClick={() => setRankingMode('muni')}
              >
                市区町村
              </button>
              <button
                id="ranking-mode-pref"
                type="button"
                role="tab"
                aria-selected={rankingMode === 'pref'}
                className={`segmented-btn ${rankingMode === 'pref' ? 'active' : ''}`}
                style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                onClick={() => setRankingMode('pref')}
              >
                都道府県
              </button>
            </div>
          </div>

          {rankingMode === 'muni' ? (
            topMunicipalities.length === 0 ? (
              <div className="summary-empty-note">ランキング対象のおでかけデータがありません。</div>
            ) : (
              <ol className="ranking-list">
                {topMunicipalities.map((m, idx) => {
                  const pct = Math.max(8, Math.round((m.outingCount / maxMuniCount) * 100));
                  const rankClass = idx === 0 ? 'rank-1' : idx === 1 ? 'rank-2' : idx === 2 ? 'rank-3' : '';
                  return (
                    <li key={m.code} className="ranking-row">
                      <button
                        type="button"
                        className="ranking-row-btn"
                        onClick={() => onJumpToArea({ kind: 'muni', value: m.code })}
                      >
                        <span className={`ranking-badge tabular ${rankClass}`}>{idx + 1}</span>
                        <div className="ranking-main">
                          <div className="ranking-label-row">
                            <span className="ranking-name">{m.fullLabel}</span>
                            <span className="ranking-metric tabular">
                              <strong>{m.outingCount}回</strong>
                              <span className="ranking-sub">{formatDurationMin(m.durationMin)}</span>
                            </span>
                          </div>
                          <div className="ranking-bar-track">
                            <div className="ranking-bar-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )
          ) : topPrefectures.length === 0 ? (
            <div className="summary-empty-note">ランキング対象のおでかけデータがありません。</div>
          ) : (
            <ol className="ranking-list">
              {topPrefectures.map((p, idx) => {
                const label = p.isDomestic ? p.prefecture : p.country;
                const pct = Math.max(8, Math.round((p.outingCount / maxPrefCount) * 100));
                const rankClass = idx === 0 ? 'rank-1' : idx === 1 ? 'rank-2' : idx === 2 ? 'rank-3' : '';
                return (
                  <li key={label} className="ranking-row">
                    <button
                      type="button"
                      className="ranking-row-btn"
                      onClick={() => onJumpToArea({ kind: 'pref', value: label })}
                    >
                      <span className={`ranking-badge tabular ${rankClass}`}>{idx + 1}</span>
                      <div className="ranking-main">
                        <div className="ranking-label-row">
                          <span className="ranking-name">{label}</span>
                          <span className="ranking-metric tabular">
                            <strong>{p.outingCount}回</strong>
                            <span className="ranking-sub">
                              {p.municipalityCount}エリア · {formatDurationMin(p.durationMin)}
                            </span>
                          </span>
                        </div>
                        <div className="ranking-bar-track">
                          <div className="ranking-bar-fill" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {/* Outing Records / Highlights Card */}
        <section
          id="card-outing-highlights"
          className="surface-card"
          aria-label="おでかけハイライト記録"
        >
          <div className="card-header">
            <div>
              <h2 className="card-title summary-card-heading">
                <Award size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                おでかけハイライト・傾向
              </h2>
              <p className="card-subtitle">
                最遠・最長レコードと1回あたりの平均ペース
              </p>
            </div>
          </div>

          {scopedTrips.length === 0 ? (
            <div className="summary-empty-note">この期間のおでかけ記録はありません。</div>
          ) : (
            <div className="highlight-records-grid">
              {insights.farthestTrip && (
                <button
                  type="button"
                  className="highlight-record-tile clickable"
                  onClick={() => onSelectTrip(insights.farthestTrip!)}
                >
                  <span className="highlight-record-kicker">
                    <Compass size={13} aria-hidden="true" />
                    最遠のおでかけ
                  </span>
                  <strong className="highlight-record-val tabular">
                    約 {Math.round(insights.farthestTrip.maxDistanceFromHomeKm).toLocaleString('ja-JP')} km
                  </strong>
                  <span className="highlight-record-sub">
                    {insights.farthestTrip.title}（{insights.farthestTrip.startDate}）
                  </span>
                </button>
              )}

              {insights.longestDaysTrip && (
                <button
                  type="button"
                  className="highlight-record-tile clickable"
                  onClick={() => onSelectTrip(insights.longestDaysTrip!)}
                >
                  <span className="highlight-record-kicker">
                    <Calendar size={13} aria-hidden="true" />
                    最長のおでかけ
                  </span>
                  <strong className="highlight-record-val tabular">
                    {insights.longestDaysTrip.nights > 0
                      ? `${insights.longestDaysTrip.nights}泊${insights.longestDaysTrip.days}日`
                      : `${insights.longestDaysTrip.days}日間`}
                  </strong>
                  <span className="highlight-record-sub">
                    {insights.longestDaysTrip.title}（{insights.longestDaysTrip.startDate}）
                  </span>
                </button>
              )}

              {insights.longestDistanceTrip && (
                <button
                  type="button"
                  className="highlight-record-tile clickable"
                  onClick={() => onSelectTrip(insights.longestDistanceTrip!)}
                >
                  <span className="highlight-record-kicker">
                    <Navigation size={13} aria-hidden="true" />
                    1回の最長移動距離
                  </span>
                  <strong className="highlight-record-val tabular">
                    {Math.round(insights.longestDistanceTrip.totalMoveDistanceKm).toLocaleString('ja-JP')} km
                  </strong>
                  <span className="highlight-record-sub">
                    {insights.longestDistanceTrip.title}（{insights.longestDistanceTrip.startDate}）
                  </span>
                </button>
              )}

              <div className="highlight-record-tile">
                <span className="highlight-record-kicker">
                  <TrendingUp size={13} aria-hidden="true" />
                  1回あたりの平均・宿泊率
                </span>
                <strong className="highlight-record-val tabular">
                  {Math.round(insights.avgTripDistanceKm).toLocaleString('ja-JP')} km / 回
                </strong>
                <span className="highlight-record-sub tabular">
                  平均 {formatAvgOneDecimal(insights.avgTripDays)}日 · 宿泊率 {overnightPct}%（計{insights.totalNights}泊）
                </span>
              </div>
            </div>
          )}

          {/* Departure Day-of-Week Distribution */}
          {scopedTrips.length > 0 && (
            <div className="summary-subblock">
              <div className="summary-subblock-head">
                <span>出発曜日別の傾向</span>
                <span className="summary-subblock-meta tabular">
                  土日発{' '}
                  {insights.weekdays
                    .filter((w) => w.isWeekend)
                    .reduce((s, w) => s + w.count, 0)}
                  回 / 平日発{' '}
                  {insights.weekdays
                    .filter((w) => !w.isWeekend)
                    .reduce((s, w) => s + w.count, 0)}
                  回
                </span>
              </div>
              <div className="weekday-bars">
                {insights.weekdays.map((w) => {
                  const hPct = w.count > 0 ? Math.max(14, Math.round((w.count / maxWeekdayCount) * 100)) : 4;
                  return (
                    <div key={w.label} className="weekday-bar-col">
                      <span className="weekday-bar-count tabular">{w.count}</span>
                      <div className="weekday-bar-track">
                        <div
                          className={`weekday-bar-fill ${w.isWeekend ? 'weekend' : ''}`}
                          style={{ height: `${hPct}%` }}
                        />
                      </div>
                      <span className={`weekday-bar-label ${w.isWeekend ? 'weekend' : ''}`}>
                        {w.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Seasonal breakdown in Year / All views */}
          {scopedTrips.length > 0 && period.mode !== 'month' && (
            <div className="summary-subblock">
              <div className="summary-subblock-head">
                <span>季節別のおでかけ</span>
              </div>
              <div className="season-grid">
                {insights.seasons.map((s) => {
                  const pct = s.count > 0 ? Math.max(10, Math.round((s.count / maxSeasonCount) * 100)) : 0;
                  return (
                    <div key={s.id} className={`season-tile season-${s.id}`}>
                      <div className="season-tile-head">
                        <strong>{s.label}</strong>
                        <span className="season-months">{s.monthsLabel}</span>
                      </div>
                      <div className="season-tile-count tabular">
                        <span>{s.count}回</span>
                        <span className="season-tile-days">{s.days}日</span>
                      </div>
                      <div className="season-bar-track">
                        <div className="season-bar-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Regional 47-Prefecture Progress + Transport Breakdown */}
      <div className="summary-two-col">
        {/* Regional Coverage Card (Prefectures & Municipalities) */}
        <section
          id="card-regional-coverage"
          className="surface-card"
          aria-label="地方別の制覇状況"
        >
          <div className="card-header">
            <div>
              <h2 className="card-title summary-card-heading">
                <MapPin size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                地方別 制覇状況
              </h2>
              <p className="card-subtitle tabular">
                {coverageMode === 'pref'
                  ? `国内47都道府県のうち ${prefectures.length}都道府県を訪問（${coveragePct}%）`
                  : `全国${insights.totalDomesticMunicipalities.toLocaleString('ja-JP')}市区町村のうち ${insights.visitedDomesticMunicipalityCount.toLocaleString('ja-JP')}市区町村を訪問（${muniCoveragePctStr}%）`}
              </p>
            </div>
            <div className="segmented" role="tablist" aria-label="制覇率の集計単位">
              <button
                id="coverage-mode-pref"
                type="button"
                role="tab"
                aria-selected={coverageMode === 'pref'}
                className={`segmented-btn ${coverageMode === 'pref' ? 'active' : ''}`}
                style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                onClick={() => setCoverageMode('pref')}
              >
                都道府県
              </button>
              <button
                id="coverage-mode-muni"
                type="button"
                role="tab"
                aria-selected={coverageMode === 'muni'}
                className={`segmented-btn ${coverageMode === 'muni' ? 'active' : ''}`}
                style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                onClick={() => setCoverageMode('muni')}
              >
                市区町村
              </button>
            </div>
          </div>

          <div className="region-progress-list">
            {insights.regions.map((reg) => {
              const visited =
                coverageMode === 'pref' ? reg.visitedCount : reg.visitedMunicipalityCount;
              const total =
                coverageMode === 'pref' ? reg.totalCount : reg.totalMunicipalityCount;
              const rawPct = total > 0 ? (visited / total) * 100 : 0;
              const pctText =
                coverageMode === 'pref'
                  ? `${Math.round(rawPct)}%`
                  : `${formatCoveragePct(visited, total, 1)}%`;
              const barPct = visited > 0 ? Math.max(2, Math.min(100, rawPct)) : 0;
              const isComplete = total > 0 && visited >= total;
              return (
                <div key={reg.id} className="region-progress-row">
                  <div className="region-progress-head">
                    <span className="region-name">{reg.label}</span>
                    <span className="region-fraction tabular">
                      <strong>{visited.toLocaleString('ja-JP')}</strong> /{' '}
                      {total.toLocaleString('ja-JP')}
                      <span className="region-pct"> ({pctText})</span>
                    </span>
                  </div>
                  <div className="region-bar-track">
                    <div
                      className={`region-bar-fill ${isComplete ? 'complete' : ''}`}
                      style={{ width: `${barPct}%` }}
                    />
                  </div>
                  {coverageMode === 'pref' && reg.visitedPrefectures.length > 0 && (
                    <div className="region-visited-names">
                      {reg.visitedPrefectures.join('・')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Transport Mode Breakdown Card */}
        <section
          id="card-transport-breakdown"
          className="surface-card"
          aria-label="移動手段の内訳"
        >
          <div className="card-header">
            <div>
              <h2 className="card-title summary-card-heading">
                <Navigation size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                移動手段の内訳
              </h2>
              <p className="card-subtitle">
                タイムラインに記録された移動距離・時間の構成比
              </p>
            </div>
          </div>

          {visibleTransports.length === 0 ? (
            <div className="summary-empty-note">移動手段の記録がありません。</div>
          ) : (
            <>
              <div className="transport-stacked-bar" aria-hidden="true">
                {visibleTransports.map((t) => (
                  <div
                    key={t.mode}
                    style={{
                      width: `${Math.max(2, t.distanceShare * 100)}%`,
                      background: TRANSPORT_META[t.mode].color,
                    }}
                    title={`${t.label}: ${formatDistanceKm(t.distanceKm)}`}
                  />
                ))}
              </div>
              <div className="transport-breakdown-list">
                {visibleTransports.map((t) => {
                  const sharePct = Math.round(t.distanceShare * 100);
                  return (
                    <div key={t.mode} className="transport-breakdown-row">
                      <div className="transport-mode-name">
                        <span
                          className="transport-dot"
                          style={{ background: TRANSPORT_META[t.mode].color }}
                          aria-hidden="true"
                        />
                        <span>{t.label}</span>
                      </div>
                      <div className="transport-mode-metrics tabular">
                        <strong>{formatDistanceKm(t.distanceKm)}</strong>
                        <span className="transport-mode-share">{sharePct}%</span>
                        <span className="transport-mode-time">
                          {formatDurationMin(t.durationMin)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Period Time-Series Chart */}
      {timeSeries.length > 0 && (
        <section className="surface-card" aria-label="移動距離の推移">
          <div className="card-header">
            <div>
              <h2 className="card-title">移動距離の推移</h2>
              <p className="card-subtitle">
                合計 {formatDistanceKm(totalTimeSeriesDistanceKm)} · バーをクリックして期間を絞り込めます
              </p>
            </div>
          </div>
          <TimeSeriesChart
            buckets={timeSeries}
            periodMode={period.mode}
            onDrillDown={onDrillDownPeriod}
          />
        </section>
      )}
    </div>
  );
}
