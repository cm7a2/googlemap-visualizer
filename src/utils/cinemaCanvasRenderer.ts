import type { LatLng } from '../types/timeline';
import type { AnimatedOutingTrack, CinemaFrameSample } from './routeAnimation';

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

function drawPolylinePath(
  ctx: CanvasRenderingContext2D,
  coords: [number, number][],
  project: ProjectFn
): void {
  if (coords.length < 2) return;
  ctx.beginPath();
  const first = project(coords[0]);
  ctx.moveTo(first.x, first.y);
  for (let i = 1; i < coords.length; i++) {
    const p = project(coords[i]);
    ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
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

/**
 * Solves non-overlapping radial callout positions across ALL viewport stops up front
 * (ignoring animation `reached` state) so every label stays 100% locked in place
 * throughout playback without jumping when new stops arrive.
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
        b.stop.durationMin - a.stop.durationMin ||
        a.stop.code.localeCompare(b.stop.code)
    )
    .slice(0, 14);

  if (visibleStops.length === 0) return [];

  let cx = 0;
  let cy = 0;
  for (const item of visibleStops) {
    cx += item.pt.x;
    cy += item.pt.y;
  }
  cx /= visibleStops.length;
  cy /= visibleStops.length;

  const edgePadX = 10 * s;
  const edgePadTop = 12 * s;
  const edgePadBottom = Math.min(height * 0.2, 84 * s);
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

  const radii = [28 * s, 50 * s, 76 * s, 104 * s, 134 * s];
  const baseAngles = [
    -Math.PI / 4, // NE
    (-3 * Math.PI) / 4, // NW
    Math.PI / 4, // SE
    (3 * Math.PI) / 4, // SW
    0, // E
    Math.PI, // W
    -Math.PI / 2, // N
    Math.PI / 2, // S
  ];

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

    let bestBox: CalloutBox | null = null;
    let bestScore = Infinity;

    for (let ri = 0; ri < radii.length; ri++) {
      const r = radii[ri];
      for (const ang of sortedAngles) {
        const rawCenterX = pt.x + Math.cos(ang) * (r + boxW * 0.3);
        const rawCenterY = pt.y + Math.sin(ang) * (r + boxH * 0.42);

        const x = Math.max(edgePadX, Math.min(width - edgePadX - boxW, rawCenterX - boxW / 2));
        const y = Math.max(
          edgePadTop,
          Math.min(height - edgePadBottom - boxH, rawCenterY - boxH / 2)
        );
        const cand: CalloutBox = { x, y, w: boxW, h: boxH };

        let hitPlaced = false;
        for (const b of placedBoxes) {
          if (rectsOverlap(cand, b, 4 * s)) {
            hitPlaced = true;
            break;
          }
        }
        if (hitPlaced) continue;

        let score = ri * 34;
        if (rectsOverlap(cand, hudAvoid, 6 * s)) {
          score += 520;
        }
        if (rectsOverlap(cand, topRightAvoid, 4 * s)) {
          score += 360;
        }
        for (const other of visibleStops) {
          if (
            other.pt.x >= cand.x - 6 * s &&
            other.pt.x <= cand.x + cand.w + 6 * s &&
            other.pt.y >= cand.y - 6 * s &&
            other.pt.y <= cand.y + cand.h + 6 * s
          ) {
            score += 140;
          }
        }
        const distFromPin = Math.hypot(cand.x + cand.w / 2 - pt.x, cand.y + cand.h / 2 - pt.y);
        score += distFromPin * 0.25;

        if (score < bestScore) {
          bestScore = score;
          bestBox = cand;
        }
      }
      if (bestBox && bestScore < 120) break;
    }

    if (!bestBox) continue;
    placedBoxes.push(bestBox);
    placements.push({ stop, pt, box: bestBox });
  }

  return placements;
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
}

/**
 * Renders the glowing, cinema-grade luminous trajectory, blazing comet tail,
 * pulsing starburst head orb, home beacon, and municipality arrival ripples
 * onto any 2D canvas (both live fullscreen overlay and Instagram video compositor).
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
}: DrawTrajectoryOptions): void {
  const s = scaleFactor;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 1. Subtle constellation ghost preview of the entire route
  ctx.save();
  ctx.setLineDash([4 * s, 6 * s]);
  ctx.lineWidth = 1.6 * s;
  ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(15, 118, 110, 0.22)';
  for (const leg of track.legs) {
    drawPolylinePath(ctx, leg.coords, project);
  }
  ctx.restore();

  // 2. Persistent completed glowing route beam
  ctx.save();
  if (isDark) {
    ctx.globalCompositeOperation = 'lighter';
  }
  for (const leg of frame.completedLegs) {
    if (leg.coords.length < 2) continue;

    // Pass A: Soft atmospheric bloom
    ctx.save();
    ctx.strokeStyle = isDark ? leg.glowColor : leg.glowColor;
    ctx.globalAlpha = isDark ? 0.34 : 0.26;
    ctx.lineWidth = (leg.isFlight ? 11 : 9.5) * s;
    ctx.shadowColor = leg.glowColor;
    ctx.shadowBlur = 16 * s;
    drawPolylinePath(ctx, leg.coords, project);
    ctx.restore();

    // Pass B: Vivid mid-beam
    ctx.save();
    ctx.strokeStyle = isDark ? leg.color : leg.glowColor;
    ctx.globalAlpha = isDark ? 0.85 : 0.88;
    ctx.lineWidth = (leg.isFlight ? 3.2 : 3.0) * s;
    if (leg.isFlight) {
      ctx.setLineDash([7 * s, 4 * s]);
    }
    drawPolylinePath(ctx, leg.coords, project);
    ctx.restore();

    // Pass C: Crisp luminous inner filament
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.globalAlpha = isDark ? 0.55 : 0.65;
    ctx.lineWidth = 1.15 * s;
    drawPolylinePath(ctx, leg.coords, project);
    ctx.restore();
  }
  ctx.restore();

  // 3. Blazing Comet Tail immediately behind the moving light orb
  if (frame.tailCoords.length >= 2) {
    ctx.save();
    if (isDark) {
      ctx.globalCompositeOperation = 'lighter';
    }
    const totalSegs = frame.tailCoords.length - 1;
    for (let i = 0; i < totalSegs; i++) {
      const ratio = (i + 1) / totalSegs; // 0 (tail end) -> 1 (right behind orb)
      const p0 = project(frame.tailCoords[i]);
      const p1 = project(frame.tailCoords[i + 1]);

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

  // 5. Municipality Stops (Orange pins for overnight stays, Teal/Sky for day visits) + Arrival Ripples
  const projectedStops = frame.stopStates.map((stop) => ({
    stop,
    pt: project([stop.center.lng, stop.center.lat]),
  }));

  for (const { stop, pt } of projectedStops) {
    if (!stop.reached) {
      // Dormant destination dot (subtle orange tint if overnight, muted slate/teal otherwise)
      ctx.save();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, (stop.isOvernight ? 4.0 : 3.2) * s, 0, Math.PI * 2);
      ctx.fillStyle = stop.isOvernight
        ? 'rgba(249, 115, 22, 0.55)'
        : isDark
          ? 'rgba(148, 163, 184, 0.45)'
          : 'rgba(15, 118, 110, 0.35)';
      ctx.fill();
      ctx.restore();
      continue;
    }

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

    // Expanding light rings on arrival!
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

    // Illuminated destination pin beacon
    ctx.save();
    const glowR = (stop.isOvernight ? 16 : 12.5) * s;
    const grad = ctx.createRadialGradient(pt.x, pt.y, 1 * s, pt.x, pt.y, glowR);
    grad.addColorStop(0, pinGlow);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.globalAlpha = isDark ? 0.78 : 0.48;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, glowR, 0, Math.PI * 2);
    ctx.fill();

    // Crisp pin core (overnight pins are slightly larger warm orange with crisp white ring)
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, (stop.isOvernight ? 5.8 : 4.5) * s, 0, Math.PI * 2);
    ctx.fillStyle = stop.isOvernight ? '#f97316' : isDark ? '#ffffff' : pinPrimary;
    ctx.strokeStyle = stop.isOvernight ? '#ffffff' : isDark ? pinPrimary : '#ffffff';
    ctx.lineWidth = 2 * s;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // 5b. Stable Leader-Line Callout Bubbles:
  // Pre-solve layout across ALL visible stops (regardless of reached state!) so every callout
  // receives a permanent collision-free position and NEVER jumps or shifts mid-animation.
  const fontSize = Math.max(10, Math.round((width < 460 ? 10.5 : 11.5) * s));
  ctx.save();
  ctx.font = `600 ${fontSize}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;

  const placements = computeStableCalloutPlacements({
    stops: projectedStops,
    width,
    height,
    scaleFactor: s,
    measureTextWidth: (label) => ctx.measureText(label).width,
  });

  const padX = 7 * s;
  for (const { stop, pt, box } of placements) {
    if (!stop.reached) continue;

    // Gentle in-place fade-in upon arrival (0px movement!)
    const fadeAlpha =
      stop.rippleProgress >= 0 ? Math.min(1, 0.28 + stop.rippleProgress * 2.8) : 1;

    const accentColor = stop.isOvernight
      ? '#fb923c'
      : stop.isDomestic
        ? '#2dd4bf'
        : '#38bdf8';

    // Nearest anchor point on the callout box border to draw a clean leader line
    const anchorX = Math.max(box.x + 6 * s, Math.min(box.x + box.w - 6 * s, pt.x));
    const anchorY = Math.max(box.y + 4 * s, Math.min(box.y + box.h - 4 * s, pt.y));
    // Subtle angled elbow for editorial cartographic polish
    const elbowX = pt.x + (anchorX - pt.x) * 0.45;
    const elbowY = anchorY;

    // Start leader line cleanly just outside the pin circle so the orange/teal pin core stays sharp
    const pinR = (stop.isOvernight ? 6.8 : 5.5) * s;
    const dEx = elbowX - pt.x;
    const dEy = elbowY - pt.y;
    const dELen = Math.hypot(dEx, dEy);
    const startX = dELen > pinR ? pt.x + (dEx / dELen) * pinR : pt.x;
    const startY = dELen > pinR ? pt.y + (dEy / dELen) * pinR : pt.y;

    // 1. Leader line (subtle dark shadow + crisp colored stroke)
    ctx.save();
    ctx.globalAlpha = fadeAlpha;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(elbowX, elbowY);
    ctx.lineTo(anchorX, anchorY);
    ctx.strokeStyle = isDark ? 'rgba(5, 10, 20, 0.85)' : 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 2.6 * s;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(elbowX, elbowY);
    ctx.lineTo(anchorX, anchorY);
    ctx.strokeStyle = accentColor;
    ctx.globalAlpha = fadeAlpha * (isDark ? 0.88 : 0.82);
    ctx.lineWidth = 1.3 * s;
    ctx.stroke();
    ctx.restore();

    // 2. Callout bubble pill
    ctx.save();
    ctx.globalAlpha = fadeAlpha;
    drawRoundedRect(ctx, box.x, box.y, box.w, box.h, 9 * s);
    ctx.fillStyle = isDark ? 'rgba(10, 17, 30, 0.88)' : 'rgba(255, 255, 255, 0.94)';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 8 * s;
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.strokeStyle = stop.isOvernight
      ? 'rgba(251, 146, 60, 0.85)'
      : isDark
        ? 'rgba(45, 212, 191, 0.55)'
        : 'rgba(15, 118, 110, 0.42)';
    ctx.lineWidth = (stop.isOvernight ? 1.35 : 1.05) * s;
    ctx.stroke();

    // Colored indicator dot inside callout (orange = overnight stay, teal/sky = day visit)
    const dotX = box.x + padX + 3.2 * s;
    const dotY = box.y + box.h / 2;
    ctx.beginPath();
    ctx.arc(dotX, dotY, 3 * s, 0, Math.PI * 2);
    ctx.fillStyle = accentColor;
    ctx.fill();

    // Label text
    ctx.fillStyle = isDark ? '#f8fafc' : '#1c242b';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(stop.shortLabel, dotX + 6.5 * s, dotY + 0.5 * s);
    ctx.restore();
  }

  ctx.restore();

  // 6. Radiant Moving Light Orb (Starburst Head)
  const head = project(frame.headPoint);
  const pulse = 1 + 0.14 * Math.sin(clockMs / 150);

  ctx.save();
  if (isDark) {
    ctx.globalCompositeOperation = 'lighter';
  }

  // Outer radiant halo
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

  // Subtle 4-point cinema lens flare cross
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

  // White-hot incandescent core
  ctx.globalAlpha = 1;
  ctx.beginPath();
  ctx.arc(head.x, head.y, 4.8 * s, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#ffffff';
  ctx.shadowBlur = 12 * s;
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
  frame: CinemaFrameSample
): void {
  const s = Math.min(width, height) / 720;
  const pad = Math.round(28 * s);
  const { dateLine, timeLine } = formatCinemaDateParts(frame.currentTimeMs);
  const distText = formatCinemaDistanceKm(frame.traveledKm);

  const cardW = Math.min(width - pad * 2, Math.round(335 * s));
  const hasActiveOuting = track.isPeriodTrack && frame.activeOutingTitle;
  const cardH = Math.round((hasActiveOuting ? 174 : 152) * s);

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

  // Live area badge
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

  // Subtle bottom-right watermark
  ctx.font = `600 ${Math.round(13 * s)}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText('おでかけマップ', width - pad, height - pad);

  ctx.restore();
}
