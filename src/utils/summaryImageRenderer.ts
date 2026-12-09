import type { DetectedTrip, PeriodFilter, TimeSeriesBucket, TransportModeStat } from '../types/timeline';
import type { HomeBaseInfo, OutingAreaSummary, OutingPrefectureSummary } from './analytics';
import { getAllJapanMunicipalitiesGeoJson } from './municipalityLookup';
import { buildCurvedArc, clipPolylineOutsideRadius } from './routeAnimation';

export type SummaryImageAspectId = 'story' | 'feed' | 'square';
export type SummaryImageThemeId = 'midnight' | 'editorial' | 'coastal';

export interface SummaryImageAspectPreset {
  id: SummaryImageAspectId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
}

export const SUMMARY_IMAGE_ASPECTS: Record<SummaryImageAspectId, SummaryImageAspectPreset> = {
  story: {
    id: 'story',
    label: '9:16 ストーリー',
    shortLabel: '9:16',
    width: 1080,
    height: 1920,
  },
  feed: {
    id: 'feed',
    label: '4:5 フィード',
    shortLabel: '4:5',
    width: 1080,
    height: 1350,
  },
  square: {
    id: 'square',
    label: '1:1 正方形',
    shortLabel: '1:1',
    width: 1080,
    height: 1080,
  },
};

export interface SummaryImageThemePalette {
  id: SummaryImageThemeId;
  label: string;
  isDark: boolean;
  bgTop: string;
  bgBottom: string;
  bgGlow: string;
  cardBg: string;
  cardBorder: string;
  mapBg: string;
  mapBorder: string;
  landFill: string;
  landStroke: string;
  visitedFill: string;
  visitedStroke: string;
  routeMain: string;
  routeFlight: string;
  pinDay: string;
  pinOvernight: string;
  inkPrimary: string;
  inkSecondary: string;
  inkMuted: string;
  accent: string;
  accentSoft: string;
  warm: string;
  barTrack: string;
  chipBg: string;
  chipBorder: string;
}

export const SUMMARY_IMAGE_THEMES: Record<SummaryImageThemeId, SummaryImageThemePalette> = {
  midnight: {
    id: 'midnight',
    label: 'ミッドナイト',
    isDark: true,
    bgTop: '#060e1c',
    bgBottom: '#0d1b30',
    bgGlow: 'rgba(20, 184, 166, 0.16)',
    cardBg: 'rgba(15, 28, 48, 0.78)',
    cardBorder: 'rgba(148, 184, 222, 0.18)',
    mapBg: '#071121',
    mapBorder: 'rgba(148, 184, 222, 0.22)',
    landFill: '#24364e',
    landStroke: '#4c698c',
    visitedFill: '#14b8a6',
    visitedStroke: '#5eead4',
    routeMain: '#38bdf8',
    routeFlight: '#fbbf24',
    pinDay: '#5eead4',
    pinOvernight: '#f97316',
    inkPrimary: '#f8fafc',
    inkSecondary: '#cbd5e1',
    inkMuted: '#8ba1bc',
    accent: '#2dd4bf',
    accentSoft: 'rgba(45, 212, 191, 0.16)',
    warm: '#fb923c',
    barTrack: 'rgba(148, 163, 184, 0.18)',
    chipBg: 'rgba(30, 48, 74, 0.85)',
    chipBorder: 'rgba(148, 184, 222, 0.22)',
  },
  editorial: {
    id: 'editorial',
    label: 'クラシック',
    isDark: false,
    bgTop: '#f6f2e8',
    bgBottom: '#ebe3d3',
    bgGlow: 'rgba(15, 118, 110, 0.08)',
    cardBg: 'rgba(255, 255, 255, 0.88)',
    cardBorder: 'rgba(22, 32, 44, 0.1)',
    mapBg: '#e4ecf0',
    mapBorder: 'rgba(22, 32, 44, 0.12)',
    landFill: '#d9d3c5',
    landStroke: '#b2aa99',
    visitedFill: '#0f766e',
    visitedStroke: '#0b5c56',
    routeMain: '#0284c7',
    routeFlight: '#d97706',
    pinDay: '#0f766e',
    pinOvernight: '#ea580c',
    inkPrimary: '#14202e',
    inkSecondary: '#475569',
    inkMuted: '#6b7785',
    accent: '#0f766e',
    accentSoft: 'rgba(15, 118, 110, 0.11)',
    warm: '#c85a32',
    barTrack: 'rgba(22, 32, 44, 0.09)',
    chipBg: '#ffffff',
    chipBorder: 'rgba(22, 32, 44, 0.12)',
  },
  coastal: {
    id: 'coastal',
    label: 'オーシャン',
    isDark: true,
    bgTop: '#061a21',
    bgBottom: '#0d2d37',
    bgGlow: 'rgba(52, 211, 153, 0.15)',
    cardBg: 'rgba(12, 38, 47, 0.8)',
    cardBorder: 'rgba(110, 231, 183, 0.2)',
    mapBg: '#06161d',
    mapBorder: 'rgba(110, 231, 183, 0.22)',
    landFill: '#20424e',
    landStroke: '#467484',
    visitedFill: '#10b981',
    visitedStroke: '#6ee7b7',
    routeMain: '#34d399',
    routeFlight: '#fbbf24',
    pinDay: '#6ee7b7',
    pinOvernight: '#f59e0b',
    inkPrimary: '#f3fbf8',
    inkSecondary: '#c4dfd8',
    inkMuted: '#7ea6a0',
    accent: '#34d399',
    accentSoft: 'rgba(52, 211, 153, 0.16)',
    warm: '#f59e0b',
    barTrack: 'rgba(148, 198, 190, 0.18)',
    chipBg: 'rgba(19, 54, 66, 0.88)',
    chipBorder: 'rgba(110, 231, 183, 0.22)',
  },
};

export interface SummaryPosterInput {
  period: PeriodFilter;
  trips: DetectedTrip[];
  prefectures: OutingPrefectureSummary[];
  overseasCountries: OutingPrefectureSummary[];
  municipalities: OutingAreaSummary[];
  totalPeriodDistanceKm: number;
  timeSeries: TimeSeriesBucket[];
  transportStats: TransportModeStat[];
  homeBase: HomeBaseInfo | null;
  hideHomeVicinity: boolean;
  overnightOnly: boolean;
  thresholdKm: number;
}

export interface ComputedSummaryMetrics {
  eyebrow: string;
  headline: string;
  totalDistanceKm: number;
  distanceComparison: string;
  outingCount: number;
  outingDays: number;
  overnightTrips: number;
  dayTrips: number;
  prefectureCount: number;
  overseasCount: number;
  municipalityCount: number;
  farthestTitle: string;
  farthestKm: number;
  topPrefectures: Array<{ label: string; count: number; isOvernight: boolean; isOverseas: boolean }>;
  monthlyBars: Array<{ label: string; value: number }>;
}

/**
 * Formats a fun, relatable Japanese geographic distance comparison for SNS posters.
 */
export function formatDistanceScaleComparison(km: number): string {
  if (km >= 20000) {
    return `地球 約${(km / 40075).toFixed(2)}周分`;
  }
  if (km >= 3000) {
    return `日本列島 約${(km / 3000).toFixed(1)}縦断分`;
  }
  if (km >= 500) {
    return `東京〜大阪 約${(km / 500).toFixed(1)}片道分`;
  }
  if (km >= 42.195) {
    return `フルマラソン 約${Math.round(km / 42.195)}回分`;
  }
  return 'おでかけ移動の記録';
}

export function computeSummaryCardMetrics(input: SummaryPosterInput): ComputedSummaryMetrics {
  const { period, trips, prefectures, overseasCountries, municipalities, totalPeriodDistanceKm, timeSeries, overnightOnly } =
    input;

  const eyebrow =
    period.mode === 'year'
      ? `${period.year} YEAR IN REVIEW`
      : period.mode === 'month'
        ? `${period.year}.${String(period.month).padStart(2, '0')} TRAVEL LOG`
        : 'ALL-TIME TRAVEL LOG';

  const baseHeadline =
    period.mode === 'year'
      ? `${period.year}年のおでかけ振り返り`
      : period.mode === 'month'
        ? `${period.year}年${period.month}月のおでかけ`
        : '全期間のおでかけ振り返り';
  const headline = overnightOnly ? `${baseHeadline}（宿泊）` : baseHeadline;

  const outingMoveKm = trips.reduce((s, t) => s + t.totalMoveDistanceKm, 0);
  const totalDistanceKm = overnightOnly
    ? outingMoveKm
    : totalPeriodDistanceKm > 0
      ? totalPeriodDistanceKm
      : outingMoveKm;

  const outingDays = trips.reduce((s, t) => s + t.days, 0);
  const overnightTrips = trips.filter(
    (t) => t.nights > 0 || t.municipalities.some((m) => m.isOvernight)
  ).length;
  const dayTrips = Math.max(0, trips.length - overnightTrips);

  const farthest = trips.reduce<DetectedTrip | null>(
    (best, t) => (!best || t.maxDistanceFromHomeKm > best.maxDistanceFromHomeKm ? t : best),
    null
  );

  const overnightPrefSet = new Set<string>();
  for (const m of municipalities) {
    if (m.isOvernight) {
      overnightPrefSet.add(m.isDomestic ? m.prefecture : m.country);
    }
  }

  const topPrefectures = [
    ...prefectures.map((p) => ({
      label: p.prefecture,
      count: p.outingCount,
      isOvernight: overnightPrefSet.has(p.prefecture),
      isOverseas: false,
    })),
    ...overseasCountries.map((c) => ({
      label: c.country,
      count: c.outingCount,
      isOvernight: overnightPrefSet.has(c.country),
      isOverseas: true,
    })),
  ]
    .sort((a, b) => Number(b.isOvernight) - Number(a.isOvernight) || b.count - a.count)
    .slice(0, 12);

  // Build up to 12 compact activity bars from timeSeries (or monthly outing count fallback)
  let monthlyBars: Array<{ label: string; value: number }> = [];
  if (period.mode === 'year') {
    const byMonth = new Array<number>(12).fill(0);
    if (!overnightOnly && timeSeries.length === 12) {
      for (let i = 0; i < 12; i++) {
        byMonth[i] = timeSeries[i].totalDistanceKm;
      }
    } else {
      for (const t of trips) {
        const m = Number(t.startDate.slice(5, 7));
        if (m >= 1 && m <= 12) {
          byMonth[m - 1] += Math.max(1, t.totalMoveDistanceKm || t.days * 80);
        }
      }
    }
    monthlyBars = byMonth.map((value, i) => ({ label: `${i + 1}`, value }));
  } else if (timeSeries.length > 0) {
    monthlyBars = timeSeries.slice(-12).map((b) => ({
      label: b.label.replace(/年|月/g, ''),
      value: b.totalDistanceKm,
    }));
  }

  return {
    eyebrow,
    headline,
    totalDistanceKm,
    distanceComparison: formatDistanceScaleComparison(totalDistanceKm),
    outingCount: trips.length,
    outingDays,
    overnightTrips,
    dayTrips,
    prefectureCount: prefectures.length,
    overseasCount: overseasCountries.length,
    municipalityCount: municipalities.length,
    farthestTitle: farthest ? farthest.title : '記録なし',
    farthestKm: farthest ? Math.round(farthest.maxDistanceFromHomeKm) : 0,
    topPrefectures,
    monthlyBars,
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function mercX(lng: number): number {
  return (lng + 180) / 360;
}

function mercY(lat: number): number {
  const clamped = Math.max(-80, Math.min(80, lat));
  const rad = (clamped * Math.PI) / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
}

function traceGeoPolygon(
  ctx: CanvasRenderingContext2D,
  geom: GeoJSON.Geometry,
  project: (lng: number, lat: number) => { x: number; y: number }
): void {
  const drawRings = (rings: number[][][]) => {
    for (const ring of rings) {
      if (ring.length < 3) continue;
      const p0 = project(ring[0][0], ring[0][1]);
      ctx.moveTo(p0.x, p0.y);
      for (let i = 1; i < ring.length; i++) {
        const p = project(ring[i][0], ring[i][1]);
        ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
    }
  };

  if (geom.type === 'Polygon') {
    drawRings(geom.coordinates as number[][][]);
  } else if (geom.type === 'MultiPolygon') {
    for (const poly of geom.coordinates as number[][][][]) {
      drawRings(poly);
    }
  }
}

/**
 * Draws the crisp offline Japan vector archipelago + visited municipalities choropleth
 * + glowing outing routes + permanent overnight/day pins inside `(x, y, w, h)`.
 */
function drawJapanMapPanel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: SummaryImageThemePalette,
  input: SummaryPosterInput
): void {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 28);
  ctx.fillStyle = palette.mapBg;
  ctx.fill();
  ctx.strokeStyle = palette.mapBorder;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Clip inside map panel
  ctx.clip();

  // Subtle oceanic radial glow behind the archipelago
  const radGlow = ctx.createRadialGradient(
    x + w * 0.52,
    y + h * 0.5,
    w * 0.05,
    x + w * 0.52,
    y + h * 0.5,
    Math.max(w, h) * 0.65
  );
  radGlow.addColorStop(0, palette.bgGlow);
  radGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = radGlow;
  ctx.fillRect(x, y, w, h);

  // Main archipelago bounding box (Kyushu -> Hokkaido)
  const mainMinLng = 128.4;
  const mainMaxLng = 146.2;
  const mainMinLat = 30.2;
  const mainMaxLat = 45.8;

  const mx0 = mercX(mainMinLng);
  const mx1 = mercX(mainMaxLng);
  const my0 = mercY(mainMaxLat);
  const my1 = mercY(mainMinLat);

  const pad = Math.round(Math.min(w, h) * 0.06);
  const availW = w - pad * 2;
  const availH = h - pad * 2;
  const scale = Math.min(availW / (mx1 - mx0), availH / (my1 - my0));
  const mapDrawW = (mx1 - mx0) * scale;
  const mapDrawH = (my1 - my0) * scale;
  const offsetX = x + (w - mapDrawW) / 2;
  const offsetY = y + (h - mapDrawH) / 2;

  const projectMain = (lng: number, lat: number) => ({
    x: offsetX + (mercX(lng) - mx0) * scale,
    y: offsetY + (mercY(lat) - my0) * scale,
  });

  // Okinawa inset box in top-left corner of map frame
  const insetW = Math.round(w * 0.24);
  const insetH = Math.round(h * 0.22);
  const insetX = x + 18;
  const insetY = y + 18;
  const okiMx0 = mercX(123.5);
  const okiMx1 = mercX(129.2);
  const okiMy0 = mercY(27.5);
  const okiMy1 = mercY(24.0);
  const okiScale = Math.min((insetW - 18) / (okiMx1 - okiMx0), (insetH - 28) / (okiMy1 - okiMy0));
  const okiDrawW = (okiMx1 - okiMx0) * okiScale;
  const okiDrawH = (okiMy1 - okiMy0) * okiScale;
  const okiOffX = insetX + (insetW - okiDrawW) / 2;
  const okiOffY = insetY + 18 + (insetH - 22 - okiDrawH) / 2;

  const projectOkinawa = (lng: number, lat: number) => ({
    x: okiOffX + (mercX(lng) - okiMx0) * okiScale,
    y: okiOffY + (mercY(lat) - okiMy0) * okiScale,
  });

  const isOkinawaCoord = (lng: number, lat: number) => lat < 29.0 && lng < 131.5;

  const allJapan = getAllJapanMunicipalitiesGeoJson();
  const visitedCodes = new Set(input.municipalities.filter((m) => m.isDomestic).map((m) => m.code));

  // Separate Okinawa features from Main Islands
  const mainFeatures: GeoJSON.Feature[] = [];
  const okiFeatures: GeoJSON.Feature[] = [];
  for (const feat of allJapan.features) {
    const pref = String(feat.properties?.prefecture ?? '');
    if (pref === '沖縄県') {
      okiFeatures.push(feat);
    } else {
      mainFeatures.push(feat);
    }
  }

  // 1. Draw Main Japan Landmass silhouette
  ctx.beginPath();
  for (const feat of mainFeatures) {
    if (feat.geometry) traceGeoPolygon(ctx, feat.geometry, projectMain);
  }
  ctx.fillStyle = palette.landFill;
  ctx.fill();
  ctx.strokeStyle = palette.landStroke;
  ctx.lineWidth = 0.85;
  ctx.stroke();

  // 2. Highlight Visited Municipalities (Main Islands)
  ctx.beginPath();
  for (const feat of mainFeatures) {
    const code = String(feat.properties?.code ?? '');
    if (visitedCodes.has(code) && feat.geometry) {
      traceGeoPolygon(ctx, feat.geometry, projectMain);
    }
  }
  ctx.fillStyle = palette.visitedFill;
  ctx.fill();
  ctx.strokeStyle = palette.visitedStroke;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // 3. Draw Outing Trajectory Routes (respecting 5km home privacy mask!)
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (palette.isDark) {
    ctx.globalCompositeOperation = 'lighter';
  }

  const drawRoutePieces = (rawCoords: [number, number][], isFlight: boolean) => {
    const pieces =
      input.homeBase && input.hideHomeVicinity
        ? clipPolylineOutsideRadius(rawCoords, input.homeBase, 5)
        : [rawCoords];

    for (const piece of pieces) {
      if (piece.length < 2) continue;
      // Skip overseas/Okinawa-only segments on main canvas projection
      const filtered = piece.filter(([lng, lat]) => !isOkinawaCoord(lng, lat) && lat >= 29 && lat <= 46.5 && lng >= 127 && lng <= 148);
      if (filtered.length < 2) continue;

      const color = isFlight ? palette.routeFlight : palette.routeMain;
      // Soft outer glow
      ctx.beginPath();
      const first = projectMain(filtered[0][0], filtered[0][1]);
      ctx.moveTo(first.x, first.y);
      for (let i = 1; i < filtered.length; i++) {
        const p = projectMain(filtered[i][0], filtered[i][1]);
        ctx.lineTo(p.x, p.y);
      }
      ctx.strokeStyle = color;
      ctx.globalAlpha = palette.isDark ? 0.25 : 0.2;
      ctx.lineWidth = isFlight ? 7 : 5.5;
      ctx.setLineDash([]);
      ctx.stroke();

      // Core beam
      ctx.globalAlpha = palette.isDark ? 0.85 : 0.72;
      ctx.lineWidth = isFlight ? 2.4 : 2.0;
      if (isFlight) ctx.setLineDash([7, 5]);
      ctx.stroke();
    }
  };

  for (const trip of input.trips.slice(0, 100)) {
    if (trip.activities.length > 0) {
      for (const act of trip.activities) {
        if (!act.start || !act.end) continue;
        if (act.distanceMeters < 5000 && act.mode !== 'flight') continue;
        const coords =
          act.mode === 'flight'
            ? buildCurvedArc(act.start, act.end, 24)
            : act.waypoints && act.waypoints.length >= 2
              ? act.waypoints.map((pt): [number, number] => [pt.lng, pt.lat])
              : [
                  [act.start.lng, act.start.lat] as [number, number],
                  [act.end.lng, act.end.lat] as [number, number],
                ];
        drawRoutePieces(coords, act.mode === 'flight');
      }
    } else if (input.homeBase) {
      const isFlight = trip.maxDistanceFromHomeKm > 450;
      const coords: [number, number][] = isFlight
        ? buildCurvedArc(input.homeBase, trip.center, 24)
        : [
            [input.homeBase.lng, input.homeBase.lat],
            [trip.center.lng, trip.center.lat],
          ];
      drawRoutePieces(coords, isFlight);
    }
  }
  ctx.restore();

  // 4. Draw Destination Pins (day-visit teal pins first, overnight orange pins on top)
  const pinsSorted = [...input.municipalities]
    .filter((m) => m.isDomestic && !isOkinawaCoord(m.center.lng, m.center.lat))
    .sort((a, b) => Number(a.isOvernight) - Number(b.isOvernight));

  for (const m of pinsSorted) {
    const pt = projectMain(m.center.lng, m.center.lat);
    if (pt.x < x || pt.x > x + w || pt.y < y || pt.y > y + h) continue;
    ctx.save();
    if (m.isOvernight) {
      const glow = ctx.createRadialGradient(pt.x, pt.y, 1, pt.x, pt.y, 16);
      glow.addColorStop(0, palette.pinOvernight);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = glow;
      ctx.globalAlpha = palette.isDark ? 0.65 : 0.35;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 16, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = palette.pinOvernight;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.globalAlpha = 0.92;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3.8, 0, Math.PI * 2);
      ctx.fillStyle = palette.isDark ? '#ffffff' : palette.pinDay;
      ctx.strokeStyle = palette.isDark ? palette.pinDay : '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // 5. Okinawa Cartographic Inset
  ctx.save();
  drawRoundedRect(ctx, insetX, insetY, insetW, insetH, 16);
  ctx.fillStyle = palette.isDark ? 'rgba(6, 14, 28, 0.86)' : 'rgba(255, 255, 255, 0.78)';
  ctx.fill();
  ctx.strokeStyle = palette.mapBorder;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.clip();

  ctx.font = '600 16px "Noto Sans JP", "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = palette.inkMuted;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('沖縄', insetX + 12, insetY + 8);

  ctx.beginPath();
  for (const feat of okiFeatures) {
    if (feat.geometry) traceGeoPolygon(ctx, feat.geometry, projectOkinawa);
  }
  ctx.fillStyle = palette.landFill;
  ctx.fill();
  ctx.strokeStyle = palette.landStroke;
  ctx.lineWidth = 0.8;
  ctx.stroke();

  ctx.beginPath();
  for (const feat of okiFeatures) {
    const code = String(feat.properties?.code ?? '');
    if (visitedCodes.has(code) && feat.geometry) {
      traceGeoPolygon(ctx, feat.geometry, projectOkinawa);
    }
  }
  ctx.fillStyle = palette.visitedFill;
  ctx.fill();
  ctx.strokeStyle = palette.visitedStroke;
  ctx.lineWidth = 1.1;
  ctx.stroke();

  for (const m of input.municipalities.filter(
    (item) => item.isDomestic && isOkinawaCoord(item.center.lng, item.center.lat)
  )) {
    const pt = projectOkinawa(m.center.lng, m.center.lat);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, m.isOvernight ? 5.5 : 3.6, 0, Math.PI * 2);
    ctx.fillStyle = m.isOvernight ? palette.pinOvernight : palette.pinDay;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();

  // 6. Map Legend Pill (bottom-right inside map panel)
  const legendItems = [
    { color: palette.pinOvernight, label: '宿泊' },
    { color: palette.pinDay, label: '滞在' },
  ];
  const legW = input.overseasCountries.length > 0 ? 275 : 178;
  const legH = 38;
  const legX = x + w - legW - 18;
  const legY = y + h - legH - 16;
  ctx.save();
  drawRoundedRect(ctx, legX, legY, legW, legH, 19);
  ctx.fillStyle = palette.isDark ? 'rgba(6, 14, 28, 0.84)' : 'rgba(255, 255, 255, 0.88)';
  ctx.fill();
  ctx.strokeStyle = palette.mapBorder;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  let lx = legX + 18;
  const ly = legY + legH / 2;
  ctx.font = '600 17px "Noto Sans JP", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const item of legendItems) {
    ctx.beginPath();
    ctx.arc(lx, ly, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = item.color;
    ctx.fill();
    ctx.fillStyle = palette.inkSecondary;
    ctx.fillText(item.label, lx + 12, ly + 0.5);
    lx += 74;
  }
  if (input.overseasCountries.length > 0) {
    ctx.fillStyle = palette.accent;
    ctx.fillText(`海外 ${input.overseasCountries.length}ヶ国`, lx + 4, ly + 0.5);
  }
  ctx.restore();

  ctx.restore();
}

function drawStatTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: SummaryImageThemePalette,
  opts: {
    label: string;
    value: string;
    unit?: string;
    sub?: string;
    accentColor?: string;
    progressRatio?: number;
  }
): void {
  ctx.save();
  drawRoundedRect(ctx, x, y, w, h, 22);
  ctx.fillStyle = palette.cardBg;
  ctx.fill();
  ctx.strokeStyle = palette.cardBorder;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  const px = x + 24;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '600 20px "Noto Sans JP", "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = palette.inkMuted;
  ctx.fillText(opts.label, px, y + 20, w - 48);

  const valY = y + 54;
  ctx.font = '800 48px "Plus Jakarta Sans", "Noto Sans JP", sans-serif';
  ctx.fillStyle = opts.accentColor ?? palette.inkPrimary;
  const valWidth = ctx.measureText(opts.value).width;
  const maxValW = opts.unit ? w - 120 : w - 48;
  ctx.fillText(opts.value, px, valY, maxValW);

  if (opts.unit) {
    ctx.font = '700 22px "Noto Sans JP", "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = palette.inkSecondary;
    ctx.fillText(opts.unit, px + Math.min(valWidth, maxValW) + 8, valY + 22);
  }

  if (typeof opts.progressRatio === 'number') {
    const barX = px;
    const barY = y + h - 42;
    const barW = w - 48;
    const barH = 8;
    drawRoundedRect(ctx, barX, barY, barW, barH, 4);
    ctx.fillStyle = palette.barTrack;
    ctx.fill();

    const fillW = Math.max(8, Math.min(barW, barW * opts.progressRatio));
    drawRoundedRect(ctx, barX, barY, fillW, barH, 4);
    ctx.fillStyle = opts.accentColor ?? palette.accent;
    ctx.fill();
  }

  if (opts.sub) {
    ctx.font = '500 18px "Noto Sans JP", sans-serif';
    ctx.fillStyle = palette.inkSecondary;
    ctx.fillText(opts.sub, px, y + h - 30, w - 48);
  }

  ctx.restore();
}

/**
 * Renders the complete SNS-worthy Year-in-Review travel summary poster onto `canvas`.
 */
export function renderSummaryPosterToCanvas(
  canvas: HTMLCanvasElement,
  input: SummaryPosterInput,
  aspectId: SummaryImageAspectId,
  themeId: SummaryImageThemeId
): void {
  const preset = SUMMARY_IMAGE_ASPECTS[aspectId];
  const palette = SUMMARY_IMAGE_THEMES[themeId];
  const metrics = computeSummaryCardMetrics(input);

  const W = preset.width;
  const H = preset.height;
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();

  // 1. Rich Atmospheric Background Gradient
  const bg = ctx.createLinearGradient(0, 0, W * 0.35, H);
  bg.addColorStop(0, palette.bgTop);
  bg.addColorStop(1, palette.bgBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle ambient glow accents (editorial depth, never garish)
  const topGlow = ctx.createRadialGradient(W * 0.85, H * 0.08, 10, W * 0.85, H * 0.08, W * 0.65);
  topGlow.addColorStop(0, palette.bgGlow);
  topGlow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = topGlow;
  ctx.fillRect(0, 0, W, H);

  const pad = 54;
  const innerW = W - pad * 2;
  const isStory = aspectId === 'story';
  const isFeed = aspectId === 'feed';

  // 2. Editorial Header
  let curY = isStory ? 68 : 48;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  ctx.font = '700 22px "JetBrains Mono", "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = palette.accent;
  ctx.fillText(metrics.eyebrow, pad, curY);

  // Brand tag top-right
  ctx.textAlign = 'right';
  ctx.font = '700 22px "Noto Sans JP", "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = palette.inkMuted;
  ctx.fillText('おでかけマップ', W - pad, curY);

  curY += 34;
  ctx.textAlign = 'left';
  ctx.font = `800 ${isStory ? 46 : 40}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;
  ctx.fillStyle = palette.inkPrimary;
  ctx.fillText(metrics.headline, pad, curY, innerW);

  curY += isStory ? 74 : 62;

  if (isStory || isFeed) {
    // 3. Hero Japan Map Artwork
    const mapH = isStory ? 740 : 490;
    drawJapanMapPanel(ctx, pad, curY, innerW, mapH, palette, input);
    curY += mapH + (isStory ? 34 : 24);

    // 4. Hero Distance Banner Card
    const heroH = isStory ? 174 : 148;
    drawRoundedRect(ctx, pad, curY, innerW, heroH, 24);
    ctx.fillStyle = palette.cardBg;
    ctx.fill();
    ctx.strokeStyle = palette.cardBorder;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '600 21px "Noto Sans JP", sans-serif';
    ctx.fillStyle = palette.inkMuted;
    ctx.fillText('合計移動距離', pad + 28, curY + 22);

    const distStr = `${Math.round(metrics.totalDistanceKm).toLocaleString('ja-JP')}`;
    ctx.font = `800 ${isStory ? 76 : 64}px "JetBrains Mono", "Plus Jakarta Sans", sans-serif`;
    ctx.fillStyle = palette.accent;
    const distW = ctx.measureText(distStr).width;
    ctx.fillText(distStr, pad + 28, curY + (isStory ? 56 : 50));

    ctx.font = '700 30px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = palette.inkSecondary;
    ctx.fillText('km', pad + 28 + distW + 12, curY + (isStory ? 96 : 80));

    // Fun scale comparator badge on right
    ctx.textAlign = 'right';
    ctx.font = '700 22px "Noto Sans JP", sans-serif';
    ctx.fillStyle = palette.warm;
    ctx.fillText(metrics.distanceComparison, W - pad - 28, curY + (isStory ? 96 : 80));

    ctx.font = '600 18px "Noto Sans JP", sans-serif';
    ctx.fillStyle = palette.inkMuted;
    ctx.fillText(
      `おでかけ ${metrics.outingCount}回（自宅から${input.thresholdKm}km+）`,
      W - pad - 28,
      curY + 24
    );

    curY += heroH + (isStory ? 22 : 18);

    // 5. 2x2 KPI Grid
    const gap = 18;
    const tileW = (innerW - gap) / 2;
    const tileH = isStory ? 156 : 138;

    drawStatTile(ctx, pad, curY, tileW, tileH, palette, {
      label: 'おでかけ日数',
      value: `${metrics.outingDays}`,
      unit: '日',
      sub: `宿泊 ${metrics.overnightTrips}回 · 日帰り ${metrics.dayTrips}回`,
      accentColor: palette.inkPrimary,
    });

    drawStatTile(ctx, pad + tileW + gap, curY, tileW, tileH, palette, {
      label: '訪れた都道府県',
      value: `${metrics.prefectureCount}`,
      unit: '/ 47',
      progressRatio: metrics.prefectureCount / 47,
      accentColor: palette.accent,
    });

    curY += tileH + gap;

    drawStatTile(ctx, pad, curY, tileW, tileH, palette, {
      label: '訪れた市区町村',
      value: `${metrics.municipalityCount}`,
      unit: 'エリア',
      sub:
        metrics.overseasCount > 0
          ? `海外 ${metrics.overseasCount}ヶ国・地域も訪問`
          : '国内のおでかけ実績',
    });

    drawStatTile(ctx, pad + tileW + gap, curY, tileW, tileH, palette, {
      label: '最遠のおでかけ',
      value: metrics.farthestKm > 0 ? `${metrics.farthestKm.toLocaleString('ja-JP')}` : '—',
      unit: metrics.farthestKm > 0 ? 'km' : undefined,
      sub: metrics.farthestTitle,
      accentColor: palette.warm,
    });

    curY += tileH + (isStory ? 24 : 18);

    // 6. Monthly Sparkbar (Story mode gets dedicated chart strip)
    if (isStory && metrics.monthlyBars.length > 0) {
      const chartH = 148;
      drawRoundedRect(ctx, pad, curY, innerW, chartH, 22);
      ctx.fillStyle = palette.cardBg;
      ctx.fill();
      ctx.strokeStyle = palette.cardBorder;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.font = '600 18px "Noto Sans JP", sans-serif';
      ctx.fillStyle = palette.inkMuted;
      ctx.fillText('月別アクティビティ推移', pad + 24, curY + 16);

      const bars = metrics.monthlyBars;
      const maxVal = Math.max(...bars.map((b) => b.value), 1);
      const barAreaX = pad + 28;
      const barAreaW = innerW - 56;
      const barBaseY = curY + chartH - 36;
      const barMaxH = 66;
      const slotW = barAreaW / bars.length;
      const barW = Math.min(44, slotW * 0.56);

      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        const cx = barAreaX + i * slotW + slotW / 2;
        const bh = b.value > 0 ? Math.max(8, (b.value / maxVal) * barMaxH) : 4;
        drawRoundedRect(ctx, cx - barW / 2, barBaseY - bh, barW, bh, 6);
        ctx.fillStyle = b.value === maxVal && b.value > 0 ? palette.warm : b.value > 0 ? palette.accent : palette.barTrack;
        ctx.fill();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.font = '600 15px "JetBrains Mono", sans-serif';
        ctx.fillStyle = palette.inkMuted;
        ctx.fillText(b.label, cx, barBaseY + 8);
      }
      curY += chartH + 22;
    }

    // 7. Visited Prefectures / Destinations Chip Strip
    if (metrics.topPrefectures.length > 0) {
      let cx = pad;
      let cy = curY;
      const maxRows = isStory ? 2 : 1;
      let row = 0;
      const chipH = 42;
      const chipGap = 10;

      ctx.font = '600 19px "Noto Sans JP", sans-serif';
      for (let i = 0; i < metrics.topPrefectures.length; i++) {
        const p = metrics.topPrefectures[i];
        const label = p.label;
        const tw = ctx.measureText(label).width;
        const cw = Math.round(tw + (p.isOvernight ? 46 : 32));
        if (cx + cw > W - pad) {
          row += 1;
          if (row >= maxRows) break;
          cx = pad;
          cy += chipH + chipGap;
        }

        drawRoundedRect(ctx, cx, cy, cw, chipH, 21);
        ctx.fillStyle = palette.chipBg;
        ctx.fill();
        ctx.strokeStyle = p.isOvernight ? palette.warm : palette.chipBorder;
        ctx.lineWidth = p.isOvernight ? 1.6 : 1.2;
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        let tx = cx + 16;
        if (p.isOvernight) {
          ctx.beginPath();
          ctx.arc(cx + 18, cy + chipH / 2, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = palette.warm;
          ctx.fill();
          tx = cx + 30;
        }
        ctx.fillStyle = palette.inkPrimary;
        ctx.fillText(label, tx, cy + chipH / 2 + 0.5);
        cx += cw + chipGap;
      }
    }
  } else {
    // 1:1 Square Editorial Split Layout
    const leftW = 520;
    const rightX = pad + leftW + 24;
    const rightW = innerW - leftW - 24;
    const bodyH = 740;

    drawJapanMapPanel(ctx, pad, curY, leftW, bodyH, palette, input);

    // Right column: Hero Distance + 4 stacked compact KPIs
    let ry = curY;
    const heroH = 166;
    drawRoundedRect(ctx, rightX, ry, rightW, heroH, 24);
    ctx.fillStyle = palette.cardBg;
    ctx.fill();
    ctx.strokeStyle = palette.cardBorder;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '600 19px "Noto Sans JP", sans-serif';
    ctx.fillStyle = palette.inkMuted;
    ctx.fillText('合計移動距離', rightX + 24, ry + 20);

    const distStr = `${Math.round(metrics.totalDistanceKm).toLocaleString('ja-JP')}`;
    ctx.font = '800 56px "JetBrains Mono", "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = palette.accent;
    const dw = ctx.measureText(distStr).width;
    ctx.fillText(distStr, rightX + 24, ry + 50, rightW - 108);

    ctx.font = '700 24px "Plus Jakarta Sans", sans-serif';
    ctx.fillStyle = palette.inkSecondary;
    ctx.fillText('km', rightX + 24 + Math.min(dw, rightW - 108) + 8, ry + 76);

    ctx.font = '700 18px "Noto Sans JP", sans-serif';
    ctx.fillStyle = palette.warm;
    ctx.fillText(metrics.distanceComparison, rightX + 24, ry + 124, rightW - 48);

    ry += heroH + 16;

    const sqTileH = 132;
    const sqGap = 14;
    drawStatTile(ctx, rightX, ry, rightW, sqTileH, palette, {
      label: 'おでかけ日数・回数',
      value: `${metrics.outingDays}`,
      unit: `日（${metrics.outingCount}回）`,
      sub: `宿泊 ${metrics.overnightTrips}回 · 日帰り ${metrics.dayTrips}回`,
    });
    ry += sqTileH + sqGap;

    drawStatTile(ctx, rightX, ry, rightW, sqTileH, palette, {
      label: '訪れた都道府県',
      value: `${metrics.prefectureCount}`,
      unit: '/ 47',
      progressRatio: metrics.prefectureCount / 47,
      accentColor: palette.accent,
    });
    ry += sqTileH + sqGap;

    drawStatTile(ctx, rightX, ry, rightW, sqTileH, palette, {
      label: '訪れた市区町村',
      value: `${metrics.municipalityCount}`,
      unit: 'エリア',
      sub:
        metrics.farthestKm > 0
          ? `最遠: ${metrics.farthestTitle}（約${metrics.farthestKm.toLocaleString('ja-JP')}km）`
          : '国内のおでかけ実績',
    });
    ry += sqTileH + sqGap;

    // Compact prefecture pills row at bottom of right col
    const pillBoxH = bodyH - (ry - curY);
    if (pillBoxH >= 96 && metrics.topPrefectures.length > 0) {
      drawRoundedRect(ctx, rightX, ry, rightW, pillBoxH, 20);
      ctx.fillStyle = palette.cardBg;
      ctx.fill();
      ctx.strokeStyle = palette.cardBorder;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.font = '600 17px "Noto Sans JP", sans-serif';
      ctx.fillStyle = palette.inkMuted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('主な訪問エリア', rightX + 20, ry + 16);

      const lineText = metrics.topPrefectures
        .slice(0, 7)
        .map((p) => p.label)
        .join(' · ');
      ctx.font = '700 20px "Noto Sans JP", sans-serif';
      ctx.fillStyle = palette.inkPrimary;
      ctx.fillText(lineText, rightX + 20, ry + 50, rightW - 40);
    }
  }

  // Footer Watermark
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.font = '600 18px "Noto Sans JP", sans-serif';
  ctx.fillStyle = palette.inkMuted;
  ctx.fillText('Generated locally by おでかけマップ', pad, H - 34);

  ctx.textAlign = 'right';
  ctx.font = '600 18px "JetBrains Mono", sans-serif';
  ctx.fillText(
    input.hideHomeVicinity ? 'PRIVACY MASK ON' : 'GOOGLE TIMELINE',
    W - pad,
    H - 34
  );

  ctx.restore();
}

export async function exportSummaryPosterPng(
  canvas: HTMLCanvasElement,
  period: PeriodFilter,
  aspectId: SummaryImageAspectId
): Promise<{ blob: Blob; file: File; filename: string; canNativeShare: boolean }> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('サマリ画像の生成に失敗しました。'));
    }, 'image/png');
  });

  const periodSlug =
    period.mode === 'year'
      ? `${period.year}`
      : period.mode === 'month'
        ? `${period.year}-${String(period.month).padStart(2, '0')}`
        : 'all';
  const preset = SUMMARY_IMAGE_ASPECTS[aspectId];
  const filename = `odekake_summary_${periodSlug}_${preset.shortLabel.replace(':', 'x')}.png`;
  const file = new File([blob], filename, { type: 'image/png' });

  let canNativeShare = false;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function') {
      canNativeShare = navigator.canShare({ files: [file] });
    }
  } catch {
    canNativeShare = false;
  }

  return { blob, file, filename, canNativeShare };
}
