import type { AnimatedOutingTrack } from './routeAnimation';

export interface CameraPose {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

export interface OvernightGlowNode {
  stopCode: string;
  reachT: number;
  glowSigmaT: number;
}

export interface CinemaTimelineSample {
  routeProgress: number;
  overnightGlows: Record<string, number>;
}

export interface CinemaCameraSample {
  pose: CameraPose;
  routeProgress: number;
  phase: 'opening' | 'follow' | 'closing';
  overnightGlows: Record<string, number>;
}

export interface CinemaCameraPlan {
  overview: CameraPose;
  /** Inverted CDF lookup table mapping travel fraction u in [0, 1] -> routeProgress in [0, 1] */
  warpToRouteProgress: number[];
  /** Exact timelineT in [TRAVEL_START_T, TRAVEL_END_T] when each stop is reached */
  stopReachTimelineT: Map<string, number>;
  /** Overnight glow envelopes used to softly illuminate existing overnight callouts on pass-through */
  overnightGlowNodes: OvernightGlowNode[];
  /** Suggested extra playback duration (ms) proportional to total stay slow-down mass */
  recommendedExtraMs: number;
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
 * Builds a smooth, strictly monotonic stay-duration-weighted time warp along the route:
 * - Zero hard pauses (the beam never freezes!)
 * - Naturally slows down in proportion to stay duration: overnight stays glide slowest,
 *   half-day spots slow noticeably, brief stops pass briskly, and open transit moves smoothly.
 */
function buildDurationTimeWarp(track: AnimatedOutingTrack): {
  warpToRouteProgress: number[];
  stopReachTimelineT: Map<string, number>;
  overnightGlowNodes: OvernightGlowNode[];
  recommendedExtraMs: number;
} {
  const B = 240;
  const extra = new Array<number>(B).fill(0);
  const sigmaP = track.isPeriodTrack ? 0.017 : 0.032;
  const invTwoSigmaSq = 1 / (2 * sigmaP * sigmaP);

  for (const stop of track.stops) {
    const centerP = Math.max(0.03, Math.min(0.97, stop.reachProgress));
    const hours = Math.max(0.25, stop.durationMin / 60);
    // Smooth logarithmic stay-duration weighting:
    // ~1h -> ~1.1, ~4h half-day -> ~2.8, ~12h overnight -> ~7.1
    const amp = stop.isOvernight
      ? Math.min(8.0, 2.2 + Math.log1p(hours) * 1.95)
      : Math.min(5.2, Math.log1p(hours) * 1.75);

    const lo = Math.max(0, Math.floor((centerP - sigmaP * 3.2) * B));
    const hi = Math.min(B - 1, Math.ceil((centerP + sigmaP * 3.2) * B));
    for (let i = lo; i <= hi; i++) {
      const pm = (i + 0.5) / B;
      const dp = pm - centerP;
      extra[i] += amp * Math.exp(-(dp * dp) * invTwoSigmaSq);
    }
  }

  // Keep transit brisk and responsive even on dense full-year tracks with dozens of stops
  let extraSum = 0;
  for (let i = 0; i < B; i++) extraSum += extra[i];
  const maxExtraMass = B * (track.isPeriodTrack ? 1.7 : 1.9);
  const extraScale = extraSum > maxExtraMass && extraSum > 0 ? maxExtraMass / extraSum : 1;

  const cdf = new Array<number>(B + 1);
  cdf[0] = 0;
  for (let i = 0; i < B; i++) {
    cdf[i + 1] = cdf[i] + 1 + extra[i] * extraScale;
  }
  const totalWeight = Math.max(1e-6, cdf[B]);
  for (let i = 0; i <= B; i++) {
    cdf[i] /= totalWeight;
  }
  cdf[B] = 1;

  // Invert monotonic CDF into uniform lookup table u in [0, 1] -> routeProgress in [0, 1]
  const W = 256;
  const warpToRouteProgress = new Array<number>(W);
  warpToRouteProgress[0] = 0;
  warpToRouteProgress[W - 1] = 1;
  let bin = 0;
  for (let k = 1; k < W - 1; k++) {
    const u = k / (W - 1);
    while (bin < B - 1 && cdf[bin + 1] < u) {
      bin++;
    }
    const c0 = cdf[bin];
    const c1 = cdf[bin + 1];
    const frac = c1 > c0 ? (u - c0) / (c1 - c0) : 0;
    warpToRouteProgress[k] = (bin + Math.max(0, Math.min(1, frac))) / B;
  }

  const routeProgressToTimelineT = (p: number): number => {
    const clamped = Math.max(0, Math.min(1, p));
    const idxF = clamped * B;
    const i0 = Math.min(B - 1, Math.floor(idxF));
    const f = idxF - i0;
    const travelFrac = cdf[i0] + (cdf[i0 + 1] - cdf[i0]) * f;
    return TRAVEL_START_T + travelFrac * TRAVEL_SPAN_T;
  };

  const stopReachTimelineT = new Map<string, number>();
  const overnightGlowNodes: OvernightGlowNode[] = [];
  const baseGlowSigmaT = track.isPeriodTrack ? 0.028 : 0.048;

  for (const stop of track.stops) {
    const reachT = routeProgressToTimelineT(stop.reachProgress);
    stopReachTimelineT.set(stop.code, reachT);
    if (stop.isOvernight) {
      const hours = Math.max(9, stop.durationMin / 60);
      const glowSigmaT = baseGlowSigmaT * Math.min(1.45, 0.85 + Math.log1p(hours) * 0.16);
      overnightGlowNodes.push({
        stopCode: stop.code,
        reachT,
        glowSigmaT,
      });
    }
  }

  const normalizedExtraRatio = (extraSum * extraScale) / B; // 0 .. ~1.9
  const recommendedExtraMs = Math.round(
    normalizedExtraRatio * (track.isPeriodTrack ? 2200 : 1900)
  );

  return {
    warpToRouteProgress,
    stopReachTimelineT,
    overnightGlowNodes,
    recommendedExtraMs,
  };
}

/**
 * Evaluates the stay-duration-modulated route progress (strictly increasing, zero pauses!)
 * and smooth overnight callout glow intensities for a given timelineT in [0, 1].
 */
export function evaluateTimelineProgress(
  plan: CinemaCameraPlan,
  rawTimelineT: number
): CinemaTimelineSample {
  const t = Math.max(0, Math.min(1, rawTimelineT));

  let routeProgress: number;
  if (t <= TRAVEL_START_T) {
    routeProgress = 0;
  } else if (t >= TRAVEL_END_T) {
    routeProgress = 1;
  } else {
    const u = (t - TRAVEL_START_T) / TRAVEL_SPAN_T;
    const table = plan.warpToRouteProgress;
    const idxF = u * (table.length - 1);
    const i0 = Math.floor(idxF);
    const i1 = Math.min(table.length - 1, i0 + 1);
    const f = idxF - i0;
    routeProgress = table[i0] + (table[i1] - table[i0]) * f;
  }

  const overnightGlows: Record<string, number> = {};
  if (t > TRAVEL_START_T && t < TRAVEL_END_T + 0.05) {
    for (const node of plan.overnightGlowNodes) {
      const dist = (t - node.reachT) / node.glowSigmaT;
      if (Math.abs(dist) < 2.6) {
        const g = Math.exp(-0.5 * dist * dist);
        if (g > 0.04) {
          overnightGlows[node.stopCode] = Math.max(overnightGlows[node.stopCode] ?? 0, g);
        }
      }
    }
  }

  return { routeProgress, overnightGlows };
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
 * Pre-computes a zero-phase Gaussian-smoothed cinema camera trajectory with:
 * 1. Opening full overview (all visited municipalities visible)
 * 2. Smooth zoomed aerial follow with safe-frame containment (never clips destinations)
 * 3. Continuous stay-duration speed modulation (naturally slower on overnight & half-day stays, no hard pause)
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
  const flightFollowZoom = Math.min(
    maxFollowZoom,
    overview.zoom + Math.min(0.85, zoomHeadroom * 0.42)
  );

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

  const { warpToRouteProgress, stopReachTimelineT, overnightGlowNodes, recommendedExtraMs } =
    buildDurationTimeWarp(track);

  const followPitch = Math.min(46, overview.pitch + 6);
  const followBearing = overview.bearing - 2;

  const evalRouteAtT = (t: number): number => {
    if (t <= TRAVEL_START_T) return 0;
    if (t >= TRAVEL_END_T) return 1;
    const u = (t - TRAVEL_START_T) / TRAVEL_SPAN_T;
    const idxF = u * (warpToRouteProgress.length - 1);
    const i0 = Math.floor(idxF);
    const i1 = Math.min(warpToRouteProgress.length - 1, i0 + 1);
    const f = idxF - i0;
    return warpToRouteProgress[i0] + (warpToRouteProgress[i1] - warpToRouteProgress[i0]) * f;
  };

  // Pre-compute M = 240 uniform timelineT samples (0..1) combining opening overview,
  // smooth follow, closing overview, and safe-frame zoom smoothing in timeline space
  const M = 240;
  const tMx = new Array<number>(M);
  const tMy = new Array<number>(M);
  const tPitch = new Array<number>(M);
  const tBearing = new Array<number>(M);
  const tDesiredZoom = new Array<number>(M);
  const tStrictSafeZoom = new Array<number>(M);

  for (let k = 0; k < M; k++) {
    const t = k / (M - 1);
    const routeProgress = evalRouteAtT(t);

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

    const fMx = s0.mx + (s1.mx - s0.mx) * f;
    const fMy = s0.my + (s1.my - s0.my) * f;
    const fZoom = s0.zoom + (s1.zoom - s0.zoom) * f;
    const orbMx = s0.rawMx + (s1.rawMx - s0.rawMx) * f;
    const orbMy = s0.rawMy + (s1.rawMy - s0.rawMy) * f;

    const mx = overviewMx + (fMx - overviewMx) * followWeight;
    const my = overviewMy + (fMy - overviewMy) * followWeight;
    const desiredZ = overview.zoom + (fZoom - overview.zoom) * followWeight;

    const orbDx = Math.abs(orbMx - mx);
    const orbDy = Math.abs(orbMy - my);
    const safeZ = maxSafeZoomForDelta(orbDx, orbDy, vw, vh);

    tMx[k] = mx;
    tMy[k] = my;
    tPitch[k] = overview.pitch + (followPitch - overview.pitch) * followWeight;
    tBearing[k] = overview.bearing + (followBearing - overview.bearing) * followWeight;
    tDesiredZoom[k] = desiredZ;
    tStrictSafeZoom[k] = Math.max(overview.zoom, Math.min(desiredZ, safeZ));
  }

  // Rolling minimum + Gaussian smooth in timelineT space so zoom stays silky smooth with zero pops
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
    warpToRouteProgress,
    stopReachTimelineT,
    overnightGlowNodes,
    recommendedExtraMs,
    timelineSamples,
    viewportWidth: vw,
    viewportHeight: vh,
  };
}

/**
 * Evaluates the deterministic cinema camera pose, stay-duration-modulated route progress,
 * and overnight callout glow intensities for any timelineT in [0, 1] in O(1) time.
 */
export function sampleCinemaCamera(
  plan: CinemaCameraPlan,
  rawTimelineT: number
): CinemaCameraSample {
  const t = Math.max(0, Math.min(1, rawTimelineT));
  const { routeProgress, overnightGlows } = evaluateTimelineProgress(plan, t);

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
      overnightGlows,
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
    overnightGlows,
  };
}
