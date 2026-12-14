import {
  TRANSPORT_META,
  TRANSPORT_ORDER,
  type ActivityRecord,
  type AggregatedPlace,
  type DetectedTrip,
  type LatLng,
  type MunicipalityStat,
  type ParsedTimelineData,
  type PathSegment,
  type PeriodFilter,
  type PrefectureStat,
  type SemanticPlaceType,
  type TimeSeriesBucket,
  type TimelineAnalytics,
  type TransportMode,
  type TransportModeStat,
  type TripDayItem,
  type TripDaySchedule,
  type TripMunicipalitySummary,
  type VisitRecord,
} from '../types/timeline';
import { haversineKm } from './geo';
import {
  getDomesticMunicipalityCountsByPrefecture,
  getTotalDomesticMunicipalityCount,
  lookupMunicipality,
} from './municipalityLookup';

export interface HomeBaseInfo extends LatLng {
  areaLabel: string;
  source: string;
}

export interface DatedHomeBase extends HomeBaseInfo {
  id: string;
  /** Inclusive start date (YYYY-MM-DD). Undefined/empty means from the beginning. */
  startDate?: string;
  /** Inclusive end date (YYYY-MM-DD). Undefined/empty means through the present/future. */
  endDate?: string;
}

/**
 * Resolves the active home base for a specific calendar date (`YYYY-MM-DD`),
 * supporting multiple period-scoped homes when the user moved over time.
 */
export function resolveHomeBaseForDate(
  localDate: string,
  fallbackHome: HomeBaseInfo | null,
  homeHistory?: ReadonlyArray<DatedHomeBase>
): HomeBaseInfo | null {
  if (!homeHistory || homeHistory.length === 0) {
    return fallbackHome;
  }

  let best: DatedHomeBase | null = null;
  let bestSpecificity = -1;
  let bestStart = '';

  for (const entry of homeHistory) {
    const start = entry.startDate?.trim() || '';
    const end = entry.endDate?.trim() || '';
    if (start && localDate < start) continue;
    if (end && localDate > end) continue;

    // Prefer bounded ranges over unbounded fallbacks, and newer startDate when overlapping
    const specificity = (start ? 1 : 0) + (end ? 1 : 0);
    if (
      !best ||
      specificity > bestSpecificity ||
      (specificity === bestSpecificity && start > bestStart)
    ) {
      best = entry;
      bestSpecificity = specificity;
      bestStart = start;
    }
  }

  if (best) return best;
  if (fallbackHome) return fallbackHome;
  // If no fallback exists, pick the entry whose period is closest to localDate
  const sorted = [...homeHistory].sort((a, b) =>
    (a.startDate || '').localeCompare(b.startDate || '')
  );
  return sorted[0] ?? null;
}

/**
 * Resolves a single representative home base for the active period filter (e.g. for display or defaults).
 */
export function resolveHomeBaseForPeriod(
  period: PeriodFilter,
  fallbackHome: HomeBaseInfo | null,
  homeHistory?: ReadonlyArray<DatedHomeBase>
): HomeBaseInfo | null {
  if (!homeHistory || homeHistory.length === 0) {
    return fallbackHome;
  }
  if (period.mode === 'month') {
    const midDate = `${period.year}-${String(period.month).padStart(2, '0')}-15`;
    return resolveHomeBaseForDate(midDate, fallbackHome, homeHistory);
  }
  if (period.mode === 'year') {
    const midDate = `${period.year}-07-01`;
    return resolveHomeBaseForDate(midDate, fallbackHome, homeHistory);
  }
  // Full period: prefer the latest-starting home (current residence)
  const sorted = [...homeHistory].sort((a, b) => {
    const aOpen = !a.endDate ? 1 : 0;
    const bOpen = !b.endDate ? 1 : 0;
    if (aOpen !== bOpen) return bOpen - aOpen;
    return (b.startDate || '').localeCompare(a.startDate || '');
  });
  return sorted[0] ?? fallbackHome;
}

/**
 * Collects all distinct home base coordinates (manual history + fallback) for privacy masking & work exclusion.
 */
export function collectActiveHomeBases(
  fallbackHome: HomeBaseInfo | null,
  homeHistory?: ReadonlyArray<DatedHomeBase>
): HomeBaseInfo[] {
  const list: HomeBaseInfo[] = [];
  const pushUnique = (h: HomeBaseInfo | null | undefined) => {
    if (!h) return;
    if (!list.some((x) => haversineKm(x, h) < 0.1)) {
      list.push(h);
    }
  };
  if (homeHistory && homeHistory.length > 0) {
    for (const h of homeHistory) pushUnique(h);
  } else {
    pushUnique(fallbackHome);
  }
  return list;
}

function createEmptyModeMap(): Record<TransportMode, number> {
  return {
    walk: 0,
    train: 0,
    car: 0,
    bus: 0,
    bicycle: 0,
    flight: 0,
    ferry: 0,
    other: 0,
  };
}

/**
 * Infers the user's home base from explicit HOME labels or nighttime stay patterns.
 */
export function detectHomeBase(data: ParsedTimelineData): HomeBaseInfo | null {
  // 1. Android userLocationProfile HOME
  const profileHome = data.frequentPlaces.find((p) => p.semanticType === 'home');
  if (profileHome) {
    const area = lookupMunicipality(profileHome.lat, profileHome.lng);
    return {
      lat: profileHome.lat,
      lng: profileHome.lng,
      areaLabel: area.fullLabel,
      source: 'タイムライン設定（自宅）',
    };
  }

  // 2. Visits explicitly tagged HOME / INFERRED_HOME
  const homeVisits = data.visits.filter((v) => v.semanticType === 'home');
  if (homeVisits.length > 0) {
    const best = pickDominantCluster(homeVisits, 0.5);
    if (best) {
      const area = lookupMunicipality(best.lat, best.lng);
      return {
        lat: best.lat,
        lng: best.lng,
        areaLabel: area.fullLabel,
        source: '自宅タグの滞在履歴',
      };
    }
  }

  // 3. Fallback: nighttime stays (duration >= 240 min or late-night hours)
  if (data.visits.length === 0) return null;
  const nightVisits = data.visits.filter((v) => {
    if (v.durationMin >= 240) return true;
    const startH = new Date(v.startMs).getHours();
    const endH = new Date(v.endMs).getHours();
    return startH >= 22 || startH <= 5 || endH <= 6;
  });

  const candidates = nightVisits.length >= 3 ? nightVisits : data.visits;
  const best = pickDominantCluster(candidates, 0.5);
  if (!best) return null;

  const area = lookupMunicipality(best.lat, best.lng);
  return {
    lat: best.lat,
    lng: best.lng,
    areaLabel: area.fullLabel,
    source: '夜間滞在パターンからの自動推定',
  };
}

export interface WorkBaseInfo extends LatLng {
  code?: string;
  areaLabel: string;
  source: string;
  /** Additional detected workplace coordinates within the same municipality (kept for precise exclusion) */
  spots?: LatLng[];
}

function getLocalDayOfWeek(ymd: string): number {
  return new Date(`${ymd}T12:00:00Z`).getUTCDay(); // 0=Sun, 1=Mon..5=Fri, 6=Sat
}

/**
 * Infers workplace location(s) from explicit WORK labels AND weekday daytime stay patterns,
 * deduplicated to 1 entry per municipality (e.g., 東京都 港区 appears at most once) while
 * retaining individual building coordinates inside `spots` for accurate workday exclusion.
 */
export function detectWorkBases(
  data: ParsedTimelineData,
  homeBase: HomeBaseInfo | null,
  homeHistory?: ReadonlyArray<DatedHomeBase>
): WorkBaseInfo[] {
  const results: WorkBaseInfo[] = [];
  const byMuniCode = new Map<string, WorkBaseInfo>();

  const activeHomes = collectActiveHomeBases(homeBase, homeHistory);
  const isNearHome = (pt: LatLng) => activeHomes.some((h) => haversineKm(h, pt) < 0.8);

  const pushWork = (lat: number, lng: number, source: string) => {
    const pt = { lat, lng };
    if (isNearHome(pt)) return;
    const area = lookupMunicipality(lat, lng);
    const existing = byMuniCode.get(area.code);
    if (existing) {
      const existingSpots = existing.spots ?? [{ lat: existing.lat, lng: existing.lng }];
      if (!existingSpots.some((s) => haversineKm(s, pt) < 0.5)) {
        existing.spots = [...existingSpots, pt];
      }
      return;
    }
    const entry: WorkBaseInfo = {
      code: area.code,
      lat,
      lng,
      areaLabel: area.fullLabel,
      source,
      spots: [pt],
    };
    byMuniCode.set(area.code, entry);
    results.push(entry);
  };

  // 1. Android userLocationProfile WORK
  for (const fp of data.frequentPlaces) {
    if (fp.semanticType === 'work') {
      pushWork(fp.lat, fp.lng, 'タイムライン設定（職場）');
    }
  }

  // 2. Visits explicitly tagged WORK / INFERRED_WORK
  const taggedWorkVisits = data.visits.filter((v) => v.semanticType === 'work');
  if (taggedWorkVisits.length > 0) {
    const taggedClusters = clusterVisits(taggedWorkVisits, 0.5);
    for (const c of taggedClusters) {
      if (c.count >= 2 || c.totalDurationMin >= 180) {
        pushWork(c.lat, c.lng, '職場タグの滞在履歴');
      }
    }
  }

  // 3. Auto-inference from frequent weekday daytime stays (catches untagged offices on iOS/Android)
  const candidateVisits = data.visits.filter(
    (v) => v.semanticType !== 'home' && v.durationMin >= 60 && !isNearHome(v)
  );
  if (candidateVisits.length > 0) {
    const clusters = clusterVisits(candidateVisits, 0.5);
    for (const c of clusters) {
      if (results.length >= 3) break;
      const totalDays = c.allDates.size;
      const weekdayLongDays = c.weekdayLongDates.size;
      if (totalDays === 0 || weekdayLongDays === 0) continue;

      const weekdayRatio = c.weekdayDates.size / totalDays;
      const avgWeekdayMin = c.weekdayDurationMin / Math.max(c.weekdayDates.size, 1);

      const isFrequentOffice = weekdayLongDays >= 8 && weekdayRatio >= 0.6;
      const isLongStayOffice = weekdayLongDays >= 4 && avgWeekdayMin >= 240 && weekdayRatio >= 0.7;

      if (isFrequentOffice || isLongStayOffice) {
        pushWork(c.lat, c.lng, '平日の滞在パターンから自動推定');
      }
    }
  }

  return results;
}

interface VisitCluster {
  latSum: number;
  lngSum: number;
  count: number;
  totalDurationMin: number;
  lat: number;
  lng: number;
  allDates: Set<string>;
  weekdayDates: Set<string>;
  weekdayLongDates: Set<string>;
  weekdayDurationMin: number;
}

function clusterVisits(visits: VisitRecord[], radiusKm: number): VisitCluster[] {
  const clusters: VisitCluster[] = [];

  for (const v of visits) {
    const dow = getLocalDayOfWeek(v.localDate);
    const isWeekday = dow >= 1 && dow <= 5;
    let matched: VisitCluster | undefined;

    for (const c of clusters) {
      if (Math.abs(c.lat - v.lat) < 0.02 && Math.abs(c.lng - v.lng) < 0.02) {
        if (haversineKm(c, v) <= radiusKm) {
          matched = c;
          break;
        }
      }
    }

    if (matched) {
      matched.latSum += v.lat;
      matched.lngSum += v.lng;
      matched.count += 1;
      matched.lat = matched.latSum / matched.count;
      matched.lng = matched.lngSum / matched.count;
      matched.totalDurationMin += Math.max(v.durationMin, 15);
      matched.allDates.add(v.localDate);
      if (isWeekday) {
        matched.weekdayDates.add(v.localDate);
        matched.weekdayDurationMin += v.durationMin;
        if (v.durationMin >= 120) {
          matched.weekdayLongDates.add(v.localDate);
        }
      }
    } else {
      const allDates = new Set<string>([v.localDate]);
      const weekdayDates = new Set<string>();
      const weekdayLongDates = new Set<string>();
      if (isWeekday) {
        weekdayDates.add(v.localDate);
        if (v.durationMin >= 120) weekdayLongDates.add(v.localDate);
      }
      clusters.push({
        latSum: v.lat,
        lngSum: v.lng,
        count: 1,
        totalDurationMin: Math.max(v.durationMin, 15),
        lat: v.lat,
        lng: v.lng,
        allDates,
        weekdayDates,
        weekdayLongDates,
        weekdayDurationMin: isWeekday ? v.durationMin : 0,
      });
    }
  }

  clusters.sort((a, b) => b.totalDurationMin - a.totalDurationMin);
  return clusters;
}

function pickDominantCluster(
  visits: VisitRecord[],
  radiusKm: number
): { lat: number; lng: number; totalDurationMin: number } | null {
  const clusters = clusterVisits(visits, radiusKm);
  return clusters.length > 0 ? clusters[0] : null;
}

export function matchesPeriod(
  year: number,
  month: number,
  period: PeriodFilter
): boolean {
  if (period.mode === 'all') return true;
  if (period.mode === 'year') return year === period.year;
  return year === period.year && month === period.month;
}

export function filterVisitsByPeriod(visits: VisitRecord[], period: PeriodFilter): VisitRecord[] {
  if (period.mode === 'all') return visits;
  return visits.filter((v) => matchesPeriod(v.localYear, v.localMonth, period));
}

export function filterActivitiesByPeriod(
  activities: ActivityRecord[],
  period: PeriodFilter
): ActivityRecord[] {
  if (period.mode === 'all') return activities;
  return activities.filter((a) => matchesPeriod(a.localYear, a.localMonth, period));
}

export function filterPathsByPeriod(paths: PathSegment[], period: PeriodFilter): PathSegment[] {
  if (period.mode === 'all') return paths;
  return paths.filter((p) => matchesPeriod(p.localYear, p.localMonth, period));
}

export function getVisitPlaceKey(visit: VisitRecord): string {
  return visit.placeId ?? `coord:${visit.lat.toFixed(3)},${visit.lng.toFixed(3)}`;
}

export function getVisitDisplayName(
  visit: VisitRecord,
  customNames: Record<string, string>
): string {
  const key = getVisitPlaceKey(visit);
  if (customNames[key]) return customNames[key];
  if (visit.placeName) return visit.placeName;
  if (visit.semanticType === 'home') return '自宅';
  if (visit.semanticType === 'work') return '職場・学校';
  const area = lookupMunicipality(visit.lat, visit.lng);
  return area.fullLabel;
}

export const MIN_STAY_DURATION_MIN = 5;
export const MIN_OUTING_AREA_STAY_MIN = 60;

function formatShortPrefecture(pref: string): string {
  if (pref === '北海道') return '北海道';
  return pref.replace(/[都府県]$/, '');
}

/**
 * Groups all stayed visits (>= 5 min) cleanly by 都道府県 + 市区町村 (1,751 Japanese municipalities + overseas),
 * tracking both total stay duration and outing-only duration (excluding home/work).
 */
export function aggregateMunicipalities(
  visits: VisitRecord[],
  homeBase: HomeBaseInfo | null,
  homeHistory?: ReadonlyArray<DatedHomeBase>
): MunicipalityStat[] {
  interface MutableMuni {
    code: string;
    prefecture: string;
    municipality: string;
    fullLabel: string;
    country: string;
    isDomestic: boolean;
    totalDurationMin: number;
    visitCount: number;
    daysSet: Set<string>;
    outingDurationMin: number;
    outingVisitCount: number;
    outingDaysSet: Set<string>;
    hasHome: boolean;
    hasWork: boolean;
    firstVisitDate: string;
    lastVisitDate: string;
    latWeightedSum: number;
    lngWeightedSum: number;
    weightSum: number;
  }

  const map = new Map<string, MutableMuni>();

  for (const v of visits) {
    if (v.durationMin < MIN_STAY_DURATION_MIN) continue;
    const info = lookupMunicipality(v.lat, v.lng);
    const isHomeOrWork = v.semanticType === 'home' || v.semanticType === 'work';
    const weight = Math.max(v.durationMin, MIN_STAY_DURATION_MIN);

    let entry = map.get(info.code);
    if (!entry) {
      entry = {
        code: info.code,
        prefecture: info.prefecture,
        municipality: info.municipality,
        fullLabel: info.fullLabel,
        country: info.country,
        isDomestic: info.isDomestic,
        totalDurationMin: 0,
        visitCount: 0,
        daysSet: new Set<string>(),
        outingDurationMin: 0,
        outingVisitCount: 0,
        outingDaysSet: new Set<string>(),
        hasHome: false,
        hasWork: false,
        firstVisitDate: v.localDate,
        lastVisitDate: v.localDate,
        latWeightedSum: 0,
        lngWeightedSum: 0,
        weightSum: 0,
      };
      map.set(info.code, entry);
    }

    entry.totalDurationMin += v.durationMin;
    entry.visitCount += 1;
    entry.daysSet.add(v.localDate);
    if (v.semanticType === 'home') entry.hasHome = true;
    if (v.semanticType === 'work') entry.hasWork = true;

    if (!isHomeOrWork) {
      entry.outingDurationMin += v.durationMin;
      entry.outingVisitCount += 1;
      entry.outingDaysSet.add(v.localDate);
    }

    if (v.localDate < entry.firstVisitDate) entry.firstVisitDate = v.localDate;
    if (v.localDate > entry.lastVisitDate) entry.lastVisitDate = v.localDate;

    entry.latWeightedSum += v.lat * weight;
    entry.lngWeightedSum += v.lng * weight;
    entry.weightSum += weight;
  }

  const result: MunicipalityStat[] = [];
  for (const m of map.values()) {
    const center: LatLng = {
      lat: m.latWeightedSum / Math.max(m.weightSum, 1),
      lng: m.lngWeightedSum / Math.max(m.weightSum, 1),
    };
    const refHome = resolveHomeBaseForDate(m.lastVisitDate, homeBase, homeHistory);
    result.push({
      code: m.code,
      prefecture: m.prefecture,
      municipality: m.municipality,
      fullLabel: m.fullLabel,
      country: m.country,
      isDomestic: m.isDomestic,
      totalDurationMin: m.totalDurationMin,
      visitCount: m.visitCount,
      visitDays: m.daysSet.size,
      outingDurationMin: m.outingDurationMin,
      outingVisitCount: m.outingVisitCount,
      outingVisitDays: m.outingDaysSet.size,
      hasHome: m.hasHome,
      hasWork: m.hasWork,
      firstVisitDate: m.firstVisitDate,
      lastVisitDate: m.lastVisitDate,
      center,
      distanceFromHomeKm: refHome ? haversineKm(refHome, center) : null,
    });
  }

  result.sort((a, b) => b.totalDurationMin - a.totalDurationMin || b.visitCount - a.visitCount);
  return result;
}

/**
 * Rolls municipality statistics up into prefecture-level summaries (preserving child municipalities).
 */
export function aggregatePrefectures(
  visits: VisitRecord[],
  municipalities: MunicipalityStat[]
): PrefectureStat[] {
  const daysByPref = new Map<string, Set<string>>();
  const outingDaysByPref = new Map<string, Set<string>>();

  for (const v of visits) {
    const info = lookupMunicipality(v.lat, v.lng);
    let dSet = daysByPref.get(info.prefecture);
    if (!dSet) {
      dSet = new Set<string>();
      daysByPref.set(info.prefecture, dSet);
    }
    dSet.add(v.localDate);

    if (v.semanticType !== 'home' && v.semanticType !== 'work') {
      let oSet = outingDaysByPref.get(info.prefecture);
      if (!oSet) {
        oSet = new Set<string>();
        outingDaysByPref.set(info.prefecture, oSet);
      }
      oSet.add(v.localDate);
    }
  }

  const byPref = new Map<string, MunicipalityStat[]>();
  for (const m of municipalities) {
    let list = byPref.get(m.prefecture);
    if (!list) {
      list = [];
      byPref.set(m.prefecture, list);
    }
    list.push(m);
  }

  const result: PrefectureStat[] = [];
  for (const [prefecture, list] of byPref.entries()) {
    list.sort((a, b) => b.totalDurationMin - a.totalDurationMin);
    let totalDurationMin = 0;
    let outingDurationMin = 0;
    let visitCount = 0;
    let outingVisitCount = 0;
    let firstVisitDate = list[0].firstVisitDate;
    let lastVisitDate = list[0].lastVisitDate;
    let latSum = 0;
    let lngSum = 0;
    let wSum = 0;

    for (const m of list) {
      totalDurationMin += m.totalDurationMin;
      outingDurationMin += m.outingDurationMin;
      visitCount += m.visitCount;
      outingVisitCount += m.outingVisitCount;
      if (m.firstVisitDate < firstVisitDate) firstVisitDate = m.firstVisitDate;
      if (m.lastVisitDate > lastVisitDate) lastVisitDate = m.lastVisitDate;
      const w = Math.max(m.totalDurationMin, 10);
      latSum += m.center.lat * w;
      lngSum += m.center.lng * w;
      wSum += w;
    }

    result.push({
      prefecture,
      country: list[0].country,
      isDomestic: list[0].isDomestic,
      totalDurationMin,
      outingDurationMin,
      visitCount,
      outingVisitCount,
      visitDays: daysByPref.get(prefecture)?.size ?? list.length,
      outingVisitDays: outingDaysByPref.get(prefecture)?.size ?? 0,
      municipalityCount: list.length,
      municipalities: list,
      firstVisitDate,
      lastVisitDate,
      center: { lat: latSum / Math.max(wSum, 1), lng: lngSum / Math.max(wSum, 1) },
    });
  }

  result.sort((a, b) => b.totalDurationMin - a.totalDurationMin || b.visitCount - a.visitCount);
  return result;
}

/**
 * Clusters individual visits into unique stayed locations (kept for detailed lookups).
 */
export function aggregatePlaces(
  visits: VisitRecord[],
  homeBase: HomeBaseInfo | null,
  customNames: Record<string, string>,
  homeHistory?: ReadonlyArray<DatedHomeBase>
): AggregatedPlace[] {
  interface MutablePlace {
    id: string;
    placeId?: string;
    latSum: number;
    lngSum: number;
    lat: number;
    lng: number;
    semanticType: SemanticPlaceType;
    placeName?: string;
    visits: VisitRecord[];
    totalDurationMin: number;
    firstVisitDate: string;
    lastVisitDate: string;
  }

  const byPlaceId = new Map<string, MutablePlace>();
  const spatialClusters: MutablePlace[] = [];

  const mergeVisit = (target: MutablePlace, v: VisitRecord) => {
    target.visits.push(v);
    target.latSum += v.lat;
    target.lngSum += v.lng;
    target.lat = target.latSum / target.visits.length;
    target.lng = target.lngSum / target.visits.length;
    target.totalDurationMin += v.durationMin;
    if (v.localDate < target.firstVisitDate) target.firstVisitDate = v.localDate;
    if (v.localDate > target.lastVisitDate) target.lastVisitDate = v.localDate;
    if (!target.placeName && v.placeName) target.placeName = v.placeName;
    if (target.semanticType === 'other' && v.semanticType !== 'other') {
      target.semanticType = v.semanticType;
    }
  };

  for (const v of visits) {
    if (v.placeId) {
      const existing = byPlaceId.get(v.placeId);
      if (existing) {
        mergeVisit(existing, v);
      } else {
        byPlaceId.set(v.placeId, {
          id: v.placeId,
          placeId: v.placeId,
          latSum: v.lat,
          lngSum: v.lng,
          lat: v.lat,
          lng: v.lng,
          semanticType: v.semanticType,
          placeName: v.placeName,
          visits: [v],
          totalDurationMin: v.durationMin,
          firstVisitDate: v.localDate,
          lastVisitDate: v.localDate,
        });
      }
    } else {
      let matched: MutablePlace | undefined;
      for (const c of spatialClusters) {
        if (Math.abs(c.lat - v.lat) < 0.002 && Math.abs(c.lng - v.lng) < 0.002) {
          if (haversineKm(c, v) <= 0.12) {
            matched = c;
            break;
          }
        }
      }
      if (matched) {
        mergeVisit(matched, v);
      } else {
        spatialClusters.push({
          id: getVisitPlaceKey(v),
          latSum: v.lat,
          lngSum: v.lng,
          lat: v.lat,
          lng: v.lng,
          semanticType: v.semanticType,
          placeName: v.placeName,
          visits: [v],
          totalDurationMin: v.durationMin,
          firstVisitDate: v.localDate,
          lastVisitDate: v.localDate,
        });
      }
    }
  }

  const all = [...byPlaceId.values(), ...spatialClusters];
  const result: AggregatedPlace[] = all.map((p) => {
    const area = lookupMunicipality(p.lat, p.lng);
    const customName = customNames[p.id];
    let displayName = customName || p.placeName || area.fullLabel;
    if (!customName && !p.placeName) {
      if (p.semanticType === 'home') displayName = `自宅（${area.fullLabel}）`;
      else if (p.semanticType === 'work') displayName = `職場・学校（${area.fullLabel}）`;
    }

    return {
      id: p.id,
      placeId: p.placeId,
      lat: p.lat,
      lng: p.lng,
      semanticType: p.semanticType,
      displayName,
      areaLabel: area.fullLabel,
      prefecture: area.prefecture,
      country: area.country,
      isDomestic: area.isDomestic,
      customName,
      visitCount: p.visits.length,
      totalDurationMin: p.totalDurationMin,
      firstVisitDate: p.firstVisitDate,
      lastVisitDate: p.lastVisitDate,
      distanceFromHomeKm: (() => {
        const refHome = resolveHomeBaseForDate(p.lastVisitDate, homeBase, homeHistory);
        return refHome ? haversineKm(refHome, p) : null;
      })(),
      visits: p.visits,
    };
  });

  result.sort((a, b) => b.visitCount - a.visitCount || b.totalDurationMin - a.totalDurationMin);
  return result;
}

/**
 * Detects trips across the full timeline using home-base excursion clustering
 * combined with Android timelineMemory.trip hints.
 */
export function detectAllTrips(
  data: ParsedTimelineData,
  homeBase: HomeBaseInfo | null,
  thresholdKm: number,
  customNames: Record<string, string>,
  workBases?: WorkBaseInfo[],
  excludedMuniCodes: string[] = [],
  options?: { includeWorkVisits?: boolean; homeHistory?: ReadonlyArray<DatedHomeBase> }
): DetectedTrip[] {
  const homeHistory = options?.homeHistory;
  const hasAnyHome = Boolean(homeBase || (homeHistory && homeHistory.length > 0));
  if (!hasAnyHome || data.visits.length === 0) return [];

  const hasDatedHistory = Boolean(homeHistory && homeHistory.length > 0);
  const homeForDate = (localDate: string) =>
    resolveHomeBaseForDate(localDate, homeBase, homeHistory);

  const includeWorkVisits = options?.includeWorkVisits === true;
  const resolvedWorkBases = includeWorkVisits
    ? []
    : (workBases ?? detectWorkBases(data, homeBase, homeHistory));
  const resolvedWorkSpots: LatLng[] = resolvedWorkBases.flatMap((wb) =>
    wb.spots && wb.spots.length > 0 ? wb.spots : [{ lat: wb.lat, lng: wb.lng }]
  );
  const excludedSet = excludedMuniCodes.length > 0 ? new Set(excludedMuniCodes) : null;

  // Track dates on which the user visited a workplace (to also filter nearby lunches/errands on workdays)
  const workVisitDates = new Set<string>();
  if (resolvedWorkSpots.length > 0) {
    for (const v of data.visits) {
      if (
        v.semanticType === 'work' ||
        resolvedWorkSpots.some((spot) => haversineKm(spot, v) <= 0.8)
      ) {
        workVisitDates.add(v.localDate);
      }
    }
  }

  interface AwayVisit {
    visit: VisitRecord;
    distKm: number;
  }

  const returnHomeRadiusKm = Math.min(15, thresholdKm * 0.35);

  const awayVisits: AwayVisit[] = [];
  for (const v of data.visits) {
    const visitHome = homeForDate(v.localDate);
    if (!visitHome) continue;
    // When manual dated home history is active, only treat a HOME-tagged visit as home if it is
    // actually near that date's configured home (handles moving between residences cleanly).
    if (v.semanticType === 'home') {
      if (!hasDatedHistory || haversineKm(visitHome, v) < returnHomeRadiusKm) {
        continue;
      }
    }
    if (!includeWorkVisits && v.semanticType === 'work') continue;
    if (v.durationMin < MIN_STAY_DURATION_MIN) continue;

    // Exclude auto-detected workplace buildings (<= 0.8 km anytime) AND nearby workday lunches/stations (<= 2.2 km)
    if (resolvedWorkSpots.length > 0) {
      let isWorkRelated = false;
      for (const spot of resolvedWorkSpots) {
        const distToWork = haversineKm(spot, v);
        if (distToWork <= 0.8) {
          isWorkRelated = true;
          break;
        }
        if (distToWork <= 2.2) {
          const dow = getLocalDayOfWeek(v.localDate);
          if ((dow >= 1 && dow <= 5) || workVisitDates.has(v.localDate)) {
            isWorkRelated = true;
            break;
          }
        }
      }
      if (isWorkRelated) continue;
    }

    if (excludedSet) {
      const area = lookupMunicipality(v.lat, v.lng);
      if (excludedSet.has(area.code)) continue;
    }

    const distKm = haversineKm(visitHome, v);
    if (distKm >= thresholdKm) {
      awayVisits.push({ visit: v, distKm });
    }
  }

  if (awayVisits.length === 0) return [];

  const homeVisits = data.visits.filter((v) => {
    const visitHome = homeForDate(v.localDate);
    if (!visitHome) return v.semanticType === 'home';
    const nearVisitHome = haversineKm(visitHome, v) < returnHomeRadiusKm;
    if (hasDatedHistory) return nearVisitHome;
    return v.semanticType === 'home' || nearVisitHome;
  });

  const hasReturnedHomeBetween = (t1: number, t2: number): boolean => {
    let lo = 0;
    let hi = homeVisits.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (homeVisits[mid].endMs <= t1) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    for (let i = lo; i < homeVisits.length; i++) {
      const hv = homeVisits[i];
      if (hv.startMs >= t2) break;
      if (hv.startMs > t1 && hv.durationMin >= 20) return true;
    }
    return false;
  };

  const groups: AwayVisit[][] = [];
  let currentGroup: AwayVisit[] = [awayVisits[0]];

  for (let i = 1; i < awayVisits.length; i++) {
    const prev = currentGroup[currentGroup.length - 1];
    const curr = awayVisits[i];
    const gapHours = (curr.visit.startMs - prev.visit.endMs) / 3_600_000;

    if (gapHours <= 36 && !hasReturnedHomeBetween(prev.visit.endMs, curr.visit.startMs)) {
      currentGroup.push(curr);
    } else {
      groups.push(currentGroup);
      currentGroup = [curr];
    }
  }
  groups.push(currentGroup);

  const trips: DetectedTrip[] = [];

  for (let idx = 0; idx < groups.length; idx++) {
    const group = groups[idx];
    const visits = group.map((g) => g.visit);
    const totalStayMin = visits.reduce((sum, v) => sum + v.durationMin, 0);
    const maxDistKm = Math.max(...group.map((g) => g.distKm));

    if (visits.length === 1 && totalStayMin < 20 && maxDistKm < thresholdKm * 1.5) {
      continue;
    }

    const firstStartMs = visits[0].startMs;
    const lastEndMs = visits[visits.length - 1].endMs;

    const outboundWindowStart = firstStartMs - 6 * 3_600_000;
    const returnWindowEnd = lastEndMs + 6 * 3_600_000;
    const tripActivities = data.activities.filter(
      (a) => a.endMs >= outboundWindowStart && a.startMs <= returnWindowEnd
    );
    const tripPaths = data.paths.filter(
      (p) => p.endMs >= outboundWindowStart && p.startMs <= returnWindowEnd
    );

    let startDate = visits[0].localDate;
    let endDate = visits[visits.length - 1].endLocalDate || visits[visits.length - 1].localDate;
    for (const v of visits) {
      if (v.localDate < startDate) startDate = v.localDate;
      const vEnd = v.endLocalDate || v.localDate;
      if (vEnd > endDate) endDate = vEnd;
    }

    // Also reflect overnight outbound/return long-distance travel (e.g., overnight ferry/bus/flight)
    for (const a of tripActivities) {
      if (a.distanceMeters < 30_000) continue;
      if (
        a.startMs < firstStartMs &&
        a.endMs >= firstStartMs - 3 * 3_600_000 &&
        a.endMs <= firstStartMs + 30 * 60_000 &&
        a.localDate < startDate
      ) {
        startDate = a.localDate;
      }
      const aEnd = a.endLocalDate || a.localDate;
      if (
        a.startMs >= lastEndMs - 30 * 60_000 &&
        a.startMs <= lastEndMs + 3 * 3_600_000 &&
        a.endMs > lastEndMs &&
        aEnd > endDate
      ) {
        endDate = aEnd;
      }
    }

    const days = countCalendarDays(startDate, endDate);
    const nights = Math.max(0, days - 1);

    // Group outing visits strictly by 都道府県 + 市区町村
    // 宿泊判定: 日付を跨いで 9時間（540分）以上滞在した場所（同一地点での0時分割記録も連続滞在として合算）
    const MIN_OVERNIGHT_STAY_MIN = 9 * 60;
    const muniMap = new Map<
      string,
      {
        code: string;
        municipality: string;
        prefecture: string;
        fullLabel: string;
        country: string;
        isDomestic: boolean;
        isOvernight: boolean;
        durationMin: number;
        sortWeight: number;
        visitCount: number;
        latSum: number;
        lngSum: number;
        wSum: number;
        stays: Array<{
          startMs: number;
          endMs: number;
          durationMin: number;
          isOvernight: boolean;
          placeName?: string;
        }>;
        placeDurations: Map<string, number>;
      }
    >();
    let runMuniCode = '';
    let runStartDate = '';
    let runEndDate = '';
    let runEndMs = 0;
    let runDurationMin = 0;
    let runLastVisit: VisitRecord | null = null;

    for (const v of visits) {
      const area = lookupMunicipality(v.lat, v.lng);
      const key = area.code;
      const existing = muniMap.get(key);
      const weight = Math.max(v.durationMin, 15);
      const vEndDate = v.endLocalDate || v.localDate;
      const resolvedPlaceName =
        customNames[getVisitPlaceKey(v)]?.trim() || v.placeName?.trim() || undefined;

      const isSameSpotContinuation =
        runLastVisit !== null &&
        runMuniCode === key &&
        v.startMs - runEndMs <= 45 * 60_000 &&
        ((v.placeId && runLastVisit.placeId && v.placeId === runLastVisit.placeId) ||
          haversineKm(runLastVisit, v) <= 0.35);

      if (isSameSpotContinuation) {
        runEndMs = Math.max(runEndMs, v.endMs);
        if (vEndDate > runEndDate) runEndDate = vEndDate;
        runDurationMin += v.durationMin;
        runLastVisit = v;
      } else {
        runMuniCode = key;
        runStartDate = v.localDate;
        runEndDate = vEndDate;
        runEndMs = v.endMs;
        runDurationMin = v.durationMin;
        runLastVisit = v;
      }

      const visitIsOvernight =
        (vEndDate > v.localDate && v.durationMin >= MIN_OVERNIGHT_STAY_MIN) ||
        (runEndDate > runStartDate && runDurationMin >= MIN_OVERNIGHT_STAY_MIN);

      if (existing) {
        existing.durationMin += v.durationMin;
        existing.sortWeight += weight;
        existing.visitCount += 1;
        if (visitIsOvernight) existing.isOvernight = true;
        existing.latSum += v.lat * weight;
        existing.lngSum += v.lng * weight;
        existing.wSum += weight;
        if (resolvedPlaceName) {
          existing.placeDurations.set(
            resolvedPlaceName,
            (existing.placeDurations.get(resolvedPlaceName) ?? 0) + v.durationMin
          );
        }
        const lastStay = existing.stays[existing.stays.length - 1];
        if (isSameSpotContinuation && lastStay) {
          lastStay.endMs = Math.max(lastStay.endMs, v.endMs);
          lastStay.durationMin += v.durationMin;
          if (visitIsOvernight) lastStay.isOvernight = true;
          if (!lastStay.placeName && resolvedPlaceName) {
            lastStay.placeName = resolvedPlaceName;
          }
        } else {
          existing.stays.push({
            startMs: v.startMs,
            endMs: v.endMs,
            durationMin: v.durationMin,
            isOvernight: visitIsOvernight,
            ...(resolvedPlaceName ? { placeName: resolvedPlaceName } : {}),
          });
        }
      } else {
        const placeDurations = new Map<string, number>();
        if (resolvedPlaceName) {
          placeDurations.set(resolvedPlaceName, v.durationMin);
        }
        muniMap.set(key, {
          code: area.code,
          municipality: area.municipality,
          prefecture: area.prefecture,
          fullLabel: area.fullLabel,
          country: area.country,
          isDomestic: area.isDomestic,
          isOvernight: visitIsOvernight,
          durationMin: v.durationMin,
          sortWeight: weight,
          visitCount: 1,
          latSum: v.lat * weight,
          lngSum: v.lng * weight,
          wSum: weight,
          stays: [
            {
              startMs: v.startMs,
              endMs: v.endMs,
              durationMin: v.durationMin,
              isOvernight: visitIsOvernight,
              ...(resolvedPlaceName ? { placeName: resolvedPlaceName } : {}),
            },
          ],
          placeDurations,
        });
      }
    }

    const sortedMunis = Array.from(muniMap.values()).sort(
      (a, b) => b.sortWeight - a.sortWeight || b.visitCount - a.visitCount
    );
    // 軌跡アニメーションのピン用: 5分以上滞在した全市区町村
    const stopMunicipalities: TripMunicipalitySummary[] = sortedMunis.map((m) => {
      const placeNames = Array.from(m.placeDurations.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);
      return {
        code: m.code,
        prefecture: m.prefecture,
        municipality: m.municipality,
        fullLabel: m.fullLabel,
        country: m.country,
        isDomestic: m.isDomestic,
        isOvernight: m.isOvernight,
        durationMin: m.durationMin,
        visitCount: m.visitCount,
        center: {
          lat: m.latSum / Math.max(m.wSum, 1),
          lng: m.lngSum / Math.max(m.wSum, 1),
        },
        stays: m.stays,
        ...(placeNames.length > 0 ? { placeNames } : {}),
      };
    });

    // お出かけとしてカウントする地域は「合計1時間（60分）以上滞在した地域」に限定
    const municipalities = stopMunicipalities.filter(
      (m) => m.durationMin >= MIN_OUTING_AREA_STAY_MIN
    );
    if (municipalities.length === 0) {
      continue;
    }

    // 軌跡アニメーションのピン用: 同一地点のみを統合した個別滞在スポット（同じ市区町村内の別スポットも別ピンで表示）
    interface SpotBucket {
      municipalityCode: string;
      prefecture: string;
      municipality: string;
      fullLabel: string;
      country: string;
      isDomestic: boolean;
      placeId?: string;
      primaryPlaceName?: string;
      isOvernight: boolean;
      durationMin: number;
      visitCount: number;
      latSum: number;
      lngSum: number;
      wSum: number;
      runStartDate: string;
      runEndDate: string;
      runEndMs: number;
      runDurationMin: number;
      stays: TripMunicipalitySummary['stays'];
      placeDurations: Map<string, number>;
    }

    const spotBuckets: SpotBucket[] = [];
    const chronologicalVisits = [...visits].sort((a, b) => a.startMs - b.startMs);
    for (const v of chronologicalVisits) {
      const area = lookupMunicipality(v.lat, v.lng);
      const weight = Math.max(v.durationMin, 15);
      const vEndDate = v.endLocalDate || v.localDate;
      const placeId = v.placeId?.trim() || undefined;
      const resolvedPlaceName =
        customNames[getVisitPlaceKey(v)]?.trim() || v.placeName?.trim() || undefined;

      const match = spotBuckets.find((b) => {
        if (placeId && b.placeId && placeId === b.placeId) return true;
        const bCenter = { lat: b.latSum / Math.max(b.wSum, 1), lng: b.lngSum / Math.max(b.wSum, 1) };
        const distKm = haversineKm(bCenter, v);
        if (resolvedPlaceName && b.primaryPlaceName && resolvedPlaceName === b.primaryPlaceName) {
          return distKm <= 0.5;
        }
        const noNameConflict =
          !resolvedPlaceName || !b.primaryPlaceName || resolvedPlaceName === b.primaryPlaceName;
        const noIdConflict = !placeId || !b.placeId || placeId === b.placeId;
        return noNameConflict && noIdConflict && distKm <= 0.25;
      });

      if (match) {
        const isContinuation = v.startMs - match.runEndMs <= 45 * 60_000;
        if (isContinuation) {
          match.runEndMs = Math.max(match.runEndMs, v.endMs);
          if (vEndDate > match.runEndDate) match.runEndDate = vEndDate;
          match.runDurationMin += v.durationMin;
        } else {
          match.runStartDate = v.localDate;
          match.runEndDate = vEndDate;
          match.runEndMs = v.endMs;
          match.runDurationMin = v.durationMin;
        }
        const stayOvernight =
          (vEndDate > v.localDate && v.durationMin >= MIN_OVERNIGHT_STAY_MIN) ||
          (match.runEndDate > match.runStartDate &&
            match.runDurationMin >= MIN_OVERNIGHT_STAY_MIN);

        match.durationMin += v.durationMin;
        match.visitCount += 1;
        if (stayOvernight) match.isOvernight = true;
        match.latSum += v.lat * weight;
        match.lngSum += v.lng * weight;
        match.wSum += weight;
        if (!match.placeId && placeId) match.placeId = placeId;
        if (resolvedPlaceName) {
          if (!match.primaryPlaceName) match.primaryPlaceName = resolvedPlaceName;
          match.placeDurations.set(
            resolvedPlaceName,
            (match.placeDurations.get(resolvedPlaceName) ?? 0) + v.durationMin
          );
        }
        const lastStay = match.stays[match.stays.length - 1];
        if (isContinuation && lastStay) {
          lastStay.endMs = Math.max(lastStay.endMs, v.endMs);
          lastStay.durationMin += v.durationMin;
          if (stayOvernight) lastStay.isOvernight = true;
          if (!lastStay.placeName && resolvedPlaceName) {
            lastStay.placeName = resolvedPlaceName;
          }
        } else {
          match.stays.push({
            startMs: v.startMs,
            endMs: v.endMs,
            durationMin: v.durationMin,
            isOvernight: stayOvernight,
            ...(resolvedPlaceName ? { placeName: resolvedPlaceName } : {}),
          });
        }
      } else {
        const stayOvernight = vEndDate > v.localDate && v.durationMin >= MIN_OVERNIGHT_STAY_MIN;
        const placeDurations = new Map<string, number>();
        if (resolvedPlaceName) {
          placeDurations.set(resolvedPlaceName, v.durationMin);
        }
        spotBuckets.push({
          municipalityCode: area.code,
          prefecture: area.prefecture,
          municipality: area.municipality,
          fullLabel: area.fullLabel,
          country: area.country,
          isDomestic: area.isDomestic,
          placeId,
          primaryPlaceName: resolvedPlaceName,
          isOvernight: stayOvernight,
          durationMin: v.durationMin,
          visitCount: 1,
          latSum: v.lat * weight,
          lngSum: v.lng * weight,
          wSum: weight,
          runStartDate: v.localDate,
          runEndDate: vEndDate,
          runEndMs: v.endMs,
          runDurationMin: v.durationMin,
          stays: [
            {
              startMs: v.startMs,
              endMs: v.endMs,
              durationMin: v.durationMin,
              isOvernight: stayOvernight,
              ...(resolvedPlaceName ? { placeName: resolvedPlaceName } : {}),
            },
          ],
          placeDurations,
        });
      }
    }

    const muniSpotCounter = new Map<string, number>();
    const stopSpots: TripMunicipalitySummary[] = spotBuckets.map((b) => {
      const seq = (muniSpotCounter.get(b.municipalityCode) ?? 0) + 1;
      muniSpotCounter.set(b.municipalityCode, seq);
      const placeNames = Array.from(b.placeDurations.entries())
        .sort((a, c) => c[1] - a[1])
        .map(([name]) => name);
      return {
        code: seq === 1 ? b.municipalityCode : `${b.municipalityCode}#${seq}`,
        municipalityCode: b.municipalityCode,
        prefecture: b.prefecture,
        municipality: b.municipality,
        fullLabel: b.fullLabel,
        country: b.country,
        isDomestic: b.isDomestic,
        isOvernight: b.isOvernight,
        durationMin: b.durationMin,
        visitCount: b.visitCount,
        center: {
          lat: b.latSum / Math.max(b.wSum, 1),
          lng: b.lngSum / Math.max(b.wSum, 1),
        },
        stays: b.stays,
        ...(placeNames.length > 0 ? { placeNames } : {}),
      };
    });

    const prefSet = new Set<string>();
    const countrySet = new Set<string>();
    for (const m of municipalities) {
      if (m.isDomestic) {
        prefSet.add(m.prefecture);
        countrySet.add('日本');
      } else {
        countrySet.add(m.country);
      }
    }

    const hasRealIntl = municipalities.some(
      (a) => !a.isDomestic && !a.code.startsWith('intl:other:')
    );
    const isInternational =
      hasRealIntl || (prefSet.size === 0 && municipalities.some((a) => !a.isDomestic));
    const prefectures = Array.from(prefSet);
    const countries = Array.from(countrySet);

    let title = 'おでかけ';
    if (nights > 0) {
      if (isInternational) {
        const countryDur = new Map<string, number>();
        for (const a of municipalities) {
          if (a.isDomestic || a.code.startsWith('intl:other:')) continue;
          countryDur.set(a.country, (countryDur.get(a.country) ?? 0) + a.durationMin);
        }
        const topCountry = Array.from(countryDur.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
        title = topCountry ? `${topCountry}旅行` : '海外旅行';
      } else if (prefectures.length > 0) {
        const prefDur = new Map<string, number>();
        for (const a of municipalities) {
          if (!a.isDomestic) continue;
          prefDur.set(a.prefecture, (prefDur.get(a.prefecture) ?? 0) + a.durationMin);
        }
        const topPref =
          Array.from(prefDur.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? prefectures[0];
        title = `${formatShortPrefecture(topPref)}旅行`;
      }
    } else if (isInternational) {
      const intlAreas = municipalities.filter(
        (a) => !a.isDomestic && !a.code.startsWith('intl:other:')
      );
      const topIntl = (intlAreas.length > 0 ? intlAreas : municipalities)
        .slice(0, 2)
        .map((a) => `${a.country} ${a.municipality}`);
      title = Array.from(new Set(topIntl)).join('・');
    } else if (prefectures.length === 1) {
      const pref = prefectures[0];
      const topCities = municipalities
        .filter((a) => a.prefecture === pref)
        .slice(0, 2)
        .map((a) => a.municipality);
      const uniqueCities = Array.from(new Set(topCities));
      title = uniqueCities.length > 0 ? `${pref}（${uniqueCities.join('・')}）` : pref;
    } else if (prefectures.length > 1) {
      const prefMinutes = new Map<string, number>();
      for (const a of municipalities) {
        if (!a.isDomestic) continue;
        prefMinutes.set(a.prefecture, (prefMinutes.get(a.prefecture) ?? 0) + a.durationMin);
      }
      const topPrefs = Array.from(prefMinutes.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([p]) => formatShortPrefecture(p));
      title = topPrefs.join('・');
    }

    const modeDist = new Map<TransportMode, number>();
    let totalMoveDistanceKm = 0;
    for (const a of tripActivities) {
      const km = a.distanceMeters / 1000;
      totalMoveDistanceKm += km;
      modeDist.set(a.mode, (modeDist.get(a.mode) ?? 0) + km);
    }
    const modesUsed = Array.from(modeDist.entries())
      .filter(([, km]) => km > 0.1)
      .sort((a, b) => b[1] - a[1])
      .map(([m]) => m);

    const uniqueMuniCount = municipalities.length;

    let minLat = visits[0].lat;
    let maxLat = visits[0].lat;
    let minLng = visits[0].lng;
    let maxLng = visits[0].lng;
    let sumLat = 0;
    let sumLng = 0;
    for (const v of visits) {
      sumLat += v.lat;
      sumLng += v.lng;
      if (v.lat < minLat) minLat = v.lat;
      if (v.lat > maxLat) maxLat = v.lat;
      if (v.lng < minLng) minLng = v.lng;
      if (v.lng > maxLng) maxLng = v.lng;
    }

    const fromMemoryHint = data.tripHints.some(
      (h) => h.startMs <= lastEndMs + 12 * 3_600_000 && h.endMs >= firstStartMs - 12 * 3_600_000
    );

    const schedule = buildTripSchedule(visits, tripActivities, customNames);

    trips.push({
      id: `trip-${startDate}-${idx}`,
      title,
      startDate,
      endDate,
      startMs: firstStartMs,
      endMs: lastEndMs,
      days,
      nights,
      prefectures,
      countries,
      municipalities,
      stopMunicipalities,
      stopSpots,
      isInternational,
      maxDistanceFromHomeKm: maxDistKm,
      totalMoveDistanceKm,
      totalStayDurationMin: totalStayMin,
      modesUsed,
      visitCount: visits.length,
      uniqueSpotCount: uniqueMuniCount,
      center: { lat: sumLat / visits.length, lng: sumLng / visits.length },
      bounds: [
        { lat: minLat, lng: minLng },
        { lat: maxLat, lng: maxLng },
      ],
      visits,
      activities: tripActivities,
      paths: tripPaths,
      schedule,
      fromMemoryHint,
    });
  }

  trips.sort((a, b) => b.startMs - a.startMs);
  return trips;
}

export interface OutingAreaSummary extends TripMunicipalitySummary {
  outingCount: number;
  firstDate: string;
  lastDate: string;
}

export interface OutingPrefectureSummary {
  prefecture: string;
  country: string;
  isDomestic: boolean;
  outingCount: number;
  durationMin: number;
  municipalityCount: number;
}

/**
 * Aggregates visited prefectures and municipalities strictly from the detected outings
 * (matching the active distance threshold and period filter).
 */
export function aggregateOutingAreas(trips: DetectedTrip[]): {
  municipalities: OutingAreaSummary[];
  prefectures: OutingPrefectureSummary[];
  overseasCountries: OutingPrefectureSummary[];
} {
  const muniMap = new Map<
    string,
    {
      info: TripMunicipalitySummary;
      outingIds: Set<string>;
      isOvernight: boolean;
      durationMin: number;
      visitCount: number;
      firstDate: string;
      lastDate: string;
      latSum: number;
      lngSum: number;
      wSum: number;
      stays: TripMunicipalitySummary['stays'];
    }
  >();

  const prefMap = new Map<
    string,
    {
      prefecture: string;
      country: string;
      isDomestic: boolean;
      outingIds: Set<string>;
      durationMin: number;
      muniCodes: Set<string>;
    }
  >();

  for (const trip of trips) {
    for (const m of trip.municipalities) {
      const w = Math.max(m.durationMin, 15);
      const existingM = muniMap.get(m.code);
      if (existingM) {
        existingM.outingIds.add(trip.id);
        existingM.isOvernight = existingM.isOvernight || m.isOvernight;
        existingM.durationMin += m.durationMin;
        existingM.visitCount += m.visitCount;
        if (trip.startDate < existingM.firstDate) existingM.firstDate = trip.startDate;
        if (trip.endDate > existingM.lastDate) existingM.lastDate = trip.endDate;
        existingM.latSum += m.center.lat * w;
        existingM.lngSum += m.center.lng * w;
        existingM.wSum += w;
        existingM.stays.push(...m.stays);
      } else {
        muniMap.set(m.code, {
          info: m,
          outingIds: new Set([trip.id]),
          isOvernight: m.isOvernight,
          durationMin: m.durationMin,
          visitCount: m.visitCount,
          firstDate: trip.startDate,
          lastDate: trip.endDate,
          latSum: m.center.lat * w,
          lngSum: m.center.lng * w,
          wSum: w,
          stays: [...m.stays],
        });
      }

      const prefKey = m.isDomestic ? m.prefecture : m.country;
      const existingP = prefMap.get(prefKey);
      if (existingP) {
        existingP.outingIds.add(trip.id);
        existingP.durationMin += m.durationMin;
        existingP.muniCodes.add(m.code);
      } else {
        prefMap.set(prefKey, {
          prefecture: prefKey,
          country: m.country,
          isDomestic: m.isDomestic,
          outingIds: new Set([trip.id]),
          durationMin: m.durationMin,
          muniCodes: new Set([m.code]),
        });
      }
    }
  }

  const municipalities: OutingAreaSummary[] = Array.from(muniMap.values())
    .map((m) => ({
      ...m.info,
      isOvernight: m.isOvernight,
      durationMin: m.durationMin,
      visitCount: m.visitCount,
      outingCount: m.outingIds.size,
      firstDate: m.firstDate,
      lastDate: m.lastDate,
      stays: [...m.stays].sort((a, b) => b.startMs - a.startMs),
      center: {
        lat: m.latSum / Math.max(m.wSum, 1),
        lng: m.lngSum / Math.max(m.wSum, 1),
      },
    }))
    .sort((a, b) => b.outingCount - a.outingCount || b.durationMin - a.durationMin);

  const allPrefs: OutingPrefectureSummary[] = Array.from(prefMap.values())
    .map((p) => ({
      prefecture: p.prefecture,
      country: p.country,
      isDomestic: p.isDomestic,
      outingCount: p.outingIds.size,
      durationMin: p.durationMin,
      municipalityCount: p.muniCodes.size,
    }))
    .sort((a, b) => b.outingCount - a.outingCount || b.durationMin - a.durationMin);

  return {
    municipalities,
    prefectures: allPrefs.filter((p) => p.isDomestic),
    overseasCountries: allPrefs.filter((p) => !p.isDomestic),
  };
}

export interface OutingPlaceSummary {
  key: string;
  placeId?: string;
  placeName: string;
  address?: string;
  code: string;
  prefecture: string;
  municipality: string;
  areaLabel: string;
  country: string;
  isDomestic: boolean;
  outingCount: number;
  visitCount: number;
  durationMin: number;
  firstDate: string;
  lastDate: string;
  firstVisitDate: string;
  isFirstVisit: boolean;
  center: LatLng;
}

function resolveNamedPlaceForVisit(
  visit: VisitRecord,
  customNames: Record<string, string>
): string | null {
  const custom = customNames[getVisitPlaceKey(visit)]?.trim();
  if (custom) return custom;
  const raw = visit.placeName?.trim();
  return raw ? raw : null;
}

export function getOutingPlaceKey(
  visit: VisitRecord,
  placeName: string,
  areaCode: string
): string {
  if (visit.placeId) return `pid:${visit.placeId}`;
  return `name:${placeName.toLowerCase()}::${areaCode}`;
}

/**
 * Aggregates named spots/places across detected outings whenever place names are available
 * (e.g. legacy Takeout semantic JSON `location.name` or user/API-enriched place names).
 */
export function aggregateOutingPlaces(
  scopedTrips: DetectedTrip[],
  allTrips: DetectedTrip[] = scopedTrips,
  periodMode: PeriodFilter['mode'] = 'all',
  customNames: Record<string, string> = {}
): OutingPlaceSummary[] {
  // 1. Determine all-time first visit date per named place for 初訪問 detection
  const globalFirstDateMap = new Map<string, string>();
  for (const trip of allTrips) {
    for (const v of trip.visits) {
      if (v.semanticType === 'home' || v.durationMin < MIN_STAY_DURATION_MIN) continue;
      const placeName = resolveNamedPlaceForVisit(v, customNames);
      if (!placeName) continue;
      const area = lookupMunicipality(v.lat, v.lng);
      const key = getOutingPlaceKey(v, placeName, area.code);
      const prev = globalFirstDateMap.get(key);
      if (!prev || v.localDate < prev) {
        globalFirstDateMap.set(key, v.localDate);
      }
    }
  }

  // 2. Aggregate named places within scopedTrips
  const placeMap = new Map<
    string,
    {
      key: string;
      placeId?: string;
      placeName: string;
      address?: string;
      code: string;
      prefecture: string;
      municipality: string;
      areaLabel: string;
      country: string;
      isDomestic: boolean;
      outingIds: Set<string>;
      visitCount: number;
      durationMin: number;
      firstDate: string;
      lastDate: string;
      latSum: number;
      lngSum: number;
      wSum: number;
    }
  >();

  for (const trip of scopedTrips) {
    for (const v of trip.visits) {
      if (v.semanticType === 'home' || v.durationMin < MIN_STAY_DURATION_MIN) continue;
      const placeName = resolveNamedPlaceForVisit(v, customNames);
      if (!placeName) continue;
      const area = lookupMunicipality(v.lat, v.lng);
      const key = getOutingPlaceKey(v, placeName, area.code);
      const w = Math.max(v.durationMin, 15);
      const existing = placeMap.get(key);

      if (existing) {
        existing.outingIds.add(trip.id);
        existing.visitCount += 1;
        existing.durationMin += v.durationMin;
        if (v.localDate < existing.firstDate) existing.firstDate = v.localDate;
        const vEndDate = v.endLocalDate || v.localDate;
        if (vEndDate > existing.lastDate) existing.lastDate = vEndDate;
        if (!existing.address && v.address) existing.address = v.address;
        existing.latSum += v.lat * w;
        existing.lngSum += v.lng * w;
        existing.wSum += w;
      } else {
        placeMap.set(key, {
          key,
          placeId: v.placeId,
          placeName,
          address: v.address,
          code: area.code,
          prefecture: area.prefecture,
          municipality: area.municipality,
          areaLabel: area.fullLabel,
          country: area.country,
          isDomestic: area.isDomestic,
          outingIds: new Set([trip.id]),
          visitCount: 1,
          durationMin: v.durationMin,
          firstDate: v.localDate,
          lastDate: v.endLocalDate || v.localDate,
          latSum: v.lat * w,
          lngSum: v.lng * w,
          wSum: w,
        });
      }
    }
  }

  return Array.from(placeMap.values())
    .map((p) => {
      const firstVisitDate = globalFirstDateMap.get(p.key) ?? p.firstDate;
      return {
        key: p.key,
        placeId: p.placeId,
        placeName: p.placeName,
        address: p.address,
        code: p.code,
        prefecture: p.prefecture,
        municipality: p.municipality,
        areaLabel: p.areaLabel,
        country: p.country,
        isDomestic: p.isDomestic,
        outingCount: p.outingIds.size,
        visitCount: p.visitCount,
        durationMin: p.durationMin,
        firstDate: p.firstDate,
        lastDate: p.lastDate,
        firstVisitDate,
        isFirstVisit: periodMode !== 'all' && firstVisitDate === p.firstDate,
        center: {
          lat: p.latSum / Math.max(p.wSum, 1),
          lng: p.lngSum / Math.max(p.wSum, 1),
        },
      };
    })
    .sort(
      (a, b) =>
        b.outingCount - a.outingCount ||
        b.durationMin - a.durationMin ||
        b.visitCount - a.visitCount
    );
}

/**
 * Returns true if the trip contains at least one visit matching the given OutingPlaceSummary key.
 */
export function tripHasOutingPlace(
  trip: DetectedTrip,
  placeKey: string,
  customNames: Record<string, string> = {}
): boolean {
  for (const v of trip.visits) {
    if (v.semanticType === 'home' || v.durationMin < MIN_STAY_DURATION_MIN) continue;
    const placeName = resolveNamedPlaceForVisit(v, customNames);
    if (!placeName) continue;
    const area = lookupMunicipality(v.lat, v.lng);
    if (getOutingPlaceKey(v, placeName, area.code) === placeKey) {
      return true;
    }
  }
  return false;
}

function buildTripSchedule(
  visits: VisitRecord[],
  activities: ActivityRecord[],
  customNames: Record<string, string>
): TripDaySchedule[] {
  const byDate = new Map<string, TripDayItem[]>();

  const pushItem = (date: string, item: TripDayItem) => {
    let list = byDate.get(date);
    if (!list) {
      list = [];
      byDate.set(date, list);
    }
    list.push(item);
  };

  for (const v of visits) {
    const area = lookupMunicipality(v.lat, v.lng);
    const name = getVisitDisplayName(v, customNames);
    pushItem(v.localDate, {
      type: 'visit',
      startMs: v.startMs,
      endMs: v.endMs,
      durationMin: v.durationMin,
      title: name,
      subtitle: name !== area.fullLabel ? area.fullLabel : undefined,
      placeKey: getVisitPlaceKey(v),
      lat: v.lat,
      lng: v.lng,
    });
  }

  for (const a of activities) {
    // Skip very short walking/local jitter so the itinerary focuses on meaningful travel legs
    if (a.distanceMeters < 1000) continue;
    pushItem(a.localDate, {
      type: 'activity',
      startMs: a.startMs,
      endMs: a.endMs,
      durationMin: a.durationMin,
      title: `${TRANSPORT_META[a.mode].label}で移動`,
      mode: a.mode,
      distanceKm: a.distanceMeters / 1000,
    });
  }

  return Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, items]) => ({
      date,
      items: items.sort((a, b) => a.startMs - b.startMs),
    }));
}

function countCalendarDays(startYmd: string, endYmd: string): number {
  const s = Date.parse(`${startYmd}T00:00:00Z`);
  const e = Date.parse(`${endYmd}T00:00:00Z`);
  if (Number.isNaN(s) || Number.isNaN(e)) return 1;
  return Math.max(1, Math.round((e - s) / 86_400_000) + 1);
}

function tripMatchesPeriod(trip: DetectedTrip, period: PeriodFilter): boolean {
  if (period.mode === 'all') return true;
  if (period.mode === 'year') {
    const yStr = String(period.year);
    return trip.startDate.startsWith(yStr) || trip.endDate.startsWith(yStr);
  }
  const ymStr = `${period.year}-${String(period.month).padStart(2, '0')}`;
  const startYm = trip.startDate.slice(0, 7);
  const endYm = trip.endDate.slice(0, 7);
  return startYm <= ymStr && endYm >= ymStr;
}

/**
 * Computes all aggregated metrics, time-series buckets, prefecture + municipality stay stats,
 * and trips for the selected period filter.
 */
export function computeTimelineAnalytics(
  data: ParsedTimelineData,
  period: PeriodFilter,
  homeBase: HomeBaseInfo | null,
  allTrips: DetectedTrip[],
  customNames: Record<string, string>,
  homeHistory?: ReadonlyArray<DatedHomeBase>
): TimelineAnalytics {
  const visits = filterVisitsByPeriod(data.visits, period);
  const activities = filterActivitiesByPeriod(data.activities, period);
  const paths = filterPathsByPeriod(data.paths, period);
  const trips = allTrips.filter((t) => tripMatchesPeriod(t, period));

  const distByMode = createEmptyModeMap();
  const durByMode = createEmptyModeMap();
  const countByMode = createEmptyModeMap();

  let totalDistanceKm = 0;
  let totalMoveDurationMin = 0;
  let weekdayDistanceKm = 0;
  let weekendDistanceKm = 0;
  let longestActivity: ActivityRecord | null = null;
  const activeDateSet = new Set<string>();

  for (const a of activities) {
    const km = a.distanceMeters / 1000;
    totalDistanceKm += km;
    totalMoveDurationMin += a.durationMin;
    distByMode[a.mode] += km;
    durByMode[a.mode] += a.durationMin;
    countByMode[a.mode] += 1;
    activeDateSet.add(a.localDate);

    const dow = new Date(`${a.localDate}T12:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) {
      weekendDistanceKm += km;
    } else {
      weekdayDistanceKm += km;
    }

    if (!longestActivity || a.distanceMeters > longestActivity.distanceMeters) {
      longestActivity = a;
    }
  }

  let totalStayDurationMin = 0;
  for (const v of visits) {
    totalStayDurationMin += v.durationMin;
    activeDateSet.add(v.localDate);
  }

  const municipalities = aggregateMunicipalities(visits, homeBase, homeHistory);
  const prefectures = aggregatePrefectures(visits, municipalities);
  const visitedPrefectures = prefectures
    .filter((p) => p.isDomestic)
    .map((p) => p.prefecture);
  const visitedCountries = Array.from(
    new Set(municipalities.map((m) => m.country).filter((c) => c !== '海外'))
  );

  const transportStats: TransportModeStat[] = TRANSPORT_ORDER.map((mode) => {
    const distanceKm = distByMode[mode];
    const durationMin = durByMode[mode];
    const count = countByMode[mode];
    return {
      mode,
      label: TRANSPORT_META[mode].label,
      distanceKm,
      durationMin,
      count,
      distanceShare: totalDistanceKm > 0 ? distanceKm / totalDistanceKm : 0,
      durationShare: totalMoveDurationMin > 0 ? durationMin / totalMoveDurationMin : 0,
      avgSpeedKmh: durationMin > 0 ? distanceKm / (durationMin / 60) : 0,
      avgDistanceKm: count > 0 ? distanceKm / count : 0,
    };
  })
    .filter((s) => s.count > 0 || s.distanceKm > 0)
    .sort((a, b) => b.distanceKm - a.distanceKm);

  const timeSeries = buildTimeSeries(visits, activities, period, data.availableYears);

  let mostActiveBucket: TimeSeriesBucket | null = null;
  for (const b of timeSeries) {
    if (!mostActiveBucket || b.totalDistanceKm > mostActiveBucket.totalDistanceKm) {
      mostActiveBucket = b;
    }
  }

  const places = aggregatePlaces(visits, homeBase, customNames, homeHistory);

  return {
    visits,
    activities,
    paths,
    totalDistanceKm,
    totalMoveDurationMin,
    totalStayDurationMin,
    activeDays: activeDateSet.size,
    uniquePlacesCount: municipalities.length,
    transportStats,
    timeSeries,
    places,
    municipalities,
    prefectures,
    homeBase,
    trips,
    visitedPrefectures,
    visitedCountries,
    longestActivity,
    mostActiveBucket:
      mostActiveBucket && mostActiveBucket.totalDistanceKm > 0 ? mostActiveBucket : null,
    weekdayDistanceKm,
    weekendDistanceKm,
  };
}

function buildTimeSeries(
  visits: VisitRecord[],
  activities: ActivityRecord[],
  period: PeriodFilter,
  availableYears: number[]
): TimeSeriesBucket[] {
  const buckets = new Map<string, TimeSeriesBucket>();

  if (period.mode === 'all') {
    const yearsAsc = [...availableYears].sort((a, b) => a - b);
    if (yearsAsc.length >= 2) {
      for (const y of yearsAsc) {
        buckets.set(String(y), {
          key: String(y),
          label: `${y}年`,
          totalDistanceKm: 0,
          totalDurationMin: 0,
          visitCount: 0,
          byModeKm: createEmptyModeMap(),
          drillYear: y,
        });
      }
      for (const a of activities) {
        const b = buckets.get(String(a.localYear));
        if (!b) continue;
        const km = a.distanceMeters / 1000;
        b.totalDistanceKm += km;
        b.totalDurationMin += a.durationMin;
        b.byModeKm[a.mode] += km;
      }
      for (const v of visits) {
        const b = buckets.get(String(v.localYear));
        if (b) b.visitCount += 1;
      }
      return Array.from(buckets.values());
    }

    const singleYear = yearsAsc[0] ?? period.year;
    return buildMonthlyBuckets(visits, activities, singleYear);
  }

  if (period.mode === 'year') {
    return buildMonthlyBuckets(visits, activities, period.year);
  }

  const daysInMonth = new Date(period.year, period.month, 0).getDate();
  for (let day = 1; day <= daysInMonth; day++) {
    const key = `${period.year}-${String(period.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    buckets.set(key, {
      key,
      label: `${day}`,
      totalDistanceKm: 0,
      totalDurationMin: 0,
      visitCount: 0,
      byModeKm: createEmptyModeMap(),
    });
  }
  for (const a of activities) {
    const b = buckets.get(a.localDate);
    if (!b) continue;
    const km = a.distanceMeters / 1000;
    b.totalDistanceKm += km;
    b.totalDurationMin += a.durationMin;
    b.byModeKm[a.mode] += km;
  }
  for (const v of visits) {
    const b = buckets.get(v.localDate);
    if (b) b.visitCount += 1;
  }
  return Array.from(buckets.values());
}

function buildMonthlyBuckets(
  visits: VisitRecord[],
  activities: ActivityRecord[],
  year: number
): TimeSeriesBucket[] {
  const buckets: TimeSeriesBucket[] = [];
  for (let m = 1; m <= 12; m++) {
    buckets.push({
      key: `${year}-${String(m).padStart(2, '0')}`,
      label: `${m}月`,
      totalDistanceKm: 0,
      totalDurationMin: 0,
      visitCount: 0,
      byModeKm: createEmptyModeMap(),
      drillYear: year,
      drillMonth: m,
    });
  }
  for (const a of activities) {
    if (a.localYear !== year) continue;
    const b = buckets[a.localMonth - 1];
    if (!b) continue;
    const km = a.distanceMeters / 1000;
    b.totalDistanceKm += km;
    b.totalDurationMin += a.durationMin;
    b.byModeKm[a.mode] += km;
  }
  for (const v of visits) {
    if (v.localYear !== year) continue;
    const b = buckets[v.localMonth - 1];
    if (b) b.visitCount += 1;
  }
  return buckets;
}

/**
 * Builds time-series distance buckets strictly from detected outing trips so that
 * Summary KPI total distance, TimeSeriesChart total, and Trajectory Animation distance stay 100% aligned.
 */
export function buildOutingTimeSeries(
  trips: DetectedTrip[],
  period: PeriodFilter,
  availableYears: number[]
): TimeSeriesBucket[] {
  const visits: VisitRecord[] = [];
  const activities: ActivityRecord[] = [];
  for (const trip of trips) {
    for (const v of trip.visits) visits.push(v);
    for (const a of trip.activities) activities.push(a);
  }
  return buildTimeSeries(visits, activities, period, availableYears);
}

export const JAPAN_REGIONS: ReadonlyArray<{
  id: string;
  label: string;
  prefectures: readonly string[];
}> = [
  {
    id: 'hokkaido-tohoku',
    label: '北海道・東北',
    prefectures: ['北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県'],
  },
  {
    id: 'kanto',
    label: '関東',
    prefectures: ['茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県'],
  },
  {
    id: 'chubu',
    label: '中部',
    prefectures: [
      '新潟県',
      '富山県',
      '石川県',
      '福井県',
      '山梨県',
      '長野県',
      '岐阜県',
      '静岡県',
      '愛知県',
    ],
  },
  {
    id: 'kinki',
    label: '近畿',
    prefectures: ['三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県'],
  },
  {
    id: 'chugoku',
    label: '中国',
    prefectures: ['鳥取県', '島根県', '岡山県', '広島県', '山口県'],
  },
  {
    id: 'shikoku',
    label: '四国',
    prefectures: ['徳島県', '香川県', '愛媛県', '高知県'],
  },
  {
    id: 'kyushu-okinawa',
    label: '九州・沖縄',
    prefectures: [
      '福岡県',
      '佐賀県',
      '長崎県',
      '熊本県',
      '大分県',
      '宮崎県',
      '鹿児島県',
      '沖縄県',
    ],
  },
];

export const PREFECTURE_ORDER: readonly string[] = JAPAN_REGIONS.flatMap((r) => r.prefectures);

const PREFECTURE_INDEX_MAP = new Map<string, number>(
  PREFECTURE_ORDER.map((pref, idx) => [pref, idx])
);

export function getPrefectureSortIndex(prefecture: string): number {
  return PREFECTURE_INDEX_MAP.get(prefecture) ?? 999;
}

/**
 * Returns the number of calendar months covered by the timeline dataset within the selected period,
 * used as the denominator for monthly averages in 'all' and 'year' views.
 */
export function computePeriodMonthCount(
  data: ParsedTimelineData,
  period: PeriodFilter
): number {
  if (period.mode === 'month') return 1;

  if (period.mode === 'year') {
    const months = data.availableMonthsByYear[period.year];
    if (!months || months.length === 0) return 12;
    const minM = Math.min(...months);
    const maxM = Math.max(...months);
    return Math.max(1, maxM - minM + 1);
  }

  let minYm = Infinity;
  let maxYm = -Infinity;
  for (const y of data.availableYears) {
    const months = data.availableMonthsByYear[y] ?? [];
    for (const m of months) {
      const ym = y * 12 + (m - 1);
      if (ym < minYm) minYm = ym;
      if (ym > maxYm) maxYm = ym;
    }
  }
  if (!Number.isFinite(minYm) || !Number.isFinite(maxYm)) return 1;
  return Math.max(1, maxYm - minYm + 1);
}

export interface FirstTimePrefectureItem {
  prefecture: string;
  country: string;
  isDomestic: boolean;
  firstVisitDate: string;
  periodVisitDate: string;
  isFirstVisit: boolean;
  tripTitle: string;
  municipalityCount: number;
}

export interface FirstTimeMunicipalityItem {
  code: string;
  prefecture: string;
  municipality: string;
  fullLabel: string;
  country: string;
  isDomestic: boolean;
  firstVisitDate: string;
  periodVisitDate: string;
  isFirstVisit: boolean;
  tripTitle: string;
}

export interface FirstTimeMunicipalityGroup {
  prefecture: string;
  isDomestic: boolean;
  firstTimeCount: number;
  items: FirstTimeMunicipalityItem[];
}

export interface FirstTimeVisitsSummary {
  prefectures: FirstTimePrefectureItem[];
  municipalityGroups: FirstTimeMunicipalityGroup[];
  firstTimePrefectureCount: number;
  firstTimeMunicipalityCount: number;
  totalMunicipalityCount: number;
}

function dateMatchesPeriod(ymd: string, period: PeriodFilter): boolean {
  if (period.mode === 'all') return true;
  if (period.mode === 'year') return ymd.startsWith(String(period.year));
  const ym = `${period.year}-${String(period.month).padStart(2, '0')}`;
  return ymd.startsWith(ym);
}

/**
 * Returns ALL visited prefectures and prefecture-grouped municipalities in `scopedTrips`,
 * flagging each with `isFirstVisit = true` when its earliest outing visit across all history
 * falls inside the selected period (for 'year' and 'month' views).
 * Results are sorted in official JIS prefecture order (北海道 -> 沖縄県, then overseas).
 */
export function computeFirstTimeVisits(
  allTrips: DetectedTrip[],
  scopedTrips: DetectedTrip[],
  period: PeriodFilter
): FirstTimeVisitsSummary {
  const chronological = [...allTrips].sort(
    (a, b) => a.startMs - b.startMs || a.startDate.localeCompare(b.startDate)
  );

  const earliestPref = new Map<
    string,
    { date: string; tripTitle: string; country: string; isDomestic: boolean }
  >();
  const earliestMuni = new Map<
    string,
    {
      code: string;
      prefecture: string;
      municipality: string;
      fullLabel: string;
      country: string;
      isDomestic: boolean;
      date: string;
      tripTitle: string;
    }
  >();

  const formatLocalYmd = (ms: number): string => {
    const d = new Date(ms);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const getMuniVisitDate = (trip: DetectedTrip, m: TripMunicipalitySummary): string => {
    let minStayMs = Infinity;
    for (const s of m.stays) {
      if (s.startMs < minStayMs) minStayMs = s.startMs;
    }
    return Number.isFinite(minStayMs) ? formatLocalYmd(minStayMs) : trip.startDate;
  };

  for (const trip of chronological) {
    for (const m of trip.municipalities) {
      const visitDate = getMuniVisitDate(trip, m);
      const prefKey = m.isDomestic ? m.prefecture : m.country;
      const prevPref = earliestPref.get(prefKey);
      if (!prevPref || visitDate < prevPref.date) {
        earliestPref.set(prefKey, {
          date: visitDate,
          tripTitle: trip.title,
          country: m.country,
          isDomestic: m.isDomestic,
        });
      }

      const prevMuni = earliestMuni.get(m.code);
      if (!prevMuni || visitDate < prevMuni.date) {
        earliestMuni.set(m.code, {
          code: m.code,
          prefecture: m.isDomestic ? m.prefecture : m.country,
          municipality: m.municipality,
          fullLabel: m.fullLabel,
          country: m.country,
          isDomestic: m.isDomestic,
          date: visitDate,
          tripTitle: trip.title,
        });
      }
    }
  }

  // Track all prefectures & municipalities visited within the active scopedTrips
  const scopedPrefInfo = new Map<
    string,
    { periodDate: string; tripTitle: string; country: string; isDomestic: boolean; muniCodes: Set<string> }
  >();
  const scopedMuniInfo = new Map<
    string,
    {
      code: string;
      prefecture: string;
      municipality: string;
      fullLabel: string;
      country: string;
      isDomestic: boolean;
      periodDate: string;
      tripTitle: string;
    }
  >();

  const scopedChrono = [...scopedTrips].sort(
    (a, b) => a.startMs - b.startMs || a.startDate.localeCompare(b.startDate)
  );

  for (const trip of scopedChrono) {
    for (const m of trip.municipalities) {
      const visitDate = getMuniVisitDate(trip, m);
      const prefKey = m.isDomestic ? m.prefecture : m.country;
      const prevPref = scopedPrefInfo.get(prefKey);
      if (!prevPref) {
        scopedPrefInfo.set(prefKey, {
          periodDate: visitDate,
          tripTitle: trip.title,
          country: m.country,
          isDomestic: m.isDomestic,
          muniCodes: new Set([m.code]),
        });
      } else {
        if (visitDate < prevPref.periodDate) {
          prevPref.periodDate = visitDate;
          prevPref.tripTitle = trip.title;
        }
        prevPref.muniCodes.add(m.code);
      }

      const prevMuni = scopedMuniInfo.get(m.code);
      if (!prevMuni) {
        scopedMuniInfo.set(m.code, {
          code: m.code,
          prefecture: prefKey,
          municipality: m.municipality,
          fullLabel: m.fullLabel,
          country: m.country,
          isDomestic: m.isDomestic,
          periodDate: visitDate,
          tripTitle: trip.title,
        });
      } else if (visitDate < prevMuni.periodDate) {
        prevMuni.periodDate = visitDate;
        prevMuni.tripTitle = trip.title;
      }
    }
  }

  const prefectures: FirstTimePrefectureItem[] = [];
  let firstTimePrefectureCount = 0;

  for (const [prefKey, scopedInfo] of scopedPrefInfo.entries()) {
    const earliest = earliestPref.get(prefKey);
    const firstDate = earliest?.date ?? scopedInfo.periodDate;
    const isFirstVisit = period.mode !== 'all' && dateMatchesPeriod(firstDate, period);
    if (isFirstVisit) firstTimePrefectureCount += 1;
    prefectures.push({
      prefecture: prefKey,
      country: scopedInfo.country,
      isDomestic: scopedInfo.isDomestic,
      firstVisitDate: firstDate,
      periodVisitDate: scopedInfo.periodDate,
      isFirstVisit,
      tripTitle: scopedInfo.tripTitle,
      municipalityCount: scopedInfo.muniCodes.size,
    });
  }

  prefectures.sort((a, b) => {
    if (a.isDomestic !== b.isDomestic) return a.isDomestic ? -1 : 1;
    const pa = getPrefectureSortIndex(a.prefecture);
    const pb = getPrefectureSortIndex(b.prefecture);
    if (pa !== pb) return pa - pb;
    return a.periodVisitDate.localeCompare(b.periodVisitDate) || a.prefecture.localeCompare(b.prefecture, 'ja');
  });

  const groupsMap = new Map<string, FirstTimeMunicipalityGroup>();
  let totalMunicipalityCount = 0;
  let firstTimeMunicipalityCount = 0;

  for (const [code, scopedInfo] of scopedMuniInfo.entries()) {
    const earliest = earliestMuni.get(code);
    const firstDate = earliest?.date ?? scopedInfo.periodDate;
    const isFirstVisit = period.mode !== 'all' && dateMatchesPeriod(firstDate, period);
    totalMunicipalityCount += 1;
    if (isFirstVisit) firstTimeMunicipalityCount += 1;

    let group = groupsMap.get(scopedInfo.prefecture);
    if (!group) {
      group = {
        prefecture: scopedInfo.prefecture,
        isDomestic: scopedInfo.isDomestic,
        firstTimeCount: 0,
        items: [],
      };
      groupsMap.set(scopedInfo.prefecture, group);
    }
    if (isFirstVisit) group.firstTimeCount += 1;
    group.items.push({
      code: scopedInfo.code,
      prefecture: scopedInfo.prefecture,
      municipality: scopedInfo.municipality,
      fullLabel: scopedInfo.fullLabel,
      country: scopedInfo.country,
      isDomestic: scopedInfo.isDomestic,
      firstVisitDate: firstDate,
      periodVisitDate: scopedInfo.periodDate,
      isFirstVisit,
      tripTitle: scopedInfo.tripTitle,
    });
  }

  const municipalityGroups = Array.from(groupsMap.values())
    .map((group) => ({
      ...group,
      items: group.items.sort(
        (a, b) =>
          a.code.localeCompare(b.code) ||
          a.municipality.localeCompare(b.municipality, 'ja')
      ),
    }))
    .sort((a, b) => {
      if (a.isDomestic !== b.isDomestic) return a.isDomestic ? -1 : 1;
      const pa = getPrefectureSortIndex(a.prefecture);
      const pb = getPrefectureSortIndex(b.prefecture);
      if (pa !== pb) return pa - pb;
      return a.prefecture.localeCompare(b.prefecture, 'ja');
    });

  return {
    prefectures,
    municipalityGroups,
    firstTimePrefectureCount,
    firstTimeMunicipalityCount,
    totalMunicipalityCount,
  };
}

export interface RegionalProgressItem {
  id: string;
  label: string;
  visitedCount: number;
  totalCount: number;
  visitedPrefectures: string[];
  visitedMunicipalityCount: number;
  totalMunicipalityCount: number;
}

export interface PrefectureMunicipalityProgressItem {
  prefecture: string;
  regionId: string;
  visitedCount: number;
  totalCount: number;
  coveragePct: number;
}

export interface WeekdayOutingBucket {
  dow: number; // 1=Mon..6=Sat, 0=Sun
  label: string;
  isWeekend: boolean;
  count: number;
}

export interface SeasonOutingBucket {
  id: 'spring' | 'summer' | 'autumn' | 'winter';
  label: string;
  monthsLabel: string;
  count: number;
  days: number;
  distanceKm: number;
}

export interface SummaryInsights {
  totalNights: number;
  overnightCount: number;
  dayTripCount: number;
  avgTripDistanceKm: number;
  avgTripDays: number;
  totalDomesticMunicipalities: number;
  visitedDomesticMunicipalityCount: number;
  farthestTrip: DetectedTrip | null;
  longestDaysTrip: DetectedTrip | null;
  longestDistanceTrip: DetectedTrip | null;
  regions: RegionalProgressItem[];
  prefectureMuniProgress: PrefectureMunicipalityProgressItem[];
  weekdays: WeekdayOutingBucket[];
  seasons: SeasonOutingBucket[];
}

/**
 * Computes rich travel insights (records, overnight ratio, regional & per-prefecture coverage,
 * departure day-of-week distribution, and seasonal breakdown) from the active outings.
 */
export function computeSummaryInsights(
  scopedTrips: DetectedTrip[],
  visitedDomesticPrefectures: string[]
): SummaryInsights {
  let totalNights = 0;
  let overnightCount = 0;
  let totalTripDistanceKm = 0;
  let totalTripDays = 0;

  let farthestTrip: DetectedTrip | null = null;
  let longestDaysTrip: DetectedTrip | null = null;
  let longestDistanceTrip: DetectedTrip | null = null;

  const dowCounts = [0, 0, 0, 0, 0, 0, 0];
  const seasonMap: Record<SeasonOutingBucket['id'], SeasonOutingBucket> = {
    spring: { id: 'spring', label: '春', monthsLabel: '3〜5月', count: 0, days: 0, distanceKm: 0 },
    summer: { id: 'summer', label: '夏', monthsLabel: '6〜8月', count: 0, days: 0, distanceKm: 0 },
    autumn: { id: 'autumn', label: '秋', monthsLabel: '9〜11月', count: 0, days: 0, distanceKm: 0 },
    winter: { id: 'winter', label: '冬', monthsLabel: '12〜2月', count: 0, days: 0, distanceKm: 0 },
  };

  const visitedDomesticMuniCodes = new Set<string>();
  const visitedMuniCodesByPref = new Map<string, Set<string>>();

  for (const trip of scopedTrips) {
    const isOvernight = trip.nights > 0 || trip.municipalities.some((m) => m.isOvernight);
    if (isOvernight) overnightCount += 1;
    totalNights += trip.nights;
    totalTripDistanceKm += trip.totalMoveDistanceKm;
    totalTripDays += trip.days;

    for (const m of trip.municipalities) {
      if (!m.isDomestic) continue;
      visitedDomesticMuniCodes.add(m.code);
      let prefSet = visitedMuniCodesByPref.get(m.prefecture);
      if (!prefSet) {
        prefSet = new Set<string>();
        visitedMuniCodesByPref.set(m.prefecture, prefSet);
      }
      prefSet.add(m.code);
    }

    if (!farthestTrip || trip.maxDistanceFromHomeKm > farthestTrip.maxDistanceFromHomeKm) {
      farthestTrip = trip;
    }
    if (
      !longestDaysTrip ||
      trip.days > longestDaysTrip.days ||
      (trip.days === longestDaysTrip.days && trip.nights > longestDaysTrip.nights)
    ) {
      longestDaysTrip = trip;
    }
    if (
      !longestDistanceTrip ||
      trip.totalMoveDistanceKm > longestDistanceTrip.totalMoveDistanceKm
    ) {
      longestDistanceTrip = trip;
    }

    const dow = getLocalDayOfWeek(trip.startDate);
    if (dow >= 0 && dow <= 6) {
      dowCounts[dow] += 1;
    }

    const month = Number(trip.startDate.slice(5, 7));
    const sId: SeasonOutingBucket['id'] =
      month >= 3 && month <= 5
        ? 'spring'
        : month >= 6 && month <= 8
          ? 'summer'
          : month >= 9 && month <= 11
            ? 'autumn'
            : 'winter';
    seasonMap[sId].count += 1;
    seasonMap[sId].days += trip.days;
    seasonMap[sId].distanceKm += trip.totalMoveDistanceKm;
  }

  const totalDomesticMunicipalities = getTotalDomesticMunicipalityCount();
  const muniCountsByPref = getDomesticMunicipalityCountsByPrefecture();

  const visitedSet = new Set(visitedDomesticPrefectures);
  const prefectureMuniProgress: PrefectureMunicipalityProgressItem[] = [];
  const regions: RegionalProgressItem[] = JAPAN_REGIONS.map((region) => {
    const visitedPrefectures = region.prefectures.filter((p) => visitedSet.has(p));
    let visitedMunicipalityCount = 0;
    let totalMunicipalityCount = 0;
    for (const p of region.prefectures) {
      const visitedInPref = visitedMuniCodesByPref.get(p)?.size ?? 0;
      const totalInPref = muniCountsByPref[p] ?? 0;
      visitedMunicipalityCount += visitedInPref;
      totalMunicipalityCount += totalInPref;
      prefectureMuniProgress.push({
        prefecture: p,
        regionId: region.id,
        visitedCount: visitedInPref,
        totalCount: totalInPref,
        coveragePct: totalInPref > 0 ? (visitedInPref / totalInPref) * 100 : 0,
      });
    }
    return {
      id: region.id,
      label: region.label,
      visitedCount: visitedPrefectures.length,
      totalCount: region.prefectures.length,
      visitedPrefectures,
      visitedMunicipalityCount,
      totalMunicipalityCount,
    };
  });

  const dowOrder: Array<{ dow: number; label: string; isWeekend: boolean }> = [
    { dow: 1, label: '月', isWeekend: false },
    { dow: 2, label: '火', isWeekend: false },
    { dow: 3, label: '水', isWeekend: false },
    { dow: 4, label: '木', isWeekend: false },
    { dow: 5, label: '金', isWeekend: false },
    { dow: 6, label: '土', isWeekend: true },
    { dow: 0, label: '日', isWeekend: true },
  ];

  const weekdays: WeekdayOutingBucket[] = dowOrder.map((d) => ({
    ...d,
    count: dowCounts[d.dow],
  }));

  const count = scopedTrips.length;
  return {
    totalNights,
    overnightCount,
    dayTripCount: Math.max(0, count - overnightCount),
    avgTripDistanceKm: count > 0 ? totalTripDistanceKm / count : 0,
    avgTripDays: count > 0 ? totalTripDays / count : 0,
    totalDomesticMunicipalities,
    visitedDomesticMunicipalityCount: visitedDomesticMuniCodes.size,
    farthestTrip,
    longestDaysTrip,
    longestDistanceTrip,
    regions,
    prefectureMuniProgress,
    weekdays,
    seasons: [seasonMap.spring, seasonMap.summer, seasonMap.autumn, seasonMap.winter],
  };
}

export interface FrequentStayCandidate extends LatLng {
  id: string;
  code: string;
  areaLabel: string;
  visitDays: number;
  totalDurationMin: number;
  weekdayRatio: number;
  hint: string;
}

/**
 * Extracts top frequent stay locations from the user's timeline (deduplicated to 1 entry per municipality)
 * so they can pick their real Home or Workplace location cleanly in the Settings tab.
 */
export function extractFrequentStayCandidates(
  data: ParsedTimelineData,
  limit = 10
): FrequentStayCandidate[] {
  const candidates: FrequentStayCandidate[] = [];
  const seenCodes = new Set<string>();

  // Include explicit frequentPlaces (HOME/WORK) first
  for (const fp of data.frequentPlaces) {
    const area = lookupMunicipality(fp.lat, fp.lng);
    if (seenCodes.has(area.code)) continue;
    seenCodes.add(area.code);
    candidates.push({
      id: `fp:${area.code}`,
      code: area.code,
      lat: fp.lat,
      lng: fp.lng,
      areaLabel: area.fullLabel,
      visitDays: 0,
      totalDurationMin: 0,
      weekdayRatio: 0,
      hint:
        fp.semanticType === 'home'
          ? 'タイムライン登録（自宅）'
          : fp.semanticType === 'work'
            ? 'タイムライン登録（職場）'
            : 'タイムライン頻出地点',
    });
  }

  const clusters = clusterVisits(
    data.visits.filter((v) => v.durationMin >= MIN_STAY_DURATION_MIN),
    0.5
  );

  for (const c of clusters) {
    if (candidates.length >= limit) break;
    const area = lookupMunicipality(c.lat, c.lng);
    if (seenCodes.has(area.code)) continue;
    seenCodes.add(area.code);
    const totalDays = c.allDates.size;
    const weekdayRatio = totalDays > 0 ? c.weekdayDates.size / totalDays : 0;
    const hours = Math.round(c.totalDurationMin / 60);
    candidates.push({
      id: `cl:${area.code}`,
      code: area.code,
      lat: c.lat,
      lng: c.lng,
      areaLabel: area.fullLabel,
      visitDays: totalDays,
      totalDurationMin: c.totalDurationMin,
      weekdayRatio,
      hint: `${totalDays}日 · 計${hours.toLocaleString('ja-JP')}時間`,
    });
  }

  return candidates.slice(0, limit);
}

