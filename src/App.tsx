import {
  BarChart3,
  Compass,
  FolderOpen,
  Map as MapIcon,
  MapPin,
  Route,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ImportView } from './components/ImportView';
import { OutingList } from './components/OutingList';
import { PeriodFilterBar } from './components/PeriodFilterBar';
import { PinnedSpotsMapView } from './components/PinnedSpotsMapView';
import { SettingsView, type SavedLocationOverride } from './components/SettingsView';
import { SummaryDashboard } from './components/SummaryDashboard';
import {
  TrajectoryCinemaModal,
  type CinemaOutingNav,
  type CinemaPlaybackSpeed,
  type CinemaRotationMode,
} from './components/TrajectoryCinemaModal';
import type {
  DetectedTrip,
  OutingAreaFilter,
  OutingThresholdKm,
  ParsedTimelineData,
  PeriodFilter,
} from './types/timeline';
import {
  aggregateOutingAreas,
  aggregateOutingPlaces,
  buildOutingTimeSeries,
  computeFirstTimeVisits,
  computePeriodMonthCount,
  computeSummaryInsights,
  computeTimelineAnalytics,
  detectAllTrips,
  detectHomeBase,
  detectWorkBases,
  extractFrequentStayCandidates,
  resolveHomeBaseForPeriod,
  tripHasOutingPlace,
  type DatedHomeBase,
} from './utils/analytics';
import {
  loadGooglePlacesApiKey,
  loadPlaceNameEntries,
  saveGooglePlacesApiKey,
  savePlaceNameEntries,
  toCustomNamesMap,
  type ResolvedPlaceEntry,
} from './utils/placeNameResolver';
import {
  areNavStatesEqual,
  areVisibleNavStatesEqual,
  createHistoryEnvelope,
  parseHistoryEnvelope,
  type AppNavState,
  type AppTab,
  type CinemaSelection,
} from './utils/appHistory';
import {
  buildOutingRouteTrack,
  buildPeriodOutingTrack,
  buildPinnedSpotsFromTrips,
  type AnimatedOutingTrack,
} from './utils/routeAnimation';
import { buildSampleTimelineJson } from './utils/sampleData';
import {
  clearHomeHistory,
  clearWorkOverride,
  loadAppSettings,
  loadCinemaHiddenLocations,
  loadExcludedAreas,
  loadHomeHistory,
  loadWorkOverride,
  saveAppSettings,
  saveCinemaHiddenLocations,
  saveExcludedAreas,
  saveHomeHistory,
  saveWorkOverride,
  type CinemaHiddenLocation,
} from './utils/settingsStorage';
import { parseTimelineFiles } from './utils/timelineParser';
import type { WorkerMessage } from './workers/parseWorker';

interface ExcludedArea {
  code: string;
  label: string;
}

function isOvernightTrip(trip: DetectedTrip): boolean {
  return trip.nights > 0 || trip.municipalities.some((m) => m.isOvernight);
}

type AreaFilter = OutingAreaFilter | null;

export default function App() {
  const initialSettings = useMemo(() => loadAppSettings(), []);
  const [timelineData, setTimelineData] = useState<ParsedTimelineData | null>(null);
  const [activeTab, setActiveTab] = useState<AppTab>('summary');
  const [period, setPeriod] = useState<PeriodFilter>(() => ({
    mode: 'year',
    year: new Date().getFullYear(),
    month: 1,
  }));
  const [thresholdKm, setThresholdKm] = useState<OutingThresholdKm>(initialSettings.thresholdKm);
  const [cinemaSelection, setCinemaSelection] = useState<CinemaSelection>({ kind: 'period' });
  const [mapViewMode, setMapViewMode] = useState<'pins' | 'cinema'>('pins');
  const [areaFilter, setAreaFilter] = useState<AreaFilter>(null);
  const [overnightOnly, setOvernightOnly] = useState(false);
  const [mapModalPref, setMapModalPref] = useState<string | null>(null);
  const [excludedAreas, setExcludedAreas] = useState<ExcludedArea[]>(() => loadExcludedAreas());
  const [cinemaHiddenLocations, setCinemaHiddenLocations] = useState<CinemaHiddenLocation[]>(() =>
    loadCinemaHiddenLocations()
  );
  const [homeHistory, setHomeHistory] = useState<DatedHomeBase[]>(() => loadHomeHistory());
  const [workOverride, setWorkOverride] = useState<SavedLocationOverride[] | null>(() =>
    loadWorkOverride()
  );
  const [googleApiKey, setGoogleApiKey] = useState<string>(() => loadGooglePlacesApiKey());
  const [placeNameEntries, setPlaceNameEntries] = useState<Record<string, ResolvedPlaceEntry>>(
    () => loadPlaceNameEntries()
  );
  const [excludeWorkplaces, setExcludeWorkplaces] = useState(initialSettings.excludeWorkplaces);
  const [hideHomeVicinity, setHideHomeVicinity] = useState(initialSettings.hideHomeVicinity);
  const [cinemaSpeed, setCinemaSpeed] = useState<CinemaPlaybackSpeed>(initialSettings.cinemaSpeed);
  const [cinemaRotation, setCinemaRotation] = useState<CinemaRotationMode>(
    initialSettings.cinemaRotation
  );

  // Parsing state
  const [isParsing, setIsParsing] = useState(false);
  const [progress, setProgress] = useState<{ stage: string; percent: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const [headerHeightPx, setHeaderHeightPx] = useState<number>(58);
  const hasTimelineDataRef = useRef(false);
  const lastCommittedNavRef = useRef<AppNavState | null>(null);
  const isRestoringHistoryRef = useRef(false);

  useEffect(() => {
    saveAppSettings({
      thresholdKm,
      excludeWorkplaces,
      hideHomeVicinity,
      cinemaTheme: 'dark',
      cinemaSpeed,
      cinemaRotation,
    });
  }, [thresholdKm, excludeWorkplaces, hideHomeVicinity, cinemaSpeed, cinemaRotation]);

  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const updateHeight = () => {
      const next = Math.ceil(el.getBoundingClientRect().height);
      if (next > 0) setHeaderHeightPx(next);
    };
    updateHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [timelineData, activeTab, period.mode]);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
    };
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [activeTab]);

  // Synchronize in-app screen transitions with browser History API so browser Back/Forward
  // returns cleanly to the previous tab, outing card, filter, period, or closes the prefecture map modal.
  useEffect(() => {
    hasTimelineDataRef.current = Boolean(timelineData);
    if (!timelineData) {
      lastCommittedNavRef.current = null;
      return;
    }

    const currentNav: AppNavState = {
      activeTab,
      cinemaSelection,
      period,
      areaFilter,
      overnightOnly,
      mapModalPref: activeTab === 'summary' ? mapModalPref : null,
    };

    if (isRestoringHistoryRef.current) {
      isRestoringHistoryRef.current = false;
      lastCommittedNavRef.current = currentNav;
      return;
    }

    const prevNav = lastCommittedNavRef.current;
    const envelope = createHistoryEnvelope(currentNav);

    if (!prevNav) {
      try {
        window.history.replaceState(envelope, '');
      } catch {
        // Ignore restricted history environments
      }
      lastCommittedNavRef.current = currentNav;
      return;
    }

    if (areNavStatesEqual(prevNav, currentNav)) {
      return;
    }

    try {
      if (areVisibleNavStatesEqual(prevNav, currentNav)) {
        window.history.replaceState(envelope, '');
      } else {
        window.history.pushState(envelope, '');
      }
    } catch {
      // Ignore restricted history environments
    }
    lastCommittedNavRef.current = currentNav;
  }, [timelineData, activeTab, cinemaSelection, period, areaFilter, overnightOnly, mapModalPref]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (!hasTimelineDataRef.current) return;
      const restored = parseHistoryEnvelope(event.state);
      if (!restored) return;
      if (lastCommittedNavRef.current && areNavStatesEqual(lastCommittedNavRef.current, restored)) {
        return;
      }
      isRestoringHistoryRef.current = true;
      setActiveTab(restored.activeTab);
      setCinemaSelection(restored.cinemaSelection);
      setPeriod(restored.period);
      setAreaFilter(restored.areaFilter);
      setOvernightOnly(restored.overnightOnly);
      setMapModalPref(restored.mapModalPref);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const applyParsedData = useCallback((parsed: ParsedTimelineData) => {
    const latestYear = parsed.availableYears[0] ?? new Date().getFullYear();
    const latestMonths = parsed.availableMonthsByYear[latestYear] ?? [1];
    const latestMonth = latestMonths[latestMonths.length - 1] ?? 1;

    lastCommittedNavRef.current = null;
    setTimelineData(parsed);
    setPeriod({
      mode: parsed.availableYears.length > 0 ? 'year' : 'all',
      year: latestYear,
      month: latestMonth,
    });
    setActiveTab('summary');
    setCinemaSelection({ kind: 'period' });
    setAreaFilter(null);
    setOvernightOnly(false);
    setMapModalPref(null);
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

  // Global home base, period-scoped home history, auto-detected workplace(s), and overrides
  const detectedHomeBase = useMemo(
    () => (timelineData ? detectHomeBase(timelineData) : null),
    [timelineData]
  );

  const homeBase = useMemo(
    () => resolveHomeBaseForPeriod(period, detectedHomeBase, homeHistory),
    [period, detectedHomeBase, homeHistory]
  );

  const detectedWorkBases = useMemo(
    () => (timelineData ? detectWorkBases(timelineData, detectedHomeBase, homeHistory) : []),
    [timelineData, detectedHomeBase, homeHistory]
  );

  const workBases = workOverride ?? detectedWorkBases;

  const frequentCandidates = useMemo(
    () => (timelineData ? extractFrequentStayCandidates(timelineData, 10) : []),
    [timelineData]
  );

  const handleAddHomeEntry = useCallback(
    (loc: SavedLocationOverride, startDate?: string, endDate?: string) => {
      const entry: DatedHomeBase = {
        id: `home-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        ...loc,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
      };
      setHomeHistory((prev) => {
        const next = [...prev, entry];
        saveHomeHistory(next);
        return next;
      });
      setCinemaSelection({ kind: 'period' });
    },
    []
  );

  const handleUpdateHomeEntryPeriod = useCallback(
    (id: string, startDate?: string, endDate?: string) => {
      setHomeHistory((prev) => {
        const next = prev.map((item) =>
          item.id === id
            ? {
                ...item,
                startDate: startDate || undefined,
                endDate: endDate || undefined,
              }
            : item
        );
        saveHomeHistory(next);
        return next;
      });
      setCinemaSelection({ kind: 'period' });
    },
    []
  );

  const handleRemoveHomeEntry = useCallback((id: string) => {
    setHomeHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveHomeHistory(next);
      return next;
    });
    setCinemaSelection({ kind: 'period' });
  }, []);

  const handleResetHome = useCallback(() => {
    setHomeHistory([]);
    clearHomeHistory();
    setCinemaSelection({ kind: 'period' });
  }, []);

  const persistWorkOverride = useCallback((next: SavedLocationOverride[]) => {
    setWorkOverride(next);
    saveWorkOverride(next);
    setCinemaSelection({ kind: 'period' });
  }, []);

  const handleAddWorkBase = useCallback(
    (next: SavedLocationOverride) => {
      const base = workOverride ?? detectedWorkBases;
      const filtered = base.filter((w) => w.areaLabel !== next.areaLabel);
      persistWorkOverride([...filtered, next]);
    },
    [workOverride, detectedWorkBases, persistWorkOverride]
  );

  const handleRemoveWorkBase = useCallback(
    (index: number) => {
      const base = workOverride ?? detectedWorkBases;
      persistWorkOverride(base.filter((_, i) => i !== index));
    },
    [workOverride, detectedWorkBases, persistWorkOverride]
  );

  const handleResetWorkBases = useCallback(() => {
    setWorkOverride(null);
    clearWorkOverride();
    setCinemaSelection({ kind: 'period' });
  }, []);

  const excludedMuniCodes = useMemo(
    () => excludedAreas.map((a) => a.code),
    [excludedAreas]
  );

  const handleExcludeArea = useCallback((code: string, label: string) => {
    setExcludedAreas((prev) => {
      if (prev.some((a) => a.code === code)) return prev;
      const next = [...prev, { code, label }];
      saveExcludedAreas(next);
      return next;
    });
    setAreaFilter((curr) => (curr?.kind === 'muni' && curr.value === code ? null : curr));
    setCinemaSelection({ kind: 'period' });
  }, []);

  const handleRestoreArea = useCallback((code: string) => {
    setExcludedAreas((prev) => {
      const next = prev.filter((a) => a.code !== code);
      saveExcludedAreas(next);
      return next;
    });
  }, []);

  const customNames = useMemo(() => toCustomNamesMap(placeNameEntries), [placeNameEntries]);

  const handleSaveGoogleApiKey = useCallback((nextKey: string) => {
    const trimmed = nextKey.trim();
    setGoogleApiKey(trimmed);
    saveGooglePlacesApiKey(trimmed);
  }, []);

  const handleSaveManualPlaceName = useCallback((placeKey: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setPlaceNameEntries((prev) => {
      const next: Record<string, ResolvedPlaceEntry> = {
        ...prev,
        [placeKey]: {
          name: trimmed,
          source: 'manual',
          ...(prev[placeKey]?.category ? { category: prev[placeKey].category } : {}),
          updatedAt: Date.now(),
        },
      };
      savePlaceNameEntries(next);
      return next;
    });
  }, []);

  const handleResolveApiPlaceName = useCallback(
    (placeKey: string, entry: ResolvedPlaceEntry) => {
      setPlaceNameEntries((prev) => {
        if (prev[placeKey]?.source === 'manual') return prev;
        const next: Record<string, ResolvedPlaceEntry> = {
          ...prev,
          [placeKey]: entry,
        };
        savePlaceNameEntries(next);
        return next;
      });
    },
    []
  );

  const handleDeletePlaceName = useCallback((placeKey: string) => {
    setPlaceNameEntries((prev) => {
      if (!(placeKey in prev)) return prev;
      const next = { ...prev };
      delete next[placeKey];
      savePlaceNameEntries(next);
      return next;
    });
  }, []);

  const handleClearApiCache = useCallback(() => {
    setPlaceNameEntries((prev) => {
      const next: Record<string, ResolvedPlaceEntry> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (v.source === 'manual') {
          next[k] = v;
        }
      }
      savePlaceNameEntries(next);
      return next;
    });
  }, []);

  const handleImportPlaceNames = useCallback((imported: Record<string, ResolvedPlaceEntry>) => {
    setPlaceNameEntries((prev) => {
      const next: Record<string, ResolvedPlaceEntry> = { ...prev };
      for (const [k, v] of Object.entries(imported)) {
        if (next[k]?.source === 'manual' && v.source !== 'manual') continue;
        next[k] = v;
      }
      savePlaceNameEntries(next);
      return next;
    });
  }, []);

  const allTrips = useMemo(
    () =>
      timelineData
        ? detectAllTrips(
            timelineData,
            detectedHomeBase,
            thresholdKm,
            customNames,
            excludeWorkplaces ? workBases : [],
            excludedMuniCodes,
            { includeWorkVisits: !excludeWorkplaces, homeHistory }
          )
        : [],
    [
      timelineData,
      detectedHomeBase,
      homeHistory,
      thresholdKm,
      customNames,
      excludeWorkplaces,
      workBases,
      excludedMuniCodes,
    ]
  );

  const analytics = useMemo(
    () =>
      timelineData
        ? computeTimelineAnalytics(
            timelineData,
            period,
            detectedHomeBase,
            allTrips,
            customNames,
            homeHistory
          )
        : null,
    [timelineData, period, detectedHomeBase, homeHistory, allTrips, customNames]
  );

  const periodTrips = useMemo(() => analytics?.trips ?? [], [analytics]);
  const overnightTripCount = useMemo(
    () => periodTrips.filter(isOvernightTrip).length,
    [periodTrips]
  );

  // Scope after 「宿泊のみ」 toggle
  const scopedTrips = useMemo(
    () => (overnightOnly ? periodTrips.filter(isOvernightTrip) : periodTrips),
    [periodTrips, overnightOnly]
  );

  const outingAreas = useMemo(() => aggregateOutingAreas(scopedTrips), [scopedTrips]);
  const outingPlaces = useMemo(
    () => aggregateOutingPlaces(scopedTrips, allTrips, period.mode, customNames),
    [scopedTrips, allTrips, period.mode, customNames]
  );

  const filteredTrips = useMemo(() => {
    if (!areaFilter) return scopedTrips;
    if (areaFilter.kind === 'pref') {
      return scopedTrips.filter(
        (t) => t.prefectures.includes(areaFilter.value) || t.countries.includes(areaFilter.value)
      );
    }
    if (areaFilter.kind === 'place') {
      return scopedTrips.filter((t) => tripHasOutingPlace(t, areaFilter.value, customNames));
    }
    return scopedTrips.filter((t) => t.municipalities.some((m) => m.code === areaFilter.value));
  }, [scopedTrips, areaFilter, customNames]);

  const handleAddCinemaHiddenLocation = useCallback((item: CinemaHiddenLocation) => {
    setCinemaHiddenLocations((prev) => {
      if (prev.some((x) => x.id === item.id)) return prev;
      const next = [...prev, item];
      saveCinemaHiddenLocations(next);
      return next;
    });
  }, []);

  const handleRemoveCinemaHiddenLocation = useCallback((id: string) => {
    setCinemaHiddenLocations((prev) => {
      const next = prev.filter((x) => x.id !== id);
      saveCinemaHiddenLocations(next);
      return next;
    });
  }, []);

  const periodTitle = useMemo(() => {
    const suffix = overnightOnly ? '（宿泊）' : '';
    if (period.mode === 'year') return `${period.year}年のおでかけ軌跡${suffix}`;
    if (period.mode === 'month') return `${period.year}年${period.month}月のおでかけ軌跡${suffix}`;
    return `全期間のおでかけ軌跡${suffix}`;
  }, [period, overnightOnly]);

  const pinnedMapTitle = useMemo(() => {
    const suffix = overnightOnly ? '（宿泊）' : '';
    if (period.mode === 'year') return `${period.year}年の滞在地${suffix}`;
    if (period.mode === 'month') return `${period.year}年${period.month}月の滞在地${suffix}`;
    return `全期間の滞在地${suffix}`;
  }, [period, overnightOnly]);

  const maskHomeRadiusKm = hideHomeVicinity ? 5 : 0;

  // All stayed spots for the label-free Pinned Map mode
  const pinnedSpots = useMemo(() => {
    if (activeTab !== 'animation') return [];
    return buildPinnedSpotsFromTrips(filteredTrips, detectedHomeBase, maskHomeRadiusKm, homeHistory);
  }, [activeTab, filteredTrips, detectedHomeBase, maskHomeRadiusKm, homeHistory]);

  // Active cinema track for the Map tab Trajectory Animation mode (individual outing OR full period)
  const activeCinemaTrack: AnimatedOutingTrack | null = useMemo(() => {
    if (activeTab !== 'animation') return null;
    if (cinemaSelection.kind === 'trip') {
      const trip = filteredTrips.find((t) => t.id === cinemaSelection.tripId);
      if (trip) {
        return buildOutingRouteTrack(
          trip,
          detectedHomeBase,
          maskHomeRadiusKm,
          cinemaHiddenLocations,
          homeHistory
        );
      }
    }
    return buildPeriodOutingTrack(
      filteredTrips,
      detectedHomeBase,
      periodTitle,
      maskHomeRadiusKm,
      cinemaHiddenLocations,
      homeHistory
    );
  }, [
    activeTab,
    cinemaSelection,
    filteredTrips,
    detectedHomeBase,
    periodTitle,
    maskHomeRadiusKm,
    cinemaHiddenLocations,
    homeHistory,
  ]);

  // Chronological Left (昔) / Right (最近) button navigation for individual outings, years, and months
  const cinemaOutingNav: CinemaOutingNav | undefined = useMemo(() => {
    if (activeTab !== 'animation') return undefined;

    if (mapViewMode === 'cinema' && cinemaSelection.kind === 'trip') {
      if (filteredTrips.length <= 1) return undefined;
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

    const navTrips = overnightOnly ? allTrips.filter(isOvernightTrip) : allTrips;

    if (period.mode === 'year') {
      const yearSet = new Set<number>([period.year]);
      for (const trip of navTrips) {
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
      for (const trip of navTrips) {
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
  }, [activeTab, mapViewMode, cinemaSelection, filteredTrips, allTrips, period, overnightOnly]);

  const totalOutingDays = useMemo(
    () => scopedTrips.reduce((sum, t) => sum + t.days, 0),
    [scopedTrips]
  );

  // Align Summary distance strictly with detected outings so Summary KPI, Chart, Poster, and Trajectory Animation match 100%
  const summaryTotalDistanceKm = useMemo(() => {
    const outingMoveKm = scopedTrips.reduce((sum, t) => sum + t.totalMoveDistanceKm, 0);
    if (outingMoveKm > 0 || scopedTrips.length === 0) return outingMoveKm;
    return analytics?.totalDistanceKm ?? 0;
  }, [scopedTrips, analytics]);

  const outingTimeSeries = useMemo(() => {
    if (!timelineData) return [];
    const ts = buildOutingTimeSeries(scopedTrips, period, timelineData.availableYears);
    const tsSum = ts.reduce((s, b) => s + b.totalDistanceKm, 0);
    if (tsSum > 0 || scopedTrips.length === 0) return ts;
    return analytics?.timeSeries ?? ts;
  }, [timelineData, scopedTrips, period, analytics]);

  const periodMonthCount = useMemo(
    () => (timelineData ? computePeriodMonthCount(timelineData, period) : 1),
    [timelineData, period]
  );

  const firstTimeVisits = useMemo(
    () => computeFirstTimeVisits(allTrips, scopedTrips, period),
    [allTrips, scopedTrips, period]
  );

  const summaryInsights = useMemo(
    () =>
      computeSummaryInsights(
        scopedTrips,
        outingAreas.prefectures.map((p) => p.prefecture)
      ),
    [scopedTrips, outingAreas.prefectures]
  );

  const handleSelectTrip = useCallback((trip: DetectedTrip) => {
    setMapModalPref(null);
    setCinemaSelection({ kind: 'trip', tripId: trip.id });
    setMapViewMode('cinema');
    setActiveTab('animation');
  }, []);

  const handleJumpToArea = useCallback((next: OutingAreaFilter) => {
    setMapModalPref(null);
    setAreaFilter(next);
    setCinemaSelection({ kind: 'period' });
    setActiveTab('outings');
  }, []);

  const handleResetData = useCallback(() => {
    lastCommittedNavRef.current = null;
    setTimelineData(null);
    setActiveTab('summary');
    setCinemaSelection({ kind: 'period' });
    setAreaFilter(null);
    setOvernightOnly(false);
    setMapModalPref(null);
    setError(null);
  }, []);

  const isAnimationTab = Boolean(timelineData && analytics && activeTab === 'animation');
  const showPeriodBar = Boolean(timelineData && analytics);

  return (
    <div
      className={`app-shell ${isAnimationTab ? 'animation-tab-active' : ''}`}
      style={{ ['--effective-header-height' as string]: `${headerHeightPx}px` }}
    >
      <header ref={headerRef} className="app-header">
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

          {showPeriodBar && timelineData && (
            <div className="header-period-slot">
              <PeriodFilterBar
                period={period}
                availableYears={timelineData.availableYears}
                availableMonthsByYear={timelineData.availableMonthsByYear}
                onChangePeriod={(next) => {
                  setPeriod(next);
                  setCinemaSelection({ kind: 'period' });
                  setAreaFilter(null);
                }}
              />
            </div>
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

      {!timelineData || !analytics ? (
        <main className="main-content outing-main-content">
          <ImportView
            onSelectFiles={handleSelectFiles}
            onLoadSample={handleLoadSample}
            isParsing={isParsing}
            progress={progress}
            error={error}
          />
        </main>
      ) : activeTab === 'animation' ? (
        <main className="animation-tab-main" aria-label="マップ">
          {/* Floating Mode Toggle inside Map Tab: ピン留め (ラベルなし) ⇔ 軌跡アニメーション */}
          {(pinnedSpots.length > 0 || activeCinemaTrack) && (
            <div
              id="map-mode-toggle"
              className="map-mode-toggle-floating"
              role="tablist"
              aria-label="マップ表示モード"
            >
              <button
                id="map-mode-pins"
                type="button"
                role="tab"
                aria-selected={mapViewMode === 'pins'}
                className={`map-mode-toggle-btn ${mapViewMode === 'pins' ? 'active' : ''}`}
                onClick={() => setMapViewMode('pins')}
              >
                <MapPin size={13} aria-hidden="true" />
                <span>ピン留め</span>
              </button>
              <button
                id="map-mode-cinema"
                type="button"
                role="tab"
                aria-selected={mapViewMode === 'cinema'}
                className={`map-mode-toggle-btn ${mapViewMode === 'cinema' ? 'active' : ''}`}
                onClick={() => setMapViewMode('cinema')}
              >
                <Route size={13} aria-hidden="true" />
                <span>軌跡アニメ</span>
              </button>
            </div>
          )}

          {mapViewMode === 'pins' && pinnedSpots.length > 0 ? (
            <PinnedSpotsMapView
              spots={pinnedSpots}
              title={pinnedMapTitle}
              outingNav={cinemaOutingNav}
            />
          ) : mapViewMode === 'cinema' && activeCinemaTrack ? (
            <TrajectoryCinemaModal
              key={activeCinemaTrack.trackId}
              track={activeCinemaTrack}
              homeBase={hideHomeVicinity ? null : homeBase}
              outingNav={cinemaOutingNav}
              initialSpeed={cinemaSpeed}
              onSpeedChange={setCinemaSpeed}
              initialRotationMode={cinemaRotation}
              onRotationModeChange={setCinemaRotation}
              embedded
              periodSwitchLabel="期間全体へ"
              onSwitchToPeriod={() => setCinemaSelection({ kind: 'period' })}
            />
          ) : (
            <div className="animation-empty-stage">
              <div className="surface-card animation-empty-card">
                <MapIcon size={28} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                <h2 className="card-title">表示できるマップデータがありません</h2>
                <p className="card-subtitle">
                  現在の条件（{overnightOnly ? '宿泊のみ · ' : ''}
                  自宅から {thresholdKm}km+）に該当するおでかけがありません。
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                  {(overnightOnly || areaFilter) && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setOvernightOnly(false);
                        setAreaFilter(null);
                        setCinemaSelection({ kind: 'period' });
                      }}
                    >
                      フィルタを解除する
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setActiveTab('outings')}
                  >
                    お出かけ先一覧を見る
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>
      ) : (
        <main className="main-content tabbed-main-content">
          {activeTab === 'summary' && (
            <SummaryDashboard
              period={period}
              periodMonthCount={periodMonthCount}
              summaryTotalDistanceKm={summaryTotalDistanceKm}
              totalTimeSeriesDistanceKm={summaryTotalDistanceKm}
              scopedTrips={scopedTrips}
              totalOutingDays={totalOutingDays}
              prefectures={outingAreas.prefectures}
              overseasCountries={outingAreas.overseasCountries}
              municipalities={outingAreas.municipalities}
              places={outingPlaces}
              firstTimeVisits={firstTimeVisits}
              insights={summaryInsights}
              transportStats={analytics.transportStats}
              timeSeries={outingTimeSeries}
              onDrillDownPeriod={(year, month) => {
                setAreaFilter(null);
                setCinemaSelection({ kind: 'period' });
                if (month) {
                  setPeriod({ mode: 'month', year, month });
                } else {
                  setPeriod({ mode: 'year', year, month: 1 });
                }
              }}
              onJumpToArea={handleJumpToArea}
              onSelectTrip={handleSelectTrip}
              onOpenPlaceSettings={() => {
                setMapModalPref(null);
                setActiveTab('settings');
                window.setTimeout(() => {
                  document
                    .getElementById('settings-place-names')
                    ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }, 60);
              }}
              mapModalPref={mapModalPref}
              onChangeMapModalPref={setMapModalPref}
            />
          )}

          {activeTab === 'outings' && (
            <div className="section-stack" role="tabpanel" aria-label="お出かけ先一覧">
              <OutingList
                trips={scopedTrips}
                filteredTrips={filteredTrips}
                prefectures={outingAreas.prefectures}
                overseasCountries={outingAreas.overseasCountries}
                municipalities={outingAreas.municipalities}
                places={outingPlaces}
                customNames={customNames}
                thresholdKm={thresholdKm}
                selectedTripId={cinemaSelection.kind === 'trip' ? cinemaSelection.tripId : null}
                areaFilter={areaFilter}
                overnightOnly={overnightOnly}
                overnightTripCount={overnightTripCount}
                onToggleOvernightOnly={() => {
                  setOvernightOnly((v) => !v);
                  setAreaFilter(null);
                  setCinemaSelection({ kind: 'period' });
                }}
                onSelectTrip={handleSelectTrip}
                onChangeAreaFilter={(next) => {
                  setAreaFilter(next);
                  setCinemaSelection({ kind: 'period' });
                }}
                onExcludeArea={handleExcludeArea}
              />
            </div>
          )}

          {activeTab === 'settings' && (
            <SettingsView
              sourceFiles={timelineData.sourceFiles}
              visitCount={timelineData.visits.length}
              activityCount={timelineData.activities.length}
              activeHome={homeBase}
              detectedHome={detectedHomeBase}
              homeHistory={homeHistory}
              isHomeCustomized={homeHistory.length > 0}
              onAddHomeEntry={handleAddHomeEntry}
              onUpdateHomeEntryPeriod={handleUpdateHomeEntryPeriod}
              onRemoveHomeEntry={handleRemoveHomeEntry}
              onResetHome={handleResetHome}
              activeWorkBases={workBases}
              detectedWorkBases={detectedWorkBases}
              isWorkCustomized={workOverride !== null}
              onAddWorkBase={handleAddWorkBase}
              onRemoveWorkBase={handleRemoveWorkBase}
              onResetWorkBases={handleResetWorkBases}
              frequentCandidates={frequentCandidates}
              thresholdKm={thresholdKm}
              onChangeThresholdKm={(km) => {
                setThresholdKm(km);
                setCinemaSelection({ kind: 'period' });
                setAreaFilter(null);
              }}
              excludeWorkplaces={excludeWorkplaces}
              onToggleExcludeWorkplaces={() => {
                setExcludeWorkplaces((v) => !v);
                setAreaFilter(null);
                setCinemaSelection({ kind: 'period' });
              }}
              excludedAreas={excludedAreas}
              onExcludeArea={handleExcludeArea}
              onRestoreArea={handleRestoreArea}
              allTrips={allTrips}
              googleApiKey={googleApiKey}
              onSaveGoogleApiKey={handleSaveGoogleApiKey}
              placeNameEntries={placeNameEntries}
              onSaveManualPlaceName={handleSaveManualPlaceName}
              onResolveApiPlaceName={handleResolveApiPlaceName}
              onDeletePlaceName={handleDeletePlaceName}
              onClearApiCache={handleClearApiCache}
              onImportPlaceNames={handleImportPlaceNames}
              hideHomeVicinity={hideHomeVicinity}
              onToggleHideHomeVicinity={() => setHideHomeVicinity((v) => !v)}
              cinemaSpeed={cinemaSpeed}
              onChangeCinemaSpeed={setCinemaSpeed}
              cinemaRotation={cinemaRotation}
              onChangeCinemaRotation={setCinemaRotation}
              cinemaHiddenLocations={cinemaHiddenLocations}
              onAddCinemaHiddenLocation={handleAddCinemaHiddenLocation}
              onRemoveCinemaHiddenLocation={handleRemoveCinemaHiddenLocation}
              onResetData={handleResetData}
            />
          )}
        </main>
      )}

      {/* Persistent 5-Tab Bottom Navigation: サマリ / お出かけ / マップ / 画像 / 設定 */}
      {timelineData && analytics && (
        <nav className="app-bottom-tabs" role="tablist" aria-label="ページ切替">
          <div className="app-bottom-tabs-inner">
            <button
              id="tab-summary"
              type="button"
              role="tab"
              aria-selected={activeTab === 'summary'}
              className={`app-bottom-tab-btn ${activeTab === 'summary' ? 'active' : ''}`}
              onClick={() => setActiveTab('summary')}
            >
              <BarChart3 size={18} aria-hidden="true" />
              <span>サマリ</span>
            </button>

            <button
              id="tab-outings"
              type="button"
              role="tab"
              aria-selected={activeTab === 'outings'}
              className={`app-bottom-tab-btn ${activeTab === 'outings' ? 'active' : ''}`}
              onClick={() => setActiveTab('outings')}
            >
              <MapPin size={18} aria-hidden="true" />
              <span>お出かけ</span>
              <span className="tab-count-badge tabular">{filteredTrips.length}</span>
            </button>

            <button
              id="tab-animation"
              type="button"
              role="tab"
              aria-selected={activeTab === 'animation'}
              className={`app-bottom-tab-btn ${activeTab === 'animation' ? 'active' : ''}`}
              onClick={() => setActiveTab('animation')}
            >
              <MapIcon size={18} aria-hidden="true" />
              <span>マップ</span>
            </button>

            <button
              id="tab-settings"
              type="button"
              role="tab"
              aria-selected={activeTab === 'settings'}
              className={`app-bottom-tab-btn ${activeTab === 'settings' ? 'active' : ''}`}
              onClick={() => setActiveTab('settings')}
            >
              <Settings size={18} aria-hidden="true" />
              <span>設定</span>
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}
