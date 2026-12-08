import type {
  ActivityRecord,
  FrequentPlace,
  LatLng,
  ParsedTimelineData,
  PathPoint,
  PathSegment,
  SemanticPlaceType,
  SourceFormat,
  TransportMode,
  TripMemoryHint,
  VisitRecord,
} from '../types/timeline';
import { haversineMeters, parseLatLng } from './geo';

interface LocalTimeParts {
  ms: number;
  date: string;
  year: number;
  month: number;
}

/**
 * Extracts timestamp ms AND local calendar date (YYYY-MM-DD), preserving
 * the original timezone offset encoded in ISO strings (e.g. "+09:00")
 * or explicit UTC offset minutes from Android Timeline.json.
 */
function parseTimeWithLocalDate(
  isoOrMs: unknown,
  explicitOffsetMinutes?: unknown
): LocalTimeParts | null {
  if (isoOrMs === null || isoOrMs === undefined) return null;

  if (typeof isoOrMs === 'number' && Number.isFinite(isoOrMs)) {
    const ms = isoOrMs < 1e12 ? isoOrMs * 1000 : isoOrMs;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return null;
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    return {
      ms,
      year: y,
      month: m,
      date: `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    };
  }

  if (typeof isoOrMs !== 'string') return null;
  const trimmed = isoOrMs.trim();
  if (!trimmed) return null;

  // Numeric string timestamp (Takeout legacy ms)
  if (/^\d{10,13}$/.test(trimmed)) {
    return parseTimeWithLocalDate(Number(trimmed), explicitOffsetMinutes);
  }

  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return null;

  // If ISO string already has explicit numeric timezone offset like +09:00 or -07:00,
  // its leading YYYY-MM-DD IS the exact local calendar date!
  const isoLocalMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T.*[+-]\d{2}:?\d{2}$/);
  if (isoLocalMatch) {
    const year = Number(isoLocalMatch[1]);
    const month = Number(isoLocalMatch[2]);
    return {
      ms,
      year,
      month,
      date: `${isoLocalMatch[1]}-${isoLocalMatch[2]}-${isoLocalMatch[3]}`,
    };
  }

  // If UTC ('Z') and explicitOffsetMinutes is provided (Android semanticSegments), apply it
  const offsetMin =
    typeof explicitOffsetMinutes === 'number' && Number.isFinite(explicitOffsetMinutes)
      ? explicitOffsetMinutes
      : typeof explicitOffsetMinutes === 'string' && explicitOffsetMinutes.trim() !== ''
        ? Number(explicitOffsetMinutes)
        : null;

  if (offsetMin !== null && Number.isFinite(offsetMin)) {
    const shifted = new Date(ms + offsetMin * 60_000);
    const y = shifted.getUTCFullYear();
    const m = shifted.getUTCMonth() + 1;
    const day = shifted.getUTCDate();
    return {
      ms,
      year: y,
      month: m,
      date: `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    };
  }

  // Fallback to browser local timezone
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  return {
    ms,
    year: y,
    month: m,
    date: `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

export function normalizeTransportMode(raw: unknown): { mode: TransportMode; rawMode: string } {
  const rawStr = typeof raw === 'string' ? raw.trim() : '';
  const upper = rawStr.toUpperCase().replace(/[\s-]+/g, '_');

  if (!upper || upper === 'UNKNOWN_ACTIVITY_TYPE' || upper === 'UNKNOWN' || upper === 'STILL') {
    return { mode: 'other', rawMode: rawStr || 'UNKNOWN' };
  }

  if (
    upper.includes('WALK') ||
    upper.includes('ON_FOOT') ||
    upper.includes('RUN') ||
    upper.includes('HIKING') ||
    upper.includes('JOG')
  ) {
    return { mode: 'walk', rawMode: rawStr };
  }

  if (
    upper.includes('TRAIN') ||
    upper.includes('SUBWAY') ||
    upper.includes('RAIL') ||
    upper.includes('TRAM') ||
    upper.includes('METRO') ||
    upper.includes('LIGHT_RAIL')
  ) {
    return { mode: 'train', rawMode: rawStr };
  }

  if (upper.includes('BUS') || upper.includes('COACH')) {
    return { mode: 'bus', rawMode: rawStr };
  }

  if (
    upper.includes('CYCL') ||
    upper.includes('BIK') ||
    upper.includes('BICYCLE')
  ) {
    return { mode: 'bicycle', rawMode: rawStr };
  }

  if (upper.includes('FLY') || upper.includes('FLIGHT') || upper.includes('AIRPLANE')) {
    return { mode: 'flight', rawMode: rawStr };
  }

  if (
    upper.includes('FERRY') ||
    upper.includes('SAIL') ||
    upper.includes('BOAT') ||
    upper.includes('SHIP') ||
    upper.includes('KAYAK')
  ) {
    return { mode: 'ferry', rawMode: rawStr };
  }

  if (
    upper.includes('PASSENGER_VEHICLE') ||
    upper.includes('VEHICLE') ||
    upper.includes('CAR') ||
    upper.includes('DRIV') ||
    upper.includes('TAXI') ||
    upper.includes('MOTORCYCL') ||
    upper.includes('AUTO')
  ) {
    return { mode: 'car', rawMode: rawStr };
  }

  return { mode: 'other', rawMode: rawStr };
}

export function normalizeSemanticType(raw: unknown): SemanticPlaceType {
  if (typeof raw !== 'string') return 'other';
  const upper = raw.toUpperCase().replace(/[\s-]+/g, '_');
  if (upper === 'HOME' || upper === 'INFERRED_HOME' || upper === 'TYPE_HOME') return 'home';
  if (upper === 'WORK' || upper === 'INFERRED_WORK' || upper === 'TYPE_WORK') return 'work';
  if (upper.includes('SEARCHED')) return 'searched';
  return 'other';
}

function toNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

interface ParseAccumulator {
  visits: VisitRecord[];
  activities: ActivityRecord[];
  paths: PathSegment[];
  tripHints: TripMemoryHint[];
  frequentPlaces: FrequentPlace[];
  formats: Set<SourceFormat>;
  rawSegmentCount: number;
}

function parseSemanticSegmentItem(
  seg: Record<string, unknown>,
  acc: ParseAccumulator,
  indexPrefix: string
) {
  acc.rawSegmentCount += 1;

  const start = parseTimeWithLocalDate(seg.startTime, seg.startTimeTimezoneUtcOffsetMinutes);
  const end = parseTimeWithLocalDate(seg.endTime, seg.endTimeTimezoneUtcOffsetMinutes);
  if (!start) return;
  const endMs = end ? Math.max(end.ms, start.ms) : start.ms;
  const durationMin = Math.max(0, (endMs - start.ms) / 60_000);

  // 1. Visit
  if (seg.visit && typeof seg.visit === 'object') {
    const visit = seg.visit as Record<string, unknown>;
    // Skip nested sub-visits (hierarchyLevel > 0) to prevent double-counting duration
    const hierarchy = toNumber(visit.hierarchyLevel);
    if (hierarchy !== undefined && hierarchy > 0) {
      return;
    }

    const top = (visit.topCandidate ?? {}) as Record<string, unknown>;
    const coord =
      parseLatLng(top.placeLocation) ??
      parseLatLng(top.location) ??
      parseLatLng(visit.placeLocation);

    if (coord) {
      const placeId =
        typeof top.placeId === 'string'
          ? top.placeId
          : typeof top.placeID === 'string'
            ? top.placeID
            : undefined;
      const semanticType = normalizeSemanticType(top.semanticType);
      const prob = toNumber(top.probability) ?? toNumber(visit.probability);

      acc.visits.push({
        id: `${indexPrefix}-v-${acc.visits.length}`,
        startMs: start.ms,
        endMs,
        durationMin,
        localDate: start.date,
        endLocalDate: end && end.ms >= start.ms ? end.date : start.date,
        localYear: start.year,
        localMonth: start.month,
        lat: coord.lat,
        lng: coord.lng,
        placeId,
        placeName: typeof top.name === 'string' ? top.name : undefined,
        address: typeof top.address === 'string' ? top.address : undefined,
        semanticType,
        probability: prob,
      });
    }
    return;
  }

  // 2. Activity
  if (seg.activity && typeof seg.activity === 'object') {
    const act = seg.activity as Record<string, unknown>;
    const top = (act.topCandidate ?? {}) as Record<string, unknown>;
    const startCoord = parseLatLng(act.start);
    const endCoord = parseLatLng(act.end);
    const { mode, rawMode } = normalizeTransportMode(top.type ?? act.activityType);

    let distanceMeters = toNumber(act.distanceMeters) ?? 0;
    if (distanceMeters <= 0 && startCoord && endCoord) {
      distanceMeters = haversineMeters(startCoord, endCoord);
    }

    // Filter absurd GPS teleportation glitches (> 25,000 km in a single segment)
    if (distanceMeters > 25_000_000) {
      distanceMeters = 0;
    }

    acc.activities.push({
      id: `${indexPrefix}-a-${acc.activities.length}`,
      startMs: start.ms,
      endMs,
      durationMin,
      localDate: start.date,
      endLocalDate: end && end.ms >= start.ms ? end.date : start.date,
      localYear: start.year,
      localMonth: start.month,
      mode,
      rawMode,
      distanceMeters,
      start: startCoord ?? undefined,
      end: endCoord ?? undefined,
      probability: toNumber(top.probability) ?? toNumber(act.probability),
    });
    return;
  }

  // 3. TimelinePath
  if (Array.isArray(seg.timelinePath) && seg.timelinePath.length > 0) {
    const points: PathPoint[] = [];
    for (const rawPt of seg.timelinePath) {
      if (!rawPt || typeof rawPt !== 'object') continue;
      const ptObj = rawPt as Record<string, unknown>;
      const coord = parseLatLng(ptObj.point ?? ptObj.latLng ?? ptObj);
      if (!coord) continue;

      let ptMs = start.ms;
      if (ptObj.time) {
        const parsedPtTime = parseTimeWithLocalDate(ptObj.time, seg.startTimeTimezoneUtcOffsetMinutes);
        if (parsedPtTime) ptMs = parsedPtTime.ms;
      } else {
        const offsetMins = toNumber(ptObj.durationMinutesOffsetFromStartTime);
        if (offsetMins !== undefined) {
          ptMs = start.ms + offsetMins * 60_000;
        }
      }
      points.push({ lat: coord.lat, lng: coord.lng, timeMs: ptMs });
    }

    if (points.length >= 2) {
      acc.paths.push({
        id: `${indexPrefix}-p-${acc.paths.length}`,
        startMs: start.ms,
        endMs,
        localDate: start.date,
        localYear: start.year,
        localMonth: start.month,
        points,
      });
    }
    return;
  }

  // 4. TimelineMemory (Android native trip memories!)
  if (seg.timelineMemory && typeof seg.timelineMemory === 'object') {
    const mem = seg.timelineMemory as Record<string, unknown>;
    if (mem.trip && typeof mem.trip === 'object') {
      const trip = mem.trip as Record<string, unknown>;
      const destIds: string[] = [];
      if (Array.isArray(trip.destinations)) {
        for (const d of trip.destinations) {
          if (!d || typeof d !== 'object') continue;
          const dObj = d as Record<string, unknown>;
          const ident = dObj.identifier as Record<string, unknown> | undefined;
          const pid =
            (typeof ident?.placeId === 'string' && ident.placeId) ||
            (typeof dObj.placeId === 'string' && dObj.placeId) ||
            undefined;
          if (pid) destIds.push(pid);
        }
      }

      acc.tripHints.push({
        startMs: start.ms,
        endMs,
        localStartDate: start.date,
        localEndDate: end ? end.date : start.date,
        distanceFromOriginKms: toNumber(trip.distanceFromOriginKms),
        destinationPlaceIds: destIds,
      });
    }
  }
}

function parseLegacyTakeoutObjects(
  items: unknown[],
  acc: ParseAccumulator,
  indexPrefix: string
) {
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    acc.rawSegmentCount += 1;

    if (item.placeVisit && typeof item.placeVisit === 'object') {
      const pv = item.placeVisit as Record<string, unknown>;
      const loc = (pv.location ?? {}) as Record<string, unknown>;
      const dur = (pv.duration ?? {}) as Record<string, unknown>;
      const start = parseTimeWithLocalDate(dur.startTimestamp ?? dur.startTimestampMs);
      const end = parseTimeWithLocalDate(dur.endTimestamp ?? dur.endTimestampMs);
      const coord = parseLatLng(loc);
      if (!start || !coord) continue;

      const endMs = end ? Math.max(end.ms, start.ms) : start.ms;
      const durationMin = Math.max(0, (endMs - start.ms) / 60_000);

      acc.visits.push({
        id: `${indexPrefix}-tv-${acc.visits.length}`,
        startMs: start.ms,
        endMs,
        durationMin,
        localDate: start.date,
        endLocalDate: end && end.ms >= start.ms ? end.date : start.date,
        localYear: start.year,
        localMonth: start.month,
        lat: coord.lat,
        lng: coord.lng,
        placeId: typeof loc.placeId === 'string' ? loc.placeId : undefined,
        placeName: typeof loc.name === 'string' ? loc.name : undefined,
        address: typeof loc.address === 'string' ? loc.address : undefined,
        semanticType: normalizeSemanticType(loc.semanticType),
        probability: toNumber(pv.locationConfidence),
      });
      continue;
    }

    if (item.activitySegment && typeof item.activitySegment === 'object') {
      const as = item.activitySegment as Record<string, unknown>;
      const dur = (as.duration ?? {}) as Record<string, unknown>;
      const start = parseTimeWithLocalDate(dur.startTimestamp ?? dur.startTimestampMs);
      const end = parseTimeWithLocalDate(dur.endTimestamp ?? dur.endTimestampMs);
      if (!start) continue;

      const endMs = end ? Math.max(end.ms, start.ms) : start.ms;
      const durationMin = Math.max(0, (endMs - start.ms) / 60_000);
      const startCoord = parseLatLng(as.startLocation);
      const endCoord = parseLatLng(as.endLocation);

      const activitiesArr = Array.isArray(as.activities) ? as.activities : [];
      const topLegacy =
        activitiesArr.length > 0 && typeof activitiesArr[0] === 'object'
          ? (activitiesArr[0] as Record<string, unknown>).activityType
          : undefined;
      const { mode, rawMode } = normalizeTransportMode(as.activityType ?? topLegacy);

      let distanceMeters = toNumber(as.distance) ?? 0;
      if (distanceMeters <= 0 && startCoord && endCoord) {
        distanceMeters = haversineMeters(startCoord, endCoord);
      }

      const waypoints: LatLng[] = [];
      if (startCoord) waypoints.push(startCoord);
      const wpPath = as.waypointPath as Record<string, unknown> | undefined;
      if (wpPath && Array.isArray(wpPath.waypoints)) {
        for (const wp of wpPath.waypoints) {
          const c = parseLatLng(wp);
          if (c) waypoints.push(c);
        }
      }
      const simplified = as.simplifiedRawPath as Record<string, unknown> | undefined;
      if (waypoints.length <= 1 && simplified && Array.isArray(simplified.points)) {
        for (const pt of simplified.points) {
          const c = parseLatLng(pt);
          if (c) waypoints.push(c);
        }
      }
      if (endCoord) waypoints.push(endCoord);

      acc.activities.push({
        id: `${indexPrefix}-ta-${acc.activities.length}`,
        startMs: start.ms,
        endMs,
        durationMin,
        localDate: start.date,
        endLocalDate: end && end.ms >= start.ms ? end.date : start.date,
        localYear: start.year,
        localMonth: start.month,
        mode,
        rawMode,
        distanceMeters,
        start: startCoord ?? undefined,
        end: endCoord ?? undefined,
        waypoints: waypoints.length >= 2 ? waypoints : undefined,
      });
    }
  }
}

function parseRawRecordsFallback(
  locations: unknown[],
  acc: ParseAccumulator,
  indexPrefix: string
) {
  // Group raw GPS points by calendar day into path segments
  const byDate = new Map<string, { year: number; month: number; pts: PathPoint[] }>();
  const step = locations.length > 100_000 ? Math.ceil(locations.length / 50_000) : 1;

  for (let i = 0; i < locations.length; i += step) {
    const raw = locations[i];
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const coord = parseLatLng(obj);
    const parsedTime = parseTimeWithLocalDate(obj.timestamp ?? obj.timestampMs);
    if (!coord || !parsedTime) continue;

    let bucket = byDate.get(parsedTime.date);
    if (!bucket) {
      bucket = { year: parsedTime.year, month: parsedTime.month, pts: [] };
      byDate.set(parsedTime.date, bucket);
    }
    bucket.pts.push({ lat: coord.lat, lng: coord.lng, timeMs: parsedTime.ms });
    acc.rawSegmentCount += 1;
  }

  for (const [date, entry] of byDate.entries()) {
    entry.pts.sort((a, b) => a.timeMs - b.timeMs);
    if (entry.pts.length >= 2) {
      acc.paths.push({
        id: `${indexPrefix}-rp-${acc.paths.length}`,
        startMs: entry.pts[0].timeMs,
        endMs: entry.pts[entry.pts.length - 1].timeMs,
        localDate: date,
        localYear: entry.year,
        localMonth: entry.month,
        points: entry.pts,
      });
    }
  }
}

function parseSingleJson(json: unknown, acc: ParseAccumulator, fileIndex: number) {
  const prefix = `f${fileIndex}`;

  // Case 1: iOS location-history.json (top-level bare array)
  if (Array.isArray(json)) {
    acc.formats.add('ios-location-history');
    for (const item of json) {
      if (item && typeof item === 'object') {
        parseSemanticSegmentItem(item as Record<string, unknown>, acc, prefix);
      }
    }
    return;
  }

  if (!json || typeof json !== 'object') {
    throw new Error('JSONファイルの形式が正しくありません。');
  }

  const root = json as Record<string, unknown>;

  // Case 2: Android Timeline.json ({ semanticSegments, rawSignals, userLocationProfile })
  if (Array.isArray(root.semanticSegments)) {
    acc.formats.add('android-timeline');

    // Parse frequent places (Home / Work)
    const profile = root.userLocationProfile as Record<string, unknown> | undefined;
    if (profile && Array.isArray(profile.frequentPlaces)) {
      for (const fp of profile.frequentPlaces) {
        if (!fp || typeof fp !== 'object') continue;
        const fpObj = fp as Record<string, unknown>;
        const coord = parseLatLng(fpObj.placeLocation ?? fpObj.location);
        if (!coord) continue;
        acc.frequentPlaces.push({
          placeId: typeof fpObj.placeId === 'string' ? fpObj.placeId : undefined,
          lat: coord.lat,
          lng: coord.lng,
          semanticType: normalizeSemanticType(fpObj.label ?? fpObj.semanticType),
        });
      }
    }

    for (const seg of root.semanticSegments) {
      if (seg && typeof seg === 'object') {
        parseSemanticSegmentItem(seg as Record<string, unknown>, acc, prefix);
      }
    }
    return;
  }

  // Case 3: Legacy Google Takeout Semantic Location History ({ timelineObjects })
  if (Array.isArray(root.timelineObjects)) {
    acc.formats.add('takeout-semantic');
    parseLegacyTakeoutObjects(root.timelineObjects, acc, prefix);
    return;
  }

  // Case 4: Legacy Records.json ({ locations })
  if (Array.isArray(root.locations)) {
    acc.formats.add('takeout-records');
    parseRawRecordsFallback(root.locations, acc, prefix);
    return;
  }

  throw new Error(
    '対応しているGoogleマップ タイムラインJSON形式（Timeline.json / location-history.json / Takeout Semantic Location History）を認識できませんでした。'
  );
}

/**
 * Parses one or more Google Maps Timeline JSON objects and returns a unified,
 * sorted, deduplicated dataset ready for fast filtering & analytics.
 */
export function parseTimelineFiles(
  entries: Array<{ name: string; data: unknown }>
): ParsedTimelineData {
  const acc: ParseAccumulator = {
    visits: [],
    activities: [],
    paths: [],
    tripHints: [],
    frequentPlaces: [],
    formats: new Set<SourceFormat>(),
    rawSegmentCount: 0,
  };

  entries.forEach((entry, idx) => {
    parseSingleJson(entry.data, acc, idx);
  });

  // Sort chronologically
  acc.visits.sort((a, b) => a.startMs - b.startMs);
  acc.activities.sort((a, b) => a.startMs - b.startMs);
  acc.paths.sort((a, b) => a.startMs - b.startMs);
  acc.tripHints.sort((a, b) => a.startMs - b.startMs);

  // Deduplicate identical visits/activities when multiple overlapping files are loaded
  const dedupVisits: VisitRecord[] = [];
  const seenVisits = new Set<string>();
  for (const v of acc.visits) {
    const key = `${Math.round(v.startMs / 1000)}-${Math.round(v.endMs / 1000)}-${v.lat.toFixed(4)}-${v.lng.toFixed(4)}`;
    if (!seenVisits.has(key)) {
      seenVisits.add(key);
      dedupVisits.push(v);
    }
  }

  const dedupActivities: ActivityRecord[] = [];
  const seenActivities = new Set<string>();
  for (const a of acc.activities) {
    const key = `${Math.round(a.startMs / 1000)}-${Math.round(a.endMs / 1000)}-${a.mode}-${Math.round(a.distanceMeters)}`;
    if (!seenActivities.has(key)) {
      seenActivities.add(key);
      dedupActivities.push(a);
    }
  }

  // Compute available years, months, and min/max dates
  const monthsMap = new Map<number, Set<number>>();
  let minDate: string | null = null;
  let maxDate: string | null = null;

  const registerDate = (date: string, year: number, month: number) => {
    if (year < 2005 || year > 2100) return;
    if (!minDate || date < minDate) minDate = date;
    if (!maxDate || date > maxDate) maxDate = date;
    let mSet = monthsMap.get(year);
    if (!mSet) {
      mSet = new Set<number>();
      monthsMap.set(year, mSet);
    }
    mSet.add(month);
  };

  for (const v of dedupVisits) registerDate(v.localDate, v.localYear, v.localMonth);
  for (const a of dedupActivities) registerDate(a.localDate, a.localYear, a.localMonth);
  for (const p of acc.paths) registerDate(p.localDate, p.localYear, p.localMonth);

  const availableYears = Array.from(monthsMap.keys()).sort((a, b) => b - a);
  const availableMonthsByYear: Record<number, number[]> = {};
  for (const y of availableYears) {
    availableMonthsByYear[y] = Array.from(monthsMap.get(y) ?? []).sort((a, b) => a - b);
  }

  const formatsList = Array.from(acc.formats);

  return {
    sourceFiles: entries.map((e) => e.name),
    formats: formatsList.length > 1 ? ['mixed'] : formatsList,
    visits: dedupVisits,
    activities: dedupActivities,
    paths: acc.paths,
    tripHints: acc.tripHints,
    frequentPlaces: acc.frequentPlaces,
    minDate,
    maxDate,
    availableYears,
    availableMonthsByYear,
    rawSegmentCount: acc.rawSegmentCount,
  };
}
