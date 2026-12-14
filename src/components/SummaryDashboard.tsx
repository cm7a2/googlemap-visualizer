import {
  Award,
  Building2,
  Calendar,
  Compass,
  Globe,
  Map as MapIcon,
  MapPin,
  Navigation,
  Sparkles,
  Trophy,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  TRANSPORT_META,
  type DetectedTrip,
  type OutingAreaFilter,
  type PeriodFilter,
  type TimeSeriesBucket,
  type TransportModeStat,
} from '../types/timeline';
import type {
  FirstTimeMunicipalityItem,
  FirstTimePrefectureItem,
  FirstTimeVisitsSummary,
  OutingAreaSummary,
  OutingPlaceSummary,
  OutingPrefectureSummary,
  SummaryInsights,
} from '../utils/analytics';
import { formatDistanceKm, formatDurationMin, weekdayJP } from '../utils/format';
import { PrefectureMapModal } from './PrefectureMapModal';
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
  places: OutingPlaceSummary[];
  firstTimeVisits: FirstTimeVisitsSummary;
  insights: SummaryInsights;
  transportStats: TransportModeStat[];
  timeSeries: TimeSeriesBucket[];
  onDrillDownPeriod: (year: number, month?: number) => void;
  onJumpToArea: (filter: OutingAreaFilter) => void;
  onSelectTrip: (trip: DetectedTrip) => void;
  onOpenPlaceSettings?: () => void;
  mapModalPref?: string | null;
  onChangeMapModalPref?: (pref: string | null) => void;
}

function formatShortDate(ymd: string, periodMode: PeriodFilter['mode']): string {
  const parts = ymd.split('-');
  if (parts.length !== 3) return ymd;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const dd = String(Number(parts[2])).padStart(2, '0');
  const wd = weekdayJP(y, m, Number(parts[2]));
  if (periodMode === 'all') return `${y}年${m}月${dd}日(${wd})`;
  return `${m}月${dd}日(${wd})`;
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
    minimumFractionDigits: 1,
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
  places,
  firstTimeVisits,
  insights,
  transportStats,
  timeSeries,
  onDrillDownPeriod,
  onJumpToArea,
  onSelectTrip,
  onOpenPlaceSettings,
  mapModalPref: controlledMapModalPref,
  onChangeMapModalPref,
}: SummaryDashboardProps) {
  // Ranking order: 都道府県 -> 市区町村 -> 場所
  const [rankingMode, setRankingMode] = useState<'pref' | 'muni' | 'place'>('pref');
  const [firstVisitOnly, setFirstVisitOnly] = useState(false);

  // Unified coverage card state: 地方別 vs 都道府県別
  const [coverageScope, setCoverageScope] = useState<'region' | 'pref'>('region');
  const [coverageMode, setCoverageMode] = useState<'pref' | 'muni'>('pref');
  const [prefCoverageSort, setPrefCoverageSort] = useState<'rate' | 'jis'>('rate');
  const [prefCoverageAll, setPrefCoverageAll] = useState(false);

  const [uncontrolledMapModalPref, setUncontrolledMapModalPref] = useState<string | null>(null);
  const mapModalPref =
    controlledMapModalPref !== undefined ? controlledMapModalPref : uncontrolledMapModalPref;
  const setMapModalPref = (next: string | null) => {
    if (onChangeMapModalPref) {
      onChangeMapModalPref(next);
    } else {
      setUncontrolledMapModalPref(next);
    }
  };

  const showMonthlyRate = period.mode === 'all' || period.mode === 'year';
  const safeMonths = Math.max(1, periodMonthCount);
  const daysInSelectedMonth = new Date(period.year, period.month, 0).getDate();
  const avgMonthlyDistanceKm = summaryTotalDistanceKm / safeMonths;
  const avgDailyDistanceKm = summaryTotalDistanceKm / Math.max(1, daysInSelectedMonth);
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

  // Build quick lookup maps for first-time visit metadata
  const firstPrefMap = useMemo(() => {
    const map = new Map<string, FirstTimePrefectureItem>();
    for (const item of firstTimeVisits.prefectures) {
      map.set(item.prefecture, item);
    }
    return map;
  }, [firstTimeVisits.prefectures]);

  const firstMuniMap = useMemo(() => {
    const map = new Map<string, FirstTimeMunicipalityItem>();
    for (const group of firstTimeVisits.municipalityGroups) {
      for (const item of group.items) {
        map.set(item.code, item);
      }
    }
    return map;
  }, [firstTimeVisits.municipalityGroups]);

  const effectiveRankingMode = rankingMode === 'place' && places.length === 0 ? 'pref' : rankingMode;
  const effectiveFirstVisitOnly = period.mode !== 'all' && firstVisitOnly;

  const allSortedPrefectures = useMemo(
    () =>
      [...prefectures, ...overseasCountries].sort(
        (a, b) => b.outingCount - a.outingCount || b.durationMin - a.durationMin
      ),
    [prefectures, overseasCountries]
  );

  const displayedPrefectures = useMemo(() => {
    if (effectiveFirstVisitOnly) {
      return allSortedPrefectures.filter((p) => {
        const key = p.isDomestic ? p.prefecture : p.country;
        return firstPrefMap.get(key)?.isFirstVisit === true;
      });
    }
    return allSortedPrefectures.slice(0, 10);
  }, [allSortedPrefectures, effectiveFirstVisitOnly, firstPrefMap]);

  const displayedMunicipalities = useMemo(() => {
    if (effectiveFirstVisitOnly) {
      return municipalities.filter((m) => firstMuniMap.get(m.code)?.isFirstVisit === true);
    }
    return municipalities.slice(0, 10);
  }, [municipalities, effectiveFirstVisitOnly, firstMuniMap]);

  const displayedPlaces = useMemo(() => {
    if (effectiveFirstVisitOnly) {
      return places.filter((p) => p.isFirstVisit);
    }
    return places.slice(0, 10);
  }, [places, effectiveFirstVisitOnly]);

  const topPlaces = places.slice(0, 10);
  const firstTimePlaceCount = useMemo(
    () => places.filter((p) => p.isFirstVisit).length,
    [places]
  );
  const longestStayPlace = useMemo(
    () =>
      places.length > 0
        ? places.reduce((best, curr) => (curr.durationMin > best.durationMin ? curr : best), places[0])
        : null,
    [places]
  );

  const activeFirstVisitCount =
    effectiveRankingMode === 'pref'
      ? firstTimeVisits.firstTimePrefectureCount
      : effectiveRankingMode === 'muni'
        ? firstTimeVisits.firstTimeMunicipalityCount
        : firstTimePlaceCount;

  const maxPrefCount = Math.max(1, displayedPrefectures[0]?.outingCount ?? 1);
  const maxMuniCount = Math.max(1, displayedMunicipalities[0]?.outingCount ?? 1);
  const maxPlaceCount = Math.max(1, displayedPlaces[0]?.outingCount ?? 1);
  const maxWeekdayCount = Math.max(1, ...insights.weekdays.map((w) => w.count));
  const maxSeasonCount = Math.max(1, ...insights.seasons.map((s) => s.count));

  const visibleTransports = transportStats.filter((t) => t.distanceKm >= 0.5).slice(0, 6);
  const overnightPct =
    scopedTrips.length > 0 ? Math.round((insights.overnightCount / scopedTrips.length) * 100) : 0;

  // 制覇状況は全期間のみ。年・月単位はその期間に訪れたエリアだけを表示する
  const isCoverageView = period.mode === 'all';
  const visitedRegions = insights.regions.filter((reg) => reg.visitedCount > 0);
  const displayedPrefCoverage = insights.prefectureMuniProgress
    .filter((item) => (isCoverageView && prefCoverageAll) || item.visitedCount > 0)
    .slice()
    .sort((a, b) => {
      if (!isCoverageView) {
        return b.visitedCount - a.visitedCount;
      }
      if (prefCoverageSort === 'rate') {
        return b.coveragePct - a.coveragePct || b.visitedCount - a.visitedCount;
      }
      return 0;
    });

  // Derived data for the currently open Prefecture Municipality Map modal
  const activePrefModalData = useMemo(() => {
    if (!mapModalPref) return null;
    const progress = insights.prefectureMuniProgress.find((p) => p.prefecture === mapModalPref);
    const visitedInPref = municipalities.filter(
      (m) => m.isDomestic && m.prefecture === mapModalPref
    );
    const firstCodes = new Set<string>();
    const group = firstTimeVisits.municipalityGroups.find(
      (g) => g.isDomestic && g.prefecture === mapModalPref
    );
    if (group) {
      for (const item of group.items) {
        if (item.isFirstVisit) firstCodes.add(item.code);
      }
    }
    return {
      prefecture: mapModalPref,
      visitedCount: progress?.visitedCount ?? visitedInPref.length,
      totalCount: progress?.totalCount ?? 0,
      visitedMunicipalities: visitedInPref,
      firstVisitCodes: firstCodes,
    };
  }, [mapModalPref, insights.prefectureMuniProgress, municipalities, firstTimeVisits.municipalityGroups]);

  return (
    <div className="section-stack" role="tabpanel" aria-label="サマリ">
      {/* 1. 5 Equal-Status Top KPI Cards (with consolidated highlights & multiline breakdown) */}
      <section className="kpi-grid kpi-grid-4" aria-label="おでかけサマリー">
        {/* Card 1: 移動距離 (+ 最遠のおでかけ / 1回最長移動距離 / 1回平均) */}
        <div className="kpi-card">
          <span className="kpi-label">移動距離</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">
              {Math.round(summaryTotalDistanceKm).toLocaleString('ja-JP')}
            </span>
            <span className="kpi-unit">km</span>
          </div>
          <div className="kpi-note-lines tabular">
            <span
              className="kpi-note-line"
              title={
                showMonthlyRate
                  ? `収録期間（${safeMonths}ヶ月）あたり`
                  : `${period.year}年${period.month}月（${daysInSelectedMonth}日）あたり`
              }
            >
              {showMonthlyRate
                ? `${Math.round(avgMonthlyDistanceKm).toLocaleString('ja-JP')} km/月`
                : `${formatAvgOneDecimal(avgDailyDistanceKm)} km/日`}
            </span>
            {scopedTrips.length > 0 && (
              <span className="kpi-note-line">
                平均 {Math.round(insights.avgTripDistanceKm).toLocaleString('ja-JP')} km/回
              </span>
            )}
            {insights.farthestTrip && (
              <button
                type="button"
                className="kpi-highlight-btn"
                title={`最遠のおでかけ: ${insights.farthestTrip.title}（${insights.farthestTrip.startDate}）を軌跡で見る`}
                onClick={() => onSelectTrip(insights.farthestTrip!)}
              >
                <span className="kpi-highlight-tag">
                  <Compass size={11} aria-hidden="true" />
                  最遠
                </span>
                <span className="kpi-highlight-text">
                  約{Math.round(insights.farthestTrip.maxDistanceFromHomeKm).toLocaleString('ja-JP')}km ·{' '}
                  {insights.farthestTrip.title}
                </span>
              </button>
            )}
            {insights.longestDistanceTrip && (
              <button
                type="button"
                className="kpi-highlight-btn"
                title={`1回の最長移動距離: ${insights.longestDistanceTrip.title}（${insights.longestDistanceTrip.startDate}）を軌跡で見る`}
                onClick={() => onSelectTrip(insights.longestDistanceTrip!)}
              >
                <span className="kpi-highlight-tag">
                  <Navigation size={11} aria-hidden="true" />
                  1回最長
                </span>
                <span className="kpi-highlight-text">
                  {Math.round(insights.longestDistanceTrip.totalMoveDistanceKm).toLocaleString('ja-JP')}km ·{' '}
                  {insights.longestDistanceTrip.title}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Card 2: お出かけ回数 (宿泊・日帰りは別行で単位「回」付き) */}
        <div className="kpi-card">
          <span className="kpi-label">お出かけ回数</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{scopedTrips.length}</span>
            <span className="kpi-unit">回</span>
          </div>
          <div className="kpi-note-lines tabular">
            {showMonthlyRate && (
              <span className="kpi-note-line" title={`収録期間（${safeMonths}ヶ月）あたり`}>
                {formatAvgOneDecimal(avgMonthlyOutings)} 回/月
              </span>
            )}
            <span className="kpi-note-line">
              宿泊 {insights.overnightCount}回
              {scopedTrips.length > 0 ? `（${overnightPct}%）` : ''}
            </span>
            <span className="kpi-note-line">日帰り {insights.dayTripCount}回</span>
          </div>
        </div>

        {/* Card 3: おでかけ日数 (総宿泊 -> 宿泊, 最長のおでかけ統合) */}
        <div className="kpi-card">
          <span className="kpi-label">おでかけ日数</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{totalOutingDays}</span>
            <span className="kpi-unit">日</span>
          </div>
          <div className="kpi-note-lines tabular">
            {showMonthlyRate && (
              <span className="kpi-note-line" title={`収録期間（${safeMonths}ヶ月）あたり`}>
                {formatAvgOneDecimal(avgMonthlyDays)} 日/月
              </span>
            )}
            <span className="kpi-note-line">宿泊 {insights.totalNights}泊</span>
            {scopedTrips.length > 0 && (
              <span className="kpi-note-line">
                平均 {formatAvgOneDecimal(insights.avgTripDays)} 日/回
              </span>
            )}
            {insights.longestDaysTrip && (
              <button
                type="button"
                className="kpi-highlight-btn"
                title={`最長のおでかけ: ${insights.longestDaysTrip.title}（${insights.longestDaysTrip.startDate}）を軌跡で見る`}
                onClick={() => onSelectTrip(insights.longestDaysTrip!)}
              >
                <span className="kpi-highlight-tag">
                  <Calendar size={11} aria-hidden="true" />
                  最長
                </span>
                <span className="kpi-highlight-text">
                  {insights.longestDaysTrip.nights > 0
                    ? `${insights.longestDaysTrip.nights}泊${insights.longestDaysTrip.days}日`
                    : `${insights.longestDaysTrip.days}日間`}{' '}
                  · {insights.longestDaysTrip.title}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Card 4: 訪れた場所（都道府県 + 市区町村を1枚に集約。制覇率は全期間のみ） */}
        <div className="kpi-card kpi-card-places" id="kpi-visited-places">
          <span className="kpi-label">訪れた場所</span>
          <div className="kpi-dual-values">
            <div className="kpi-value-row">
              <span className="kpi-value tabular">{prefectures.length}</span>
              <span className="kpi-unit">
                {period.mode === 'all' ? '/ 47 都道府県' : '都道府県'}
              </span>
            </div>
            <div className="kpi-value-row">
              <span className="kpi-value tabular">
                {insights.visitedDomesticMunicipalityCount.toLocaleString('ja-JP')}
              </span>
              <span className="kpi-unit tabular">
                {period.mode === 'all'
                  ? `/ ${insights.totalDomesticMunicipalities.toLocaleString('ja-JP')} 市区町村`
                  : '市区町村'}
              </span>
            </div>
          </div>
          <div className="kpi-note-lines tabular">
            {period.mode === 'all' ? (
              <span className="kpi-note-line">
                制覇率 {coveragePct}% / {muniCoveragePctStr}%
              </span>
            ) : firstTimeVisits.firstTimePrefectureCount > 0 ||
              firstTimeVisits.firstTimeMunicipalityCount > 0 ? (
              <span className="kpi-first-highlight">
                <Sparkles size={12} aria-hidden="true" />
                初訪問 +{firstTimeVisits.firstTimePrefectureCount}都道府県 / +
                {firstTimeVisits.firstTimeMunicipalityCount}市区町村
              </span>
            ) : (
              <span className="kpi-note-line">初訪問 0</span>
            )}
            {overseasCountries.length > 0 && (
              <span className="kpi-note-line">海外 {overseasCountries.length}ヶ国</span>
            )}
          </div>
        </div>
      </section>

      {/* 2. Period Time-Series Chart (Immediate Trend & Period Drill-down) */}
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

      {/* 3. Most Visited Ranking (with First-Visit Toggle) + Outing Tendencies */}
      <div className="summary-two-col">
        {/* Most Visited Ranking Card (都道府県 -> 市区町村 -> 場所 + 初来訪トグル) */}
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
                {effectiveFirstVisitOnly
                  ? `${periodNoun}に初めて訪れたおでかけ先（タップでお出かけ先一覧へ）`
                  : 'おでかけ回数が多い上位エリア（タップでお出かけ先一覧へ）'}
              </p>
            </div>
            <div className="ranking-header-controls">
              <div className="segmented" role="tablist" aria-label="ランキング単位">
                <button
                  id="ranking-mode-pref"
                  type="button"
                  role="tab"
                  aria-selected={effectiveRankingMode === 'pref'}
                  className={`segmented-btn ${effectiveRankingMode === 'pref' ? 'active' : ''}`}
                  style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                  onClick={() => setRankingMode('pref')}
                >
                  都道府県
                </button>
                <button
                  id="ranking-mode-muni"
                  type="button"
                  role="tab"
                  aria-selected={effectiveRankingMode === 'muni'}
                  className={`segmented-btn ${effectiveRankingMode === 'muni' ? 'active' : ''}`}
                  style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                  onClick={() => setRankingMode('muni')}
                >
                  市区町村
                </button>
                {places.length > 0 && (
                  <button
                    id="ranking-mode-place"
                    type="button"
                    role="tab"
                    aria-selected={effectiveRankingMode === 'place'}
                    className={`segmented-btn ${effectiveRankingMode === 'place' ? 'active' : ''}`}
                    style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                    onClick={() => setRankingMode('place')}
                  >
                    場所
                  </button>
                )}
              </div>

              <button
                id="ranking-toggle-first-visit"
                type="button"
                role="switch"
                aria-checked={effectiveFirstVisitOnly}
                disabled={period.mode === 'all'}
                title={
                  period.mode === 'all'
                    ? '年単位・月単位で初来訪のみに絞り込めます'
                    : 'この期間に初めて訪れた場所だけを表示'
                }
                className={`first-visit-switch ${effectiveFirstVisitOnly ? 'active' : ''}`}
                onClick={() => setFirstVisitOnly((v) => !v)}
              >
                <Sparkles size={12} aria-hidden="true" />
                <span>初来訪</span>
                {period.mode !== 'all' && (
                  <span className="first-visit-switch-count tabular">{activeFirstVisitCount}</span>
                )}
                <span className="toggle-track" aria-hidden="true">
                  <span className="toggle-thumb" />
                </span>
              </button>
            </div>
          </div>

          {effectiveRankingMode === 'pref' ? (
            displayedPrefectures.length === 0 ? (
              <div className="summary-empty-note">
                {effectiveFirstVisitOnly
                  ? `${periodNoun}に初めて訪れた都道府県はありません。`
                  : 'ランキング対象のおでかけデータがありません。'}
              </div>
            ) : (
              <ol className={`ranking-list ${effectiveFirstVisitOnly ? 'ranking-list-scrollable' : ''}`}>
                {displayedPrefectures.map((p, idx) => {
                  const label = p.isDomestic ? p.prefecture : p.country;
                  const firstInfo = firstPrefMap.get(label);
                  const isFirst = firstInfo?.isFirstVisit === true;
                  const pct = Math.max(8, Math.round((p.outingCount / maxPrefCount) * 100));
                  const rankClass =
                    idx === 0 ? 'rank-1' : idx === 1 ? 'rank-2' : idx === 2 ? 'rank-3' : '';
                  return (
                    <li key={label} className="ranking-row">
                      <button
                        type="button"
                        className={`ranking-row-btn ${isFirst ? 'is-first-row' : ''}`}
                        onClick={() => onJumpToArea({ kind: 'pref', value: label })}
                      >
                        <span className={`ranking-badge tabular ${rankClass}`}>{idx + 1}</span>
                        <div className="ranking-main">
                          <div className="ranking-label-row">
                            <span className="ranking-name">
                              {isFirst && <span className="first-badge">初</span>}
                              {!p.isDomestic && <Globe size={12} aria-hidden="true" />}
                              <span>{label}</span>
                              {effectiveFirstVisitOnly && firstInfo && (
                                <span className="ranking-area-sub tabular">
                                  {formatShortDate(firstInfo.firstVisitDate, period.mode)}
                                </span>
                              )}
                            </span>
                            <span className="ranking-metric tabular">
                              <strong>{p.outingCount}回</strong>
                              <span className="ranking-sub">
                                {p.municipalityCount}エリア · {formatDurationMin(p.durationMin)}
                              </span>
                            </span>
                          </div>
                          <div className="ranking-bar-track">
                            <div
                              className={`ranking-bar-fill ${isFirst ? 'is-first' : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )
          ) : effectiveRankingMode === 'muni' ? (
            displayedMunicipalities.length === 0 ? (
              <div className="summary-empty-note">
                {effectiveFirstVisitOnly
                  ? `${periodNoun}に初めて訪れた市区町村はありません。`
                  : 'ランキング対象のおでかけデータがありません。'}
              </div>
            ) : (
              <ol className={`ranking-list ${effectiveFirstVisitOnly ? 'ranking-list-scrollable' : ''}`}>
                {displayedMunicipalities.map((m, idx) => {
                  const firstInfo = firstMuniMap.get(m.code);
                  const isFirst = firstInfo?.isFirstVisit === true;
                  const pct = Math.max(8, Math.round((m.outingCount / maxMuniCount) * 100));
                  const rankClass =
                    idx === 0 ? 'rank-1' : idx === 1 ? 'rank-2' : idx === 2 ? 'rank-3' : '';
                  return (
                    <li key={m.code} className="ranking-row">
                      <button
                        type="button"
                        className={`ranking-row-btn ${isFirst ? 'is-first-row' : ''}`}
                        onClick={() => onJumpToArea({ kind: 'muni', value: m.code })}
                      >
                        <span className={`ranking-badge tabular ${rankClass}`}>{idx + 1}</span>
                        <div className="ranking-main">
                          <div className="ranking-label-row">
                            <span className="ranking-name">
                              {isFirst && <span className="first-badge">初</span>}
                              <span>{m.fullLabel}</span>
                              {effectiveFirstVisitOnly && firstInfo && (
                                <span className="ranking-area-sub tabular">
                                  {formatShortDate(firstInfo.firstVisitDate, period.mode)}
                                </span>
                              )}
                            </span>
                            <span className="ranking-metric tabular">
                              <strong>{m.outingCount}回</strong>
                              <span className="ranking-sub">{formatDurationMin(m.durationMin)}</span>
                            </span>
                          </div>
                          <div className="ranking-bar-track">
                            <div
                              className={`ranking-bar-fill ${isFirst ? 'is-first' : ''}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )
          ) : displayedPlaces.length === 0 ? (
            <div className="summary-empty-note">
              {effectiveFirstVisitOnly
                ? `${periodNoun}に初めて訪れた場所はありません。`
                : 'ランキング対象の場所データがありません。'}
            </div>
          ) : (
            <ol className={`ranking-list ${effectiveFirstVisitOnly ? 'ranking-list-scrollable' : ''}`}>
              {displayedPlaces.map((p, idx) => {
                const pct = Math.max(8, Math.round((p.outingCount / maxPlaceCount) * 100));
                const rankClass =
                  idx === 0 ? 'rank-1' : idx === 1 ? 'rank-2' : idx === 2 ? 'rank-3' : '';
                return (
                  <li key={p.key} className="ranking-row">
                    <button
                      type="button"
                      className={`ranking-row-btn ${p.isFirstVisit ? 'is-first-row' : ''}`}
                      onClick={() =>
                        onJumpToArea({ kind: 'place', value: p.key, label: p.placeName })
                      }
                    >
                      <span className={`ranking-badge tabular ${rankClass}`}>{idx + 1}</span>
                      <div className="ranking-main">
                        <div className="ranking-label-row">
                          <span className="ranking-name">
                            {p.isFirstVisit && <span className="first-badge">初</span>}
                            <span>{p.placeName}</span>
                            <span className="ranking-area-sub">{p.areaLabel}</span>
                          </span>
                          <span className="ranking-metric tabular">
                            <strong>{p.outingCount}回</strong>
                            <span className="ranking-sub">{formatDurationMin(p.durationMin)}</span>
                          </span>
                        </div>
                        <div className="ranking-bar-track">
                          <div
                            className={`ranking-bar-fill ${p.isFirstVisit ? 'is-first' : ''}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {/* Outing Tendencies Card (Departure Weekday & Season) */}
        <section
          id="card-outing-highlights"
          className="surface-card"
          aria-label="おでかけの傾向"
        >
          <div className="card-header">
            <div>
              <h2 className="card-title summary-card-heading">
                <Award size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                おでかけの傾向
              </h2>
              <p className="card-subtitle">出発曜日と季節ごとのバランス</p>
            </div>
          </div>

          {scopedTrips.length === 0 ? (
            <div className="summary-empty-note">この期間のおでかけ記録はありません。</div>
          ) : (
            <>
              {/* Departure Day-of-Week Distribution */}
              <div className="summary-subblock" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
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
                    const hPct =
                      w.count > 0 ? Math.max(14, Math.round((w.count / maxWeekdayCount) * 100)) : 4;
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

              {/* Seasonal breakdown in Year / All views */}
              {period.mode !== 'month' && (
                <div className="summary-subblock">
                  <div className="summary-subblock-head">
                    <span>季節別のおでかけ</span>
                  </div>
                  <div className="season-grid">
                    {insights.seasons.map((s) => {
                      const pct =
                        s.count > 0 ? Math.max(10, Math.round((s.count / maxSeasonCount) * 100)) : 0;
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
            </>
          )}
        </section>
      </div>

      {/* 4. Named Places (場所名) Analysis & Summary Card (rendered automatically when place names are available) */}
      {places.length > 0 && (
        <section
          id="card-outing-places"
          className="surface-card"
          aria-label="訪れた場所・スポット分析"
        >
          <div className="card-header">
            <div>
              <h2 className="card-title summary-card-heading">
                <Building2 size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                {periodNoun}に訪れた場所（スポット）
              </h2>
              <p className="card-subtitle">
                {period.mode === 'all'
                  ? '場所名が取得できたスポット別の訪問回数・滞在時間（タップでお出かけ先一覧へ）'
                  : '場所名が取得できたスポット別の集計 · ハイライト（初）はこの期間の初訪問'}
              </p>
            </div>
            <span className="summary-count-pill tabular">
              {period.mode !== 'all' && firstTimePlaceCount > 0
                ? `${places.length}スポット（初 ${firstTimePlaceCount}）`
                : `${places.length}スポット`}
            </span>
          </div>

          <div className="place-summary-highlights">
            {topPlaces[0] && (
              <button
                type="button"
                className="highlight-record-tile clickable"
                onClick={() =>
                  onJumpToArea({
                    kind: 'place',
                    value: topPlaces[0].key,
                    label: topPlaces[0].placeName,
                  })
                }
              >
                <span className="highlight-record-kicker">
                  <Trophy size={13} aria-hidden="true" />
                  最多訪問スポット
                </span>
                <strong className="highlight-record-val">{topPlaces[0].placeName}</strong>
                <span className="highlight-record-sub tabular">
                  {topPlaces[0].areaLabel} · {topPlaces[0].outingCount}回 / 滞在{' '}
                  {formatDurationMin(topPlaces[0].durationMin)}
                </span>
              </button>
            )}
            {longestStayPlace && (
              <button
                type="button"
                className="highlight-record-tile clickable"
                onClick={() =>
                  onJumpToArea({
                    kind: 'place',
                    value: longestStayPlace.key,
                    label: longestStayPlace.placeName,
                  })
                }
              >
                <span className="highlight-record-kicker">
                  <Compass size={13} aria-hidden="true" />
                  最長滞在スポット
                </span>
                <strong className="highlight-record-val">{longestStayPlace.placeName}</strong>
                <span className="highlight-record-sub tabular">
                  {longestStayPlace.areaLabel} · 計{' '}
                  {formatDurationMin(longestStayPlace.durationMin)}（{longestStayPlace.outingCount}回）
                </span>
              </button>
            )}
          </div>

          <div className="place-summary-grid">
            {places.map((p) => (
              <button
                key={p.key}
                type="button"
                className={`place-summary-chip ${p.isFirstVisit ? 'is-first' : ''}`}
                title={`${p.placeName}（${p.areaLabel} · 訪問 ${p.outingCount}回 / 滞在 ${formatDurationMin(p.durationMin)}）のおでかけ一覧を見る`}
                onClick={() =>
                  onJumpToArea({ kind: 'place', value: p.key, label: p.placeName })
                }
              >
                <div className="place-summary-chip-top">
                  {p.isFirstVisit && <span className="first-badge">初</span>}
                  <span className="place-summary-chip-name">{p.placeName}</span>
                </div>
                <div className="place-summary-chip-meta tabular">
                  <span>{p.areaLabel}</span>
                  <span>
                    {p.outingCount}回 · {formatDurationMin(p.durationMin)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {places.length === 0 && scopedTrips.length > 0 && onOpenPlaceSettings && (
        <section
          id="card-outing-places-hint"
          className="surface-card place-discover-banner"
          aria-label="場所名取得のご案内"
        >
          <div className="place-discover-text">
            <Building2
              size={18}
              style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 2 }}
              aria-hidden="true"
            />
            <div>
              <strong>場所名（スポット）別のランキング・分析も利用できます</strong>
              <span>
                設定タブで Google Places API キーを入力して自動取得するか、よく行く場所を手動で登録するとスポット別集計が表示されます
              </span>
            </div>
          </div>
          <button
            id="btn-open-place-settings"
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onOpenPlaceSettings}
          >
            場所名を設定する
          </button>
        </section>
      )}

      {/* 5. Unified Area Coverage Card (地方別制覇状況 + 都道府県別市区町村制覇状況 in 1 Card) */}
      <section
        id="card-regional-coverage"
        className="surface-card"
        aria-label={isCoverageView ? '地方別・都道府県別の制覇状況' : `${periodNoun}に訪れたエリア`}
      >
        <div className="card-header">
          <div>
            <h2 className="card-title summary-card-heading">
              <MapPin size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
              {isCoverageView ? 'エリア別 制覇状況' : `${periodNoun}に訪れたエリア`}
            </h2>
            <p className="card-subtitle tabular">
              {!isCoverageView
                ? `${prefectures.length}都道府県・${insights.visitedDomesticMunicipalityCount.toLocaleString('ja-JP')}市区町村を訪問（タップで地図を表示）`
                : coverageScope === 'region'
                ? coverageMode === 'pref'
                  ? `国内47都道府県のうち ${prefectures.length}都道府県を訪問（${coveragePct}%）`
                  : `全国${insights.totalDomesticMunicipalities.toLocaleString('ja-JP')}市区町村のうち ${insights.visitedDomesticMunicipalityCount.toLocaleString('ja-JP')}市区町村を訪問（${muniCoveragePctStr}%）`
                : '各都道府県内の市区町村制覇率（タップで地図を表示）'}
            </p>
          </div>
          <div className="pref-coverage-controls">
            <div className="segmented" role="tablist" aria-label="制覇状況の表示切替">
              <button
                id="coverage-scope-region"
                type="button"
                role="tab"
                aria-selected={coverageScope === 'region'}
                className={`segmented-btn ${coverageScope === 'region' ? 'active' : ''}`}
                style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                onClick={() => setCoverageScope('region')}
              >
                地方別
              </button>
              <button
                id="coverage-scope-pref"
                type="button"
                role="tab"
                aria-selected={coverageScope === 'pref'}
                className={`segmented-btn ${coverageScope === 'pref' ? 'active' : ''}`}
                style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.75rem' }}
                onClick={() => setCoverageScope('pref')}
              >
                都道府県別
              </button>
            </div>

            {!isCoverageView ? null : coverageScope === 'region' ? (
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
            ) : (
              <>
                <div className="segmented" role="tablist" aria-label="表示範囲">
                  <button
                    id="pref-coverage-visited"
                    type="button"
                    role="tab"
                    aria-selected={!prefCoverageAll}
                    className={`segmented-btn ${!prefCoverageAll ? 'active' : ''}`}
                    style={{ padding: '4px 9px', minHeight: 28, fontSize: '0.74rem' }}
                    onClick={() => setPrefCoverageAll(false)}
                  >
                    訪問済み ({prefectures.length})
                  </button>
                  <button
                    id="pref-coverage-all"
                    type="button"
                    role="tab"
                    aria-selected={prefCoverageAll}
                    className={`segmented-btn ${prefCoverageAll ? 'active' : ''}`}
                    style={{ padding: '4px 9px', minHeight: 28, fontSize: '0.74rem' }}
                    onClick={() => setPrefCoverageAll(true)}
                  >
                    全47都道府県
                  </button>
                </div>
                <div className="segmented" role="tablist" aria-label="並び順">
                  <button
                    id="pref-coverage-sort-rate"
                    type="button"
                    role="tab"
                    aria-selected={prefCoverageSort === 'rate'}
                    className={`segmented-btn ${prefCoverageSort === 'rate' ? 'active' : ''}`}
                    style={{ padding: '4px 9px', minHeight: 28, fontSize: '0.74rem' }}
                    onClick={() => setPrefCoverageSort('rate')}
                  >
                    制覇率順
                  </button>
                  <button
                    id="pref-coverage-sort-jis"
                    type="button"
                    role="tab"
                    aria-selected={prefCoverageSort === 'jis'}
                    className={`segmented-btn ${prefCoverageSort === 'jis' ? 'active' : ''}`}
                    style={{ padding: '4px 9px', minHeight: 28, fontSize: '0.74rem' }}
                    onClick={() => setPrefCoverageSort('jis')}
                  >
                    北→南順
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {!isCoverageView && coverageScope === 'region' ? (
          visitedRegions.length === 0 ? (
            <div className="summary-empty-note">この期間に訪れた国内の都道府県はありません。</div>
          ) : (
            <div className="region-progress-list region-progress-grid">
              {visitedRegions.map((reg) => (
                <div key={reg.id} className="region-progress-row region-visited-row">
                  <div className="region-progress-head">
                    <span className="region-name">{reg.label}</span>
                    <span className="region-fraction tabular">
                      <strong>{reg.visitedCount}</strong>都道府県 ·{' '}
                      <strong>{reg.visitedMunicipalityCount.toLocaleString('ja-JP')}</strong>
                      市区町村
                    </span>
                  </div>
                  <div className="region-visited-chips">
                    {reg.visitedPrefectures.map((prefName) => {
                      const isFirst = firstPrefMap.get(prefName)?.isFirstVisit === true;
                      return (
                        <button
                          key={prefName}
                          type="button"
                          className={`region-pref-chip ${isFirst ? 'is-first' : ''}`}
                          title={`${prefName}の訪問済み市区町村マップを開く`}
                          onClick={() => setMapModalPref(prefName)}
                        >
                          {isFirst && <span className="first-badge">初</span>}
                          <span>{prefName}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )
        ) : coverageScope === 'region' ? (
          <div className="region-progress-list region-progress-grid">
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
                    <div className="region-visited-chips">
                      {reg.visitedPrefectures.map((prefName) => {
                        const isFirst = firstPrefMap.get(prefName)?.isFirstVisit === true;
                        return (
                          <button
                            key={prefName}
                            type="button"
                            className={`region-pref-chip ${isFirst ? 'is-first' : ''}`}
                            title={`${prefName}の訪問済み市区町村マップを開く`}
                            onClick={() => setMapModalPref(prefName)}
                          >
                            {isFirst && <span className="first-badge">初</span>}
                            <span>{prefName}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : displayedPrefCoverage.length === 0 ? (
          <div className="summary-empty-note">この期間に訪れた国内の都道府県はありません。</div>
        ) : (
          <div className="pref-muni-coverage-grid">
            {displayedPrefCoverage.map((item) => {
              const pctText = `${formatCoveragePct(item.visitedCount, item.totalCount, 1)}%`;
              const barPct =
                item.visitedCount > 0 ? Math.max(2, Math.min(100, item.coveragePct)) : 0;
              const isComplete = item.totalCount > 0 && item.visitedCount >= item.totalCount;
              const isFirst = firstPrefMap.get(item.prefecture)?.isFirstVisit === true;
              return (
                <button
                  key={item.prefecture}
                  type="button"
                  className={`pref-coverage-row-btn ${item.visitedCount === 0 ? 'unvisited' : ''}`}
                  title={`${item.prefecture}の訪問済み市区町村マップを開く`}
                  onClick={() => setMapModalPref(item.prefecture)}
                >
                  <div className="region-progress-head">
                    <span className="region-name" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      {isFirst && <span className="first-badge">初</span>}
                      {item.prefecture}
                    </span>
                    <span className="pref-coverage-row-head-right">
                      {isCoverageView ? (
                        <span className="region-fraction tabular">
                          <strong>{item.visitedCount}</strong> / {item.totalCount}
                          <span className="region-pct"> ({pctText})</span>
                        </span>
                      ) : (
                        <span className="region-fraction tabular">
                          <strong>{item.visitedCount}</strong>市区町村
                        </span>
                      )}
                      <span className="pref-coverage-map-hint" aria-hidden="true">
                        <MapIcon size={13} />
                      </span>
                    </span>
                  </div>
                  {isCoverageView && (
                    <div className="region-bar-track">
                      <div
                        className={`region-bar-fill ${isComplete ? 'complete' : ''}`}
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 6. Transport Mode Breakdown (Full Width Footer Card) */}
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
            <p className="card-subtitle">タイムラインに記録された移動距離・時間の構成比</p>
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

      {/* Interactive Prefecture Municipality Choropleth Popup */}
      {activePrefModalData && (
        <PrefectureMapModal
          prefecture={activePrefModalData.prefecture}
          visitedCount={activePrefModalData.visitedCount}
          totalCount={activePrefModalData.totalCount}
          visitedMunicipalities={activePrefModalData.visitedMunicipalities}
          firstVisitCodes={activePrefModalData.firstVisitCodes}
          onJumpToOutings={(filter) => {
            setMapModalPref(null);
            onJumpToArea(filter);
          }}
          onClose={() => setMapModalPref(null)}
        />
      )}
    </div>
  );
}
