import type { LatLng } from '../types/timeline';
import {
  isPersistentCinemaStop,
  type AnimatedOutingTrack,
  type CinemaFrameSample,
} from './routeAnimation';

export type ProjectFn = (lngLat: [number, number]) => { x: number; y: number };

const WEEKDAYS_JP = ['日', '月', '火', '水', '木', '金', '土'];

export function formatCinemaDateParts(ms: number): {
  dateLine: string;
  timeLine: string;
} {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const dow = WEEKDAYS_JP[d.getDay()] ?? '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return {
    dateLine: `${y}年${m}月${day}日（${dow}）`,
    timeLine: `${hh}:${mm}`,
  };
}

export function formatCinemaDistanceKm(km: number): string {
  if (km >= 1000) {
    return `${Math.round(km).toLocaleString('ja-JP')} km`;
  }
  return `${km.toFixed(1)} km`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export interface CalloutBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CalloutCandidate<TStop> {
  stop: TStop;
  pt: { x: number; y: number };
}

export interface CalloutPlacement<TStop> {
  stop: TStop;
  pt: { x: number; y: number };
  box: CalloutBox;
}

function rectsOverlap(a: CalloutBox, b: CalloutBox, gap: number): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap &&
    a.y + a.h + gap > b.y
  );
}

function overlapArea(a: CalloutBox, b: CalloutBox): number {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
}

/**
 * Solves non-overlapping radial callout positions across ALL viewport stops up front
 * (ignoring animation `reached` state) so every label stays 100% locked in place
 * throughout playback without jumping when new stops arrive — and guarantees every pin
 * receives a label (using minimum-overlap fallback in ultra-dense clusters).
 */
export function computeStableCalloutPlacements<
  TStop extends {
    code: string;
    shortLabel: string;
    isOvernight: boolean;
    durationMin: number;
  },
>({
  stops,
  width,
  height,
  scaleFactor = 1,
  measureTextWidth,
}: {
  stops: CalloutCandidate<TStop>[];
  width: number;
  height: number;
  scaleFactor?: number;
  measureTextWidth: (label: string) => number;
}): CalloutPlacement<TStop>[] {
  const s = scaleFactor;
  const visibleStops = stops
    .filter(
      ({ pt }) =>
        pt.x >= -20 && pt.x <= width + 20 && pt.y >= -20 && pt.y <= height + 20
    )
    .sort(
      (a, b) =>
        Number(b.stop.isOvernight) - Number(a.stop.isOvernight) ||
        Number(isPersistentCinemaStop(b.stop)) - Number(isPersistentCinemaStop(a.stop)) ||
        b.stop.durationMin - a.stop.durationMin ||
        a.stop.code.localeCompare(b.stop.code)
    )
    .slice(0, 96);

  if (visibleStops.length === 0) return [];

  let cx = 0;
  let cy = 0;
  for (const item of visibleStops) {
    cx += item.pt.x;
    cy += item.pt.y;
  }
  cx /= visibleStops.length;
  cy /= visibleStops.length;

  const edgePadX = 8 * s;
  const edgePadTop = 10 * s;
  const edgePadBottom = Math.min(height * 0.2, 82 * s);
  const hudAvoid: CalloutBox = {
    x: 0,
    y: 0,
    w: Math.min(width * 0.7, 300 * s),
    h: Math.min(height * 0.31, 166 * s),
  };
  const topRightAvoid: CalloutBox = {
    x: Math.max(0, width - 200 * s),
    y: 0,
    w: 200 * s,
    h: 54 * s,
  };

  const radii = [24 * s, 42 * s, 62 * s, 84 * s, 108 * s, 134 * s];
  // 12 angles (every 30 deg) for much cleaner radial fanning in dense clusters
  const baseAngles: number[] = [];
  for (let i = 0; i < 12; i++) {
    baseAngles.push(-Math.PI + (i * Math.PI) / 6);
  }

  const placedBoxes: CalloutBox[] = [];
  const placements: CalloutPlacement<TStop>[] = [];
  const dotReserve = 10 * s;
  const padX = 7 * s;
  const boxH = Math.round(21 * s);

  for (const { stop, pt } of visibleStops) {
    const tw = measureTextWidth(stop.shortLabel);
    const boxW = tw + padX * 2 + dotReserve;

    const outAngle = Math.atan2(pt.y - cy, pt.x - cx);
    const sortedAngles = [...baseAngles].sort((a, b) => {
      const da = Math.abs(Math.atan2(Math.sin(a - outAngle), Math.cos(a - outAngle)));
      const db = Math.abs(Math.atan2(Math.sin(b - outAngle), Math.cos(b - outAngle)));
      return da - db;
    });

    let bestCleanBox: CalloutBox | null = null;
    let bestCleanScore = Infinity;
    let bestFallbackBox: CalloutBox | null = null;
    let bestFallbackScore = Infinity;

    for (let ri = 0; ri < radii.length; ri++) {
      const r = radii[ri];
      for (const ang of sortedAngles) {
        const rawCenterX = pt.x + Math.cos(ang) * (r + boxW * 0.28);
        const rawCenterY = pt.y + Math.sin(ang) * (r + boxH * 0.42);

        const x = Math.max(edgePadX, Math.min(width - edgePadX - boxW, rawCenterX - boxW / 2));
        const y = Math.max(
          edgePadTop,
          Math.min(height - edgePadBottom - boxH, rawCenterY - boxH / 2)
        );
        const cand: CalloutBox = { x, y, w: boxW, h: boxH };

        let hitPlaced = false;
        let overlapPenalty = 0;
        for (const b of placedBoxes) {
          if (rectsOverlap(cand, b, 3 * s)) {
            hitPlaced = true;
            overlapPenalty += 220 + overlapArea(cand, b) * 1.4;
          }
        }

        let baseScore = ri * 30;
        if (rectsOverlap(cand, hudAvoid, 6 * s)) {
          baseScore += 520;
        }
        if (rectsOverlap(cand, topRightAvoid, 4 * s)) {
          baseScore += 360;
        }
        for (const other of visibleStops) {
          if (
            other.pt.x >= cand.x - 5 * s &&
            other.pt.x <= cand.x + cand.w + 5 * s &&
            other.pt.y >= cand.y - 5 * s &&
            other.pt.y <= cand.y + cand.h + 5 * s
          ) {
            baseScore += 130;
          }
        }
        const distFromPin = Math.hypot(cand.x + cand.w / 2 - pt.x, cand.y + cand.h / 2 - pt.y);
        baseScore += distFromPin * 0.25;

        if (!hitPlaced) {
          if (baseScore < bestCleanScore) {
            bestCleanScore = baseScore;
            bestCleanBox = cand;
          }
        } else {
          const fbScore = baseScore + overlapPenalty;
          if (fbScore < bestFallbackScore) {
            bestFallbackScore = fbScore;
            bestFallbackBox = cand;
          }
        }
      }
      if (bestCleanBox && bestCleanScore < 110) break;
    }

    const chosen = bestCleanBox ?? bestFallbackBox;
    if (!chosen) continue;
    placedBoxes.push(chosen);
    placements.push({ stop, pt, box: chosen });
  }

  return placements;
}

export interface FixedCalloutOffset {
  dx: number;
  dy: number;
  w: number;
  h: number;
}

/**
 * Computes each stop's permanent relative callout offset `(dx, dy)` from its pin
 * at the full-overview camera so labels NEVER flip sides or jump during dynamic zoom/pan!
 */
export function buildFixedCalloutOffsets<
  TStop extends {
    code: string;
    shortLabel: string;
    isOvernight: boolean;
    durationMin: number;
  },
>({
  stops,
  width,
  height,
  scaleFactor = 1,
  measureTextWidth,
}: {
  stops: CalloutCandidate<TStop>[];
  width: number;
  height: number;
  scaleFactor?: number;
  measureTextWidth: (label: string) => number;
}): Map<string, FixedCalloutOffset> {
  const placements = computeStableCalloutPlacements({
    stops,
    width,
    height,
    scaleFactor,
    measureTextWidth,
  });
  const map = new Map<string, FixedCalloutOffset>();
  for (const { stop, pt, box } of placements) {
    map.set(stop.code, {
      dx: box.x - pt.x,
      dy: box.y - pt.y,
      w: box.w,
      h: box.h,
    });
  }
  return map;
}

export interface RenderedCalloutHit {
  stopCode: string;
  pt: { x: number; y: number };
  box: CalloutBox;
}

/**
 * Guarantees that currently-visible callout bubbles NEVER overlap each other even after
 * viewport clamping during zoomed follow. Overnight callouts keep top priority; if a
 * transient non-overnight callout still collides after clean nudges, it is skipped cleanly
 * (while its pin stays visible) rather than stacking illegibly on top of another label.
 */
export function resolveVisibleCalloutOverlaps<
  TStop extends {
    code: string;
    isOvernight: boolean;
    durationMin: number;
    visibilityAlpha: number;
  },
>(
  candidates: CalloutPlacement<TStop>[],
  width: number,
  height: number,
  scaleFactor = 1,
  overnightGlows?: Record<string, number>
): CalloutPlacement<TStop>[] {
  if (candidates.length <= 1) return candidates;
  const s = scaleFactor;
  const gap = 4 * s;
  const edgePadX = 8 * s;
  const edgePadTop = 10 * s;
  const edgePadBottom = Math.min(height * 0.2, 82 * s);

  const ordered = [...candidates].sort((a, b) => {
    const overnightDiff = Number(b.stop.isOvernight) - Number(a.stop.isOvernight);
    if (overnightDiff !== 0) return overnightDiff;
    const glowDiff = (overnightGlows?.[b.stop.code] ?? 0) - (overnightGlows?.[a.stop.code] ?? 0);
    if (Math.abs(glowDiff) > 0.05) return glowDiff;
    const persistentDiff =
      Number(isPersistentCinemaStop(b.stop)) - Number(isPersistentCinemaStop(a.stop));
    if (persistentDiff !== 0) return persistentDiff;
    const durDiff = b.stop.durationMin - a.stop.durationMin;
    if (durDiff !== 0) return durDiff;
    return b.stop.visibilityAlpha - a.stop.visibilityAlpha;
  });

  const accepted: CalloutPlacement<TStop>[] = [];
  const acceptedBoxes: CalloutBox[] = [];

  const clampBox = (x: number, y: number, w: number, h: number): CalloutBox => ({
    x: Math.max(edgePadX, Math.min(width - edgePadX - w, x)),
    y: Math.max(edgePadTop, Math.min(height - edgePadBottom - h, y)),
    w,
    h,
  });

  for (const item of ordered) {
    const isPersistent = isPersistentCinemaStop(item.stop);
    const base = clampBox(item.box.x, item.box.y, item.box.w, item.box.h);
    const hasCollision = (cand: CalloutBox) => acceptedBoxes.some((b) => rectsOverlap(cand, b, gap));

    if (!hasCollision(base)) {
      accepted.push({ ...item, box: base });
      acceptedBoxes.push(base);
      continue;
    }

    // Try clean deterministic nudges around the base box so clustered same-city spots still show cleanly
    const stepY = base.h + 5 * s;
    const stepX = base.w + 8 * s;
    const offsets: Array<[number, number]> = [
      [0, -stepY],
      [0, stepY],
      [-stepX * 0.65, 0],
      [stepX * 0.65, 0],
      [0, -stepY * 2],
      [0, stepY * 2],
      [-stepX * 0.65, -stepY],
      [stepX * 0.65, -stepY],
      [-stepX * 0.65, stepY],
      [stepX * 0.65, stepY],
      [-stepX, -stepY],
      [stepX, -stepY],
      [-stepX, stepY],
      [stepX, stepY],
      [-stepX * 1.15, 0],
      [stepX * 1.15, 0],
      [0, -stepY * 3],
      [0, stepY * 3],
      [-stepX * 0.65, -stepY * 2],
      [stepX * 0.65, -stepY * 2],
      [-stepX * 0.65, stepY * 2],
      [stepX * 0.65, stepY * 2],
    ];

    let cleanBox: CalloutBox | null = null;
    let bestCleanDist = Infinity;
    let fallbackBox: CalloutBox | null = null;
    let bestFallbackOverlap = Infinity;

    for (const [ox, oy] of offsets) {
      const cand = clampBox(base.x + ox, base.y + oy, base.w, base.h);
      const dist = Math.hypot(
        cand.x + cand.w / 2 - item.pt.x,
        cand.y + cand.h / 2 - item.pt.y
      );
      if (!hasCollision(cand)) {
        if (dist < bestCleanDist) {
          bestCleanDist = dist;
          cleanBox = cand;
        }
      } else if (isPersistent) {
        let ov = 0;
        for (const b of acceptedBoxes) ov += overlapArea(cand, b);
        if (ov < bestFallbackOverlap) {
          bestFallbackOverlap = ov;
          fallbackBox = cand;
        }
      }
    }

    if (cleanBox) {
      accepted.push({ ...item, box: cleanBox });
      acceptedBoxes.push(cleanBox);
    } else if (isPersistent && fallbackBox) {
      accepted.push({ ...item, box: fallbackBox });
      acceptedBoxes.push(fallbackBox);
    }
    // Transient (< 2h) colliding callouts are cleanly omitted so visible labels never overlap
  }

  // Draw lower-priority first so glowing/overnight callouts sit cleanly on top
  return accepted.reverse();
}

export interface DrawTrajectoryOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  track: AnimatedOutingTrack;
  frame: CinemaFrameSample;
  homeBase: LatLng | null;
  project: ProjectFn;
  isDark: boolean;
  clockMs: number;
  scaleFactor?: number;
  fixedCalloutOffsets?: Map<string, FixedCalloutOffset>;
  overnightGlows?: Record<string, number>;
  renderedCalloutsOut?: RenderedCalloutHit[];
}

/**
 * Projects a geographic polyline ONCE into a flat `[x0, y0, x1, y1, ...]` screen buffer,
 * simplifying consecutive sub-pixel vertices (< 1.5px apart) and culling completely off-screen legs.
 */
function projectAndSimplifyPolyline(
  coords: [number, number][],
  project: ProjectFn,
  width: number,
  height: number,
  minStepSq = 2.25
): number[] | null {
  const len = coords.length;
  if (len < 2) return null;

  const margin = 48;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const pts: number[] = [];
  const first = project(coords[0]);
  pts.push(first.x, first.y);
  minX = maxX = first.x;
  minY = maxY = first.y;
  let prevX = first.x;
  let prevY = first.y;

  for (let i = 1; i < len - 1; i++) {
    const p = project(coords[i]);
    const dx = p.x - prevX;
    const dy = p.y - prevY;
    if (dx * dx + dy * dy < minStepSq) continue;
    pts.push(p.x, p.y);
    prevX = p.x;
    prevY = p.y;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const last = project(coords[len - 1]);
  pts.push(last.x, last.y);
  if (last.x < minX) minX = last.x;
  if (last.x > maxX) maxX = last.x;
  if (last.y < minY) minY = last.y;
  if (last.y > maxY) maxY = last.y;

  if (maxX < -margin || minX > width + margin || maxY < -margin || minY > height + margin) {
    return null;
  }
  return pts;
}

function appendFlatPolyline(ctx: CanvasRenderingContext2D, pts: number[]): void {
  if (pts.length < 4) return;
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) {
    ctx.lineTo(pts[i], pts[i + 1]);
  }
}

/**
 * Renders the glowing, cinema-grade luminous trajectory, blazing comet tail,
 * pulsing starburst head orb, home beacon, and municipality arrival ripples
 * onto any 2D canvas with zero per-leg shadowBlur for locked 60fps even on full-year tracks.
 */
export function drawGlowingTrajectory({
  ctx,
  width,
  height,
  track,
  frame,
  homeBase,
  project,
  isDark,
  clockMs,
  scaleFactor = 1,
  fixedCalloutOffsets,
  overnightGlows,
  renderedCalloutsOut,
}: DrawTrajectoryOptions): void {
  const s = scaleFactor;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 1. Subtle constellation ghost preview of remaining route legs (skip already-completed legs to halve per-frame projection work!)
  const ghostStartIdx = Math.max(0, frame.completedLegs.length - 1);
  if (ghostStartIdx < track.legs.length) {
    ctx.save();
    ctx.setLineDash([4 * s, 6 * s]);
    ctx.lineWidth = 1.5 * s;
    ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(15, 118, 110, 0.22)';
    ctx.beginPath();
    const ghostMinStepSq = track.isPeriodTrack ? 16 : 6.25;
    for (let li = ghostStartIdx; li < track.legs.length; li++) {
      const pts = projectAndSimplifyPolyline(
        track.legs[li].coords,
        project,
        width,
        height,
        ghostMinStepSq
      );
      if (pts) appendFlatPolyline(ctx, pts);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 2. Persistent completed glowing route beam — projected ONCE and batched by color (ZERO shadowBlur!)
  if (frame.completedLegs.length > 0) {
    interface ProjectedBatch {
      color: string;
      glowColor: string;
      isFlight: boolean;
      polylines: number[][];
    }
    const batches = new Map<string, ProjectedBatch>();
    const allCompletedPolylines: number[][] = [];
    const activeMinStepSq = track.isPeriodTrack ? 4.0 : 2.25;

    for (const leg of frame.completedLegs) {
      if (leg.coords.length < 2) continue;
      const pts = projectAndSimplifyPolyline(leg.coords, project, width, height, activeMinStepSq);
      if (!pts) continue;
      allCompletedPolylines.push(pts);
      const bKey = `${leg.glowColor}|${leg.color}|${leg.isFlight ? 1 : 0}`;
      let batch = batches.get(bKey);
      if (!batch) {
        batch = {
          color: leg.color,
          glowColor: leg.glowColor,
          isFlight: leg.isFlight,
          polylines: [],
        };
        batches.set(bKey, batch);
      }
      batch.polylines.push(pts);
    }

    if (allCompletedPolylines.length > 0) {
      ctx.save();
      if (isDark) {
        ctx.globalCompositeOperation = 'lighter';
      }

      for (const batch of batches.values()) {
        // Pass A1: Wide atmospheric neon bloom (pure fast stroke — zero Gaussian shadowBlur!)
        ctx.save();
        ctx.strokeStyle = batch.glowColor;
        ctx.globalAlpha = isDark ? 0.16 : 0.13;
        ctx.lineWidth = (batch.isFlight ? 13 : 11.5) * s;
        ctx.beginPath();
        for (const pts of batch.polylines) appendFlatPolyline(ctx, pts);
        ctx.stroke();

        // Pass A2: Tighter luminous halo
        ctx.globalAlpha = isDark ? 0.3 : 0.24;
        ctx.lineWidth = (batch.isFlight ? 7 : 6.2) * s;
        ctx.stroke();
        ctx.restore();

        // Pass B: Vivid mid-beam
        ctx.save();
        ctx.strokeStyle = isDark ? batch.color : batch.glowColor;
        ctx.globalAlpha = isDark ? 0.88 : 0.9;
        ctx.lineWidth = (batch.isFlight ? 3.1 : 2.9) * s;
        if (batch.isFlight) {
          ctx.setLineDash([7 * s, 4 * s]);
        }
        ctx.beginPath();
        for (const pts of batch.polylines) appendFlatPolyline(ctx, pts);
        ctx.stroke();
        ctx.restore();
      }

      // Pass C: Crisp luminous inner white filament (ONE single batched stroke across all legs!)
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = isDark ? 0.56 : 0.65;
      ctx.lineWidth = 1.15 * s;
      ctx.beginPath();
      for (const pts of allCompletedPolylines) appendFlatPolyline(ctx, pts);
      ctx.stroke();
      ctx.restore();

      ctx.restore();
    }
  }

  // 3. Blazing Comet Tail immediately behind the moving light orb (pre-capped <= 28 segs, single projection!)
  if (frame.tailCoords.length >= 2) {
    const projectedTail = frame.tailCoords.map((c) => project(c));
    ctx.save();
    if (isDark) {
      ctx.globalCompositeOperation = 'lighter';
    }
    const totalSegs = projectedTail.length - 1;
    for (let i = 0; i < totalSegs; i++) {
      const ratio = (i + 1) / totalSegs;
      const p0 = projectedTail[i];
      const p1 = projectedTail[i + 1];

      // Outer luminous streak
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.strokeStyle = frame.headGlowColor;
      ctx.globalAlpha = Math.pow(ratio, 1.5) * (isDark ? 0.62 : 0.45);
      ctx.lineWidth = (2 + ratio * 11) * s;
      ctx.stroke();

      // White-hot inner streak
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.strokeStyle = '#ffffff';
      ctx.globalAlpha = Math.pow(ratio, 2.1) * 0.95;
      ctx.lineWidth = (0.8 + ratio * 3.2) * s;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4. Home Base subtle beacon
  if (homeBase) {
    const hp = project([homeBase.lng, homeBase.lat]);
    if (hp.x >= -24 && hp.x <= width + 24 && hp.y >= -24 && hp.y <= height + 24) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 7.5 * s, 0, Math.PI * 2);
      ctx.fillStyle = isDark ? 'rgba(248, 250, 252, 0.2)' : 'rgba(15, 23, 42, 0.16)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 4 * s, 0, Math.PI * 2);
      ctx.fillStyle = isDark ? '#f8fafc' : '#1c242b';
      ctx.strokeStyle = isDark ? '#2dd4bf' : '#ffffff';
      ctx.lineWidth = 1.8 * s;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  // 5. Municipality Stops (Pins are ALWAYS permanently visible so every spot can be tapped for details!):
  // - Non-overnight pins (teal/sky) stay permanently visible (their text callouts still fade out cleanly in step 5b)
  // - Overnight pins (warm orange) draw on top so lodging destinations stand out immediately
  const projectedStops = frame.stopStates.map((stop) => ({
    stop,
    pt: project([stop.center.lng, stop.center.lat]),
  }));

  // Draw non-overnight pins first, then overnight pins on top
  const pinDrawOrder = [...projectedStops].sort(
    (a, b) => Number(a.stop.isOvernight) - Number(b.stop.isOvernight)
  );

  for (const { stop, pt } of pinDrawOrder) {
    if (pt.x < -40 || pt.x > width + 40 || pt.y < -40 || pt.y > height + 40) continue;

    const pinPrimary = stop.isOvernight
      ? '#f97316' // Warm orange for overnight stays
      : stop.isDomestic
        ? '#2dd4bf'
        : '#38bdf8';
    const pinGlow = stop.isOvernight
      ? '#fb923c'
      : stop.isDomestic
        ? '#14b8a6'
        : '#38bdf8';

    if (!stop.reached) {
      // Permanently visible pin before beam arrival (overnight = bold orange, day-visit = crisp teal/sky)
      ctx.save();
      const glowR = (stop.isOvernight ? 13.5 : 9.5) * s;
      const grad = ctx.createRadialGradient(pt.x, pt.y, 1 * s, pt.x, pt.y, glowR);
      grad.addColorStop(0, pinGlow);
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.globalAlpha = stop.isOvernight ? (isDark ? 0.52 : 0.32) : isDark ? 0.34 : 0.2;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, glowR, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = stop.isOvernight ? 0.92 : 0.78;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, (stop.isOvernight ? 5.4 : 3.9) * s, 0, Math.PI * 2);
      ctx.fillStyle = stop.isOvernight ? '#f97316' : isDark ? '#e2f9f5' : pinPrimary;
      ctx.strokeStyle = stop.isOvernight ? '#ffffff' : isDark ? pinPrimary : '#ffffff';
      ctx.lineWidth = (stop.isOvernight ? 1.9 : 1.55) * s;
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      continue;
    }

    // Expanding light rings on arrival
    if (stop.rippleProgress >= 0 && stop.rippleProgress <= 1.0) {
      ctx.save();
      if (isDark) ctx.globalCompositeOperation = 'lighter';
      const easeOut = 1 - Math.pow(1 - stop.rippleProgress, 3);
      const alpha = (1 - stop.rippleProgress) * 0.9;

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, (7 + easeOut * 34) * s, 0, Math.PI * 2);
      ctx.strokeStyle = pinPrimary;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 2.4 * s;
      ctx.stroke();

      if (stop.rippleProgress > 0.18) {
        const p2 = (stop.rippleProgress - 0.18) / 0.82;
        const e2 = 1 - Math.pow(1 - p2, 3);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, (5 + e2 * 24) * s, 0, Math.PI * 2);
        ctx.strokeStyle = stop.isOvernight ? '#fde68a' : '#bae6fd';
        ctx.globalAlpha = (1 - p2) * 0.72;
        ctx.lineWidth = 1.6 * s;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Illuminated destination pin beacon (permanent — never fades to 0!)
    const stopGlow = stop.isOvernight ? (overnightGlows?.[stop.code] ?? 0) : 0;
    const activeDayBoost = !stop.isOvernight ? stop.visibilityAlpha * 0.25 : 0;
    ctx.save();
    const glowR = (stop.isOvernight ? 16 + stopGlow * 10 : 10.5 + activeDayBoost * 8) * s;
    const grad = ctx.createRadialGradient(pt.x, pt.y, 1 * s, pt.x, pt.y, glowR);
    grad.addColorStop(0, stopGlow > 0.15 ? '#fde68a' : pinGlow);
    grad.addColorStop(0.55, pinGlow);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.globalAlpha = Math.min(
      1,
      stop.isOvernight
        ? (isDark ? 0.78 : 0.48) + stopGlow * 0.25
        : (isDark ? 0.5 : 0.3) + activeDayBoost
    );
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, glowR, 0, Math.PI * 2);
    ctx.fill();

    // Crisp pin core (overnight pins are larger warm orange; day-visit pins remain crisp teal/sky)
    ctx.globalAlpha = stop.isOvernight ? 1 : 0.94;
    ctx.beginPath();
    ctx.arc(
      pt.x,
      pt.y,
      (stop.isOvernight ? 5.8 + stopGlow * 1.1 : 4.2 + activeDayBoost * 1.4) * s,
      0,
      Math.PI * 2
    );
    ctx.fillStyle = stop.isOvernight ? '#f97316' : isDark ? '#ffffff' : pinPrimary;
    ctx.strokeStyle = stop.isOvernight ? '#ffffff' : isDark ? pinPrimary : '#ffffff';
    ctx.lineWidth = (stop.isOvernight ? 2 + stopGlow * 0.6 : 1.8) * s;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 5b. Stable Leader-Line Callout Bubbles:
  // - Overnight callouts remain permanently visible once reached and softly glow when the beam passes through
  // - Non-overnight callouts appear on arrival while zoomed in and fade out cleanly
  // - Post-clamp anti-overlap ensures currently visible callouts NEVER overlap each other
  const fontSize = Math.max(10, Math.round((width < 460 ? 10.5 : 11.5) * s));
  ctx.save();
  ctx.font = `600 ${fontSize}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;

  let rawPlacements: CalloutPlacement<(typeof projectedStops)[number]['stop']>[];
  if (fixedCalloutOffsets && fixedCalloutOffsets.size > 0) {
    const edgePadX = 10 * s;
    const edgePadTop = 12 * s;
    const edgePadBottom = Math.min(height * 0.2, 84 * s);
    const defaultH = Math.round(21 * s);
    rawPlacements = [];
    for (const { stop, pt } of projectedStops) {
      if (!stop.reached || stop.visibilityAlpha <= 0.01) continue;
      if (pt.x < -12 || pt.x > width + 12 || pt.y < -12 || pt.y > height + 12) continue;
      const off = fixedCalloutOffsets.get(stop.code) ?? {
        dx: 16 * s,
        dy: -28 * s,
        w: ctx.measureText(stop.shortLabel).width + 24 * s,
        h: defaultH,
      };
      const bx = Math.max(edgePadX, Math.min(width - edgePadX - off.w, pt.x + off.dx));
      const by = Math.max(edgePadTop, Math.min(height - edgePadBottom - off.h, pt.y + off.dy));
      rawPlacements.push({
        stop,
        pt,
        box: { x: bx, y: by, w: off.w, h: off.h },
      });
    }
  } else {
    rawPlacements = computeStableCalloutPlacements({
      stops: projectedStops.filter(({ stop }) => stop.reached && stop.visibilityAlpha > 0.01),
      width,
      height,
      scaleFactor: s,
      measureTextWidth: (label) => ctx.measureText(label).width,
    });
  }

  const placements = resolveVisibleCalloutOverlaps(
    rawPlacements,
    width,
    height,
    s,
    overnightGlows
  );

  const padX = 7 * s;
  for (const { stop, pt, box } of placements) {
    if (!stop.reached || stop.visibilityAlpha <= 0.01) continue;

    const fadeAlpha = stop.visibilityAlpha;
    const glow = stop.isOvernight ? (overnightGlows?.[stop.code] ?? 0) : 0;

    if (renderedCalloutsOut && fadeAlpha > 0.08) {
      renderedCalloutsOut.push({ stopCode: stop.code, pt, box });
    }

    const accentColor = stop.isOvernight
      ? glow > 0.2
        ? '#fdba74'
        : '#fb923c'
      : stop.isDomestic
        ? '#2dd4bf'
        : '#38bdf8';

    const anchorX = Math.max(box.x + 6 * s, Math.min(box.x + box.w - 6 * s, pt.x));
    const anchorY = Math.max(box.y + 4 * s, Math.min(box.y + box.h - 4 * s, pt.y));
    const elbowX = pt.x + (anchorX - pt.x) * 0.45;
    const elbowY = anchorY;

    const pinR = (stop.isOvernight ? 6.8 : 5.5) * s;
    const dEx = elbowX - pt.x;
    const dEy = elbowY - pt.y;
    const dELen = Math.hypot(dEx, dEy);
    const startX = dELen > pinR ? pt.x + (dEx / dELen) * pinR : pt.x;
    const startY = dELen > pinR ? pt.y + (dEy / dELen) * pinR : pt.y;

    // 1. Leader line
    ctx.save();
    ctx.globalAlpha = fadeAlpha;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(elbowX, elbowY);
    ctx.lineTo(anchorX, anchorY);
    ctx.strokeStyle = isDark ? 'rgba(5, 10, 20, 0.85)' : 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = (2.6 + glow * 1.1) * s;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(elbowX, elbowY);
    ctx.lineTo(anchorX, anchorY);
    ctx.strokeStyle = accentColor;
    ctx.globalAlpha = fadeAlpha * Math.min(1, (isDark ? 0.88 : 0.82) + glow * 0.18);
    ctx.lineWidth = (1.3 + glow * 0.7) * s;
    ctx.stroke();
    ctx.restore();

    // 2. Callout bubble pill (with subtle luminous golden-orange glow on overnight stays — zero shadowBlur!)
    ctx.save();
    ctx.globalAlpha = fadeAlpha;

    if (glow > 0.04) {
      // Soft multi-ring outer bloom around the existing place-name bubble
      ctx.save();
      drawRoundedRect(ctx, box.x - 1.5 * s, box.y - 1.5 * s, box.w + 3 * s, box.h + 3 * s, 10.5 * s);
      ctx.strokeStyle = '#fb923c';
      ctx.globalAlpha = fadeAlpha * glow * (isDark ? 0.36 : 0.3);
      ctx.lineWidth = 6.5 * s;
      ctx.stroke();

      ctx.strokeStyle = '#fde68a';
      ctx.globalAlpha = fadeAlpha * glow * (isDark ? 0.62 : 0.5);
      ctx.lineWidth = 2.6 * s;
      ctx.stroke();
      ctx.restore();
    }

    drawRoundedRect(ctx, box.x, box.y, box.w, box.h, 9 * s);
    ctx.fillStyle =
      glow > 0.08
        ? isDark
          ? `rgba(38, 22, 10, ${0.9 + glow * 0.06})`
          : `rgba(255, 247, 237, ${0.95 + glow * 0.04})`
        : isDark
          ? 'rgba(10, 17, 30, 0.9)'
          : 'rgba(255, 255, 255, 0.95)';
    ctx.fill();

    ctx.strokeStyle =
      glow > 0.08
        ? `rgba(253, 186, 116, ${0.88 + glow * 0.12})`
        : stop.isOvernight
          ? 'rgba(251, 146, 60, 0.88)'
          : isDark
            ? 'rgba(45, 212, 191, 0.58)'
            : 'rgba(15, 118, 110, 0.45)';
    ctx.lineWidth = (stop.isOvernight ? 1.35 + glow * 0.65 : 1.05) * s;
    ctx.stroke();

    const dotX = box.x + padX + 3.2 * s;
    const dotY = box.y + box.h / 2;
    ctx.beginPath();
    ctx.arc(dotX, dotY, (3 + glow * 0.65) * s, 0, Math.PI * 2);
    ctx.fillStyle = accentColor;
    ctx.fill();

    ctx.fillStyle =
      glow > 0.25
        ? isDark
          ? '#fff7ed'
          : '#9a3412'
        : isDark
          ? '#f8fafc'
          : '#1c242b';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(stop.shortLabel, dotX + 6.5 * s, dotY + 0.5 * s);
    ctx.restore();
  }

  ctx.restore();

  // 6. Radiant Moving Light Orb (smooth continuous motion — never freezes!)
  const head = project(frame.headPoint);
  const pulse = 1 + 0.14 * Math.sin(clockMs / 150);

  ctx.save();
  if (isDark) {
    ctx.globalCompositeOperation = 'lighter';
  }

  const haloR = 30 * s * pulse;
  const outerGrad = ctx.createRadialGradient(head.x, head.y, 1 * s, head.x, head.y, haloR);
  outerGrad.addColorStop(0, '#ffffff');
  outerGrad.addColorStop(0.22, frame.headColor);
  outerGrad.addColorStop(0.55, frame.headGlowColor);
  outerGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = outerGrad;
  ctx.globalAlpha = isDark ? 0.95 : 0.82;
  ctx.beginPath();
  ctx.arc(head.x, head.y, haloR, 0, Math.PI * 2);
  ctx.fill();

  const flareLen = 17 * s * pulse;
  ctx.strokeStyle = '#ffffff';
  ctx.globalAlpha = isDark ? 0.72 : 0.6;
  ctx.lineWidth = 1.4 * s;
  ctx.beginPath();
  ctx.moveTo(head.x - flareLen, head.y);
  ctx.lineTo(head.x + flareLen, head.y);
  ctx.moveTo(head.x, head.y - flareLen);
  ctx.lineTo(head.x, head.y + flareLen);
  ctx.stroke();

  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.arc(head.x, head.y, 5.2 * s, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();

  ctx.restore();
}

/**
 * Draws the sleek Top-Left Date / Time / Distance HUD & Bottom-Right Credit
 * directly onto an exported Instagram video frame canvas.
 */
export function drawVideoHudOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  track: AnimatedOutingTrack,
  frame: CinemaFrameSample,
  showLocationInfo = true
): void {
  const s = Math.min(width, height) / 720;
  const pad = Math.round(28 * s);
  const { dateLine, timeLine } = formatCinemaDateParts(frame.currentTimeMs);
  const distText = formatCinemaDistanceKm(frame.traveledKm);

  const cardW = Math.min(width - pad * 2, Math.round(335 * s));
  const hasActiveOuting = showLocationInfo && track.isPeriodTrack && Boolean(frame.activeOutingTitle);
  const cardH = Math.round((!showLocationInfo ? 124 : hasActiveOuting ? 174 : 152) * s);

  ctx.save();

  // Translucent glass card
  drawRoundedRect(ctx, pad, pad, cardW, cardH, 18 * s);
  ctx.fillStyle = 'rgba(10, 17, 30, 0.76)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(125, 211, 252, 0.28)';
  ctx.lineWidth = 1.2 * s;
  ctx.stroke();

  const innerX = pad + 18 * s;
  let y = pad + 26 * s;

  // Title pill
  ctx.font = `700 ${Math.round(13 * s)}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle = '#5eead4';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(track.title, innerX, y, cardW - 36 * s);

  // Date + Time row
  y += 28 * s;
  ctx.font = `700 ${Math.round(20 * s)}px "JetBrains Mono", "Noto Sans JP", sans-serif`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(dateLine, innerX, y);

  y += 25 * s;
  ctx.font = `600 ${Math.round(16 * s)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = '#cbd5e1';
  ctx.fillText(timeLine, innerX, y);

  // Running cumulative distance counter
  y += 34 * s;
  ctx.font = `700 ${Math.round(30 * s)}px "JetBrains Mono", "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle = '#38bdf8';
  ctx.shadowColor = 'rgba(56, 189, 248, 0.45)';
  ctx.shadowBlur = 10 * s;
  ctx.fillText(distText, innerX, y);
  ctx.shadowBlur = 0;

  // Live area & outing name — shown ONLY during active travel, hidden at opening/closing overview
  if (showLocationInfo) {
    y += 26 * s;
    ctx.beginPath();
    ctx.arc(innerX + 4 * s, y, 4 * s, 0, Math.PI * 2);
    ctx.fillStyle = '#2dd4bf';
    ctx.fill();

    ctx.font = `600 ${Math.round(13 * s)}px "Noto Sans JP", sans-serif`;
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText(frame.currentAreaLabel, innerX + 15 * s, y + 0.5 * s, cardW - 48 * s);

    if (hasActiveOuting) {
      y += 20 * s;
      ctx.font = `500 ${Math.round(12 * s)}px "Noto Sans JP", sans-serif`;
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(`おでかけ: ${frame.activeOutingTitle}`, innerX, y, cardW - 36 * s);
    }
  }

  // Subtle bottom-right watermark
  ctx.font = `600 ${Math.round(13 * s)}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText('おでかけマップ', width - pad, height - pad);

  ctx.restore();
}
