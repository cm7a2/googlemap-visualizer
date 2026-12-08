import type { AnimatedOutingTrack } from './routeAnimation';

export interface CameraPose {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}

export interface CinemaCameraSample {
  pose: CameraPose;
  routeProgress: number;
  phase: 'opening' | 'follow' | 'closing';
}

export interface CinemaCameraPlan {
  overview: CameraPose;
  samples: Array<{
    mx: number;
    my: number;
    zoom: number;
    rawMx: number;
    rawMy: number;
  }>;
  viewportWidth: number;
  viewportHeight: number;
  followPitch: number;
  followBearing: number;
}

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
 * Maps normalized cinema timeline progress `timelineT` (0..1) into route progress (0..1):
 * - 0.00..0.06: opening hold on full overview (routeProgress = 0)
 * - 0.06..0.86: smooth travel along the entire route (routeProgress 0 -> 1)
 * - 0.86..1.00: closing pull-back & hero hold on full overview (routeProgress = 1)
 */
export function timelineToRouteProgress(timelineT: number): number {
  const t = Math.max(0, Math.min(1, timelineT));
  const startT = 0.06;
  const endT = 0.86;
  if (t <= startT) return 0;
  if (t >= endT) return 1;
  return (t - startT) / (endT - startT);
}

/**
 * Inverse mapping so scrubbing or initial jump can find the timeline position for a route progress.
 */
export function routeProgressToTimeline(routeProgress: number): number {
  const p = Math.max(0, Math.min(1, routeProgress));
  return 0.06 + p * 0.8;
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
  // Extra vertical safety margin accounts for top-left HUD, bottom playback dock, and ~44deg oblique pitch foreshortening
  const safeHalfH = Math.max(90, viewportHeight * 0.25) * 0.72;

  const zoomX = dx > 1e-7 ? Math.log2(safeHalfW / (512 * dx)) : 14;
  const zoomY = dy > 1e-7 ? Math.log2(safeHalfH / (512 * dy)) : 14;
  return Math.min(zoomX, zoomY);
}

/**
 * Pre-computes a zero-phase Gaussian-smoothed cinema camera trajectory with a mathematical
 * safe-frame zoom envelope so:
 * 1. Opening starts cleanly on the full overview (all visited municipalities visible)
 * 2. Follow phase glides smoothly without corner jitter AND dynamically pulls back zoom
 *    ahead of fast jumps so the moving beam AND its destination NEVER clip off-screen
 * 3. Closing pulls smoothly back out to the full overview upon arrival.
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

  // Target zoom boost during follow: larger boost for wide full-year/long trips, subtle boost for local outings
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

  // Zero-phase Gaussian smoothing eliminates corner twitching while keeping camera closer to the orb
  const posSigma = track.isPeriodTrack ? 8.5 : 7.0;
  const smoothMx = gaussianSmoothSeries(rawMx, posSigma);
  const smoothMy = gaussianSmoothSeries(rawMy, posSigma);

  // Slight overview gravity (3%) keeps wide balance without dragging destinations out of frame
  const overviewPull = 0.03;
  const camMx = new Array<number>(N);
  const camMy = new Array<number>(N);
  for (let i = 0; i < N; i++) {
    camMx[i] = smoothMx[i] * (1 - overviewPull) + overviewMx * overviewPull;
    camMy[i] = smoothMy[i] * (1 - overviewPull) + overviewMy * overviewPull;
  }

  // Safe-frame zoom envelope: guarantee BOTH current orb AND upcoming destination (look-ahead window)
  // stay strictly inside the viewport safe zone at every single sample!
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

  // Pre-anticipate zoom pullouts smoothly using a rolling minimum + Gaussian smooth,
  // then enforce `Math.min(smoothed, strictSafeZoom)` so it NEVER clips even at peak speed!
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

  return {
    overview,
    samples,
    viewportWidth: vw,
    viewportHeight: vh,
    followPitch: Math.min(46, overview.pitch + 6),
    followBearing: overview.bearing - 2,
  };
}

/**
 * Evaluates the deterministic cinema camera pose & route progress for any timelineT in [0, 1].
 */
export function sampleCinemaCamera(
  plan: CinemaCameraPlan,
  rawTimelineT: number
): CinemaCameraSample {
  const t = Math.max(0, Math.min(1, rawTimelineT));
  const routeProgress = timelineToRouteProgress(t);

  // Blend factor: 0 = full overview, 1 = zoomed aerial follow
  let followWeight = 0;
  let phase: CinemaCameraSample['phase'] = 'follow';
  if (t <= 0.04) {
    followWeight = 0;
    phase = 'opening';
  } else if (t < 0.17) {
    followWeight = smootherstep((t - 0.04) / 0.13);
    phase = 'opening';
  } else if (t <= 0.83) {
    followWeight = 1;
    phase = 'follow';
  } else if (t < 0.96) {
    followWeight = 1 - smootherstep((t - 0.83) / 0.13);
    phase = 'closing';
  } else {
    followWeight = 0;
    phase = 'closing';
  }

  if (followWeight <= 0.0001) {
    return {
      pose: { ...plan.overview },
      routeProgress,
      phase,
    };
  }

  const idxF = routeProgress * (plan.samples.length - 1);
  const i0 = Math.floor(idxF);
  const i1 = Math.min(plan.samples.length - 1, i0 + 1);
  const f = idxF - i0;
  const s0 = plan.samples[i0];
  const s1 = plan.samples[i1];

  const followMx = s0.mx + (s1.mx - s0.mx) * f;
  const followMy = s0.my + (s1.my - s0.my) * f;
  const followZoom = s0.zoom + (s1.zoom - s0.zoom) * f;
  const orbMx = s0.rawMx + (s1.rawMx - s0.rawMx) * f;
  const orbMy = s0.rawMy + (s1.rawMy - s0.rawMy) * f;

  const ovMx = lngToMercatorX(plan.overview.lng);
  const ovMy = latToMercatorY(plan.overview.lat);

  const mx = ovMx + (followMx - ovMx) * followWeight;
  const my = ovMy + (followMy - ovMy) * followWeight;
  let zoom = plan.overview.zoom + (followZoom - plan.overview.zoom) * followWeight;

  // Final safety guard during opening/closing blend transitions too so the orb NEVER clips off-screen
  const blendSafeZ = maxSafeZoomForDelta(
    Math.abs(orbMx - mx),
    Math.abs(orbMy - my),
    plan.viewportWidth,
    plan.viewportHeight
  );
  zoom = Math.max(plan.overview.zoom, Math.min(zoom, blendSafeZ));

  return {
    pose: {
      lng: mercatorXToLng(mx),
      lat: mercatorYToLat(my),
      zoom,
      pitch: plan.overview.pitch + (plan.followPitch - plan.overview.pitch) * followWeight,
      bearing: plan.overview.bearing + (plan.followBearing - plan.overview.bearing) * followWeight,
    },
    routeProgress,
    phase,
  };
}
