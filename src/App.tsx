import {
  Activity,
  BarChart3,
  Compass,
  FolderOpen,
  Luggage,
  Map as MapIcon,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ImportView } from './components/ImportView';
import { MapTab, type MapFocusTarget } from './components/MapTab';
import { OverviewTab } from './components/OverviewTab';
import { PeriodFilterBar } from './components/PeriodFilterBar';
import { TransportTab } from './components/TransportTab';
import { TripsTab } from './components/TripsTab';
import type {
  ActivityRecord,
  DetectedTrip,
  ParsedTimelineData,
  PeriodFilter,
} from './types/timeline';
import {
  computeTimelineAnalytics,
  detectAllTrips,
  detectHomeBase,
} from './utils/analytics';
import {
  lookupSpotsViaOverpass,
  type SpotLookupInput,
  type SpotLookupResult,
} from './utils/overpass';
import { buildSampleTimelineJson } from './utils/sampleData';
import { parseTimelineFiles } from './utils/timelineParser';
import type { WorkerMessage } from './workers/parseWorker';

type ActiveTab = 'overview' | 'transport' | 'map' | 'trips';

const CUSTOM_NAMES_STORAGE_KEY = 'timeline_atlas_place_names_v1';
const OSM_NAMES_STORAGE_KEY = 'timeline_atlas_osm_names_v1';

function loadStoredRecord(key: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export default function App() {
  const [timelineData, setTimelineData] = useState<ParsedTimelineData | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [period, setPeriod] = useState<PeriodFilter>(() => ({
    mode: 'all',
    year: new Date().getFullYear(),
    month: 1,
  }));
  const [tripThresholdKm, setTripThresholdKm] = useState<number>(50);
  const [customNames, setCustomNames] = useState<Record<string, string>>(() =>
    loadStoredRecord(CUSTOM_NAMES_STORAGE_KEY)
  );
  const [osmNames, setOsmNames] = useState<Record<string, string>>(() =>
    loadStoredRecord(OSM_NAMES_STORAGE_KEY)
  );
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
    const latestYear = parsed.availableYears[0] ?? new Date().getFullYear();
    const latestMonths = parsed.availableMonthsByYear[latestYear] ?? [1];
    const latestMonth = latestMonths[latestMonths.length - 1] ?? 1;

    setTimelineData(parsed);
    setPeriod({ mode: 'all', year: latestYear, month: latestMonth });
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

      // Parse in a dedicated Web Worker so multi-year JSON files never freeze mobile browsers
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

      // Main-thread fallback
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

  const handleSavePlaceName = useCallback((placeId: string, name: string) => {
    setCustomNames((prev) => {
      const next = { ...prev };
      if (name) {
        next[placeId] = name;
      } else {
        delete next[placeId];
      }
      try {
        window.localStorage.setItem(CUSTOM_NAMES_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  }, []);

  // Memoized global home base & full-dataset trip detection
  const homeBase = useMemo(
    () => (timelineData ? detectHomeBase(timelineData) : null),
    [timelineData]
  );

  const handleLookupSpots = useCallback(
    async (
      spots: SpotLookupInput[],
      allowNominatimFallback = false,
      onProgress?: (done: number, total: number) => void
    ): Promise<SpotLookupResult> => {
      const result = await lookupSpotsViaOverpass(spots, homeBase, {
        allowNominatimFallback,
        onProgress,
      });
      if (result.foundCount > 0) {
        setOsmNames((prev) => {
          const next = { ...prev, ...result.resolved };
          try {
            window.localStorage.setItem(OSM_NAMES_STORAGE_KEY, JSON.stringify(next));
          } catch {
            // ignore quota errors
          }
          return next;
        });
      }
      return result;
    },
    [homeBase]
  );

  const allTrips = useMemo(
    () =>
      timelineData
        ? detectAllTrips(timelineData, homeBase, tripThresholdKm, customNames, osmNames)
        : [],
    [timelineData, homeBase, tripThresholdKm, customNames, osmNames]
  );

  // Memoized analytics for active period filter
  const analytics = useMemo(
    () =>
      timelineData
        ? computeTimelineAnalytics(
            timelineData,
            period,
            homeBase,
            allTrips,
            customNames,
            osmNames
          )
        : null,
    [timelineData, period, homeBase, allTrips, customNames, osmNames]
  );

  const handleDrillDown = useCallback((year: number, month?: number) => {
    if (month !== undefined) {
      setPeriod({ mode: 'month', year, month });
    } else {
      setPeriod((prev) => ({ ...prev, mode: 'year', year }));
    }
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

  const navItems: Array<{ id: ActiveTab; label: string; icon: typeof BarChart3 }> = [
    { id: 'overview', label: 'サマリー', icon: BarChart3 },
    { id: 'transport', label: '移動分析', icon: Activity },
    { id: 'map', label: '滞在マップ', icon: MapIcon },
    { id: 'trips', label: '旅行一覧', icon: Luggage },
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
                  : 'Googleマップ タイムライン ローカル分析'}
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
                    onClick={() => setActiveTab(item.id)}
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
              title="JSONデータはブラウザ内のみで解析され、外部サーバには送信されません"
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
                periodMode={period.mode}
                onDrillDown={handleDrillDown}
                onOpenTab={(t) => setActiveTab(t)}
              />
            )}

            {activeTab === 'transport' && (
              <TransportTab
                analytics={analytics}
                onFocusActivityOnMap={handleFocusActivityOnMap}
              />
            )}

            {activeTab === 'map' && (
              <MapTab
                analytics={analytics}
                tripThresholdKm={tripThresholdKm}
                focusTarget={mapFocus}
                onClearFocus={() => setMapFocus(null)}
                onSavePlaceName={handleSavePlaceName}
                onLookupSpots={handleLookupSpots}
              />
            )}

            {activeTab === 'trips' && (
              <TripsTab
                analytics={analytics}
                tripThresholdKm={tripThresholdKm}
                onChangeThresholdKm={setTripThresholdKm}
                onViewTripOnMap={handleViewTripOnMap}
                onLookupSpots={handleLookupSpots}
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
                onClick={() => setActiveTab(item.id)}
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
