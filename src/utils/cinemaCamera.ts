import type { LatLng } from '../types/timeline';
import type { AnimatedOutingTrack } from './routeAnimation';

export interface CameraPose {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

export interface OvernightDwellEvent {
  stopCode: string;
  shortLabel: string;
  center: LatLng;
  reachProgress: number; // 0..1 along route
  dwellStartT: number; // 0..1 along cinema timeline
  dwellEndT: number; // 0..1 along cinema timeline
  stayStartMs: number;
  stayEndMs: number;
  mx: number;
  my: number;
  dwellZoom: number;
}

export interface ActiveOvernightDwell {
  stopCode: string;
  shortLabel: string;
  center: LatLng;
  dwellProgress: number; // 0..1 inside the pause
  stayStartMs: number;
  stayEndMs: number;
}

export interface CinemaCameraSample {
  pose: CameraPose;
  routeProgress: number;
  phase: 'opening' | 'follow' | 'closing';
  activeDwell: ActiveOvernightDwell | null;
}

export interface CinemaCameraPlan {
  overview: CameraPose;
  dwells: OvernightDwellEvent[];
  timelineSamples: Array<{
    mx: number;
    my: number;
    zoom: number;
    pitch: number;
    bearing: number;
  }>;
  viewportWidth: number;
  viewportHeight: number;
}

const TRAVEL_START_T = 0.06;
const TRAVEL_END_T = 0.86;
const TRAVEL_SPAN_T = TRAVEL_END_T - TRAVEL_START_T;

function smootherstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

// Web Mercator projection helpers so camera interpolation moves linearly in screen pixels
export function lngToMercatorX(lng: number): number {
  return (lng + 180) / 360;
}

export function latToMercatorY(lat: number): number {
  const clamped = Math.max(-85, Math.min(85, lat));
  const rad = (clamped * Math.PI) / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
}

function mercatorXToLng(mx: number): number {
  return mx * 360 - 180;
}

function mercatorYToLat(my: number): number {
  const n = Math.PI * (1 - 2 * my);
  return (Math.atan(Math.sinh(n)) * 180) / Math.PI;
}

/**
 * Fallback linear timeline -> routeProgress mapping when no camera plan is initialized yet.
 */
export function timelineToRouteProgress(timelineT: number): number {
  const t = Math.max(0, Math.min(1, timelineT));
  if (t <= TRAVEL_START_T) return 0;
  if (t >= TRAVEL_END_T) return 1;
  return (t - TRAVEL_START_T) / TRAVEL_SPAN_T;
}

/**
 * Evaluates exact route progress (with brief pauses at overnight stays!) and any active overnight dwell
 * for a given normalized cinema timeline position `timelineT` in [0, 1].
 */
export function evaluateTimelineWithDwells(
  dwells: OvernightDwellEvent[],
  rawTimelineT: number
): { routeProgress: number; activeDwell: ActiveOvernightDwell | null } {
  const t = Math.max(0, Math.min(1, rawTimelineT));
  if (t <= TRAVEL_START_T) {
    return { routeProgress: 0, activeDwell: null };
  }
  if (t >= TRAVEL_END_T) {
    return { routeProgress: 1, activeDwell: null };
  }
  if (dwells.length === 0) {
    return {
      routeProgress: (t - TRAVEL_START_T) / TRAVEL_SPAN_T,
      activeDwell: null,
    };
  }

  let prevT = TRAVEL_START_T;
  let prevP = 0;

  for (const d of dwells) {
    if (t < d.dwellStartT) {
      const spanT = Math.max(1e-6, d.dwellStartT - prevT);
      const frac = Math.max(0, Math.min(1, (t - prevT) / spanT));
      return {
        routeProgress: prevP + (d.reachProgress - prevP) * frac,
        activeDwell: null,
      };
    }
    if (t <= d.dwellEndT) {
      const spanD = Math.max(1e-6, d.dwellEndT - d.dwellStartT);
      return {
        routeProgress: d.reachProgress,
        activeDwell: {
          stopCode: d.stopCode,
          shortLabel: d.shortLabel,
          center: d.center,
          dwellProgress: Math.max(0, Math.min(1, (t - d.dwellStartT) / spanD)),
          stayStartMs: d.stayStartMs,
          stayEndMs: d.stayEndMs,
        },
      };
    }
    prevT = d.dwellEndT;
    prevP = d.reachProgress;
  }

  const tailSpanT = Math.max(1e-6, TRAVEL_END_T - prevT);
  const tailFrac = Math.max(0, Math.min(1, (t - prevT) / tailSpanT));
  return {
    routeProgress: prevP + (1 - prevP) * tailFrac,
    activeDwell: null,
  };
}

/**
 * Fast point sampler along `track` for camera path planning (no GeoJSON or polygon lookup).
 */
function sampleTrackPointFast(
  track: AnimatedOutingTrack,
  routeProgress: number
): { lng: number; lat: number; isFlight: boolean } {
  const p = Math.max(0, Math.min(1, routeProgress));
  const targetKm = track.totalLengthKm * p;
  const legs = track.legs;
  if (legs.length === 0) {
    return { lng: 137.8, lat: 36.2, isFlight: false };
  }

  let lo = 0;
  let hi = legs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (legs[mid].endCumKm < targetKm) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const leg = legs[lo];
  const localKm = Math.max(0, Math.min(leg.legLengthKm, targetKm - leg.startCumKm));

  const cum = leg.cumLengths;
  let sLo = 0;
  let sHi = cum.length - 1;
  while (sLo + 1 < sHi) {
    const mid = (sLo + sHi) >> 1;
    if (cum[mid] <= localKm) {
      sLo = mid;
    } else {
      sHi = mid;
    }
  }

  const segStart = cum[sLo];
  const segEnd = cum[sHi] ?? segStart;
  const span = Math.max(1e-6, segEnd - segStart);
  const frac = Math.max(0, Math.min(1, (localKm - segStart) / span));
  const a = leg.coords[sLo];
  const b = leg.coords[sHi] ?? a;
  return {
    lng: a[0] + (b[0] - a[0]) * frac,
    lat: a[1] + (b[1] - a[1]) * frac,
    isFlight: leg.isFlight,
  };
}

function gaussianSmoothSeries(values: number[], sigma: number): number[] {
  const n = values.length;
  const radius = Math.max(1, Math.ceil(sigma * 2.6));
  const weights: number[] = [];
  for (let d = -radius; d <= radius; d++) {
    weights.push(Math.exp(-(d * d) / (2 * sigma * sigma)));
  }

  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let wSum = 0;
    for (let k = -radius; k <= radius; k++) {
      const idx = Math.max(0, Math.min(n - 1, i + k));
      const w = weights[k + radius];
      sum += values[idx] * w;
      wSum += w;
    }
    out[i] = sum / wSum;
  }
  return out;
}

/**
 * Computes the maximum MapLibre zoom level (world = 512 * 2^z CSS px) at which a point
 * displaced by `(dx, dy)` in Web Mercator stays comfortably inside the viewport safe zone,
 * accounting for oblique bird's-eye perspective foreshortening and HUD/dock margins.
 */
function maxSafeZoomForDelta(
  dx: number,
  dy: number,
  viewportWidth: number,
  viewportHeight: number
): number {
  const safeHalfW = Math.max(80, viewportWidth * 0.34);
  const safeHalfH = Math.max(90, viewportHeight * 0.25) * 0.72;

  const zoomX = dx > 1e-7 ? Math.log2(safeHalfW / (512 * dx)) : 14;
  const zoomY = dy > 1e-7 ? Math.log2(safeHalfH / (512 * dy)) : 14;
  return Math.min(zoomX, zoomY);
}

/**
 * Selects chronologically spaced overnight stay dwell events along the travel timeline
 * so the animation briefly pauses and smoothly centers the screen on each overnight stay.
 */
function buildOvernightDwells(
  track: AnimatedOutingTrack,
  overviewZoom: number,
  maxFollowZoom: number
): OvernightDwellEvent[] {
  const rawOvernight = track.stops
    .filter((s) => s.isOvernight)
    .sort((a, b) => a.reachProgress - b.reachProgress);

  if (rawOvernight.length === 0) return [];

  // Deduplicate stops that occur nearly at the same progress (< 2.5% apart) and cap total count for crisp pacing
  const selected: typeof rawOvernight = [];
  for (const s of rawOvernight) {
    const p = Math.max(0.05, Math.min(0.95, s.reachProgress));
    const prev = selected[selected.length - 1];
    if (prev && Math.abs(p - Math.max(0.05, Math.min(0.95, prev.reachProgress))) < 0.025) {
      if (s.durationMin > prev.durationMin) {
        selected[selected.length - 1] = s;
      }
    } else {
      selected.push(s);
    }
  }

  // On huge full-year tracks with > 8 overnight destinations, prioritize longest stays while preserving chronological order
  let capped = selected;
  if (capped.length > 8) {
    const topCodes = new Set(
      [...capped]
        .sort((a, b) => b.durationMin - a.durationMin)
        .slice(0, 8)
        .map((s) => s.code)
    );
    capped = capped.filter((s) => topCodes.has(s.code));
  }

  const maxDwellBudgetT = track.isPeriodTrack ? 0.24 : 0.22;
  const perDwellT = Math.min(track.isPeriodTrack ? 0.048 : 0.082, maxDwellBudgetT / capped.length);
  const activeTravelT = TRAVEL_SPAN_T - perDwellT * capped.length;

  const dwellZoom = Math.min(
    10.8,
    Math.max(maxFollowZoom, overviewZoom + Math.min(2.4, Math.max(1.1, (10.2 - overviewZoom) * 0.56)))
  );

  const dwells: OvernightDwellEvent[] = [];
  let accumDwellT = 0;

  for (const stop of capped) {
    const p = Math.max(0.05, Math.min(0.95, stop.reachProgress));
    const dwellStartT = TRAVEL_START_T + p * activeTravelT + accumDwellT;
    const dwellEndT = dwellStartT + perDwellT;
    accumDwellT += perDwellT;

    const overnightStay =
      stop.stays.find((st) => st.isOvernight) ??
      stop.stays[0] ?? {
        startMs: track.startMs,
        endMs: track.endMs,
      };

    dwells.push({
      stopCode: stop.code,
      shortLabel: stop.shortLabel,
      center: stop.center,
      reachProgress: p,
      dwellStartT,
      dwellEndT,
      stayStartMs: overnightStay.startMs,
      stayEndMs: overnightStay.endMs,
      mx: lngToMercatorX(stop.center.lng),
      my: latToMercatorY(stop.center.lat),
      dwellZoom,
    });
  }

  return dwells;
}

/**
 * Pre-computes a zero-phase Gaussian-smoothed cinema camera trajectory with:
 * 1. Opening full overview (all visited municipalities visible)
 * 2. Smooth zoomed aerial follow with safe-frame containment (never clips destinations)
 * 3. Smooth screen-centered brief pauses ("宿泊") at every overnight stay location
 * 4. Closing pullback to full overview.
 */
export function buildCinemaCameraPlan(
  track: AnimatedOutingTrack,
  overview: CameraPose,
  viewport: { width: number; height: number } = { width: 420, height: 740 }
): CinemaCameraPlan {
  const N = 220;
  const rawMx = new Array<number>(N);
  const rawMy = new Array<number>(N);
  const rawZoom = new Array<number>(N);

  const vw = Math.max(240, viewport.width);
  const vh = Math.max(320, viewport.height);

  const zoomHeadroom = Math.max(0.45, Math.min(2.3, (10.4 - overview.zoom) * 0.52));
  const maxFollowZoom = Math.min(10.8, overview.zoom + zoomHeadroom);
  const flightFollowZoom = Math.min(maxFollowZoom, overview.zoom + Math.min(0.85, zoomHeadroom * 0.42));

  const overviewMx = lngToMercatorX(overview.lng);
  const overviewMy = latToMercatorY(overview.lat);

  for (let i = 0; i < N; i++) {
    const p = i / (N - 1);
    const pt = sampleTrackPointFast(track, p);
    rawMx[i] = lngToMercatorX(pt.lng);
    rawMy[i] = latToMercatorY(pt.lat);
    rawZoom[i] = pt.isFlight ? flightFollowZoom : maxFollowZoom;
  }

  const posSigma = track.isPeriodTrack ? 8.5 : 7.0;
  const smoothMx = gaussianSmoothSeries(rawMx, posSigma);
  const smoothMy = gaussianSmoothSeries(rawMy, posSigma);

  const overviewPull = 0.03;
  const camMx = new Array<number>(N);
  const camMy = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    camMx[i] = smoothMx[i] * (1 - overviewPull) + overviewMx * overviewPull;
    camMy[i] = smoothMy[i] * (1 - overviewPull) + overviewMy * overviewPull;
  }

  const lookAheadSteps = track.isPeriodTrack ? 5 : 6;
  const lookBackSteps = 2;
  const strictSafeZoom = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    let maxDx = 0;
    let maxDy = 0;
    const jStart = Math.max(0, i - lookBackSteps);
    const jEnd = Math.min(N - 1, i + lookAheadSteps);
    for (let j = jStart; j <= jEnd; j++) {
      const dx = Math.abs(rawMx[j] - camMx[i]);
      const dy = Math.abs(rawMy[j] - camMy[i]);
      if (dx > maxDx) maxDx = dx;
      if (dy > maxDy) maxDy = dy;
    }
    const safeZ = maxSafeZoomForDelta(maxDx, maxDy, vw, vh);
    strictSafeZoom[i] = Math.max(overview.zoom, Math.min(rawZoom[i], safeZ));
  }

  const envRadius = 6;
  const preEnvelope = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    let minZ = strictSafeZoom[i];
    const lo = Math.max(0, i - envRadius);
    const hi = Math.min(N - 1, i + envRadius);
    for (let j = lo; j <= hi; j++) {
      if (strictSafeZoom[j] < minZ) minZ = strictSafeZoom[j];
    }
    preEnvelope[i] = minZ;
  }

  const smoothZoom = gaussianSmoothSeries(preEnvelope, 10);
  const samples = new Array<{
    mx: number;
    my: number;
    zoom: number;
    rawMx: number;
    rawMy: number;
  }>(N);
  for (let i = 0; i < N; i++) {
    samples[i] = {
      mx: camMx[i],
      my: camMy[i],
      zoom: Math.max(overview.zoom, Math.min(smoothZoom[i], strictSafeZoom[i])),
      rawMx: rawMx[i],
      rawMy: rawMy[i],
    };
  }

  const dwells = buildOvernightDwells(track, overview.zoom, maxFollowZoom);
  const followPitch = Math.min(46, overview.pitch + 6);
  const followBearing = overview.bearing - 2;

  // Pre-compute M = 240 uniform timelineT samples (0..1) combining opening overview,
  // smooth follow, screen-centered overnight dwells, closing overview, and safe-frame zoom smoothing!
  const M = 240;
  const tMx = new Array<number>(M);
  const tMy = new Array<number>(M);
  const tPitch = new Array<number>(M);
  const tBearing = new Array<number>(M);
  const tDesiredZoom = new Array<number>(M);
  const tStrictSafeZoom = new Array<number>(M);
  const rampT = 0.06;

  for (let k = 0; k < M; k++) {
    const t = k / (M - 1);
    const { routeProgress } = evaluateTimelineWithDwells(dwells, t);

    let followWeight = 0;
    if (t <= 0.04) {
      followWeight = 0;
    } else if (t < 0.16) {
      followWeight = smootherstep((t - 0.04) / 0.12);
    } else if (t <= 0.85) {
      followWeight = 1;
    } else if (t < 0.96) {
      followWeight = 1 - smootherstep((t - 0.85) / 0.11);
    } else {
      followWeight = 0;
    }

    if (followWeight <= 0.0001) {
      tMx[k] = overviewMx;
      tMy[k] = overviewMy;
      tPitch[k] = overview.pitch;
      tBearing[k] = overview.bearing;
      tDesiredZoom[k] = overview.zoom;
      tStrictSafeZoom[k] = overview.zoom;
      continue;
    }

    const idxF = routeProgress * (N - 1);
    const i0 = Math.floor(idxF);
    const i1 = Math.min(N - 1, i0 + 1);
    const f = idxF - i0;
    const s0 = samples[i0];
    const s1 = samples[i1];

    let fMx = s0.mx + (s1.mx - s0.mx) * f;
    let fMy = s0.my + (s1.my - s0.my) * f;
    let fZoom = s0.zoom + (s1.zoom - s0.zoom) * f;
    const orbMx = s0.rawMx + (s1.rawMx - s0.rawMx) * f;
    const orbMy = s0.rawMy + (s1.rawMy - s0.rawMy) * f;

    let maxDwellWeight = 0;
    let bestDwell: OvernightDwellEvent | null = null;
    for (const d of dwells) {
      let w = 0;
      if (t >= d.dwellStartT && t <= d.dwellEndT) {
        w = 1;
      } else if (t >= d.dwellStartT - rampT && t < d.dwellStartT) {
        w = smootherstep((t - (d.dwellStartT - rampT)) / rampT);
      } else if (t > d.dwellEndT && t <= d.dwellEndT + rampT) {
        w = 1 - smootherstep((t - d.dwellEndT) / rampT);
      }
      if (w > maxDwellWeight) {
        maxDwellWeight = w;
        bestDwell = d;
      }
    }

    if (bestDwell && maxDwellWeight > 0) {
      fMx = fMx + (bestDwell.mx - fMx) * maxDwellWeight;
      fMy = fMy + (bestDwell.my - fMy) * maxDwellWeight;
      fZoom = fZoom + (bestDwell.dwellZoom - fZoom) * maxDwellWeight;
    }

    const mx = overviewMx + (fMx - overviewMx) * followWeight;
    const my = overviewMy + (fMy - overviewMy) * followWeight;
    const desiredZ = overview.zoom + (fZoom - overview.zoom) * followWeight;

    const orbDx = Math.abs(orbMx - mx);
    const orbDy = Math.abs(orbMy - my);
    const guardDx =
      bestDwell && maxDwellWeight > 0
        ? Math.max(orbDx, Math.abs(bestDwell.mx - mx) * maxDwellWeight)
        : orbDx;
    const guardDy =
      bestDwell && maxDwellWeight > 0
        ? Math.max(orbDy, Math.abs(bestDwell.my - my) * maxDwellWeight)
        : orbDy;

    const safeZ = maxSafeZoomForDelta(guardDx, guardDy, vw, vh);
    tMx[k] = mx;
    tMy[k] = my;
    tPitch[k] = overview.pitch + (followPitch - overview.pitch) * followWeight;
    tBearing[k] = overview.bearing + (followBearing - overview.bearing) * followWeight;
    tDesiredZoom[k] = desiredZ;
    tStrictSafeZoom[k] = Math.max(overview.zoom, Math.min(desiredZ, safeZ));
  }

  // Rolling minimum + Gaussian smooth in timelineT space so zoom smoothly anticipates fast transitions with zero pops!
  const tEnv = new Array<number>(M);
  const tEnvRadius = 7;
  for (let k = 0; k < M; k++) {
    let minZ = tStrictSafeZoom[k];
    const lo = Math.max(0, k - tEnvRadius);
    const hi = Math.min(M - 1, k + tEnvRadius);
    for (let j = lo; j <= hi; j++) {
      if (tStrictSafeZoom[j] < minZ) minZ = tStrictSafeZoom[j];
    }
    tEnv[k] = minZ;
  }
  const tSmoothZoom = gaussianSmoothSeries(tEnv, 7);

  const timelineSamples = new Array<{
    mx: number;
    my: number;
    zoom: number;
    pitch: number;
    bearing: number;
  }>(M);
  for (let k = 0; k < M; k++) {
    const isEndpoint = k === 0 || k === M - 1;
    timelineSamples[k] = {
      mx: tMx[k],
      my: tMy[k],
      zoom: isEndpoint
        ? overview.zoom
        : Math.max(overview.zoom, Math.min(tSmoothZoom[k], tStrictSafeZoom[k], tDesiredZoom[k])),
      pitch: tPitch[k],
      bearing: tBearing[k],
    };
  }

  return {
    overview,
    dwells,
    timelineSamples,
    viewportWidth: vw,
    viewportHeight: vh,
  };
}

/**
 * Evaluates the deterministic cinema camera pose, route progress (with overnight pauses!),
 * and active overnight dwell metadata for any timelineT in [0, 1] in O(1) time.
 */
export function sampleCinemaCamera(
  plan: CinemaCameraPlan,
  rawTimelineT: number
): CinemaCameraSample {
  const t = Math.max(0, Math.min(1, rawTimelineT));
  const { routeProgress, activeDwell } = evaluateTimelineWithDwells(plan.dwells, t);

  let phase: CinemaCameraSample['phase'] = 'follow';
  if (t < 0.16) {
    phase = 'opening';
  } else if (t > 0.85) {
    phase = 'closing';
  }

  if (t <= 0.04 || t >= 0.96) {
    return {
      pose: { ...plan.overview },
      routeProgress,
      phase,
      activeDwell: null,
    };
  }

  const samples = plan.timelineSamples;
  const idxF = t * (samples.length - 1);
  const i0 = Math.floor(idxF);
  const i1 = Math.min(samples.length - 1, i0 + 1);
  const f = idxF - i0;
  const s0 = samples[i0];
  const s1 = samples[i1];

  return {
    pose: {
      lng: mercatorXToLng(s0.mx + (s1.mx - s0.mx) * f),
      lat: mercatorYToLat(s0.my + (s1.my - s0.my) * f),
      zoom: s0.zoom + (s1.zoom - s0.zoom) * f,
      pitch: s0.pitch + (s1.pitch - s0.pitch) * f,
      bearing: s0.bearing + (s1.bearing - s0.bearing) * f,
    },
    routeProgress,
    phase,
    activeDwell,
  };
}
