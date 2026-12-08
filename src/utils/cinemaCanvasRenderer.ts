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

  // 5. Municipality Stops + Expanding Arrival Light Ripples + Floating Labels
  const placedLabels: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (const stop of frame.stopStates) {
    const pt = project([stop.center.lng, stop.center.lat]);

    if (!stop.reached) {
      // Dormant destination dot
      ctx.save();
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3.5 * s, 0, Math.PI * 2);
      ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.45)' : 'rgba(15, 118, 110, 0.35)';
      ctx.fill();
      ctx.restore();
      continue;
    }

    // Expanding light rings on arrival!
    if (stop.rippleProgress >= 0 && stop.rippleProgress <= 1.0) {
      ctx.save();
      if (isDark) ctx.globalCompositeOperation = 'lighter';
      const easeOut = 1 - Math.pow(1 - stop.rippleProgress, 3);
      const alpha = (1 - stop.rippleProgress) * 0.9;

      ctx.beginPath();
      ctx.arc(pt.x, pt.y, (7 + easeOut * 34) * s, 0, Math.PI * 2);
      ctx.strokeStyle = stop.isDomestic ? '#2dd4bf' : '#38bdf8';
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 2.4 * s;
      ctx.stroke();

      if (stop.rippleProgress > 0.18) {
        const p2 = (stop.rippleProgress - 0.18) / 0.82;
        const e2 = 1 - Math.pow(1 - p2, 3);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, (5 + e2 * 24) * s, 0, Math.PI * 2);
        ctx.strokeStyle = '#fef08a';
        ctx.globalAlpha = (1 - p2) * 0.7;
        ctx.lineWidth = 1.6 * s;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Illuminated destination beacon
    ctx.save();
    const stopColor = stop.isDomestic ? '#2dd4bf' : '#38bdf8';
    const grad = ctx.createRadialGradient(pt.x, pt.y, 1 * s, pt.x, pt.y, 13 * s);
    grad.addColorStop(0, stopColor);
    grad.addColorStop(1, 'rgba(45, 212, 191, 0)');
    ctx.fillStyle = grad;
    ctx.globalAlpha = isDark ? 0.65 : 0.4;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 13 * s, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 4.8 * s, 0, Math.PI * 2);
    ctx.fillStyle = isDark ? '#ffffff' : stopColor;
    ctx.strokeStyle = isDark ? stopColor : '#ffffff';
    ctx.lineWidth = 2 * s;
    ctx.globalAlpha = 1;
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Crisp city label pill (collision-checked so labels stay clean!)
    const label = stop.shortLabel;
    ctx.save();
    ctx.font = `600 ${Math.round(11 * s)}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;
    const tw = ctx.measureText(label).width;
    const padX = 7 * s;
    const boxW = tw + padX * 2;
    const boxH = 19 * s;
    const boxX = pt.x - boxW / 2;
    const boxY = pt.y - 27 * s;

    const overlaps = placedLabels.some(
      (b) =>
        boxX < b.x + b.w + 4 * s &&
        boxX + boxW + 4 * s > b.x &&
        boxY < b.y + b.h + 3 * s &&
        boxY + boxH + 3 * s > b.y
    );

    if (!overlaps && placedLabels.length < 10) {
      placedLabels.push({ x: boxX, y: boxY, w: boxW, h: boxH });
      drawRoundedRect(ctx, boxX, boxY, boxW, boxH, 9 * s);
      ctx.fillStyle = isDark ? 'rgba(11, 18, 32, 0.82)' : 'rgba(255, 255, 255, 0.9)';
      ctx.fill();
      ctx.strokeStyle = isDark ? 'rgba(45, 212, 191, 0.45)' : 'rgba(15, 118, 110, 0.35)';
      ctx.lineWidth = 1 * s;
      ctx.stroke();

      ctx.fillStyle = isDark ? '#f8fafc' : '#1c242b';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, pt.x, boxY + boxH / 2 + 0.5 * s);
    }
    ctx.restore();
  }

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
