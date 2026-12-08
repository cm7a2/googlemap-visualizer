import { GAZETTEER } from '../data/gazetteer';
import type { GeoAreaInfo, LatLng } from '../types/timeline';

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_KM = 6371;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLng = (b.lng - a.lng) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function haversineMeters(a: LatLng, b: LatLng): number {
  return haversineKm(a, b) * 1000;
}

export function isValidLatLng(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6)
  );
}

/**
 * Parses any coordinate representation found across Android Timeline.json,
 * iOS location-history.json, and legacy Google Takeout exports:
 * - "35.6812°, 139.7671°"
 * - "geo:35.681236,139.767125"
 * - { latLng: "35.6812°, 139.7671°" }
 * - { latitudeE7: 356812360, longitudeE7: 1397671250 }
 * - { latE7: ..., lngE7: ... }
 * - { latitude: 35.68, longitude: 139.76 }
 * - { lat: 35.68, lng: 139.76 }
 */
export function parseLatLng(input: unknown): LatLng | null {
  if (!input) return null;

  if (typeof input === 'string') {
    const cleaned = input
      .trim()
      .replace(/^geo:/i, '')
      .replace(/°/g, '');
    const parts = cleaned.split(',');
    if (parts.length < 2) return null;
    const lat = Number.parseFloat(parts[0].trim());
    const lng = Number.parseFloat(parts[1].trim());
    return isValidLatLng(lat, lng) ? { lat, lng } : null;
  }

  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;

    if ('latLng' in obj && obj.latLng) {
      return parseLatLng(obj.latLng);
    }

    if (typeof obj.latitudeE7 === 'number' && typeof obj.longitudeE7 === 'number') {
      const lat = obj.latitudeE7 / 1e7;
      const lng = obj.longitudeE7 / 1e7;
      return isValidLatLng(lat, lng) ? { lat, lng } : null;
    }

    if (typeof obj.latE7 === 'number' && typeof obj.lngE7 === 'number') {
      const lat = obj.latE7 / 1e7;
      const lng = obj.lngE7 / 1e7;
      return isValidLatLng(lat, lng) ? { lat, lng } : null;
    }

    if (typeof obj.latitude === 'number' && typeof obj.longitude === 'number') {
      return isValidLatLng(obj.latitude, obj.longitude)
        ? { lat: obj.latitude, lng: obj.longitude }
        : null;
    }

    if (typeof obj.lat === 'number' && typeof obj.lng === 'number') {
      return isValidLatLng(obj.lat, obj.lng) ? { lat: obj.lat, lng: obj.lng } : null;
    }
  }

  return null;
}

const lookupCache = new Map<string, GeoAreaInfo>();

/**
 * Resolves coordinates to a Japanese prefecture/city or international city
 * completely offline using the bundled gazetteer.
 */
export function lookupOfflineArea(lat: number, lng: number): GeoAreaInfo {
  const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
  const cached = lookupCache.get(key);
  if (cached) return cached;

  const target: LatLng = { lat, lng };
  let best = GAZETTEER[0];
  let bestDist = Number.POSITIVE_INFINITY;
  let bestWeighted = Number.POSITIVE_INFINITY;

  for (let i = 0; i < GAZETTEER.length; i++) {
    const entry = GAZETTEER[i];
    // Quick bounding-box prefilter for speed
    if (Math.abs(entry.lat - lat) > 8 || Math.abs(entry.lng - lng) > 10) continue;
    const dist = haversineKm(target, entry);
    // Prefer entries where the coordinate falls within the entry's natural radius
    const weighted = dist <= entry.radiusKm ? dist * 0.65 : dist;
    if (weighted < bestWeighted) {
      bestWeighted = weighted;
      bestDist = dist;
      best = entry;
    }
  }

  let result: GeoAreaInfo;
  if (bestDist <= Math.max(best.radiusKm * 2.2, 85)) {
    const shortPref =
      best.prefecture === '北海道' ? '北海道' : best.prefecture.replace(/[都府県]$/, '');
    const label = best.isDomestic
      ? best.name.includes(shortPref)
        ? `${best.prefecture} ${best.name}`
        : `${best.prefecture}・${best.name}`
      : `${best.country}・${best.name}`;
    result = {
      label,
      prefecture: best.prefecture,
      country: best.country,
      region: best.region,
      isDomestic: best.isDomestic,
      distanceKm: bestDist,
    };
  } else {
    // Check rough Japan bounding box
    const inJapanBox = lat >= 24.0 && lat <= 45.8 && lng >= 122.5 && lng <= 146.5;
    if (inJapanBox && bestDist < 160 && best.isDomestic) {
      result = {
        label: `${best.prefecture}（${best.name}方面）`,
        prefecture: best.prefecture,
        country: '日本',
        region: best.region,
        isDomestic: true,
        distanceKm: bestDist,
      };
    } else {
      result = {
        label: `海外エリア (${lat.toFixed(2)}, ${lng.toFixed(2)})`,
        prefecture: '海外',
        country: '海外',
        region: '海外',
        isDomestic: false,
        distanceKm: bestDist,
      };
    }
  }

  if (lookupCache.size > 8000) {
    lookupCache.clear();
  }
  lookupCache.set(key, result);
  return result;
}
