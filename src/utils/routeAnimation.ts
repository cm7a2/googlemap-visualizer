import {
  TRANSPORT_META,
  type ActivityRecord,
  type DetectedTrip,
  type LatLng,
  type MunicipalityStayWindow,
  type PathPoint,
  type TransportMode,
  type TripMunicipalitySummary,
} from '../types/timeline';
import {
  collectActiveHomeBases,
  resolveHomeBaseForDate,
  type DatedHomeBase,
  type HomeBaseInfo,
} from './analytics';
import { formatDateRangeJP } from './format';
import { haversineKm } from './geo';
import { getMunicipalityBounds, lookupMunicipality } from './municipalityLookup';

export interface TrackLeg {
  coords: [number, number][]; // smoothed [lng, lat] vertices
  cumLengths: number[]; // cumulative km inside this leg
  legLengthKm: number;
  startCumKm: number;
  endCumKm: number;
  startMs: number;
  endMs: number;
  mode: TransportMode;
  color: string;
  glowColor: string;
  isFlight: boolean;
  outingTitle: string;
}

export interface HiddenCinemaTarget {
  id: string;
  kind: 'spot' | 'municipality';
  label: string;
  code?: string;
  lat?: number;
  lng?: number;
  radiusKm?: number;
}

export interface TrackStop {
  code: string;
  municipalityCode?: string;
  fullLabel: string;
  shortLabel: string;
  primaryPlaceName?: string;
  placeNames?: string[];
  durationMin: number;
  visitCount: number;
  center: LatLng;
  isDomestic: boolean;
  isOvernight: boolean;
  stays: MunicipalityStayWindow[];
  reachProgress: number; // 0..1 along the track
  distanceFromHomeKm: number;
  isPersistent: boolean;
}

export interface AnimatedOutingTrack {
  trackId: string;
  title: string;
  subtitle: string;
  isPeriodTrack: boolean;
  outingCount: number;
  legs: TrackLeg[];
  stops: TrackStop[];
  municipalities: TripMunicipalitySummary[];
  totalLengthKm: number;
  bounds: [[number, number], [number, number]]; // [[minLng, minLat], [maxLng, maxLat]]
  startMs: number;
  endMs: number;
}

/** Stops stayed at least 2 hours (120 min) qualify for persistent display (capped to top 7 by distance & stay duration). */
export const MIN_PERSISTENT_STOP_STAY_MIN = 120;

/** Maximum number of permanently displayed callout labels in trajectory animation. */
export const MAX_PERSISTENT_CINEMA_STOPS = 7;

export function isPersistentCinemaStop(stop: {
  isOvernight: boolean;
  durationMin: number;
  isPersistent?: boolean;
}): boolean {
  if (typeof stop.isPersistent === 'boolean') return stop.isPersistent;
  return stop.isOvernight || stop.durationMin >= MIN_PERSISTENT_STOP_STAY_MIN;
}

/**
 * Selects up to `maxCount` (default 7) stops to remain persistently displayed in trajectory animation,
 * ranked by farther distance from home (or track centroid) and longer stay duration.
 */
export function selectPersistentCinemaStopCodes(
  stops: ReadonlyArray<{
    code: string;
    center: LatLng;
    isOvernight: boolean;
    durationMin: number;
  }>,
  homeBase: LatLng | null,
  maxCount = MAX_PERSISTENT_CINEMA_STOPS
): Set<string> {
  if (stops.length === 0 || maxCount <= 0) return new Set();

  let refCenter: LatLng;
  if (homeBase) {
    refCenter = homeBase;
  } else {
    let latSum = 0;
    let lngSum = 0;
    for (const s of stops) {
      latSum += s.center.lat;
      lngSum += s.center.lng;
    }
    refCenter = { lat: latSum / stops.length, lng: lngSum / stops.length };
  }

  const eligible = stops
    .filter((s) => s.isOvernight || s.durationMin >= MIN_PERSISTENT_STOP_STAY_MIN)
    .map((s) => ({
      stop: s,
      distKm: haversineKm(refCenter, s.center),
    }));

  if (eligible.length === 0) return new Set();
  if (eligible.length <= maxCount) {
    return new Set(eligible.map((e) => e.stop.code));
  }

  const maxDist = Math.max(...eligible.map((e) => e.distKm), 1);
  const maxDur = Math.max(...eligible.map((e) => e.stop.durationMin), 1);
  const logMaxDist = Math.log1p(maxDist);
  const logMaxDur = Math.log1p(maxDur);

  const scored = eligible.map((e) => {
    const distScore = logMaxDist > 0 ? Math.log1p(Math.max(0, e.distKm)) / logMaxDist : 0;
    const durScore = logMaxDur > 0 ? Math.log1p(Math.max(0, e.stop.durationMin)) / logMaxDur : 0;
    const overnightBonus = e.stop.isOvernight ? 0.1 : 0;
    return {
      code: e.stop.code,
      distKm: e.distKm,
      durationMin: e.stop.durationMin,
      score: distScore * 0.55 + durScore * 0.45 + overnightBonus,
    };
  });

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.distKm - a.distKm ||
      b.durationMin - a.durationMin ||
      a.code.localeCompare(b.code)
  );

  return new Set(scored.slice(0, maxCount).map((s) => s.code));
}

export interface CinemaStopState {
  code: string;
  fullLabel: string;
  shortLabel: string;
  primaryPlaceName?: string;
  center: LatLng;
  isDomestic: boolean;
  isOvernight: boolean;
  durationMin: number;
  isPersistent: boolean;
  reached: boolean;
  rippleProgress: number; // 0..1 right after arrival, >1 once settled
  visibilityAlpha: number; // 1 permanently for top-7 persistent stops; fades in -> holds -> fades out to 0 for others
}

export interface CinemaFrameSample {
  completedLegs: Array<{
    coords: [number, number][];
    color: string;
    glowColor: string;
    isFlight: boolean;
  }>;
  tailCoords: [number, number][];
  headPoint: [number, number];
  headColor: string;
  headGlowColor: string;
  currentTimeMs: number;
  traveledKm: number;
  progress: number;
  currentMode: TransportMode;
  currentAreaLabel: string;
  activeOutingTitle: string;
  stopStates: CinemaStopState[];
}

export interface TrackSample {
  completedRoutes: GeoJSON.FeatureCollection;
  headPoint: [number, number];
  currentTimeMs: number;
  traveledKm: number;
  progress: number;
  currentMode: TransportMode;
  currentAreaLabel: string;
  reachedStopCodes: Set<string>;
}

function getCinemaColors(mode: TransportMode): { core: string; glow: string } {
  switch (mode) {
    case 'flight':
      return { core: '#7dd3fc', glow: '#38bdf8' };
    case 'train':
      return { core: '#60a5fa', glow: '#3b82f6' };
    case 'car':
      return { core: '#fcd34d', glow: '#f59e0b' };
    case 'ferry':
      return { core: '#67e8f9', glow: '#06b6d4' };
    case 'bus':
      return { core: '#c4b5fd', glow: '#8b5cf6' };
    default:
      return { core: '#5eead4', glow: '#14b8a6' };
  }
}

/**
 * Generates a smooth curved quadratic Bezier arc between two coordinates
 * (used for flights and long-distance air/sea crossings).
 */
export function buildCurvedArc(start: LatLng, end: LatLng, steps = 48): [number, number][] {
  const dx = end.lng - start.lng;
  const dy = end.lat - start.lat;
  const dist = Math.hypot(dx, dy);
  if (dist < 0.04) {
    return [
      [start.lng, start.lat],
      [end.lng, end.lat],
    ];
  }

  const midLng = (start.lng + end.lng) / 2;
  const midLat = (start.lat + end.lat) / 2;
  const lift = Math.min(dist * 0.22, 4.5);
  let perpLng = -dy / dist;
  let perpLat = dx / dist;
  if (perpLat < 0) {
    perpLng = -perpLng;
    perpLat = -perpLat;
  }
  const ctrlLng = midLng + perpLng * lift;
  const ctrlLat = midLat + perpLat * lift;

  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const inv = 1 - t;
    const lng = inv * inv * start.lng + 2 * inv * t * ctrlLng + t * t * end.lng;
    const lat = inv * inv * start.lat + 2 * inv * t * ctrlLat + t * t * end.lat;
    coords.push([lng, lat]);
  }
  return coords;
}

/**
 * Builds an accurate geodesic circle GeoJSON around homeBase for the active outing threshold (10/30/50/100km).
 */
export function buildDistanceCircleGeoJson(
  center: LatLng,
  radiusKm: number,
  steps = 72
): GeoJSON.FeatureCollection {
  const earthRadiusKm = 6371;
  const latRad = (center.lat * Math.PI) / 180;
  const lngRad = (center.lng * Math.PI) / 180;
  const angDist = radiusKm / earthRadiusKm;

  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const bearing = (i / steps) * 2 * Math.PI;
    const sinLat =
      Math.sin(latRad) * Math.cos(angDist) +
      Math.cos(latRad) * Math.sin(angDist) * Math.cos(bearing);
    const ptLat = Math.asin(Math.max(-1, Math.min(1, sinLat)));
    const ptLng =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angDist) * Math.cos(latRad),
        Math.cos(angDist) - Math.sin(latRad) * Math.sin(ptLat)
      );
    ring.push([(ptLng * 180) / Math.PI, (ptLat * 180) / Math.PI]);
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { radiusKm },
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      },
    ],
  };
}

function dedupeCoords(coords: [number, number][], minGapDeg = 0.0008): [number, number][] {
  const out: [number, number][] = [];
  for (const pt of coords) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= minGapDeg) {
      out.push(pt);
    }
  }
  if (coords.length >= 2) {
    const last = coords[coords.length - 1];
    const tail = out[out.length - 1];
    if (tail && Math.hypot(last[0] - tail[0], last[1] - tail[1]) > 1e-6) {
      out.push(last);
    }
  }
  return out;
}

/**
 * Applies centripetal Catmull-Rom spline smoothing to remove jerky GPS corners
 * and produce a fluid, cinema-grade path.
 */
export function smoothPolylineCatmullRom(
  input: [number, number][],
  subdivisionsPerSeg = 8,
  maxControlPoints = 60
): [number, number][] {
  const pts = dedupeCoords(input, 0.001);
  if (pts.length <= 2) {
    if (pts.length < 2) return pts;
    // Subdivide straight segment slightly with gentle curve feel for ultra-smooth sampling
    const out: [number, number][] = [];
    const steps = Math.max(6, subdivisionsPerSeg);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      out.push([
        pts[0][0] + (pts[1][0] - pts[0][0]) * t,
        pts[0][1] + (pts[1][1] - pts[0][1]) * t,
      ]);
    }
    return out;
  }

  // Cap control points if huge GPS path to keep smoothing crisp and fast
  let ctrl = pts;
  if (ctrl.length > maxControlPoints) {
    const step = (ctrl.length - 1) / (maxControlPoints - 1);
    const sampled: [number, number][] = [];
    for (let i = 0; i < maxControlPoints; i++) {
      sampled.push(ctrl[Math.min(ctrl.length - 1, Math.round(i * step))]);
    }
    ctrl = sampled;
  }

  const out: [number, number][] = [ctrl[0]];
  const alpha = 0.5; // centripetal Catmull-Rom prevents overshoots/loops

  for (let i = 0; i < ctrl.length - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)];
    const p1 = ctrl[i];
    const p2 = ctrl[i + 1];
    const p3 = ctrl[Math.min(ctrl.length - 1, i + 2)];

    const d01 = Math.max(1e-5, Math.hypot(p1[0] - p0[0], p1[1] - p0[1]));
    const d12 = Math.max(1e-5, Math.hypot(p2[0] - p1[0], p2[1] - p1[1]));
    const d23 = Math.max(1e-5, Math.hypot(p3[0] - p2[0], p3[1] - p2[1]));

    const t0 = 0;
    const t1 = t0 + Math.pow(d01, alpha);
    const t2 = t1 + Math.pow(d12, alpha);
    const t3 = t2 + Math.pow(d23, alpha);

    for (let s = 1; s <= subdivisionsPerSeg; s++) {
      const t = t1 + ((t2 - t1) * s) / subdivisionsPerSeg;
      const lerpPt = (
        a: [number, number],
        b: [number, number],
        ta: number,
        tb: number
      ): [number, number] => {
        const denom = Math.max(1e-6, tb - ta);
        const w1 = (tb - t) / denom;
        const w2 = (t - ta) / denom;
        return [a[0] * w1 + b[0] * w2, a[1] * w1 + b[1] * w2];
      };

      const a1 = lerpPt(p0, p1, t0, t1);
      const a2 = lerpPt(p1, p2, t1, t2);
      const a3 = lerpPt(p2, p3, t2, t3);
      const b1 = lerpPt(a1, a2, t0, t2);
      const b2 = lerpPt(a2, a3, t1, t3);
      const c = lerpPt(b1, b2, t1, t2);
      out.push(c);
    }
  }

  return out;
}

interface RawLeg {
  coords: [number, number][];
  startMs: number;
  endMs: number;
  mode: TransportMode;
  outingTitle: string;
  tripIndex?: number;
}

interface TimedWaypoint {
  lat: number;
  lng: number;
  timeMs?: number;
}

/**
 * Removes sharp GPS U-turn / ping-pong spikes (e.g., cell-tower snapbacks during ferry signal loss).
 */
function removeBacktrackSpikes(pts: [number, number][]): [number, number][] {
  if (pts.length <= 2) return pts;
  let curr = pts;
  for (let pass = 0; pass < 3; pass++) {
    const next: [number, number][] = [curr[0]];
    let removedAny = false;
    for (let i = 1; i < curr.length - 1; i++) {
      const a = next[next.length - 1];
      const b = curr[i];
      const c = curr[i + 1];

      const v1x = b[0] - a[0];
      const v1y = b[1] - a[1];
      const v2x = c[0] - b[0];
      const v2y = c[1] - b[1];
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 1e-6 || l2 < 1e-6) {
        removedAny = true;
        continue;
      }

      const cosAngle = (v1x * v2x + v1y * v2y) / (l1 * l2);
      const ac = Math.hypot(c[0] - a[0], c[1] - a[1]);
      // Sharp reversal (> ~110 deg) where A->C is shorter than the detour leg -> GPS bounce spike!
      if (cosAngle < -0.34 && ac < Math.max(l1, l2) * 0.9) {
        removedAny = true;
        continue;
      }
      next.push(b);
    }
    next.push(curr[curr.length - 1]);
    curr = next;
    if (!removedAny) break;
  }
  return curr;
}

/**
 * Sanitizes intermediate GPS/timelinePath waypoints for a travel leg:
 * - Rejects impossible speed teleports & off-corridor cell-tower jumps
 * - Enforces monotonic forward progress on ferry crossings (eliminating offshore back-and-forth jitter)
 * - Strips hairpin U-turn GPS spikes
 */
export function sanitizeLegWaypoints(
  start: LatLng,
  intermediates: TimedWaypoint[],
  end: LatLng,
  mode: TransportMode
): [number, number][] {
  const directKm = haversineKm(start, end);
  if (intermediates.length === 0 || directKm < 0.3) {
    return [
      [start.lng, start.lat],
      [end.lng, end.lat],
    ];
  }

  const isFerry = mode === 'ferry';
  const maxSpeedKmh = isFerry ? 85 : mode === 'train' ? 360 : mode === 'car' || mode === 'bus' ? 190 : 260;
  const maxCorridorKm = isFerry
    ? Math.max(directKm * 1.65, directKm + 45)
    : Math.max(directKm * 2.15, directKm + 80);

  const dx = end.lng - start.lng;
  const dy = end.lat - start.lat;
  const normSq = Math.max(1e-10, dx * dx + dy * dy);

  const accepted: [number, number][] = [[start.lng, start.lat]];
  let lastPt: TimedWaypoint = { lat: start.lat, lng: start.lng };
  let maxProj = 0;
  let lastDistToEnd = directKm;

  for (const pt of intermediates) {
    const dStart = haversineKm(start, pt);
    const dEnd = haversineKm(pt, end);

    // 1. Corridor check: discard wild offshore/cell-tower outliers
    if (dStart + dEnd > maxCorridorKm) continue;

    // 2. Speed teleport check when timestamps exist
    if (pt.timeMs !== undefined && lastPt.timeMs !== undefined) {
      const dtHours = (pt.timeMs - lastPt.timeMs) / 3_600_000;
      if (dtHours > 0) {
        const stepKm = haversineKm(lastPt, pt);
        if (stepKm > 2 && stepKm / dtHours > maxSpeedKmh) continue;
      }
    }

    // 3. Monotonic forward progress on ferry crossings (and long non-walk legs)
    const proj = ((pt.lng - start.lng) * dx + (pt.lat - start.lat) * dy) / normSq;
    if (isFerry) {
      if (proj < -0.04 || proj > 1.04) continue;
      // Reject backward snapbacks along the crossing axis
      if (proj < maxProj - 0.025) continue;
      // Reject points moving noticeably away from destination port
      if (dEnd > lastDistToEnd + Math.max(2.5, directKm * 0.045)) continue;
      maxProj = Math.max(maxProj, proj);
      lastDistToEnd = Math.min(lastDistToEnd, dEnd);
    } else if (directKm >= 20 && mode !== 'walk') {
      if (proj < -0.15 || proj > 1.15) continue;
      if (proj < maxProj - 0.12) continue;
      maxProj = Math.max(maxProj, proj);
    }

    accepted.push([pt.lng, pt.lat]);
    lastPt = pt;
  }

  accepted.push([end.lng, end.lat]);
  return removeBacktrackSpikes(accepted);
}

/**
 * Deduplicates overlapping activities and filters out short signal-loss bounce segments
 * that occur inside or right next to a ferry crossing.
 */
function dedupeAndCleanActivities(activities: ActivityRecord[]): ActivityRecord[] {
  const sorted = [...activities].sort(
    (a, b) => a.startMs - b.startMs || (b.endMs - b.startMs) - (a.endMs - a.startMs)
  );

  // 1. Drop shorter activities fully contained inside a longer activity (e.g. stray signal reconnects mid-ferry)
  const nonNested: ActivityRecord[] = [];
  for (const act of sorted) {
    const prev = nonNested[nonNested.length - 1];
    if (prev && act.startMs >= prev.startMs - 120_000 && act.endMs <= prev.endMs + 120_000) {
      continue;
    }
    nonNested.push(act);
  }

  // 2. Drop brief ferry/transit ping-pong bounce segments (A->B followed by brief B->A->B glitch)
  const cleaned: ActivityRecord[] = [];
  for (let i = 0; i < nonNested.length; i++) {
    const curr = nonNested[i];
    const prev = cleaned[cleaned.length - 1];
    const next = nonNested[i + 1];

    if (
      prev?.start &&
      prev?.end &&
      curr.start &&
      curr.end &&
      next?.end &&
      (prev.mode === 'ferry' || curr.mode === 'ferry' || next.mode === 'ferry')
    ) {
      const prevDist = haversineKm(prev.start, prev.end);
      const currBackToPrevStart = haversineKm(prev.start, curr.end);
      const nextForwardDist = haversineKm(prev.start, next.end);
      // Current segment bounced backward toward prev.start before next continues further forward
      if (
        prevDist > 5 &&
        curr.durationMin < 45 &&
        currBackToPrevStart < prevDist * 0.72 &&
        nextForwardDist > prevDist * 1.05
      ) {
        continue;
      }
    }

    cleaned.push(curr);
  }

  return cleaned;
}

/**
 * Extracts smoothed chronological raw legs for a single outing.
 */
function extractRawLegsForTrip(
  trip: DetectedTrip,
  homeBase: HomeBaseInfo | null,
  compactMode = false
): RawLeg[] {
  const allPathPoints: PathPoint[] = [];
  for (const seg of trip.paths) {
    for (const pt of seg.points) {
      allPathPoints.push(pt);
    }
  }
  allPathPoints.sort((a, b) => a.timeMs - b.timeMs);

  const subDiv = compactMode ? 3 : 8;
  const maxCtrl = compactMode ? 20 : 60;
  const arcSteps = compactMode ? 26 : 52;
  const minLegKm = compactMode ? 0.3 : 0.15;

  const buildBridgeLeg = (
    from: LatLng,
    to: LatLng,
    startMs: number,
    endMs: number,
    fallbackMode?: TransportMode
  ): RawLeg | null => {
    const km = haversineKm(from, to);
    if (km < minLegKm) return null;
    const isFlight = km > 450;
    const mode: TransportMode = isFlight
      ? 'flight'
      : fallbackMode ?? (km < 2.5 ? 'walk' : 'car');
    return {
      coords: isFlight
        ? buildCurvedArc(from, to, arcSteps)
        : smoothPolylineCatmullRom(
            [
              [from.lng, from.lat],
              [to.lng, to.lat],
            ],
            subDiv,
            maxCtrl
          ),
      startMs,
      endMs: Math.max(endMs, startMs + 60_000),
      mode,
      outingTitle: trip.title,
    };
  };

  let rawLegs: RawLeg[] = [];
  const sortedActs = dedupeAndCleanActivities(trip.activities);

  for (const act of sortedActs) {
    if (!act.start || !act.end) continue;
    const directKm = haversineKm(act.start, act.end);
    if (directKm < minLegKm && (!act.waypoints || act.waypoints.length < 2)) continue;

    let coords: [number, number][];
    if (act.mode === 'flight') {
      coords = buildCurvedArc(act.start, act.end, arcSteps);
    } else if (act.waypoints && act.waypoints.length >= 2) {
      const sanitized = sanitizeLegWaypoints(act.start, act.waypoints, act.end, act.mode);
      coords = smoothPolylineCatmullRom(sanitized, subDiv, maxCtrl);
    } else {
      const matching = allPathPoints.filter(
        (p) => p.timeMs >= act.startMs - 5 * 60_000 && p.timeMs <= act.endMs + 5 * 60_000
      );
      if (matching.length >= 2) {
        const sanitized = sanitizeLegWaypoints(act.start, matching, act.end, act.mode);
        coords = smoothPolylineCatmullRom(sanitized, subDiv, maxCtrl);
      } else if (directKm > 350 && act.mode === 'other') {
        coords = buildCurvedArc(act.start, act.end, Math.min(arcSteps, 44));
      } else {
        coords = smoothPolylineCatmullRom(
          [
            [act.start.lng, act.start.lat],
            [act.end.lng, act.end.lat],
          ],
          subDiv,
          maxCtrl
        );
      }
    }

    if (coords.length >= 2) {
      rawLegs.push({
        coords,
        startMs: act.startMs,
        endMs: Math.max(act.endMs, act.startMs + 60_000),
        mode: act.mode,
        outingTitle: trip.title,
      });
    }
  }

  // Fallback for visits-only exports
  const sortedVisits = [...trip.visits].sort((a, b) => a.startMs - b.startMs);
  if (rawLegs.length === 0) {
    const seq: Array<{ lat: number; lng: number; timeMs: number }> = [];
    if (homeBase) {
      seq.push({ lat: homeBase.lat, lng: homeBase.lng, timeMs: trip.startMs - 3_600_000 });
    }
    for (const v of sortedVisits) {
      seq.push({ lat: v.lat, lng: v.lng, timeMs: v.startMs });
    }
    if (homeBase) {
      seq.push({ lat: homeBase.lat, lng: homeBase.lng, timeMs: trip.endMs + 3_600_000 });
    }

    for (let i = 0; i < seq.length - 1; i++) {
      const a = seq[i];
      const b = seq[i + 1];
      const leg = buildBridgeLeg(a, b, a.timeMs, b.timeMs);
      if (leg) rawLegs.push(leg);
    }
  } else {
    // Ensure EVERY stayed visit in trip.visits is reached by the route line even when
    // Google Timeline omitted local transit/walk activities between itinerary spots!
    const isVisitCovered = (v: LatLng & { startMs: number; endMs: number }, legs: RawLeg[]) => {
      const winStart = v.startMs - 45 * 60_000;
      const winEnd = v.endMs + 45 * 60_000;
      for (const leg of legs) {
        if (leg.endMs < winStart || leg.startMs > winEnd) continue;
        for (let i = 0; i < leg.coords.length; i++) {
          const [lng, lat] = leg.coords[i];
          if (haversineKm(v, { lat, lng }) <= 0.45) return true;
        }
      }
      return false;
    };

    const uncovered = sortedVisits.filter((v) => !isVisitCovered(v, rawLegs));
    if (uncovered.length > 0) {
      const beforeFirst: typeof sortedVisits = [];
      const betweenBuckets: Array<typeof sortedVisits> = Array.from(
        { length: Math.max(0, rawLegs.length - 1) },
        () => []
      );
      const afterLast: typeof sortedVisits = [];
      const firstStartMs = rawLegs[0].startMs;
      const lastEndMs = rawLegs[rawLegs.length - 1].endMs;

      for (const v of uncovered) {
        const midMs = (v.startMs + v.endMs) * 0.5;
        if (v.endMs <= firstStartMs + 15 * 60_000 || midMs < firstStartMs) {
          beforeFirst.push(v);
          continue;
        }
        if (v.startMs >= lastEndMs - 15 * 60_000 || midMs > lastEndMs) {
          afterLast.push(v);
          continue;
        }
        let placed = false;
        for (let i = 0; i < rawLegs.length - 1; i++) {
          if (
            midMs >= rawLegs[i].endMs - 15 * 60_000 &&
            midMs <= rawLegs[i + 1].startMs + 15 * 60_000
          ) {
            betweenBuckets[i].push(v);
            placed = true;
            break;
          }
        }
        if (!placed && rawLegs.length > 1) {
          // Find nearest chronological boundary between consecutive legs
          let bestIdx = 0;
          let bestGap = Infinity;
          for (let i = 0; i < rawLegs.length - 1; i++) {
            const boundaryMs = (rawLegs[i].endMs + rawLegs[i + 1].startMs) * 0.5;
            const gap = Math.abs(midMs - boundaryMs);
            if (gap < bestGap) {
              bestGap = gap;
              bestIdx = i;
            }
          }
          betweenBuckets[bestIdx].push(v);
        } else if (!placed) {
          afterLast.push(v);
        }
      }

      const withVisits: RawLeg[] = [];
      // 1. Prepend early uncovered visits before the first activity
      if (beforeFirst.length > 0) {
        const firstCoord = rawLegs[0].coords[0];
        const firstDest: LatLng = { lat: firstCoord[1], lng: firstCoord[0] };
        for (let i = 0; i < beforeFirst.length; i++) {
          const curr = beforeFirst[i];
          const nextPt: LatLng = i + 1 < beforeFirst.length ? beforeFirst[i + 1] : firstDest;
          const nextMs = i + 1 < beforeFirst.length ? beforeFirst[i + 1].startMs : rawLegs[0].startMs;
          const leg = buildBridgeLeg(curr, nextPt, curr.endMs, nextMs);
          if (leg) withVisits.push(leg);
        }
      }

      // 2. Interleave existing legs with any uncovered visits occurring in gaps between them
      for (let i = 0; i < rawLegs.length; i++) {
        withVisits.push(rawLegs[i]);
        const bucket = betweenBuckets[i];
        if (bucket && bucket.length > 0) {
          const prevEnd = rawLegs[i].coords[rawLegs[i].coords.length - 1];
          const nextStart = rawLegs[i + 1].coords[0];
          let cursorPt: LatLng = { lat: prevEnd[1], lng: prevEnd[0] };
          let cursorMs = rawLegs[i].endMs;

          for (const v of bucket) {
            const toVisit = buildBridgeLeg(cursorPt, v, cursorMs, v.startMs);
            if (toVisit) withVisits.push(toVisit);
            cursorPt = { lat: v.lat, lng: v.lng };
            cursorMs = Math.max(v.endMs, cursorMs + 60_000);
          }
          const toNext = buildBridgeLeg(
            cursorPt,
            { lat: nextStart[1], lng: nextStart[0] },
            cursorMs,
            rawLegs[i + 1].startMs
          );
          if (toNext) withVisits.push(toNext);
        }
      }

      // 3. Append late uncovered visits after the last activity
      if (afterLast.length > 0) {
        const lastLeg = withVisits[withVisits.length - 1];
        const lastCoord = lastLeg.coords[lastLeg.coords.length - 1];
        let cursorPt: LatLng = { lat: lastCoord[1], lng: lastCoord[0] };
        let cursorMs = lastLeg.endMs;
        for (const v of afterLast) {
          const toVisit = buildBridgeLeg(cursorPt, v, cursorMs, v.startMs);
          if (toVisit) withVisits.push(toVisit);
          cursorPt = { lat: v.lat, lng: v.lng };
          cursorMs = Math.max(v.endMs, cursorMs + 60_000);
        }
      }

      rawLegs = withVisits;
    }

    if (homeBase && rawLegs.length > 0) {
      const firstPt = rawLegs[0].coords[0];
      const distStart = haversineKm(homeBase, { lat: firstPt[1], lng: firstPt[0] });
      if (distStart >= 2 && distStart <= 800) {
        const isFlight = distStart > 450;
        rawLegs.unshift({
          coords: isFlight
            ? buildCurvedArc(homeBase, { lat: firstPt[1], lng: firstPt[0] }, 44)
            : smoothPolylineCatmullRom([
                [homeBase.lng, homeBase.lat],
                [firstPt[0], firstPt[1]],
              ]),
          startMs: rawLegs[0].startMs - 30 * 60_000,
          endMs: rawLegs[0].startMs,
          mode: isFlight ? 'flight' : 'train',
          outingTitle: trip.title,
        });
      }

      const lastLeg = rawLegs[rawLegs.length - 1];
      const lastPt = lastLeg.coords[lastLeg.coords.length - 1];
      const distEnd = haversineKm(homeBase, { lat: lastPt[1], lng: lastPt[0] });
      if (distEnd >= 2 && distEnd <= 800) {
        const isFlight = distEnd > 450;
        rawLegs.push({
          coords: isFlight
            ? buildCurvedArc({ lat: lastPt[1], lng: lastPt[0] }, homeBase, 44)
            : smoothPolylineCatmullRom([
                [lastPt[0], lastPt[1]],
                [homeBase.lng, homeBase.lat],
              ]),
          startMs: lastLeg.endMs,
          endMs: lastLeg.endMs + 30 * 60_000,
          mode: isFlight ? 'flight' : 'train',
          outingTitle: trip.title,
        });
      }
    }
  }

  // Smoothly stitch gaps between legs so the light orb never jumps abruptly
  const stitchGapThresholdKm = compactMode ? 1.2 : 0.45;
  const stitched: RawLeg[] = [];
  for (const leg of rawLegs) {
    const prev = stitched[stitched.length - 1];
    if (prev) {
      const prevEnd = prev.coords[prev.coords.length - 1];
      const nextStart = leg.coords[0];
      const gapKm = haversineKm(
        { lat: prevEnd[1], lng: prevEnd[0] },
        { lat: nextStart[1], lng: nextStart[0] }
      );
      if (gapKm >= stitchGapThresholdKm) {
        const isFlight = gapKm > 450;
        stitched.push({
          coords: isFlight
            ? buildCurvedArc(
                { lat: prevEnd[1], lng: prevEnd[0] },
                { lat: nextStart[1], lng: nextStart[0] },
                44
              )
            : smoothPolylineCatmullRom([prevEnd, nextStart]),
          startMs: prev.endMs,
          endMs: Math.max(leg.startMs, prev.endMs + 60_000),
          mode: isFlight ? 'flight' : leg.mode,
          outingTitle: trip.title,
        });
      }
    }
    stitched.push(leg);
  }

  if (stitched.length === 0) {
    const c = trip.center;
    stitched.push({
      coords: [
        [c.lng, c.lat],
        [c.lng + 0.001, c.lat + 0.001],
      ],
      startMs: trip.startMs,
      endMs: trip.endMs,
      mode: 'other',
      outingTitle: trip.title,
    });
  }

  return stitched;
}

/**
 * Finds the exact point on segment A -> B that crosses `radiusKm` from `center`
 * using 10-step binary search (~1m accuracy).
 */
function findCircleCrossingPoint(
  a: [number, number],
  b: [number, number],
  center: LatLng,
  radiusKm: number
): [number, number] {
  const aInside = haversineKm(center, { lat: a[1], lng: a[0] }) < radiusKm;
  let lo = 0;
  let hi = 1;
  for (let iter = 0; iter < 10; iter++) {
    const mid = (lo + hi) * 0.5;
    const lng = a[0] + (b[0] - a[0]) * mid;
    const lat = a[1] + (b[1] - a[1]) * mid;
    const midInside = haversineKm(center, { lat, lng }) < radiusKm;
    if (midInside === aInside) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const t = aInside ? hi : lo;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/**
 * Clips a polyline so that every vertex inside `radiusKm` of `center` is hidden,
 * cleanly splitting into outside sub-polylines starting/ending right on the circle boundary.
 */
export function clipPolylineOutsideRadius(
  coords: [number, number][],
  center: LatLng,
  radiusKm: number
): [number, number][][] {
  if (coords.length < 2 || radiusKm <= 0) {
    return coords.length >= 2 ? [coords] : [];
  }

  const segments: [number, number][][] = [];
  let current: [number, number][] = [];

  const isInside = (pt: [number, number]) =>
    haversineKm(center, { lat: pt[1], lng: pt[0] }) < radiusKm;

  let prevPt = coords[0];
  let prevIn = isInside(prevPt);
  if (!prevIn) {
    current.push(prevPt);
  }

  for (let i = 1; i < coords.length; i++) {
    const pt = coords[i];
    const currIn = isInside(pt);

    if (!prevIn && !currIn) {
      current.push(pt);
    } else if (!prevIn && currIn) {
      const boundary = findCircleCrossingPoint(prevPt, pt, center, radiusKm);
      current.push(boundary);
      if (current.length >= 2) {
        segments.push(current);
      }
      current = [];
    } else if (prevIn && !currIn) {
      const boundary = findCircleCrossingPoint(prevPt, pt, center, radiusKm);
      current = [boundary, pt];
    }

    prevPt = pt;
    prevIn = currIn;
  }

  if (current.length >= 2) {
    segments.push(current);
  }

  return segments;
}

function clipRawLegsOutsideRadius(
  rawLegs: RawLeg[],
  homeBase: LatLng,
  radiusKm: number
): RawLeg[] {
  if (radiusKm <= 0) return rawLegs;

  const clipped: RawLeg[] = [];
  for (const leg of rawLegs) {
    const pieces = clipPolylineOutsideRadius(leg.coords, homeBase, radiusKm);
    if (pieces.length === 0) continue;
    if (pieces.length === 1) {
      clipped.push({ ...leg, coords: pieces[0] });
    } else {
      const spanMs = Math.max(60_000, leg.endMs - leg.startMs);
      for (let i = 0; i < pieces.length; i++) {
        const f0 = i / pieces.length;
        const f1 = (i + 1) / pieces.length;
        clipped.push({
          ...leg,
          coords: pieces[i],
          startMs: Math.round(leg.startMs + spanMs * f0),
          endMs: Math.round(leg.startMs + spanMs * f1),
        });
      }
    }
  }
  return clipped;
}

function matchesHiddenCinemaTarget(
  m: Pick<TripMunicipalitySummary, 'code' | 'municipalityCode' | 'center'> &
    Partial<Pick<TripMunicipalitySummary, 'placeNames' | 'stays'>>,
  hiddenLocations: ReadonlyArray<HiddenCinemaTarget>
): boolean {
  if (hiddenLocations.length === 0) return false;
  const muniCode = m.municipalityCode ?? m.code;
  for (const h of hiddenLocations) {
    if (h.kind === 'municipality' && h.code) {
      if (m.code === h.code || muniCode === h.code) return true;
    } else if (
      h.kind === 'spot' &&
      typeof h.lat === 'number' &&
      typeof h.lng === 'number' &&
      Number.isFinite(h.lat) &&
      Number.isFinite(h.lng)
    ) {
      const radiusKm =
        typeof h.radiusKm === 'number' && Number.isFinite(h.radiusKm) && h.radiusKm > 0
          ? h.radiusKm
          : 0.5;
      if (haversineKm({ lat: h.lat, lng: h.lng }, m.center) <= radiusKm + 0.05) {
        return true;
      }
      // Same-named spot recorded at slightly different coordinates in other outings
      const label = h.label?.trim();
      if (label) {
        const sameName = (n?: string) => {
          const t = n?.trim();
          return Boolean(t) && (label === t || label.startsWith(`${t}（`));
        };
        if (m.placeNames?.some(sameName)) return true;
        if (m.stays?.some((s) => sameName(s.placeName))) return true;
      }
    }
  }
  return false;
}

function computeHiddenLocationsSignature(hiddenLocations: ReadonlyArray<HiddenCinemaTarget>): string {
  if (hiddenLocations.length === 0) return '';
  let hash = 0;
  for (const h of hiddenLocations) {
    const str = `${h.id}:${h.kind}:${h.code ?? ''}:${h.lat?.toFixed(4) ?? ''}:${h.lng?.toFixed(4) ?? ''}:${h.radiusKm ?? ''}`;
    for (let i = 0; i < str.length; i++) {
      hash = (hash * 31 + str.charCodeAt(i)) | 0;
    }
  }
  return `-hid${hiddenLocations.length}x${(hash >>> 0).toString(36)}`;
}

function finalizeTrack(
  trackId: string,
  title: string,
  subtitle: string,
  isPeriodTrack: boolean,
  outingCount: number,
  rawLegs: RawLeg[],
  municipalities: TripMunicipalitySummary[],
  homeBase: HomeBaseInfo | null,
  maskHomeRadiusKm = 0,
  stopMunicipalities?: TripMunicipalitySummary[],
  hiddenLocations: ReadonlyArray<HiddenCinemaTarget> = [],
  tripTargetDistancesKm?: ReadonlyArray<number>,
  maskHomes?: ReadonlyArray<LatLng>
): AnimatedOutingTrack {
  const effectiveMaskHomes: ReadonlyArray<LatLng> =
    maskHomes && maskHomes.length > 0 ? maskHomes : homeBase ? [homeBase] : [];
  const maskActive = Boolean(effectiveMaskHomes.length > 0 && maskHomeRadiusKm > 0);
  let workingLegs = rawLegs;
  if (maskActive) {
    for (const mh of effectiveMaskHomes) {
      const clipped = clipRawLegsOutsideRadius(workingLegs, mh, maskHomeRadiusKm);
      if (clipped.length > 0) {
        workingLegs = clipped;
      }
    }
  }
  if (workingLegs.length === 0) {
    workingLegs = rawLegs;
  }

  // Clip legs around any user-hidden spot locations so private spots aren't pointed to by the beam
  for (const h of hiddenLocations) {
    if (
      h.kind === 'spot' &&
      typeof h.lat === 'number' &&
      typeof h.lng === 'number' &&
      Number.isFinite(h.lat) &&
      Number.isFinite(h.lng)
    ) {
      const radiusKm =
        typeof h.radiusKm === 'number' && Number.isFinite(h.radiusKm) && h.radiusKm > 0
          ? h.radiusKm
          : 0.5;
      const clipped = clipRawLegsOutsideRadius(workingLegs, { lat: h.lat, lng: h.lng }, radiusKm);
      if (clipped.length > 0) {
        workingLegs = clipped;
      }
    }
  }
  const effectiveLegs = workingLegs.length > 0 ? workingLegs : rawLegs;

  const isOutsideAllHomes = (pt: LatLng) =>
    effectiveMaskHomes.every((mh) => haversineKm(mh, pt) >= maskHomeRadiusKm - 0.05);

  const homeMaskedMunis = maskActive
    ? municipalities.filter((m) => isOutsideAllHomes(m.center))
    : municipalities;
  const baseMunis = homeMaskedMunis.length > 0 ? homeMaskedMunis : municipalities;
  const finalMunis =
    hiddenLocations.length > 0
      ? baseMunis.filter((m) => !matchesHiddenCinemaTarget(m, hiddenLocations))
      : baseMunis;

  const rawStopMunis =
    stopMunicipalities && stopMunicipalities.length > 0 ? stopMunicipalities : municipalities;
  const homeMaskedStops = maskActive
    ? rawStopMunis.filter((m) => isOutsideAllHomes(m.center))
    : rawStopMunis;
  const baseStopMunis = homeMaskedStops.length > 0 ? homeMaskedStops : rawStopMunis;
  const finalStopMunis =
    hiddenLocations.length > 0
      ? baseStopMunis.filter((m) => !matchesHiddenCinemaTarget(m, hiddenLocations))
      : baseStopMunis;

  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const extendBounds = (lng: number, lat: number) => {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  };

  if (homeBase && !maskActive) {
    extendBounds(homeBase.lng, homeBase.lat);
  }

  // First pass: measure geometric length of every leg and group by tripIndex
  const rawGeoLengths: number[] = [];
  const rawCumLengthsList: number[][] = [];
  const geoSumByTrip = new Map<number, number>();
  let totalRawGeoKm = 0;

  for (const raw of effectiveLegs) {
    const cumLengths: number[] = [0];
    let legLen = 0;
    for (let i = 0; i < raw.coords.length; i++) {
      const [lng, lat] = raw.coords[i];
      extendBounds(lng, lat);
      if (i > 0) {
        const [pLng, pLat] = raw.coords[i - 1];
        legLen += Math.max(0.05, haversineKm({ lat: pLat, lng: pLng }, { lat, lng }));
        cumLengths.push(legLen);
      }
    }
    rawGeoLengths.push(legLen);
    rawCumLengthsList.push(cumLengths);
    totalRawGeoKm += legLen;
    const tIdx = raw.tripIndex ?? 0;
    geoSumByTrip.set(tIdx, (geoSumByTrip.get(tIdx) ?? 0) + legLen);
  }

  // Compute exact distance scale per trip so animated traveledKm matches Summary & Outing Card totalMoveDistanceKm!
  const targetTotalKm =
    tripTargetDistancesKm && tripTargetDistancesKm.length > 0
      ? tripTargetDistancesKm.reduce((sum, d) => sum + (d > 0 ? d : 0), 0)
      : 0;

  const legScales: number[] = effectiveLegs.map((raw, idx) => {
    if (!tripTargetDistancesKm || targetTotalKm <= 0) return 1;
    const tIdx = raw.tripIndex ?? 0;
    const tripTarget = tripTargetDistancesKm[tIdx] ?? 0;
    const tripGeo = geoSumByTrip.get(tIdx) ?? 0;
    if (tripTarget > 0 && tripGeo > 0) {
      return tripTarget / tripGeo;
    }
    return rawGeoLengths[idx] > 0 && totalRawGeoKm > 0 ? targetTotalKm / totalRawGeoKm : 1;
  });

  // Normalize global scale slightly if any trip had all legs clipped out by privacy masks
  if (targetTotalKm > 0) {
    let scaledSum = 0;
    for (let i = 0; i < rawGeoLengths.length; i++) {
      scaledSum += rawGeoLengths[i] * legScales[i];
    }
    if (scaledSum > 0 && Math.abs(scaledSum - targetTotalKm) > 1e-6) {
      const globalAdj = targetTotalKm / scaledSum;
      for (let i = 0; i < legScales.length; i++) {
        legScales[i] *= globalAdj;
      }
    }
  }

  let totalLengthKm = 0;
  const legs: TrackLeg[] = [];
  for (let idx = 0; idx < effectiveLegs.length; idx++) {
    const raw = effectiveLegs[idx];
    const scale = legScales[idx];
    const cumLengths =
      scale === 1 ? rawCumLengthsList[idx] : rawCumLengthsList[idx].map((d) => d * scale);
    const legLen = rawGeoLengths[idx] * scale;

    const startCumKm = totalLengthKm;
    totalLengthKm += legLen;
    const palette = getCinemaColors(raw.mode);

    legs.push({
      coords: raw.coords,
      cumLengths,
      legLengthKm: legLen,
      startCumKm,
      endCumKm: totalLengthKm,
      startMs: raw.startMs,
      endMs: raw.endMs,
      mode: raw.mode,
      color: palette.core,
      glowColor: palette.glow,
      isFlight: raw.mode === 'flight',
      outingTitle: raw.outingTitle,
    });
  }

  // Determine top-7 persistent stops ranked by distance from home and stay duration
  const persistentCodes = selectPersistentCinemaStopCodes(
    finalStopMunis,
    homeBase,
    MAX_PERSISTENT_CINEMA_STOPS
  );
  let refCenter: LatLng | null = homeBase;
  if (!refCenter && finalStopMunis.length > 0) {
    let latSum = 0;
    let lngSum = 0;
    for (const s of finalStopMunis) {
      latSum += s.center.lat;
      lngSum += s.center.lng;
    }
    refCenter = { lat: latSum / finalStopMunis.length, lng: lngSum / finalStopMunis.length };
  }

  const stops: TrackStop[] = finalStopMunis.map((m) =>
    buildStopFromMuni(
      m,
      legs,
      totalLengthKm,
      extendBounds,
      refCenter ? haversineKm(refCenter, m.center) : 0,
      persistentCodes.has(m.code)
    )
  );

  const privacySuffix = maskActive ? `-priv${Math.round(maskHomeRadiusKm)}` : '';
  const hiddenSig = computeHiddenLocationsSignature(hiddenLocations);
  const placeSig = computePlaceNamesSignature(stops);

  return {
    trackId: `${trackId}${privacySuffix}${hiddenSig}${placeSig}`,
    title,
    subtitle,
    isPeriodTrack,
    outingCount,
    legs,
    stops,
    municipalities: finalMunis,
    totalLengthKm,
    bounds: [
      [minLng, minLat],
      [maxLng, maxLat],
    ],
    startMs: legs[0].startMs,
    endMs: legs[legs.length - 1].endMs,
  };
}

function collectRankedPlaceNames(m: TripMunicipalitySummary): string[] {
  const durMap = new Map<string, number>();
  for (const s of m.stays) {
    const name = s.placeName?.trim();
    if (!name) continue;
    durMap.set(name, (durMap.get(name) ?? 0) + Math.max(1, s.durationMin));
  }
  if (durMap.size > 0) {
    return Array.from(durMap.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);
  }
  if (m.placeNames && m.placeNames.length > 0) {
    return Array.from(new Set(m.placeNames.map((n) => n.trim()).filter(Boolean)));
  }
  return [];
}

function formatStopBubbleLabel(
  primaryPlaceName: string | undefined,
  fallbackMunicipality: string
): string {
  if (!primaryPlaceName) return fallbackMunicipality;
  const trimmed = primaryPlaceName.trim();
  if (!trimmed) return fallbackMunicipality;
  return trimmed.length > 13 ? `${trimmed.slice(0, 12)}…` : trimmed;
}

function computePlaceNamesSignature(stops: TrackStop[]): string {
  let hash = 0;
  let hasAny = false;
  for (const s of stops) {
    if (!s.primaryPlaceName) continue;
    hasAny = true;
    const str = `${s.code}:${s.primaryPlaceName}`;
    for (let i = 0; i < str.length; i++) {
      hash = (hash * 31 + str.charCodeAt(i)) | 0;
    }
  }
  return hasAny ? `-pn${(hash >>> 0).toString(36)}` : '';
}

function computeStopReachCumKm(
  center: LatLng,
  sortedStays: TripMunicipalitySummary['stays'],
  legs: TrackLeg[],
  totalLengthKm: number
): number {
  if (legs.length === 0 || totalLengthKm <= 0) return 0;

  const primaryStay = sortedStays[0];
  let bestScore = Infinity;
  let bestCumKm = totalLengthKm * 0.5;
  let bestPureDist = Infinity;
  let bestPureCumKm = totalLengthKm * 0.5;

  for (const leg of legs) {
    const legSpanMs = Math.max(1, leg.endMs - leg.startMs);
    const legLen = Math.max(1e-6, leg.legLengthKm);

    for (let i = 0; i < leg.coords.length; i++) {
      const [lng, lat] = leg.coords[i];
      const distKm = haversineKm(center, { lat, lng });
      const cumKm = leg.startCumKm + leg.cumLengths[i];

      if (distKm < bestPureDist) {
        bestPureDist = distKm;
        bestPureCumKm = cumKm;
      }

      if (primaryStay) {
        const frac = leg.cumLengths[i] / legLen;
        const ptMs = leg.startMs + legSpanMs * frac;
        const graceMs = 20 * 60_000;
        let timeGapHours = 0;
        if (ptMs < primaryStay.startMs - graceMs) {
          timeGapHours = (primaryStay.startMs - graceMs - ptMs) / 3_600_000;
        } else if (ptMs > primaryStay.endMs + graceMs) {
          timeGapHours = (ptMs - (primaryStay.endMs + graceMs)) / 3_600_000;
        }
        const score = distKm + timeGapHours * 18;
        if (score < bestScore) {
          bestScore = score;
          bestCumKm = cumKm;
        }
      }
    }
  }

  if (primaryStay && bestScore < bestPureDist + 60) {
    return bestCumKm;
  }
  return bestPureCumKm;
}

function buildStopFromMuni(
  m: TripMunicipalitySummary,
  legs: TrackLeg[],
  totalLengthKm: number,
  extendBounds: (lng: number, lat: number) => void,
  distanceFromHomeKm: number,
  isPersistent: boolean
): TrackStop {
  extendBounds(m.center.lng, m.center.lat);
  if (m.isDomestic) {
    const muniBounds = getMunicipalityBounds(m.municipalityCode ?? m.code);
    if (muniBounds) {
      extendBounds(muniBounds[0][0], muniBounds[0][1]);
      extendBounds(muniBounds[1][0], muniBounds[1][1]);
    }
  }

  const sortedStays = [...m.stays].sort((a, b) => a.startMs - b.startMs);
  const bestCumKm = computeStopReachCumKm(m.center, sortedStays, legs, totalLengthKm);

  const placeNames = collectRankedPlaceNames(m);
  const primaryPlaceName = placeNames[0];

  return {
    code: m.code,
    ...(m.municipalityCode ? { municipalityCode: m.municipalityCode } : {}),
    fullLabel: m.fullLabel,
    shortLabel: formatStopBubbleLabel(primaryPlaceName, m.municipality),
    ...(primaryPlaceName ? { primaryPlaceName } : {}),
    ...(placeNames.length > 0 ? { placeNames } : {}),
    durationMin: m.durationMin,
    visitCount: m.visitCount,
    center: m.center,
    isDomestic: m.isDomestic,
    isOvernight: m.isOvernight,
    stays: sortedStays,
    reachProgress: totalLengthKm > 0 ? Math.min(1, Math.max(0, bestCumKm / totalLengthKm)) : 0.5,
    distanceFromHomeKm,
    isPersistent,
  };
}

/**
 * Builds a smooth, spline-interpolated route track for a single selected outing.
 */
export function buildOutingRouteTrack(
  trip: DetectedTrip,
  homeBase: HomeBaseInfo | null,
  maskHomeRadiusKm = 0,
  hiddenLocations: ReadonlyArray<HiddenCinemaTarget> = [],
  homeHistory?: ReadonlyArray<DatedHomeBase>
): AnimatedOutingTrack {
  const tripHome = resolveHomeBaseForDate(trip.startDate, homeBase, homeHistory);
  const rawLegs = extractRawLegsForTrip(trip, tripHome).map((leg) => ({ ...leg, tripIndex: 0 }));
  const stopTargets =
    trip.stopSpots && trip.stopSpots.length > 0
      ? trip.stopSpots
      : trip.stopMunicipalities ?? trip.municipalities;
  const maskHomes = collectActiveHomeBases(tripHome, homeHistory);
  return finalizeTrack(
    trip.id,
    trip.title,
    formatDateRangeJP(trip.startDate, trip.endDate),
    false,
    1,
    rawLegs,
    trip.municipalities,
    tripHome,
    maskHomeRadiusKm,
    stopTargets,
    hiddenLocations,
    [trip.totalMoveDistanceKm],
    maskHomes
  );
}

/**
 * Builds a single continuous chronological trajectory across ALL outings in a year / month / full period!
 */
export function buildPeriodOutingTrack(
  trips: DetectedTrip[],
  homeBase: HomeBaseInfo | null,
  periodTitle: string,
  maskHomeRadiusKm = 0,
  hiddenLocations: ReadonlyArray<HiddenCinemaTarget> = [],
  homeHistory?: ReadonlyArray<DatedHomeBase>
): AnimatedOutingTrack | null {
  if (trips.length === 0) return null;

  // Sort chronologically (oldest -> newest) so the year unfolds Jan -> Dec
  const chronological = [...trips].sort((a, b) => a.startMs - b.startMs);
  const allRawLegs: RawLeg[] = [];
  const muniMap = new Map<string, TripMunicipalitySummary>();
  const stopMuniMap = new Map<string, TripMunicipalitySummary>();
  const mergedPeriodSpots: Array<
    TripMunicipalitySummary & { latSum: number; lngSum: number; wSum: number }
  > = [];

  const mergeMuniInto = (
    target: Map<string, TripMunicipalitySummary>,
    m: TripMunicipalitySummary
  ) => {
    const existing = target.get(m.code);
    if (existing) {
      existing.durationMin += m.durationMin;
      existing.visitCount += m.visitCount;
      existing.isOvernight = existing.isOvernight || m.isOvernight;
      existing.stays = [...existing.stays, ...m.stays];
      if (m.placeNames && m.placeNames.length > 0) {
        existing.placeNames = Array.from(new Set([...(existing.placeNames ?? []), ...m.placeNames]));
      }
    } else {
      target.set(m.code, {
        ...m,
        stays: [...m.stays],
        ...(m.placeNames ? { placeNames: [...m.placeNames] } : {}),
      });
    }
  };

  const mergeSpotIntoPeriod = (spot: TripMunicipalitySummary) => {
    const muniCode = spot.municipalityCode ?? spot.code;
    const spotPrimaryName = spot.placeNames?.[0]?.trim() || undefined;
    const weight = Math.max(15, spot.durationMin);

    const existing = mergedPeriodSpots.find((b) => {
      if ((b.municipalityCode ?? b.code) !== muniCode) return false;
      const bCenter = { lat: b.latSum / Math.max(b.wSum, 1), lng: b.lngSum / Math.max(b.wSum, 1) };
      const distKm = haversineKm(bCenter, spot.center);
      const bName = b.placeNames?.[0]?.trim() || undefined;
      if (spotPrimaryName && bName && spotPrimaryName === bName) {
        return distKm <= 0.5;
      }
      const noNameConflict = !spotPrimaryName || !bName || spotPrimaryName === bName;
      return noNameConflict && distKm <= 0.3;
    });

    if (existing) {
      existing.durationMin += spot.durationMin;
      existing.visitCount += spot.visitCount;
      existing.isOvernight = existing.isOvernight || spot.isOvernight;
      existing.stays = [...existing.stays, ...spot.stays];
      existing.latSum += spot.center.lat * weight;
      existing.lngSum += spot.center.lng * weight;
      existing.wSum += weight;
      existing.center = {
        lat: existing.latSum / existing.wSum,
        lng: existing.lngSum / existing.wSum,
      };
      if (spot.placeNames && spot.placeNames.length > 0) {
        existing.placeNames = Array.from(
          new Set([...(existing.placeNames ?? []), ...spot.placeNames])
        );
      }
    } else {
      mergedPeriodSpots.push({
        ...spot,
        municipalityCode: muniCode,
        stays: [...spot.stays],
        ...(spot.placeNames ? { placeNames: [...spot.placeNames] } : {}),
        latSum: spot.center.lat * weight,
        lngSum: spot.center.lng * weight,
        wSum: weight,
      });
    }
  };

  const tripTargetDistancesKm: number[] = [];
  for (let tIdx = 0; tIdx < chronological.length; tIdx++) {
    const trip = chronological[tIdx];
    tripTargetDistancesKm.push(trip.totalMoveDistanceKm);
    const tripHome = resolveHomeBaseForDate(trip.startDate, homeBase, homeHistory);
    const tripLegs = extractRawLegsForTrip(trip, tripHome, chronological.length >= 3);
    for (const leg of tripLegs) {
      allRawLegs.push({ ...leg, tripIndex: tIdx });
    }

    for (const m of trip.municipalities) {
      mergeMuniInto(muniMap, m);
    }
    for (const m of trip.stopMunicipalities ?? trip.municipalities) {
      mergeMuniInto(stopMuniMap, m);
    }
    for (const spot of trip.stopSpots ?? trip.stopMunicipalities ?? trip.municipalities) {
      mergeSpotIntoPeriod(spot);
    }
  }

  if (allRawLegs.length === 0) return null;

  const first = chronological[0];
  const last = chronological[chronological.length - 1];
  const municipalities = Array.from(muniMap.values()).sort(
    (a, b) => b.durationMin - a.durationMin
  );
  const stopMunicipalities = Array.from(stopMuniMap.values()).sort(
    (a, b) => b.durationMin - a.durationMin
  );

  // Preserve per-spot pins in period tracks when spot count is readable (<= 80);
  // gracefully collapse to municipality-level pins on massive multi-year exports.
  let finalPeriodStops: TripMunicipalitySummary[];
  if (mergedPeriodSpots.length > 0 && mergedPeriodSpots.length <= 80) {
    const seqByMuni = new Map<string, number>();
    finalPeriodStops = mergedPeriodSpots.map((s) => {
      const muniCode = s.municipalityCode ?? s.code;
      const seq = (seqByMuni.get(muniCode) ?? 0) + 1;
      seqByMuni.set(muniCode, seq);
      return {
        code: seq === 1 ? muniCode : `${muniCode}#${seq}`,
        municipalityCode: muniCode,
        prefecture: s.prefecture,
        municipality: s.municipality,
        fullLabel: s.fullLabel,
        country: s.country,
        isDomestic: s.isDomestic,
        isOvernight: s.isOvernight,
        durationMin: s.durationMin,
        visitCount: s.visitCount,
        center: s.center,
        stays: s.stays,
        ...(s.placeNames ? { placeNames: s.placeNames } : {}),
      };
    });
  } else {
    finalPeriodStops = stopMunicipalities;
  }

  const maskHomes = collectActiveHomeBases(homeBase, homeHistory);
  return finalizeTrack(
    `period-${periodTitle}-${first.startDate}-${last.endDate}-${chronological.length}`,
    periodTitle,
    `${formatDateRangeJP(first.startDate, last.endDate)} · おでかけ ${chronological.length}回`,
    true,
    chronological.length,
    allRawLegs,
    municipalities,
    homeBase,
    maskHomeRadiusKm,
    finalPeriodStops,
    hiddenLocations,
    tripTargetDistancesKm,
    maskHomes
  );
}

export interface PinnedSpotItem {
  id: string;
  code: string;
  municipalityCode: string;
  fullLabel: string;
  municipality: string;
  primaryPlaceName?: string;
  placeNames: string[];
  center: LatLng;
  isDomestic: boolean;
  isOvernight: boolean;
  durationMin: number;
  visitCount: number;
  stays: MunicipalityStayWindow[];
}

/**
 * Extracts all unique stayed spots across trips for the label-free Pinned Spots map view
 * (merging repeat visits within 300m / 500m same-name while preserving all stay windows).
 */
export function buildPinnedSpotsFromTrips(
  trips: ReadonlyArray<DetectedTrip>,
  homeBase: HomeBaseInfo | null,
  maskHomeRadiusKm = 0,
  homeHistory?: ReadonlyArray<DatedHomeBase>
): PinnedSpotItem[] {
  if (trips.length === 0) return [];

  const maskHomes = collectActiveHomeBases(homeBase, homeHistory);
  const merged: Array<
    TripMunicipalitySummary & { latSum: number; lngSum: number; wSum: number }
  > = [];

  for (const trip of trips) {
    const spots =
      trip.stopSpots && trip.stopSpots.length > 0
        ? trip.stopSpots
        : trip.stopMunicipalities ?? trip.municipalities;

    for (const spot of spots) {
      if (
        maskHomeRadiusKm > 0 &&
        maskHomes.some((mh) => haversineKm(mh, spot.center) < maskHomeRadiusKm - 0.05)
      ) {
        continue;
      }
      const muniCode = spot.municipalityCode ?? spot.code;
      const spotPrimaryName = spot.placeNames?.[0]?.trim() || undefined;
      const weight = Math.max(15, spot.durationMin);

      const existing = merged.find((b) => {
        if ((b.municipalityCode ?? b.code) !== muniCode) return false;
        const bCenter = { lat: b.latSum / Math.max(b.wSum, 1), lng: b.lngSum / Math.max(b.wSum, 1) };
        const distKm = haversineKm(bCenter, spot.center);
        const bName = b.placeNames?.[0]?.trim() || undefined;
        if (spotPrimaryName && bName && spotPrimaryName === bName) {
          return distKm <= 0.5;
        }
        const noNameConflict = !spotPrimaryName || !bName || spotPrimaryName === bName;
        return noNameConflict && distKm <= 0.3;
      });

      if (existing) {
        existing.durationMin += spot.durationMin;
        existing.visitCount += spot.visitCount;
        existing.isOvernight = existing.isOvernight || spot.isOvernight;
        existing.stays = [...existing.stays, ...spot.stays];
        existing.latSum += spot.center.lat * weight;
        existing.lngSum += spot.center.lng * weight;
        existing.wSum += weight;
        existing.center = {
          lat: existing.latSum / existing.wSum,
          lng: existing.lngSum / existing.wSum,
        };
        if (spot.placeNames && spot.placeNames.length > 0) {
          existing.placeNames = Array.from(
            new Set([...(existing.placeNames ?? []), ...spot.placeNames])
          );
        }
      } else {
        merged.push({
          ...spot,
          municipalityCode: muniCode,
          stays: [...spot.stays],
          ...(spot.placeNames ? { placeNames: [...spot.placeNames] } : {}),
          latSum: spot.center.lat * weight,
          lngSum: spot.center.lng * weight,
          wSum: weight,
        });
      }
    }
  }

  const seqByMuni = new Map<string, number>();
  return merged.map((s) => {
    const muniCode = s.municipalityCode ?? s.code;
    const seq = (seqByMuni.get(muniCode) ?? 0) + 1;
    seqByMuni.set(muniCode, seq);
    const id = seq === 1 ? muniCode : `${muniCode}#${seq}`;
    const sortedStays = [...s.stays].sort((a, b) => b.startMs - a.startMs);
    const placeNames = collectRankedPlaceNames(s);
    const primaryPlaceName = placeNames[0];
    return {
      id,
      code: id,
      municipalityCode: muniCode,
      fullLabel: s.fullLabel,
      municipality: s.municipality,
      ...(primaryPlaceName ? { primaryPlaceName } : {}),
      placeNames,
      center: s.center,
      isDomestic: s.isDomestic,
      isOvernight: s.isOvernight,
      durationMin: s.durationMin,
      visitCount: s.visitCount,
      stays: sortedStays,
    };
  });
}

/**
 * Returns the full track as a GeoJSON FeatureCollection for reference/preview.
 */
export function buildFullTrackGeoJson(track: AnimatedOutingTrack): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: track.legs.map((leg) => ({
      type: 'Feature',
      properties: {
        mode: leg.mode,
        color: TRANSPORT_META[leg.mode].color,
        isFlight: leg.isFlight,
      },
      geometry: {
        type: 'LineString',
        coordinates: leg.coords,
      },
    })),
  };
}

export interface CinemaFrameTiming {
  timelineT: number;
  stopReachTimelineT?: Map<string, number>;
}

/**
 * High-speed 60fps cinema frame sampler returning smoothed completed segments,
 * a luminous comet tail trailing behind the head orb, live timestamp, distance, and stop ripples.
 */
export function sampleCinemaFrame(
  track: AnimatedOutingTrack,
  rawProgress: number,
  timing?: CinemaFrameTiming
): CinemaFrameSample {
  const progress = Math.max(0, Math.min(1, rawProgress));
  const targetKm = track.totalLengthKm * progress;

  const completedLegs: CinemaFrameSample['completedLegs'] = [];
  let headPoint: [number, number] = track.legs[0].coords[0];
  let headColor = track.legs[0].color;
  let headGlowColor = track.legs[0].glowColor;
  let currentTimeMs = track.startMs;
  let currentMode: TransportMode = track.legs[0].mode;
  let activeOutingTitle = track.legs[0].outingTitle;

  // Tail window: most recent 10% of distance (minimum 4km, max 240km) for a blazing comet streak
  const tailSpanKm = Math.max(4, Math.min(240, track.totalLengthKm * 0.11));
  const tailStartKm = Math.max(0, targetKm - tailSpanKm);
  const tailCoords: [number, number][] = [];

  for (const leg of track.legs) {
    if (targetKm >= leg.endCumKm) {
      completedLegs.push({
        coords: leg.coords,
        color: leg.color,
        glowColor: leg.glowColor,
        isFlight: leg.isFlight,
      });
      headPoint = leg.coords[leg.coords.length - 1];
      headColor = leg.color;
      headGlowColor = leg.glowColor;
      currentTimeMs = leg.endMs;
      currentMode = leg.mode;
      activeOutingTitle = leg.outingTitle;

      // Collect points overlapping the comet tail window
      if (leg.endCumKm >= tailStartKm) {
        for (let i = 0; i < leg.coords.length; i++) {
          const kmAtPt = leg.startCumKm + leg.cumLengths[i];
          if (kmAtPt >= tailStartKm) {
            tailCoords.push(leg.coords[i]);
          }
        }
      }
      continue;
    }

    if (targetKm > leg.startCumKm) {
      const localTarget = targetKm - leg.startCumKm;
      const partialCoords: [number, number][] = [leg.coords[0]];
      let interpolated: [number, number] = leg.coords[0];

      for (let i = 1; i < leg.coords.length; i++) {
        const segStart = leg.cumLengths[i - 1];
        const segEnd = leg.cumLengths[i];
        const absStart = leg.startCumKm + segStart;
        const absEnd = leg.startCumKm + segEnd;

        if (localTarget >= segEnd) {
          partialCoords.push(leg.coords[i]);
          interpolated = leg.coords[i];
          if (absEnd >= tailStartKm) {
            if (tailCoords.length === 0 && absStart < tailStartKm) {
              const tailFrac = Math.max(0, Math.min(1, (tailStartKm - absStart) / Math.max(1e-6, absEnd - absStart)));
              const [x0, y0] = leg.coords[i - 1];
              const [x1, y1] = leg.coords[i];
              tailCoords.push([x0 + (x1 - x0) * tailFrac, y0 + (y1 - y0) * tailFrac]);
            }
            tailCoords.push(leg.coords[i]);
          }
        } else {
          const span = Math.max(segEnd - segStart, 1e-6);
          const frac = Math.max(0, Math.min(1, (localTarget - segStart) / span));
          const [x0, y0] = leg.coords[i - 1];
          const [x1, y1] = leg.coords[i];
          interpolated = [x0 + (x1 - x0) * frac, y0 + (y1 - y0) * frac];
          partialCoords.push(interpolated);

          if (tailCoords.length === 0 && tailStartKm >= absStart && tailStartKm <= targetKm) {
            const tailFrac = Math.max(0, Math.min(1, (tailStartKm - absStart) / span));
            tailCoords.push([x0 + (x1 - x0) * tailFrac, y0 + (y1 - y0) * tailFrac]);
          }
          tailCoords.push(interpolated);
          break;
        }
      }

      if (partialCoords.length >= 2) {
        completedLegs.push({
          coords: partialCoords,
          color: leg.color,
          glowColor: leg.glowColor,
          isFlight: leg.isFlight,
        });
      }

      headPoint = interpolated;
      headColor = leg.color;
      headGlowColor = leg.glowColor;
      const legFrac = leg.legLengthKm > 0 ? localTarget / leg.legLengthKm : 0;
      currentTimeMs = leg.startMs + (leg.endMs - leg.startMs) * legFrac;
      currentMode = leg.mode;
      activeOutingTitle = leg.outingTitle;
      break;
    }

    break;
  }

  const area = lookupMunicipality(headPoint[1], headPoint[0]);
  let currentAreaLabel = area.fullLabel;
  if (currentMode === 'ferry' || area.code.startsWith('intl:other:')) {
    currentAreaLabel = '海上';
  } else if (currentMode !== 'flight') {
    // When passing through / staying at a resolved named spot, append the spot name to the HUD area label
    let activePlaceName: string | undefined;
    const headLatLng = { lat: headPoint[1], lng: headPoint[0] };
    let bestTimeDistKm = 4.0;
    for (const stop of track.stops) {
      for (const s of stop.stays) {
        if (!s.placeName) continue;
        if (currentTimeMs >= s.startMs - 5 * 60_000 && currentTimeMs <= s.endMs + 5 * 60_000) {
          const d = haversineKm(headLatLng, stop.center);
          if (d < bestTimeDistKm) {
            bestTimeDistKm = d;
            activePlaceName = s.placeName;
          }
        }
      }
    }
    if (!activePlaceName) {
      let bestNearKm = 2.5;
      for (const stop of track.stops) {
        if (!stop.primaryPlaceName) continue;
        const d = haversineKm(headLatLng, stop.center);
        if (d < bestNearKm) {
          bestNearKm = d;
          activePlaceName = stop.primaryPlaceName;
        }
      }
    }
    if (activePlaceName) {
      currentAreaLabel = `${area.fullLabel} · ${activePlaceName}`;
    }
  }

  const rippleDuration = 0.085;
  const fadeInSpan = 0.018;
  const holdSpan = track.isPeriodTrack ? 0.075 : 0.125;
  const fadeOutSpan = track.isPeriodTrack ? 0.05 : 0.068;

  const hasTimelineT = timing !== undefined && Number.isFinite(timing.timelineT);
  const timelineT = hasTimelineT ? Math.max(0, Math.min(1, timing!.timelineT)) : 0;
  // Keep every non-overnight callout at full opacity throughout active travel (<= 0.86),
  // then fade cleanly to 0 during the closing pullback (0.86..0.935) before overview settles!
  const closingFade = hasTimelineT
    ? timelineT <= 0.86
      ? 1
      : Math.max(0, 1 - (timelineT - 0.86) / 0.075)
    : progress <= 0.94
      ? 1
      : Math.max(0, 1 - (progress - 0.94) / 0.06);

  const stopStates: CinemaStopState[] = track.stops.map((stop) => {
    const triggerAt = Math.max(0.005, stop.reachProgress - 0.012);
    const reached = progress >= triggerAt;
    const sinceReach = progress - triggerAt;
    const rippleProgress = reached
      ? Math.min(1.5, Math.max(0, sinceReach / rippleDuration))
      : -1;

    let visibilityAlpha = 0;
    if (isPersistentCinemaStop(stop)) {
      // Overnight stays AND stays >= 2 hours (120 min) remain permanently visible once reached!
      visibilityAlpha = reached ? Math.min(1, 0.28 + sinceReach / fadeInSpan) : 0;
    } else if (reached && closingFade > 0.001) {
      if (hasTimelineT) {
        const reachT =
          timing!.stopReachTimelineT?.get(stop.code) ?? 0.06 + stop.reachProgress * 0.8;
        const triggerT = Math.max(0.055, reachT - 0.008);
        const elapsedT = Math.max(0, timelineT - triggerT);
        const fadeInT = 0.015;
        const baseHoldT = track.isPeriodTrack ? 0.058 : 0.085;
        const stayBonusT = Math.min(0.032, stop.durationMin / 1400);
        const holdT = baseHoldT + stayBonusT;
        const fadeOutT = 0.048;

        if (elapsedT < fadeInT) {
          visibilityAlpha = Math.max(0, elapsedT / fadeInT);
        } else if (elapsedT < fadeInT + holdT) {
          visibilityAlpha = 1;
        } else if (elapsedT < fadeInT + holdT + fadeOutT) {
          visibilityAlpha = 1 - (elapsedT - fadeInT - holdT) / fadeOutT;
        } else {
          visibilityAlpha = 0;
        }
        visibilityAlpha *= closingFade;
      } else {
        // Fallback when called without timelineT: still guarantees 0 at progress === 1
        if (sinceReach < fadeInSpan) {
          visibilityAlpha = Math.max(0, sinceReach / fadeInSpan);
        } else if (sinceReach < fadeInSpan + holdSpan) {
          visibilityAlpha = 1;
        } else if (sinceReach < fadeInSpan + holdSpan + fadeOutSpan) {
          visibilityAlpha = 1 - (sinceReach - fadeInSpan - holdSpan) / fadeOutSpan;
        } else {
          visibilityAlpha = 0;
        }
        visibilityAlpha *= closingFade;
      }
    }

    return {
      code: stop.code,
      fullLabel: stop.fullLabel,
      shortLabel: stop.shortLabel,
      ...(stop.primaryPlaceName ? { primaryPlaceName: stop.primaryPlaceName } : {}),
      center: stop.center,
      isDomestic: stop.isDomestic,
      isOvernight: stop.isOvernight,
      durationMin: stop.durationMin,
      isPersistent: stop.isPersistent,
      reached,
      rippleProgress,
      visibilityAlpha,
    };
  });

  let finalTailCoords = tailCoords;
  if (tailCoords.length > 28) {
    const maxPts = 28;
    const step = (tailCoords.length - 1) / (maxPts - 1);
    finalTailCoords = new Array<[number, number]>(maxPts);
    for (let i = 0; i < maxPts; i++) {
      finalTailCoords[i] = tailCoords[Math.min(tailCoords.length - 1, Math.round(i * step))];
    }
  }

  return {
    completedLegs,
    tailCoords: finalTailCoords,
    headPoint,
    headColor,
    headGlowColor,
    currentTimeMs,
    traveledKm: targetKm,
    progress,
    currentMode,
    currentAreaLabel,
    activeOutingTitle,
    stopStates,
  };
}

/**
 * GeoJSON convenience wrapper over sampleCinemaFrame (used by tests and GeoJSON consumers).
 */
export function sampleTrackAtProgress(
  track: AnimatedOutingTrack,
  rawProgress: number
): TrackSample {
  const frame = sampleCinemaFrame(track, rawProgress);
  const reachedStopCodes = new Set<string>(
    frame.stopStates.filter((s) => s.reached).map((s) => s.code)
  );
  return {
    completedRoutes: {
      type: 'FeatureCollection',
      features: frame.completedLegs.map((leg) => ({
        type: 'Feature',
        properties: { color: leg.color, isFlight: leg.isFlight },
        geometry: { type: 'LineString', coordinates: leg.coords },
      })),
    },
    headPoint: frame.headPoint,
    currentTimeMs: frame.currentTimeMs,
    traveledKm: frame.traveledKm,
    progress: frame.progress,
    currentMode: frame.currentMode,
    currentAreaLabel: frame.currentAreaLabel,
    reachedStopCodes,
  };
}
