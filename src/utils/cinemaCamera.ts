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
  }>;
  followPitch: number;
  followBearing: number;
}

function smootherstep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
}

// Web Mercator projection helpers so camera interpolation moves linearly in screen pixels
function lngToMercatorX(lng: number): number {
  return (lng + 180) / 360;
}

function latToMercatorY(lat: number): number {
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

  // Binary search leg containing targetKm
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

  // Binary search segment inside leg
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
 * Pre-computes a zero-phase Gaussian-smoothed cinema camera trajectory so the camera:
 * 1. Starts cleanly on the full overview (all visited municipalities visible)
 * 2. Glides smoothly into a gentle aerial zoom that tracks the moving light beam
 *    WITHOUT jerky snapping or whipping on corners (symmetric look-back/look-ahead smoothing)
 * 3. Pulls smoothly back out to the full overview upon arrival.
 */
export function buildCinemaCameraPlan(
  track: AnimatedOutingTrack,
  overview: CameraPose
): CinemaCameraPlan {
  const N = 220;
  const rawMx = new Array<number>(N);
  const rawMy = new Array<number>(N);
  const rawZoom = new Array<number>(N);

  // Target zoom boost during follow: larger boost for wide full-year/long trips, subtle boost for already-close local outings
  const zoomHeadroom = Math.max(0.45, Math.min(2.35, (10.4 - overview.zoom) * 0.52));
  const maxFollowZoom = Math.min(10.8, overview.zoom + zoomHeadroom);
  const flightFollowZoom = Math.min(maxFollowZoom, overview.zoom + Math.min(0.85, zoomHeadroom * 0.45));

  const overviewMx = lngToMercatorX(overview.lng);
  const overviewMy = latToMercatorY(overview.lat);

  // Sample raw path points + adaptive zoom
  for (let i = 0; i < N; i++) {
    const p = i / (N - 1);
    const pt = sampleTrackPointFast(track, p);
    rawMx[i] = lngToMercatorX(pt.lng);
    rawMy[i] = latToMercatorY(pt.lat);
    rawZoom[i] = pt.isFlight ? flightFollowZoom : maxFollowZoom;
  }

  // Also gently ease zoom back when instantaneous Mercator velocity is very high (fast inter-city jumps)
  for (let i = 0; i < N; i++) {
    const prevIdx = Math.max(0, i - 4);
    const nextIdx = Math.min(N - 1, i + 4);
    const vel = Math.hypot(rawMx[nextIdx] - rawMx[prevIdx], rawMy[nextIdx] - rawMy[prevIdx]);
    // Large rapid travel across Japan -> soften zoom so motion feels like a smooth aerial pan
    if (vel > 0.008) {
      const tSlow = Math.min(1, (vel - 0.008) / 0.03);
      rawZoom[i] = rawZoom[i] * (1 - tSlow) + flightFollowZoom * tSlow;
    }
  }

  // Heavy zero-phase Gaussian smoothing eliminates all corner twitching & keeps orb naturally inside central safe zone
  const posSigma = track.isPeriodTrack ? 14 : 11;
  const zoomSigma = track.isPeriodTrack ? 18 : 14;
  const smoothMx = gaussianSmoothSeries(rawMx, posSigma);
  const smoothMy = gaussianSmoothSeries(rawMy, posSigma);
  const smoothZoom = gaussianSmoothSeries(rawZoom, zoomSigma);

  // Subtle overview gravity (8%) keeps wide framing balanced without rigidly pinning the orb to dead center
  const overviewPull = 0.08;
  const samples = new Array<{ mx: number; my: number; zoom: number }>(N);
  for (let i = 0; i < N; i++) {
    samples[i] = {
      mx: smoothMx[i] * (1 - overviewPull) + overviewMx * overviewPull,
      my: smoothMy[i] * (1 - overviewPull) + overviewMy * overviewPull,
      zoom: smoothZoom[i],
    };
  }

  return {
    overview,
    samples,
    followPitch: Math.min(48, overview.pitch + 7),
    followBearing: overview.bearing - 3,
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

  // Linearly interpolate the pre-smoothed Mercator camera curve
  const idxF = routeProgress * (plan.samples.length - 1);
  const i0 = Math.floor(idxF);
  const i1 = Math.min(plan.samples.length - 1, i0 + 1);
  const f = idxF - i0;
  const s0 = plan.samples[i0];
  const s1 = plan.samples[i1];

  const followMx = s0.mx + (s1.mx - s0.mx) * f;
  const followMy = s0.my + (s1.my - s0.my) * f;
  const followZoom = s0.zoom + (s1.zoom - s0.zoom) * f;

  const ovMx = lngToMercatorX(plan.overview.lng);
  const ovMy = latToMercatorY(plan.overview.lat);

  const mx = ovMx + (followMx - ovMx) * followWeight;
  const my = ovMy + (followMy - ovMy) * followWeight;

  return {
    pose: {
      lng: mercatorXToLng(mx),
      lat: mercatorYToLat(my),
      zoom: plan.overview.zoom + (followZoom - plan.overview.zoom) * followWeight,
      pitch: plan.overview.pitch + (plan.followPitch - plan.overview.pitch) * followWeight,
      bearing: plan.overview.bearing + (plan.followBearing - plan.overview.bearing) * followWeight,
    },
    routeProgress,
    phase,
  };
}
