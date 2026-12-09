import type { AnimatedOutingTrack } from './routeAnimation';

export type CameraRotationMode = 'off' | 'subtle' | 'dynamic' | 'extreme';

export interface CameraRotationPreset {
  id: CameraRotationMode;
  label: string;
  title: string;
  maxBearingDeg: number;
  followPitch: number;
  pitchBreathDeg: number;
}

export const CAMERA_ROTATION_PRESETS: Record<CameraRotationMode, CameraRotationPreset> = {
  off: {
    id: 'off',
    label: '回転OFF',
    title: 'カメラ回転なし（北向きのまま追従）',
    maxBearingDeg: 0,
    followPitch: 24,
    pitchBreathDeg: 0,
  },
  subtle: {
    id: 'subtle',
    label: '回転:弱',
    title: 'さり気なく回転（水平±18°・チルト45°）',
    maxBearingDeg: 18,
    followPitch: 45,
    pitchBreathDeg: 3.5,
  },
  dynamic: {
    id: 'dynamic',
    label: '回転:中',
    title: 'バランスの良い回転（水平±38°・チルト56°）',
    maxBearingDeg: 38,
    followPitch: 56,
    pitchBreathDeg: 5,
  },
  extreme: {
    id: 'extreme',
    label: '回転:強',
    title: 'ダイナミック回転（水平±72°・チルト64°）',
    maxBearingDeg: 72,
    followPitch: 62,
    pitchBreathDeg: 4,
  },
};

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
  rotationMode: CameraRotationMode;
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
 * accounting for oblique bird's-eye perspective foreshortening, bearing rotation, and HUD/dock margins.
 */
function maxSafeZoomForDelta(
  dx: number,
  dy: number,
  viewportWidth: number,
  viewportHeight: number,
  pitchDeg = 38
): number {
  const safeHalfW = Math.max(80, viewportWidth * 0.34);
  const pitchForeshorten = Math.max(0.56, Math.min(0.84, Math.cos((pitchDeg * Math.PI) / 180) * 0.94));
  const safeHalfH = Math.max(86, viewportHeight * 0.25) * pitchForeshorten;

  const zoomX = dx > 1e-7 ? Math.log2(safeHalfW / (512 * dx)) : 14;
  const zoomY = dy > 1e-7 ? Math.log2(safeHalfH / (512 * dy)) : 14;
  return Math.min(zoomX, zoomY);
}

/**
 * Pre-computes a zero-phase Gaussian-smoothed cinema camera trajectory with:
 * 1. Opening full overview facing due north (all visited municipalities visible)
 * 2. Smooth zoomed aerial follow with configurable dual-axis camera rotation (bearing + pitch)
 *    and safe-frame containment (never clips destinations)
 * 3. Continuous stay-duration speed modulation (naturally slower on overnight & half-day stays, no hard pause)
 * 4. Closing pullback returning smoothly to due north full overview.
 */
export function buildCinemaCameraPlan(
  track: AnimatedOutingTrack,
  overview: CameraPose,
  viewport: { width: number; height: number } = { width: 420, height: 740 },
  rotationMode: CameraRotationMode = 'dynamic'
): CinemaCameraPlan {
  const N = 220;
  const rawMx = new Array<number>(N);
  const rawMy = new Array<number>(N);
  const rawZoom = new Array<number>(N);

  const vw = Math.max(240, viewport.width);
  const vh = Math.max(320, viewport.height);
  const rotPreset = CAMERA_ROTATION_PRESETS[rotationMode];

  const zoomHeadroom = Math.max(0.45, Math.min(2.3, (10.4 - overview.zoom) * 0.52));
  const maxFollowZoom = Math.min(10.8, overview.zoom + zoomHeadroom);
  const flightFollowZoom = Math.min(
    maxFollowZoom,
    overview.zoom + Math.min(0.85, zoomHeadroom * 0.42)
  );
  // Extra close-up zoom around overnight stay destinations so hotels/stay cities feel rich and intimate
  const overnightStops = track.stops.filter((s) => s.isOvernight);
  const overnightBoost = Math.max(1.4, Math.min(2.4, (12.2 - maxFollowZoom) * 0.68));
  const overnightTargetZoom = Math.min(12.2, maxFollowZoom + overnightBoost);
  const overnightSigmaP = track.isPeriodTrack ? 0.048 : 0.09;

  const overviewMx = lngToMercatorX(overview.lng);
  const overviewMy = latToMercatorY(overview.lat);
  const overnightProx = new Array<number>(N);

  for (let i = 0; i < N; i++) {
    const p = i / (N - 1);
    const pt = sampleTrackPointFast(track, p);
    rawMx[i] = lngToMercatorX(pt.lng);
    rawMy[i] = latToMercatorY(pt.lat);

    let prox = 0;
    for (const s of overnightStops) {
      const d = (p - s.reachProgress) / overnightSigmaP;
      if (Math.abs(d) < 3.0) {
        const g = Math.exp(-0.5 * d * d);
        if (g > prox) prox = g;
      }
    }
    overnightProx[i] = prox;

    const baseZoom = pt.isFlight ? flightFollowZoom : maxFollowZoom;
    rawZoom[i] = baseZoom + (overnightTargetZoom - baseZoom) * prox;
  }

  const posSigma = track.isPeriodTrack ? 9.0 : 7.5;
  const smoothMx = gaussianSmoothSeries(rawMx, posSigma);
  const smoothMy = gaussianSmoothSeries(rawMy, posSigma);
  // Smooth local center series used near overnight stops (still smooth enough to avoid micro-jitter)
  const tightMx = gaussianSmoothSeries(rawMx, 2.4);
  const tightMy = gaussianSmoothSeries(rawMy, 2.4);

  const overviewPull = 0.03;
  const camMx = new Array<number>(N);
  const camMy = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    const prox = overnightProx[i];
    const localBlend = Math.min(1, prox * 1.05);
    const baseMx = smoothMx[i] * (1 - localBlend) + tightMx[i] * localBlend;
    const baseMy = smoothMy[i] * (1 - localBlend) + tightMy[i] * localBlend;
    const pull = overviewPull * (1 - prox);
    camMx[i] = baseMx * (1 - pull) + overviewMx * pull;
    camMy[i] = baseMy * (1 - pull) + overviewMy * pull;
  }

  // Dual-axis camera choreography along the route:
  // - Horizontal bearing leans gently with travel direction + slow cinematic S-curve orbit
  // - Vertical pitch tilts deeper during follow for 3D depth, returning cleanly to overview on start/end
  const rawBearing = new Array<number>(N);
  const rawPitch = new Array<number>(N);
  const isExtreme = rotationMode === 'extreme';
  const targetFollowPitch = Math.max(overview.pitch, rotPreset.followPitch);
  const maxAllowedPitch = isExtreme ? 66 : 59;
  const orbitCycles = isExtreme
    ? track.isPeriodTrack
      ? 2.0
      : 1.45
    : track.isPeriodTrack
      ? 1.65
      : 1.2;

  for (let i = 0; i < N; i++) {
    const p = i / (N - 1);
    if (rotPreset.maxBearingDeg > 0) {
      const iPrev = Math.max(0, i - 7);
      const iNext = Math.min(N - 1, i + 7);
      const vx = smoothMx[iNext] - smoothMx[iPrev];
      const vy = smoothMy[iNext] - smoothMy[iPrev];
      const vLen = Math.hypot(vx, vy);
      const eastBias = vLen > 1e-6 ? vx / vLen : 0;
      const orbitSwing = Math.sin(p * Math.PI * orbitCycles);
      const combined = isExtreme
        ? eastBias * 0.48 + orbitSwing * 0.9
        : eastBias * 0.5 + orbitSwing * 0.72;
      const gain = isExtreme ? 1.24 : 1.12;
      rawBearing[i] = overview.bearing + rotPreset.maxBearingDeg * Math.tanh(combined * gain);
    } else {
      rawBearing[i] = overview.bearing;
    }

    const pitchWave = Math.sin(p * Math.PI) * rotPreset.pitchBreathDeg;
    rawPitch[i] = Math.min(maxAllowedPitch, targetFollowPitch + pitchWave);
  }

  const smoothBearing =
    rotPreset.maxBearingDeg > 0
      ? gaussianSmoothSeries(rawBearing, isExtreme ? 11 : 14)
      : rawBearing;
  const smoothPitch = gaussianSmoothSeries(rawPitch, 12);

  const baseLookAhead = track.isPeriodTrack ? 5 : 6;
  const baseLookBack = 2;
  const strictSafeZoom = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    const prox = overnightProx[i];
    const lookAheadSteps =
      prox > 0.5 ? 0 : Math.max(1, Math.round(baseLookAhead * (1 - 0.85 * prox)));
    const lookBackSteps =
      prox > 0.5 ? 0 : Math.max(0, Math.round(baseLookBack * (1 - 0.85 * prox)));
    const bRad = (smoothBearing[i] * Math.PI) / 180;
    const cosB = Math.cos(bRad);
    const sinB = Math.sin(bRad);
    let maxDx = 0;
    let maxDy = 0;
    const jStart = Math.max(0, i - lookBackSteps);
    const jEnd = Math.min(N - 1, i + lookAheadSteps);
    for (let j = jStart; j <= jEnd; j++) {
      const rx = rawMx[j] - camMx[i];
      const ry = rawMy[j] - camMy[i];
      const dx = Math.abs(rx * cosB + ry * sinB);
      const dy = Math.abs(-rx * sinB + ry * cosB);
      if (dx > maxDx) maxDx = dx;
      if (dy > maxDy) maxDy = dy;
    }
    const safeZ = maxSafeZoomForDelta(maxDx, maxDy, vw, vh, smoothPitch[i]);
    strictSafeZoom[i] = Math.max(overview.zoom, Math.min(rawZoom[i], safeZ));
  }

  const envRadius = 5;
  const preEnvelope = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    const prox = overnightProx[i];
    const localRadius = prox > 0.5 ? 0 : Math.max(1, Math.round(envRadius * (1 - 0.8 * prox)));
    let minZ = strictSafeZoom[i];
    const lo = Math.max(0, i - localRadius);
    const hi = Math.min(N - 1, i + localRadius);
    for (let j = lo; j <= hi; j++) {
      if (strictSafeZoom[j] < minZ) minZ = strictSafeZoom[j];
    }
    preEnvelope[i] = minZ;
  }

  const smoothZoom = gaussianSmoothSeries(preEnvelope, 6.5);
  const samples = new Array<{
    mx: number;
    my: number;
    zoom: number;
    pitch: number;
    bearing: number;
    rawMx: number;
    rawMy: number;
  }>(N);
  for (let i = 0; i < N; i++) {
    samples[i] = {
      mx: camMx[i],
      my: camMy[i],
      zoom: Math.max(overview.zoom, Math.min(smoothZoom[i], strictSafeZoom[i])),
      pitch: smoothPitch[i],
      bearing: smoothBearing[i],
      rawMx: rawMx[i],
      rawMy: rawMy[i],
    };
  }

  const { warpToRouteProgress, stopReachTimelineT, overnightGlowNodes, recommendedExtraMs } =
    buildDurationTimeWarp(track);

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

  // Pre-compute M = 360 uniform timelineT samples (0..1) and Gaussian-smooth ALL camera channels
  // (center XY, pitch, bearing, zoom) in timeline space so close-up zooms glide with zero jitter!
  const M = 360;
  const tRawMx = new Array<number>(M);
  const tRawMy = new Array<number>(M);
  const tMx = new Array<number>(M);
  const tMy = new Array<number>(M);
  const tPitch = new Array<number>(M);
  const tBearing = new Array<number>(M);
  const tDesiredZoom = new Array<number>(M);
  const tStrictSafeZoom = new Array<number>(M);

  const tRawPitch = new Array<number>(M);
  const tRawBearing = new Array<number>(M);
  const tOrbMx = new Array<number>(M);
  const tOrbMy = new Array<number>(M);
  const tFollowW = new Array<number>(M);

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
    tFollowW[k] = followWeight;

    let ovProx = 0;
    for (const node of overnightGlowNodes) {
      const d = (t - node.reachT) / Math.max(0.042, node.glowSigmaT * 1.65);
      if (Math.abs(d) < 3.0) {
        const g = Math.exp(-0.5 * d * d);
        if (g > ovProx) ovProx = g;
      }
    }

    if (followWeight <= 0.0001) {
      tRawMx[k] = overviewMx;
      tRawMy[k] = overviewMy;
      tRawPitch[k] = overview.pitch;
      tRawBearing[k] = overview.bearing;
      tDesiredZoom[k] = overview.zoom;
      tOrbMx[k] = overviewMx;
      tOrbMy[k] = overviewMy;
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
    const fPitch = s0.pitch + (s1.pitch - s0.pitch) * f;
    const fBearing = s0.bearing + (s1.bearing - s0.bearing) * f;
    const orbMx = s0.rawMx + (s1.rawMx - s0.rawMx) * f;
    const orbMy = s0.rawMy + (s1.rawMy - s0.rawMy) * f;

    // Pull center smoothly toward the overnight stay orb so close-up zoom frames the hotel city cleanly
    const stayCenterPull = Math.min(0.88, ovProx * 0.88);
    const cMx = fMx + (orbMx - fMx) * stayCenterPull;
    const cMy = fMy + (orbMy - fMy) * stayCenterPull;
    const boostedZoom = Math.max(fZoom, fZoom + (overnightTargetZoom - fZoom) * ovProx);

    tRawMx[k] = overviewMx + (cMx - overviewMx) * followWeight;
    tRawMy[k] = overviewMy + (cMy - overviewMy) * followWeight;
    tDesiredZoom[k] = overview.zoom + (boostedZoom - overview.zoom) * followWeight;
    tRawPitch[k] = overview.pitch + (fPitch - overview.pitch) * followWeight;
    tRawBearing[k] = overview.bearing + (fBearing - overview.bearing) * followWeight;
    tOrbMx[k] = orbMx;
    tOrbMy[k] = orbMy;
  }

  // Timeline-space Gaussian smoothing on camera center XY, pitch, and bearing eliminates micro-jitter at high zoom!
  const smoothTimelineMx = gaussianSmoothSeries(tRawMx, 5.5);
  const smoothTimelineMy = gaussianSmoothSeries(tRawMy, 5.5);
  const smoothTimelinePitch = gaussianSmoothSeries(tRawPitch, 12);
  const smoothTimelineBearing = gaussianSmoothSeries(tRawBearing, isExtreme ? 12 : 15);

  for (let k = 0; k < M; k++) {
    const fw = tFollowW[k];
    if (fw <= 0.0001) {
      tMx[k] = overviewMx;
      tMy[k] = overviewMy;
      tPitch[k] = overview.pitch;
      tBearing[k] = overview.bearing;
      tStrictSafeZoom[k] = overview.zoom;
      continue;
    }

    const edgeMask = Math.min(1, fw * 1.35);
    const mx = overviewMx + (smoothTimelineMx[k] - overviewMx) * edgeMask;
    const my = overviewMy + (smoothTimelineMy[k] - overviewMy) * edgeMask;
    const pitch = overview.pitch + (smoothTimelinePitch[k] - overview.pitch) * edgeMask;
    const bearing = overview.bearing + (smoothTimelineBearing[k] - overview.bearing) * edgeMask;
    tMx[k] = mx;
    tMy[k] = my;
    tPitch[k] = pitch;
    tBearing[k] = bearing;

    const bRad = (bearing * Math.PI) / 180;
    const rx = tOrbMx[k] - mx;
    const ry = tOrbMy[k] - my;
    const orbDx = Math.abs(rx * Math.cos(bRad) + ry * Math.sin(bRad));
    const orbDy = Math.abs(-rx * Math.sin(bRad) + ry * Math.cos(bRad));
    const safeZ = maxSafeZoomForDelta(orbDx, orbDy, vw, vh, pitch);
    tStrictSafeZoom[k] = Math.max(overview.zoom, Math.min(tDesiredZoom[k], safeZ));
  }

  // Forward-backward slope-limited envelope + Gaussian smooth in timelineT space:
  // preserves overnight close-up zoom peaks while strictly bounding zoom velocity for buttery smooth motion!
  const tEnv = tStrictSafeZoom.slice();
  const maxStepSlope = 0.055;
  for (let k = 1; k < M; k++) {
    tEnv[k] = Math.min(tEnv[k], tEnv[k - 1] + maxStepSlope);
  }
  for (let k = M - 2; k >= 0; k--) {
    tEnv[k] = Math.min(tEnv[k], tEnv[k + 1] + maxStepSlope);
  }
  const tSmoothZoom = gaussianSmoothSeries(tEnv, 3.8);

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
      pitch: isEndpoint ? overview.pitch : tPitch[k],
      bearing: isEndpoint ? overview.bearing : tBearing[k],
    };
  }

  return {
    overview,
    rotationMode,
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
