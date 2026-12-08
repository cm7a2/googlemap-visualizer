import {
  Building2,
  Compass,
  FolderOpen,
  Luggage,
  Map as MapIcon,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AreasTab } from './components/AreasTab';
import { ImportView } from './components/ImportView';
import { ModernMapView, type MapFocusTarget } from './components/ModernMapView';
import { OverviewTab } from './components/OverviewTab';
import { PeriodFilterBar } from './components/PeriodFilterBar';
import { TripsTab } from './components/TripsTab';
import type {
  ActivityRecord,
  DetectedTrip,
  MunicipalityStat,
  ParsedTimelineData,
  PeriodFilter,
} from './types/timeline';
import {
  computeTimelineAnalytics,
  detectAllTrips,
  detectHomeBase,
} from './utils/analytics';
import { buildSampleTimelineJson } from './utils/sampleData';
import { parseTimelineFiles } from './utils/timelineParser';
import type { WorkerMessage } from './workers/parseWorker';

type ActiveTab = 'overview' | 'areas' | 'map' | 'trips';

export default function App() {
  const [timelineData, setTimelineData] = useState<ParsedTimelineData | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [period, setPeriod] = useState<PeriodFilter>(() => ({
    mode: 'year',
    year: new Date().getFullYear(),
    month: 1,
  }));
  const [tripThresholdKm, setTripThresholdKm] = useState<number>(50);
  const [mapFocus, setMapFocus] = useState<MapFocusTarget>(null);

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
    // Default to the latest year that has meaningful records ("1年の軌跡" Year-in-Review!)
    const latestYear = parsed.availableYears[0] ?? new Date().getFullYear();
    const latestMonths = parsed.availableMonthsByYear[latestYear] ?? [1];
    const latestMonth = latestMonths[latestMonths.length - 1] ?? 1;

    setTimelineData(parsed);
    setPeriod({
      mode: parsed.availableYears.length > 0 ? 'year' : 'all',
      year: latestYear,
      month: latestMonth,
    });
    setMapFocus(null);
    setActiveTab('overview');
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

  // Memoized global home base & full-dataset trip detection
  const homeBase = useMemo(
    () => (timelineData ? detectHomeBase(timelineData) : null),
    [timelineData]
  );

  const allTrips = useMemo(
    () =>
      timelineData ? detectAllTrips(timelineData, homeBase, tripThresholdKm, {}) : [],
    [timelineData, homeBase, tripThresholdKm]
  );

  // Memoized analytics for active period filter
  const analytics = useMemo(
    () =>
      timelineData
        ? computeTimelineAnalytics(timelineData, period, homeBase, allTrips, {})
        : null,
    [timelineData, period, homeBase, allTrips]
  );

  const handleDrillDown = useCallback((year: number, month?: number) => {
    if (month !== undefined) {
      setPeriod({ mode: 'month', year, month });
    } else {
      setPeriod((prev) => ({ ...prev, mode: 'year', year }));
    }
  }, []);

  const handleFocusMunicipalityOnMap = useCallback((municipality: MunicipalityStat) => {
    setMapFocus({ kind: 'municipality', municipality });
    setActiveTab('map');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleViewTripOnMap = useCallback((trip: DetectedTrip) => {
    setMapFocus({ kind: 'trip', trip });
    setActiveTab('map');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleFocusActivityOnMap = useCallback((activity: ActivityRecord) => {
    setMapFocus({ kind: 'activity', activity });
    setActiveTab('map');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleResetData = useCallback(() => {
    setTimelineData(null);
    setMapFocus(null);
    setError(null);
  }, []);

  const switchTab = useCallback((nextTab: ActiveTab) => {
    setActiveTab(nextTab);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const navItems: Array<{ id: ActiveTab; label: string; icon: typeof Sparkles }> = [
    { id: 'overview', label: '1年の軌跡', icon: Sparkles },
    { id: 'areas', label: '滞在エリア', icon: Building2 },
    { id: 'map', label: 'マップ', icon: MapIcon },
    { id: 'trips', label: '旅行・移動', icon: Luggage },
  ];

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header-inner">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              <Compass size={19} />
            </div>
            <div className="brand-text">
              <span className="brand-title">Timeline Atlas</span>
              <span className="brand-subtitle">
                {timelineData
                  ? timelineData.sourceFiles.join(', ')
                  : '1年の軌跡 — Googleマップ タイムライン分析'}
              </span>
            </div>
          </div>

          {timelineData && (
            <nav className="desktop-nav" aria-label="メインナビゲーション">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    id={`nav-desktop-${item.id}`}
                    type="button"
                    className={`desktop-nav-btn ${activeTab === item.id ? 'active' : ''}`}
                    onClick={() => switchTab(item.id)}
                  >
                    <Icon size={16} aria-hidden="true" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          )}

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
          minDate={timelineData.minDate}
          maxDate={timelineData.maxDate}
          visitCount={analytics.visits.length}
          activityCount={analytics.activities.length}
          onChange={(next) => {
            setPeriod(next);
            setMapFocus(null);
          }}
        />
      )}

      <main className="main-content">
        {!timelineData || !analytics ? (
          <ImportView
            onSelectFiles={handleSelectFiles}
            onLoadSample={handleLoadSample}
            isParsing={isParsing}
            progress={progress}
            error={error}
          />
        ) : (
          <>
            {activeTab === 'overview' && (
              <OverviewTab
                analytics={analytics}
                period={period}
                onDrillDown={handleDrillDown}
                onOpenTab={(t) => switchTab(t)}
                onFocusMunicipalityOnMap={handleFocusMunicipalityOnMap}
              />
            )}

            {activeTab === 'areas' && (
              <AreasTab
                analytics={analytics}
                onFocusMunicipalityOnMap={handleFocusMunicipalityOnMap}
              />
            )}

            {activeTab === 'map' && (
              <ModernMapView
                analytics={analytics}
                focusTarget={mapFocus}
                onClearFocus={() => setMapFocus(null)}
              />
            )}

            {activeTab === 'trips' && (
              <TripsTab
                analytics={analytics}
                tripThresholdKm={tripThresholdKm}
                onChangeThresholdKm={setTripThresholdKm}
                onViewTripOnMap={handleViewTripOnMap}
                onFocusActivityOnMap={handleFocusActivityOnMap}
              />
            )}
          </>
        )}
      </main>

      {timelineData && (
        <nav className="mobile-bottom-nav" aria-label="モバイルナビゲーション">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                id={`nav-mobile-${item.id}`}
                type="button"
                className={`bottom-nav-btn ${activeTab === item.id ? 'active' : ''}`}
                onClick={() => switchTab(item.id)}
              >
                <Icon size={20} aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
}
