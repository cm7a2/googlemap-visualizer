import {
  Compass,
  FolderOpen,
  Home,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ImportView } from './components/ImportView';
import { OutingList } from './components/OutingList';
import { OutingMapView } from './components/OutingMapView';
import { PeriodFilterBar } from './components/PeriodFilterBar';
import {
  TrajectoryCinemaModal,
  type CinemaMapTheme,
  type CinemaOutingNav,
  type CinemaPlaybackSpeed,
} from './components/TrajectoryCinemaModal';
import type {
  DetectedTrip,
  OutingThresholdKm,
  ParsedTimelineData,
  PeriodFilter,
} from './types/timeline';
import {
  aggregateOutingAreas,
  computeTimelineAnalytics,
  detectAllTrips,
  detectHomeBase,
  detectWorkBases,
} from './utils/analytics';
import {
  buildOutingRouteTrack,
  buildPeriodOutingTrack,
  type AnimatedOutingTrack,
} from './utils/routeAnimation';
import { buildSampleTimelineJson } from './utils/sampleData';
import { parseTimelineFiles } from './utils/timelineParser';
import type { WorkerMessage } from './workers/parseWorker';

const EXCLUDED_AREAS_STORAGE_KEY = 'odekake_excluded_areas_v1';

interface ExcludedArea {
  code: string;
  label: string;
}

function loadExcludedAreas(): ExcludedArea[] {
  try {
    const raw = window.localStorage.getItem(EXCLUDED_AREAS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ExcludedArea =>
        item && typeof item.code === 'string' && typeof item.label === 'string'
    );
  } catch {
    return [];
  }
}

type AreaFilter =
  | { kind: 'pref'; value: string }
  | { kind: 'muni'; value: string }
  | null;

type CinemaSelection =
  | { kind: 'trip'; tripId: string }
  | { kind: 'period' }
  | null;

export default function App() {
  const [timelineData, setTimelineData] = useState<ParsedTimelineData | null>(null);
  const [period, setPeriod] = useState<PeriodFilter>(() => ({
    mode: 'year',
    year: new Date().getFullYear(),
    month: 1,
  }));
  const [thresholdKm, setThresholdKm] = useState<OutingThresholdKm>(30);
  const [cinemaSelection, setCinemaSelection] = useState<CinemaSelection>(null);
  const [areaFilter, setAreaFilter] = useState<AreaFilter>(null);
  const [excludedAreas, setExcludedAreas] = useState<ExcludedArea[]>(() => loadExcludedAreas());
  const [excludeWorkplaces, setExcludeWorkplaces] = useState(true);
  const [hideHomeVicinity, setHideHomeVicinity] = useState(true);

  // Parsing state
  const [isParsing, setIsParsing] = useState(false);
  const [progress, setProgress] = useState<{ stage: string; percent: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const workerRef = useRef<Worker | null>(null);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
    };
  }, []);

  const applyParsedData = useCallback((parsed: ParsedTimelineData) => {
    const latestYear = parsed.availableYears[0] ?? new Date().getFullYear();
    const latestMonths = parsed.availableMonthsByYear[latestYear] ?? [1];
    const latestMonth = latestMonths[latestMonths.length - 1] ?? 1;

    setTimelineData(parsed);
    setPeriod({
      mode: parsed.availableYears.length > 0 ? 'year' : 'all',
      year: latestYear,
      month: latestMonth,
    });
    setCinemaSelection(null);
    setAreaFilter(null);
    setError(null);
  }, []);

  const handleSelectFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;

      setError(null);
      setIsParsing(true);
      setProgress({ stage: '読み込みを準備しています...', percent: 10 });

      if (typeof Worker !== 'undefined') {
        try {
          workerRef.current?.terminate();
          const worker = new Worker(new URL('./workers/parseWorker.ts', import.meta.url), {
            type: 'module',
          });
          workerRef.current = worker;

          worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
            const msg = event.data;
            if (msg.type === 'progress') {
              setProgress({ stage: msg.stage, percent: msg.percent });
            } else if (msg.type === 'result') {
              setIsParsing(false);
              setProgress(null);
              applyParsedData(msg.data);
              worker.terminate();
              workerRef.current = null;
            } else if (msg.type === 'error') {
              setIsParsing(false);
              setProgress(null);
              setError(msg.message);
              worker.terminate();
              workerRef.current = null;
            }
          };

          worker.onerror = (e) => {
            setIsParsing(false);
            setProgress(null);
            setError(`解析ワーカーでエラーが発生しました: ${e.message || '不明なエラー'}`);
            worker.terminate();
            workerRef.current = null;
          };

          worker.postMessage({ files });
          return;
        } catch {
          // Fallback to main thread below
        }
      }

      try {
        const entries: Array<{ name: string; data: unknown }> = [];
        for (let i = 0; i < files.length; i++) {
          setProgress({
            stage: `ファイルを読み込み中 (${i + 1}/${files.length})...`,
            percent: Math.round(((i + 0.5) / files.length) * 80),
          });
          const text = await files[i].text();
          entries.push({ name: files[i].name, data: JSON.parse(text) });
        }
        const parsed = parseTimelineFiles(entries);
        applyParsedData(parsed);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'ファイルの読み込みに失敗しました。有効なタイムラインJSONを選択してください。'
        );
      } finally {
        setIsParsing(false);
        setProgress(null);
      }
    },
    [applyParsedData]
  );

  const handleLoadSample = useCallback(() => {
    setError(null);
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'sample_Timeline.json（デモ）', data: sample }]);
    applyParsedData(parsed);
  }, [applyParsedData]);

  // Global home base, auto-detected workplace(s), & threshold-filtered outings
  const homeBase = useMemo(
    () => (timelineData ? detectHomeBase(timelineData) : null),
    [timelineData]
  );

  const workBases = useMemo(
    () => (timelineData ? detectWorkBases(timelineData, homeBase) : []),
    [timelineData, homeBase]
  );

  const excludedMuniCodes = useMemo(
    () => excludedAreas.map((a) => a.code),
    [excludedAreas]
  );

  const handleExcludeArea = useCallback((code: string, label: string) => {
    setExcludedAreas((prev) => {
      if (prev.some((a) => a.code === code)) return prev;
      const next = [...prev, { code, label }];
      try {
        window.localStorage.setItem(EXCLUDED_AREAS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
    setAreaFilter((curr) => (curr?.kind === 'muni' && curr.value === code ? null : curr));
    setCinemaSelection(null);
  }, []);

  const handleRestoreArea = useCallback((code: string) => {
    setExcludedAreas((prev) => {
      const next = prev.filter((a) => a.code !== code);
      try {
        window.localStorage.setItem(EXCLUDED_AREAS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const allTrips = useMemo(
    () =>
      timelineData
        ? detectAllTrips(
            timelineData,
            homeBase,
            thresholdKm,
            {},
            excludeWorkplaces ? workBases : [],
            excludeWorkplaces ? excludedMuniCodes : [],
            { includeWorkVisits: !excludeWorkplaces }
          )
        : [],
    [timelineData, homeBase, thresholdKm, excludeWorkplaces, workBases, excludedMuniCodes]
  );

  const analytics = useMemo(
    () =>
      timelineData
        ? computeTimelineAnalytics(timelineData, period, homeBase, allTrips, {})
        : null,
    [timelineData, period, homeBase, allTrips]
  );

  const periodTrips = useMemo(() => analytics?.trips ?? [], [analytics]);
  const outingAreas = useMemo(() => aggregateOutingAreas(periodTrips), [periodTrips]);

  const filteredTrips = useMemo(() => {
    if (!areaFilter) return periodTrips;
    if (areaFilter.kind === 'pref') {
      return periodTrips.filter(
        (t) => t.prefectures.includes(areaFilter.value) || t.countries.includes(areaFilter.value)
      );
    }
    return periodTrips.filter((t) => t.municipalities.some((m) => m.code === areaFilter.value));
  }, [periodTrips, areaFilter]);

  const periodTitle = useMemo(() => {
    if (period.mode === 'year') return `${period.year}年のおでかけ軌跡`;
    if (period.mode === 'month') return `${period.year}年${period.month}月のおでかけ軌跡`;
    return '全期間のおでかけ軌跡';
  }, [period]);

  const periodPlayLabel = useMemo(() => {
    if (period.mode === 'year') return `${period.year}年全体を再生`;
    if (period.mode === 'month') return `${period.month}月全体を再生`;
    return '全期間の軌跡を再生';
  }, [period]);

  const [cinemaTheme, setCinemaTheme] = useState<CinemaMapTheme>('dark');
  const [cinemaSpeed, setCinemaSpeed] = useState<CinemaPlaybackSpeed>(1);

  const maskHomeRadiusKm = hideHomeVicinity ? 5 : 0;

  // Active fullscreen cinema track (either a selected outing OR the entire year/month/period!)
  const activeCinemaTrack: AnimatedOutingTrack | null = useMemo(() => {
    if (!cinemaSelection) return null;
    if (cinemaSelection.kind === 'trip') {
      const trip = filteredTrips.find((t) => t.id === cinemaSelection.tripId);
      if (!trip) return null;
      return buildOutingRouteTrack(trip, homeBase, maskHomeRadiusKm);
    }
    return buildPeriodOutingTrack(filteredTrips, homeBase, periodTitle, maskHomeRadiusKm);
  }, [cinemaSelection, filteredTrips, homeBase, periodTitle, maskHomeRadiusKm]);

  // Chronological Left (昔) / Right (最近) swipe & arrow navigation for individual outings, years, and months
  const cinemaOutingNav: CinemaOutingNav | undefined = useMemo(() => {
    if (!cinemaSelection) return undefined;

    if (cinemaSelection.kind === 'trip') {
      if (filteredTrips.length <= 1) return undefined;
      // Ascending chronological order: index 0 = oldest (昔), index N-1 = newest (最近)
      const chronological = [...filteredTrips].sort((a, b) => a.startMs - b.startMs);
      const idx = chronological.findIndex((t) => t.id === cinemaSelection.tripId);
      if (idx < 0) return undefined;
      const prevTrip = idx > 0 ? chronological[idx - 1] : null;
      const nextTrip = idx < chronological.length - 1 ? chronological[idx + 1] : null;
      return {
        currentIndex: idx,
        totalCount: chronological.length,
        prevTitle: prevTrip ? prevTrip.title : null,
        nextTitle: nextTrip ? nextTrip.title : null,
        unitLabel: 'おでかけ',
        onPrev: () => {
          if (prevTrip) setCinemaSelection({ kind: 'trip', tripId: prevTrip.id });
        },
        onNext: () => {
          if (nextTrip) setCinemaSelection({ kind: 'trip', tripId: nextTrip.id });
        },
      };
    }

    // Period cinema (year or month) swipe navigation across years/months that contain outings
    if (period.mode === 'year') {
      const yearSet = new Set<number>([period.year]);
      for (const trip of allTrips) {
        const y = Number(trip.startDate.slice(0, 4));
        if (Number.isFinite(y) && y > 1900) yearSet.add(y);
      }
      const yearsAsc = Array.from(yearSet).sort((a, b) => a - b);
      if (yearsAsc.length <= 1) return undefined;
      const idx = yearsAsc.indexOf(period.year);
      if (idx < 0) return undefined;
      const prevYear = idx > 0 ? yearsAsc[idx - 1] : null;
      const nextYear = idx < yearsAsc.length - 1 ? yearsAsc[idx + 1] : null;
      return {
        currentIndex: idx,
        totalCount: yearsAsc.length,
        prevTitle: prevYear !== null ? `${prevYear}年` : null,
        nextTitle: nextYear !== null ? `${nextYear}年` : null,
        unitLabel: '年',
        onPrev: () => {
          if (prevYear !== null) {
            setAreaFilter(null);
            setPeriod((p) => ({ ...p, mode: 'year', year: prevYear }));
          }
        },
        onNext: () => {
          if (nextYear !== null) {
            setAreaFilter(null);
            setPeriod((p) => ({ ...p, mode: 'year', year: nextYear }));
          }
        },
      };
    }

    if (period.mode === 'month') {
      const ymMap = new Map<number, { year: number; month: number }>();
      ymMap.set(period.year * 12 + period.month, { year: period.year, month: period.month });
      for (const trip of allTrips) {
        const y = Number(trip.startDate.slice(0, 4));
        const m = Number(trip.startDate.slice(5, 7));
        if (Number.isFinite(y) && Number.isFinite(m) && m >= 1 && m <= 12) {
          ymMap.set(y * 12 + m, { year: y, month: m });
        }
      }
      const monthsAsc = Array.from(ymMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, val]) => val);
      if (monthsAsc.length <= 1) return undefined;
      const idx = monthsAsc.findIndex(
        (item) => item.year === period.year && item.month === period.month
      );
      if (idx < 0) return undefined;
      const prevYm = idx > 0 ? monthsAsc[idx - 1] : null;
      const nextYm = idx < monthsAsc.length - 1 ? monthsAsc[idx + 1] : null;
      return {
        currentIndex: idx,
        totalCount: monthsAsc.length,
        prevTitle: prevYm ? `${prevYm.year}年${prevYm.month}月` : null,
        nextTitle: nextYm ? `${nextYm.year}年${nextYm.month}月` : null,
        unitLabel: '月',
        onPrev: () => {
          if (prevYm) {
            setAreaFilter(null);
            setPeriod({ mode: 'month', year: prevYm.year, month: prevYm.month });
          }
        },
        onNext: () => {
          if (nextYm) {
            setAreaFilter(null);
            setPeriod({ mode: 'month', year: nextYm.year, month: nextYm.month });
          }
        },
      };
    }

    return undefined;
  }, [cinemaSelection, filteredTrips, allTrips, period]);

  const totalOutingDays = useMemo(
    () => periodTrips.reduce((sum, t) => sum + t.days, 0),
    [periodTrips]
  );

  const farthestOuting = useMemo(
    () =>
      periodTrips.reduce<DetectedTrip | null>(
        (best, t) => (!best || t.maxDistanceFromHomeKm > best.maxDistanceFromHomeKm ? t : best),
        null
      ),
    [periodTrips]
  );

  const handleSelectTrip = useCallback((trip: DetectedTrip) => {
    setCinemaSelection({ kind: 'trip', tripId: trip.id });
  }, []);

  const handleResetData = useCallback(() => {
    setTimelineData(null);
    setCinemaSelection(null);
    setAreaFilter(null);
    setError(null);
  }, []);

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-inner">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              <Compass size={19} />
            </div>
            <div className="brand-text">
              <span className="brand-title">おでかけマップ</span>
              <span className="brand-subtitle">
                {timelineData
                  ? timelineData.sourceFiles.join(', ')
                  : 'Googleマップ タイムラインのおでかけ軌跡'}
              </span>
            </div>
          </div>

          <div className="header-actions">
            <span
              className="privacy-chip"
              title="JSONデータはブラウザ内のみで解析され、外部サーバには一切送信されません"
            >
              <ShieldCheck size={14} aria-hidden="true" />
              <span>完全ローカル</span>
            </span>

            {timelineData && (
              <button
                id="btn-change-file"
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleResetData}
              >
                <FolderOpen size={14} aria-hidden="true" />
                ファイル変更
              </button>
            )}
          </div>
        </div>
      </header>

      {timelineData && analytics && (
        <PeriodFilterBar
          period={period}
          availableYears={timelineData.availableYears}
          availableMonthsByYear={timelineData.availableMonthsByYear}
          thresholdKm={thresholdKm}
          onChangePeriod={(next) => {
            setPeriod(next);
            setCinemaSelection(null);
            setAreaFilter(null);
          }}
          onChangeThresholdKm={(km) => {
            setThresholdKm(km);
            setCinemaSelection(null);
            setAreaFilter(null);
          }}
        />
      )}

      <main className="main-content outing-main-content">
        {!timelineData || !analytics ? (
          <ImportView
            onSelectFiles={handleSelectFiles}
            onLoadSample={handleLoadSample}
            isParsing={isParsing}
            progress={progress}
            error={error}
          />
        ) : (
          <div className="section-stack">
            {/* Compact Outing Summary KPIs */}
            <section className="kpi-grid" aria-label="おでかけサマリー">
              <div className="kpi-card">
                <span className="kpi-label">おでかけ回数</span>
                <div className="kpi-value-row">
                  <span className="kpi-value tabular">{periodTrips.length}</span>
                  <span className="kpi-unit">回</span>
                </div>
                <span
                  className="kpi-note"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}
                >
                  <Home size={12} aria-hidden="true" />
                  {homeBase && !hideHomeVicinity
                    ? `${homeBase.areaLabel}から ${thresholdKm}km+`
                    : `自宅から ${thresholdKm}km+`}
                  {excludeWorkplaces && workBases.length > 0 && (
                    <span title={workBases.map((w) => `${w.areaLabel}（${w.source}）`).join(' / ')}>
                      · 職場除外中
                    </span>
                  )}
                </span>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">おでかけ日数</span>
                <div className="kpi-value-row">
                  <span className="kpi-value tabular">{totalOutingDays}</span>
                  <span className="kpi-unit">日</span>
                </div>
                <span className="kpi-note tabular">
                  宿泊あり {periodTrips.filter((t) => t.nights > 0).length}回 · 日帰り{' '}
                  {periodTrips.filter((t) => t.nights === 0).length}回
                </span>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">訪れた都道府県</span>
                <div className="kpi-value-row">
                  <span className="kpi-value tabular">{outingAreas.prefectures.length}</span>
                  <span className="kpi-unit">/ 47</span>
                </div>
                <span className="kpi-note">
                  {outingAreas.overseasCountries.length > 0
                    ? `海外 ${outingAreas.overseasCountries.length}ヶ国・地域`
                    : '国内のおでかけ実績'}
                </span>
              </div>

              <div className="kpi-card">
                <span className="kpi-label">訪れた市区町村</span>
                <div className="kpi-value-row">
                  <span className="kpi-value tabular">{outingAreas.municipalities.length}</span>
                  <span className="kpi-unit">エリア</span>
                </div>
                <span
                  className="kpi-note"
                  style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                >
                  {farthestOuting
                    ? `最遠 約${Math.round(farthestOuting.maxDistanceFromHomeKm).toLocaleString('ja-JP')}km（${farthestOuting.title}）`
                    : '都道府県・市区町村で集計'}
                </span>
              </div>
            </section>

            {/* Primary Split Workspace: Overview Map + Selectable Outing Cards */}
            <div className="outing-workspace">
              <OutingMapView
                trips={filteredTrips}
                outingAreas={outingAreas.municipalities}
                homeBase={homeBase}
                hideHomeVicinity={hideHomeVicinity}
                thresholdKm={thresholdKm}
                selectedAreaCode={areaFilter?.kind === 'muni' ? areaFilter.value : null}
                periodPlayLabel={periodPlayLabel}
                onPlayPeriodTrack={() => setCinemaSelection({ kind: 'period' })}
                onSelectAreaCode={(code) => {
                  if (code) {
                    setAreaFilter((curr) =>
                      curr?.kind === 'muni' && curr.value === code
                        ? null
                        : { kind: 'muni', value: code }
                    );
                  }
                }}
              />

              <OutingList
                trips={periodTrips}
                filteredTrips={filteredTrips}
                prefectures={outingAreas.prefectures}
                overseasCountries={outingAreas.overseasCountries}
                municipalities={outingAreas.municipalities}
                thresholdKm={thresholdKm}
                selectedTripId={cinemaSelection?.kind === 'trip' ? cinemaSelection.tripId : null}
                areaFilter={areaFilter}
                workBases={workBases}
                excludedAreas={excludedAreas}
                excludeWorkplaces={excludeWorkplaces}
                hideHomeVicinity={hideHomeVicinity}
                onToggleExcludeWorkplaces={() => {
                  setExcludeWorkplaces((v) => !v);
                  setAreaFilter(null);
                  setCinemaSelection(null);
                }}
                onToggleHideHomeVicinity={() => setHideHomeVicinity((v) => !v)}
                onSelectTrip={handleSelectTrip}
                onChangeAreaFilter={(next) => {
                  setAreaFilter(next);
                  setCinemaSelection(null);
                }}
                onExcludeArea={handleExcludeArea}
                onRestoreArea={handleRestoreArea}
              />
            </div>
          </div>
        )}
      </main>

      {/* Fullscreen Cinema Trajectory Popup Modal (Single Outing OR Entire Year/Period!) */}
      {activeCinemaTrack && (
        <TrajectoryCinemaModal
          key={activeCinemaTrack.trackId}
          track={activeCinemaTrack}
          homeBase={hideHomeVicinity ? null : homeBase}
          outingNav={cinemaOutingNav}
          initialTheme={cinemaTheme}
          onThemeChange={setCinemaTheme}
          initialSpeed={cinemaSpeed}
          onSpeedChange={setCinemaSpeed}
          onClose={() => setCinemaSelection(null)}
        />
      )}
    </div>
  );
}
