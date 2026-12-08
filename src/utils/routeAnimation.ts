import {
  TRANSPORT_META,
  type DetectedTrip,
  type LatLng,
  type PathPoint,
  type TransportMode,
} from '../types/timeline';
import type { HomeBaseInfo } from './analytics';
import { haversineKm } from './geo';
import { lookupMunicipality } from './municipalityLookup';

export interface TrackLeg {
  coords: [number, number][]; // [lng, lat]
  cumLengths: number[]; // cumulative km inside this leg
  legLengthKm: number;
  startCumKm: number;
  endCumKm: number;
  startMs: number;
  endMs: number;
  mode: TransportMode;
  color: string;
  isFlight: boolean;
}

export interface TrackStop {
  code: string;
  fullLabel: string;
  durationMin: number;
  visitCount: number;
  center: LatLng;
  reachProgress: number; // 0..1 along the track
}

export interface AnimatedOutingTrack {
  tripId: string;
  legs: TrackLeg[];
  stops: TrackStop[];
  totalLengthKm: number;
  bounds: [[number, number], [number, number]]; // [[minLng, minLat], [maxLng, maxLat]]
  startMs: number;
  endMs: number;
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

/**
 * Generates a smooth curved quadratic Bezier arc between two coordinates
 * (used for flights and long-distance air/sea crossings).
 */
export function buildCurvedArc(start: LatLng, end: LatLng, steps = 36): [number, number][] {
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

function subdivideLine(start: LatLng, end: LatLng, maxStepKm = 8): [number, number][] {
  const km = haversineKm(start, end);
  const steps = Math.max(2, Math.min(32, Math.ceil(km / maxStepKm)));
  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    coords.push([
      start.lng + (end.lng - start.lng) * t,
      start.lat + (end.lat - start.lat) * t,
    ]);
  }
  return coords;
}

function dedupeCoords(coords: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const pt of coords) {
    const prev = out[out.length - 1];
    if (!prev || Math.abs(prev[0] - pt[0]) > 1e-5 || Math.abs(prev[1] - pt[1]) > 1e-5) {
      out.push(pt);
    }
  }
  return out;
}

/**
 * Builds a continuous, chronological route track for a selected outing
 * so MapLibre GL can animate the travel trajectory smoothly at 60fps.
 */
export function buildOutingRouteTrack(
  trip: DetectedTrip,
  homeBase: HomeBaseInfo | null
): AnimatedOutingTrack {
  // Collect all raw GPS path points sorted chronologically for splicing into ground activities
  const allPathPoints: PathPoint[] = [];
  for (const seg of trip.paths) {
    for (const pt of seg.points) {
      allPathPoints.push(pt);
    }
  }
  allPathPoints.sort((a, b) => a.timeMs - b.timeMs);

  interface RawLeg {
    coords: [number, number][];
    startMs: number;
    endMs: number;
    mode: TransportMode;
  }

  const rawLegs: RawLeg[] = [];
  const sortedActs = [...trip.activities].sort((a, b) => a.startMs - b.startMs);

  for (const act of sortedActs) {
    if (!act.start || !act.end) continue;
    const directKm = haversineKm(act.start, act.end);
    // Skip negligible stationary jitter
    if (directKm < 0.25 && (!act.waypoints || act.waypoints.length < 2)) continue;

    let coords: [number, number][];
    if (act.mode === 'flight') {
      coords = buildCurvedArc(act.start, act.end, 44);
    } else if (act.waypoints && act.waypoints.length >= 2) {
      coords = [
        [act.start.lng, act.start.lat],
        ...act.waypoints.map((w): [number, number] => [w.lng, w.lat]),
        [act.end.lng, act.end.lat],
      ];
    } else {
      // Splice real timelinePath GPS points if recorded during this activity window
      const matching = allPathPoints.filter(
        (p) => p.timeMs >= act.startMs - 5 * 60_000 && p.timeMs <= act.endMs + 5 * 60_000
      );
      if (matching.length >= 2) {
        coords = [
          [act.start.lng, act.start.lat],
          ...matching.map((p): [number, number] => [p.lng, p.lat]),
          [act.end.lng, act.end.lat],
        ];
      } else if (directKm > 350 && act.mode === 'other') {
        coords = buildCurvedArc(act.start, act.end, 36);
      } else {
        coords = subdivideLine(act.start, act.end, 12);
      }
    }

    const clean = dedupeCoords(coords);
    if (clean.length >= 2) {
      rawLegs.push({
        coords: clean,
        startMs: act.startMs,
        endMs: Math.max(act.endMs, act.startMs + 60_000),
        mode: act.mode,
      });
    }
  }

  // Fallback for visits-only JSON exports (no activity segments recorded)
  if (rawLegs.length === 0) {
    const sortedVisits = [...trip.visits].sort((a, b) => a.startMs - b.startMs);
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
      const km = haversineKm(a, b);
      if (km < 0.25) continue;
      const isFlight = km > 450;
      rawLegs.push({
        coords: isFlight ? buildCurvedArc(a, b, 40) : subdivideLine(a, b, 12),
        startMs: a.timeMs,
        endMs: Math.max(b.timeMs, a.timeMs + 60_000),
        mode: isFlight ? 'flight' : 'car',
      });
    }
  } else if (homeBase) {
    // Gently connect homeBase -> first leg start (and last leg end -> homeBase) if not already starting/ending near home
    const firstPt = rawLegs[0].coords[0];
    const distStart = haversineKm(homeBase, { lat: firstPt[1], lng: firstPt[0] });
    if (distStart >= 2 && distStart <= 800) {
      const isFlight = distStart > 450;
      rawLegs.unshift({
        coords: isFlight
          ? buildCurvedArc(homeBase, { lat: firstPt[1], lng: firstPt[0] }, 36)
          : subdivideLine(homeBase, { lat: firstPt[1], lng: firstPt[0] }, 10),
        startMs: rawLegs[0].startMs - 30 * 60_000,
        endMs: rawLegs[0].startMs,
        mode: isFlight ? 'flight' : 'train',
      });
    }

    const lastLeg = rawLegs[rawLegs.length - 1];
    const lastPt = lastLeg.coords[lastLeg.coords.length - 1];
    const distEnd = haversineKm(homeBase, { lat: lastPt[1], lng: lastPt[0] });
    if (distEnd >= 2 && distEnd <= 800) {
      const isFlight = distEnd > 450;
      rawLegs.push({
        coords: isFlight
          ? buildCurvedArc({ lat: lastPt[1], lng: lastPt[0] }, homeBase, 36)
          : subdivideLine({ lat: lastPt[1], lng: lastPt[0] }, homeBase, 10),
        startMs: lastLeg.endMs,
        endMs: lastLeg.endMs + 30 * 60_000,
        mode: isFlight ? 'flight' : 'train',
      });
    }
  }

  // Stitch small gaps between consecutive legs so the moving marker glides continuously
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
      if (gapKm >= 1.5) {
        const isFlight = gapKm > 450;
        stitched.push({
          coords: isFlight
            ? buildCurvedArc(
                { lat: prevEnd[1], lng: prevEnd[0] },
                { lat: nextStart[1], lng: nextStart[0] },
                36
              )
            : subdivideLine(
                { lat: prevEnd[1], lng: prevEnd[0] },
                { lat: nextStart[1], lng: nextStart[0] },
                12
              ),
          startMs: prev.endMs,
          endMs: Math.max(leg.startMs, prev.endMs + 60_000),
          mode: isFlight ? 'flight' : leg.mode,
        });
      }
    }
    stitched.push(leg);
  }

  // Final safety fallback if everything was stationary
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
    });
  }

  // Compute cumulative geometric lengths & geographic bounds
  let totalLengthKm = 0;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const legs: TrackLeg[] = [];
  for (const raw of stitched) {
    const cumLengths: number[] = [0];
    let legLen = 0;
    for (let i = 0; i < raw.coords.length; i++) {
      const [lng, lat] = raw.coords[i];
      if (lng < minLng) minLng = lng;
      if (lng > maxLng) maxLng = lng;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;

      if (i > 0) {
        const [pLng, pLat] = raw.coords[i - 1];
        legLen += Math.max(0.05, haversineKm({ lat: pLat, lng: pLng }, { lat, lng }));
        cumLengths.push(legLen);
      }
    }

    const startCumKm = totalLengthKm;
    totalLengthKm += legLen;
    const meta = TRANSPORT_META[raw.mode];

    legs.push({
      coords: raw.coords,
      cumLengths,
      legLengthKm: legLen,
      startCumKm,
      endCumKm: totalLengthKm,
      startMs: raw.startMs,
      endMs: raw.endMs,
      mode: raw.mode,
      color: meta.color,
      isFlight: raw.mode === 'flight',
    });
  }

  // Include all visited municipality centers in bounds and compute their arrival progress along the track
  const stops: TrackStop[] = trip.municipalities.map((m) => {
    if (m.center.lng < minLng) minLng = m.center.lng;
    if (m.center.lng > maxLng) maxLng = m.center.lng;
    if (m.center.lat < minLat) minLat = m.center.lat;
    if (m.center.lat > maxLat) maxLat = m.center.lat;

    let bestDist = Infinity;
    let bestCumKm = totalLengthKm * 0.5;
    for (const leg of legs) {
      for (let i = 0; i < leg.coords.length; i++) {
        const [lng, lat] = leg.coords[i];
        const d = haversineKm(m.center, { lat, lng });
        if (d < bestDist) {
          bestDist = d;
          bestCumKm = leg.startCumKm + leg.cumLengths[i];
        }
      }
    }

    return {
      code: m.code,
      fullLabel: m.fullLabel,
      durationMin: m.durationMin,
      visitCount: m.visitCount,
      center: m.center,
      reachProgress: totalLengthKm > 0 ? Math.min(1, Math.max(0, bestCumKm / totalLengthKm)) : 0.5,
    };
  });

  return {
    tripId: trip.id,
    legs,
    stops,
    totalLengthKm,
    bounds: [
      [minLng, minLat],
      [maxLng, maxLat],
    ],
    startMs: legs[0].startMs,
    endMs: legs[legs.length - 1].endMs,
  };
}

/**
 * Returns the full track as a GeoJSON FeatureCollection for the subtle background preview line.
 */
export function buildFullTrackGeoJson(track: AnimatedOutingTrack): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: track.legs.map((leg) => ({
      type: 'Feature',
      properties: {
        mode: leg.mode,
        color: leg.color,
        isFlight: leg.isFlight,
      },
      geometry: {
        type: 'LineString',
        coordinates: leg.coords,
      },
    })),
  };
}

/**
 * Samples the animated outing track at normalized progress t ∈ [0, 1].
 * Fast enough to execute cleanly inside requestAnimationFrame at 60fps.
 */
export function sampleTrackAtProgress(
  track: AnimatedOutingTrack,
  rawProgress: number
): TrackSample {
  const progress = Math.max(0, Math.min(1, rawProgress));
  const targetKm = track.totalLengthKm * progress;

  const features: GeoJSON.Feature[] = [];
  let headPoint: [number, number] = track.legs[0].coords[0];
  let currentTimeMs = track.startMs;
  let currentMode: TransportMode = track.legs[0].mode;

  for (const leg of track.legs) {
    if (targetKm >= leg.endCumKm) {
      features.push({
        type: 'Feature',
        properties: {
          mode: leg.mode,
          color: leg.color,
          isFlight: leg.isFlight,
        },
        geometry: {
          type: 'LineString',
          coordinates: leg.coords,
        },
      });
      headPoint = leg.coords[leg.coords.length - 1];
      currentTimeMs = leg.endMs;
      currentMode = leg.mode;
      continue;
    }

    if (targetKm > leg.startCumKm) {
      const localTarget = targetKm - leg.startCumKm;
      const partialCoords: [number, number][] = [leg.coords[0]];
      let interpolated: [number, number] = leg.coords[0];

      for (let i = 1; i < leg.coords.length; i++) {
        const segStart = leg.cumLengths[i - 1];
        const segEnd = leg.cumLengths[i];
        if (localTarget >= segEnd) {
          partialCoords.push(leg.coords[i]);
          interpolated = leg.coords[i];
        } else {
          const span = Math.max(segEnd - segStart, 1e-6);
          const frac = Math.max(0, Math.min(1, (localTarget - segStart) / span));
          const [x0, y0] = leg.coords[i - 1];
          const [x1, y1] = leg.coords[i];
          interpolated = [x0 + (x1 - x0) * frac, y0 + (y1 - y0) * frac];
          partialCoords.push(interpolated);
          break;
        }
      }

      if (partialCoords.length >= 2) {
        features.push({
          type: 'Feature',
          properties: {
            mode: leg.mode,
            color: leg.color,
            isFlight: leg.isFlight,
          },
          geometry: {
            type: 'LineString',
            coordinates: partialCoords,
          },
        });
      }

      headPoint = interpolated;
      const legFrac = leg.legLengthKm > 0 ? localTarget / leg.legLengthKm : 0;
      currentTimeMs = leg.startMs + (leg.endMs - leg.startMs) * legFrac;
      currentMode = leg.mode;
      break;
    }

    // Before this leg starts
    break;
  }

  const area = lookupMunicipality(headPoint[1], headPoint[0]);
  const reachedStopCodes = new Set<string>();
  for (const stop of track.stops) {
    if (progress >= Math.max(0.02, stop.reachProgress - 0.015)) {
      reachedStopCodes.add(stop.code);
    }
  }

  return {
    completedRoutes: {
      type: 'FeatureCollection',
      features,
    },
    headPoint,
    currentTimeMs,
    traveledKm: targetKm,
    progress,
    currentMode,
    currentAreaLabel: area.fullLabel,
    reachedStopCodes,
  };
}
