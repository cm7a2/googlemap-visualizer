import {
  TRANSPORT_META,
  TRANSPORT_ORDER,
  type ActivityRecord,
  type AggregatedPlace,
  type DetectedTrip,
  type LatLng,
  type ParsedTimelineData,
  type PathSegment,
  type PeriodFilter,
  type SemanticPlaceType,
  type TimeSeriesBucket,
  type TimelineAnalytics,
  type TransportMode,
  type TransportModeStat,
  type TripDayItem,
  type TripDaySchedule,
  type VisitRecord,
} from '../types/timeline';
import { haversineKm, lookupOfflineArea } from './geo';

export interface HomeBaseInfo extends LatLng {
  areaLabel: string;
  source: string;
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
    const area = lookupOfflineArea(profileHome.lat, profileHome.lng);
    return {
      lat: profileHome.lat,
      lng: profileHome.lng,
      areaLabel: area.label,
      source: 'タイムライン設定（自宅）',
    };
  }

  // 2. Visits explicitly tagged HOME / INFERRED_HOME
  const homeVisits = data.visits.filter((v) => v.semanticType === 'home');
  if (homeVisits.length > 0) {
    // Cluster within 500m and take the cluster with max stay duration
    const best = pickDominantCluster(homeVisits, 0.5);
    if (best) {
      const area = lookupOfflineArea(best.lat, best.lng);
      return {
        lat: best.lat,
        lng: best.lng,
        areaLabel: area.label,
        source: '自宅タグの滞在履歴',
      };
    }
  }

  // 3. Fallback: nighttime stays (duration >= 180 min or late-night hours)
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

  const area = lookupOfflineArea(best.lat, best.lng);
  return {
    lat: best.lat,
    lng: best.lng,
    areaLabel: area.label,
    source: '夜間滞在パターンからの自動推定',
  };
}

function pickDominantCluster(
  visits: VisitRecord[],
  radiusKm: number
): { lat: number; lng: number; totalDurationMin: number } | null {
  const clusters: Array<{
    latSum: number;
    lngSum: number;
    count: number;
    totalDurationMin: number;
    lat: number;
    lng: number;
  }> = [];

  for (const v of visits) {
    let matched = false;
    for (const c of clusters) {
      if (Math.abs(c.lat - v.lat) < 0.02 && Math.abs(c.lng - v.lng) < 0.02) {
        if (haversineKm(c, v) <= radiusKm) {
          c.latSum += v.lat;
          c.lngSum += v.lng;
          c.count += 1;
          c.lat = c.latSum / c.count;
          c.lng = c.lngSum / c.count;
          c.totalDurationMin += Math.max(v.durationMin, 15);
          matched = true;
          break;
        }
      }
    }
    if (!matched) {
      clusters.push({
        latSum: v.lat,
        lngSum: v.lng,
        count: 1,
        totalDurationMin: Math.max(v.durationMin, 15),
        lat: v.lat,
        lng: v.lng,
      });
    }
  }

  if (clusters.length === 0) return null;
  clusters.sort((a, b) => b.totalDurationMin - a.totalDurationMin);
  return clusters[0];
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
  customNames: Record<string, string>,
  osmNames: Record<string, string> = {}
): string {
  const key = getVisitPlaceKey(visit);
  if (customNames[key]) return customNames[key];
  if (visit.placeName) return visit.placeName;
  if (osmNames[key]) return osmNames[key];
  if (visit.semanticType === 'home') return '自宅';
  if (visit.semanticType === 'work') return '職場・学校';
  const area = lookupOfflineArea(visit.lat, visit.lng);
  return area.label;
}

/**
 * Clusters individual visits into unique stayed locations for the Map & Places ranking.
 */
export function aggregatePlaces(
  visits: VisitRecord[],
  homeBase: HomeBaseInfo | null,
  customNames: Record<string, string>,
  osmNames: Record<string, string> = {}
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
      // Cluster unnamed coordinates within 120m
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
    const area = lookupOfflineArea(p.lat, p.lng);
    const customName = customNames[p.id];
    const osmName = osmNames[p.id];
    let displayName = customName || p.placeName || osmName || area.label;
    if (!customName && !p.placeName && !osmName) {
      if (p.semanticType === 'home') displayName = `自宅（${area.label}）`;
      else if (p.semanticType === 'work') displayName = `職場・学校（${area.label}）`;
    }

    return {
      id: p.id,
      placeId: p.placeId,
      lat: p.lat,
      lng: p.lng,
      semanticType: p.semanticType,
      displayName,
      areaLabel: area.label,
      prefecture: area.prefecture,
      country: area.country,
      isDomestic: area.isDomestic,
      customName,
      osmName,
      visitCount: p.visits.length,
      totalDurationMin: p.totalDurationMin,
      firstVisitDate: p.firstVisitDate,
      lastVisitDate: p.lastVisitDate,
      distanceFromHomeKm: homeBase ? haversineKm(homeBase, p) : null,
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
  osmNames: Record<string, string> = {}
): DetectedTrip[] {
  if (!homeBase || data.visits.length === 0) return [];

  // Identify visits away from home (>= thresholdKm)
  interface AwayVisit {
    visit: VisitRecord;
    distKm: number;
  }

  const awayVisits: AwayVisit[] = [];
  for (const v of data.visits) {
    if (v.semanticType === 'home') continue;
    const distKm = haversineKm(homeBase, v);
    if (distKm >= thresholdKm) {
      awayVisits.push({ visit: v, distKm });
    }
  }

  if (awayVisits.length === 0) return [];

  // Group away visits into contiguous trips.
  // Two away visits belong to the same trip if the user did NOT return home between them
  // AND the time gap between them is <= 36 hours.
  const homeVisits = data.visits.filter(
    (v) => v.semanticType === 'home' || haversineKm(homeBase, v) < Math.min(15, thresholdKm * 0.35)
  );

  const hasReturnedHomeBetween = (t1: number, t2: number): boolean => {
    // Binary search for any home visit starting in (t1, t2) with duration >= 20 min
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

    // Ignore fleeting pass-through glitches unless clearly far away or stayed >= 40 min
    if (visits.length === 1 && totalStayMin < 40 && maxDistKm < thresholdKm * 1.5) {
      continue;
    }

    const firstStartMs = visits[0].startMs;
    const lastEndMs = visits[visits.length - 1].endMs;

    // Collect activities belonging to this trip (including outbound leg up to 6h prior
    // and return leg up to 6h after, as long as they don't overlap another trip)
    const outboundWindowStart = firstStartMs - 6 * 3_600_000;
    const returnWindowEnd = lastEndMs + 6 * 3_600_000;
    const tripActivities = data.activities.filter(
      (a) => a.endMs >= outboundWindowStart && a.startMs <= returnWindowEnd
    );

    const startDate = visits[0].localDate;
    const endDate = visits[visits.length - 1].localDate;
    const days = countCalendarDays(startDate, endDate);
    const nights = Math.max(0, days - 1);

    // Aggregate areas, prefectures, countries weighted by stay duration
    const areaDurations = new Map<
      string,
      { shortName: string; prefecture: string; country: string; isDomestic: boolean; minutes: number; isAirport: boolean }
    >();
    const prefSet = new Set<string>();
    const countrySet = new Set<string>();

    for (const v of visits) {
      const area = lookupOfflineArea(v.lat, v.lng);
      const isAirport = area.label.includes('空港');
      if (area.isDomestic) {
        prefSet.add(area.prefecture);
        countrySet.add('日本');
      } else {
        countrySet.add(area.country);
      }

      const shortName = area.isDomestic
        ? area.label.replace(/^.+?[都道府県][・\s]?/, '') || area.prefecture
        : area.label;

      const key = `${area.prefecture}|${shortName}`;
      const existing = areaDurations.get(key);
      const weight = Math.max(v.durationMin, 20);
      if (existing) {
        existing.minutes += weight;
      } else {
        areaDurations.set(key, {
          shortName,
          prefecture: area.prefecture,
          country: area.country,
          isDomestic: area.isDomestic,
          minutes: weight,
          isAirport,
        });
      }
    }

    const sortedAreas = Array.from(areaDurations.values()).sort((a, b) => b.minutes - a.minutes);
    const nonAirportAreas = sortedAreas.filter((a) => !a.isAirport);
    const primaryAreas = nonAirportAreas.length > 0 ? nonAirportAreas : sortedAreas;

    const isInternational = sortedAreas.some((a) => !a.isDomestic);
    const prefectures = Array.from(prefSet);
    const countries = Array.from(countrySet);

    // Craft a clean, human-readable Japanese destination title
    let title = '旅行';
    if (isInternational) {
      const intlAreas = primaryAreas.filter((a) => !a.isDomestic);
      const topIntl = (intlAreas.length > 0 ? intlAreas : primaryAreas)
        .slice(0, 2)
        .map((a) => a.shortName);
      title = topIntl.join('・');
    } else if (prefectures.length === 1) {
      const pref = prefectures[0];
      const topCities = primaryAreas
        .filter((a) => a.prefecture === pref)
        .slice(0, 2)
        .map((a) => a.shortName.replace(/市$/, '').split('・')[0]);
      const uniqueCities = Array.from(new Set(topCities)).filter(
        (c) => c && c !== pref.replace(/[都道府県]$/, '')
      );
      title = uniqueCities.length > 0 ? `${pref}（${uniqueCities.join('・')}）` : pref;
    } else if (prefectures.length > 1) {
      // Rank prefectures by stay duration
      const prefMinutes = new Map<string, number>();
      for (const a of primaryAreas) {
        prefMinutes.set(a.prefecture, (prefMinutes.get(a.prefecture) ?? 0) + a.minutes);
      }
      const topPrefs = Array.from(prefMinutes.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([p]) => p.replace(/[都道府県]$/, ''));
      title = topPrefs.join('・');
    }

    // Transport modes used (ordered by total distance descending)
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

    // Unique spots inside trip
    const spotKeys = new Set(
      visits.map((v) => v.placeId ?? `${v.lat.toFixed(3)},${v.lng.toFixed(3)}`)
    );

    // Center & bounds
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

    // Check if an Android timelineMemory.trip overlaps this trip
    const fromMemoryHint = data.tripHints.some(
      (h) => h.startMs <= lastEndMs + 12 * 3_600_000 && h.endMs >= firstStartMs - 12 * 3_600_000
    );

    // Build day-by-day itinerary
    const schedule = buildTripSchedule(visits, tripActivities, customNames, osmNames);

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
      isInternational,
      maxDistanceFromHomeKm: maxDistKm,
      totalMoveDistanceKm,
      modesUsed,
      visitCount: visits.length,
      uniqueSpotCount: spotKeys.size,
      center: { lat: sumLat / visits.length, lng: sumLng / visits.length },
      bounds: [
        { lat: minLat, lng: minLng },
        { lat: maxLat, lng: maxLng },
      ],
      visits,
      activities: tripActivities,
      schedule,
      fromMemoryHint,
    });
  }

  // Newest trips first
  trips.sort((a, b) => b.startMs - a.startMs);
  return trips;
}

function buildTripSchedule(
  visits: VisitRecord[],
  activities: ActivityRecord[],
  customNames: Record<string, string>,
  osmNames: Record<string, string>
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
    const area = lookupOfflineArea(v.lat, v.lng);
    const name = getVisitDisplayName(v, customNames, osmNames);
    pushItem(v.localDate, {
      type: 'visit',
      startMs: v.startMs,
      endMs: v.endMs,
      durationMin: v.durationMin,
      title: name,
      subtitle: name !== area.label ? area.label : undefined,
      placeKey: getVisitPlaceKey(v),
      lat: v.lat,
      lng: v.lng,
    });
  }

  for (const a of activities) {
    if (a.distanceMeters < 150 && a.durationMin < 3) continue;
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
 * Computes all aggregated metrics, time-series buckets, ranked places,
 * and trips for the selected period filter.
 */
export function computeTimelineAnalytics(
  data: ParsedTimelineData,
  period: PeriodFilter,
  homeBase: HomeBaseInfo | null,
  allTrips: DetectedTrip[],
  customNames: Record<string, string>,
  osmNames: Record<string, string> = {}
): TimelineAnalytics {
  const visits = filterVisitsByPeriod(data.visits, period);
  const activities = filterActivitiesByPeriod(data.activities, period);
  const paths = filterPathsByPeriod(data.paths, period);
  const trips = allTrips.filter((t) => tripMatchesPeriod(t, period));

  // Transport breakdown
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
  const visitedPrefSet = new Set<string>();
  const visitedCountrySet = new Set<string>();

  for (const v of visits) {
    totalStayDurationMin += v.durationMin;
    activeDateSet.add(v.localDate);
    const area = lookupOfflineArea(v.lat, v.lng);
    if (area.isDomestic) {
      visitedPrefSet.add(area.prefecture);
      visitedCountrySet.add('日本');
    } else if (area.country !== '海外') {
      visitedCountrySet.add(area.country);
    }
  }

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

  // Build Time-Series Buckets depending on period mode
  const timeSeries = buildTimeSeries(visits, activities, period, data.availableYears);

  let mostActiveBucket: TimeSeriesBucket | null = null;
  for (const b of timeSeries) {
    if (!mostActiveBucket || b.totalDistanceKm > mostActiveBucket.totalDistanceKm) {
      mostActiveBucket = b;
    }
  }

  const places = aggregatePlaces(visits, homeBase, customNames, osmNames);

  return {
    visits,
    activities,
    paths,
    totalDistanceKm,
    totalMoveDurationMin,
    totalStayDurationMin,
    activeDays: activeDateSet.size,
    uniquePlacesCount: places.length,
    transportStats,
    timeSeries,
    places,
    homeBase,
    trips,
    visitedPrefectures: Array.from(visitedPrefSet),
    visitedCountries: Array.from(visitedCountrySet),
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
      // Yearly buckets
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

    // Single year present in All mode -> show monthly buckets for that year
    const singleYear = yearsAsc[0] ?? period.year;
    return buildMonthlyBuckets(visits, activities, singleYear);
  }

  if (period.mode === 'year') {
    return buildMonthlyBuckets(visits, activities, period.year);
  }

  // Month mode -> Daily buckets 1..daysInMonth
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
