import type { LatLng, SemanticPlaceType } from '../types/timeline';
import { haversineKm, haversineMeters } from './geo';

export interface SpotLookupInput {
  key: string;
  lat: number;
  lng: number;
  semanticType?: SemanticPlaceType;
}

export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

export interface SpotLookupResult {
  resolved: Record<string, string>;
  foundCount: number;
  skippedPrivateCount: number;
  queriedCount: number;
}

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const HOME_EXCLUSION_RADIUS_KM = 0.4;

/**
 * Privacy guard: never send HOME, WORK, or coordinates within 400m of homeBase
 * to any external reverse-lookup API.
 */
export function isSafeToQueryOsm(
  spot: SpotLookupInput,
  homeBase: LatLng | null
): boolean {
  if (spot.semanticType === 'home' || spot.semanticType === 'work') {
    return false;
  }
  if (homeBase && haversineKm(homeBase, spot) < HOME_EXCLUSION_RADIUS_KM) {
    return false;
  }
  return true;
}

function getElementCoord(el: OverpassElement): LatLng | null {
  if (typeof el.lat === 'number' && typeof el.lon === 'number') {
    return { lat: el.lat, lng: el.lon };
  }
  if (el.center && typeof el.center.lat === 'number' && typeof el.center.lon === 'number') {
    return { lat: el.center.lat, lng: el.center.lon };
  }
  return null;
}

function getBestTagName(tags: Record<string, string>): string | null {
  const candidates = [
    tags['name:ja'],
    tags.name,
    tags['official_name:ja'],
    tags.official_name,
    tags['alt_name:ja'],
    tags['brand:ja'],
    tags.brand,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  return null;
}

function scoreOsmTags(tags: Record<string, string>, name: string): number {
  // Exclude administrative boundaries, broad places, generic roads, bus stops, and routes
  if (tags.boundary === 'administrative') return -100;
  if (tags.route) return -100;
  if (
    tags.place &&
    !tags.amenity &&
    !tags.tourism &&
    !tags.shop &&
    !tags.leisure &&
    !tags.highway
  ) {
    return -80;
  }

  // Highway SA / PA (services / rest_area) are top-priority travel stops!
  if (tags.highway === 'services' || tags.highway === 'rest_area') {
    return 175;
  }

  // Exclude ordinary road segments / intersections / bus stops unless they are SA/PA
  if (
    tags.highway &&
    !tags.amenity &&
    !tags.tourism &&
    !tags.shop &&
    !tags.railway &&
    !tags.aeroway
  ) {
    return -90;
  }

  let score = 0;

  // Tier 1: Major travel & transit facilities
  if (
    tags.aeroway === 'aerodrome' ||
    tags.aeroway === 'terminal' ||
    tags.railway === 'station' ||
    tags.public_transport === 'station' ||
    tags.amenity === 'ferry_terminal' ||
    tags.amenity === 'bus_station'
  ) {
    score = Math.max(score, 125);
  }

  // Michi-no-Eki / SA / PA tagged as amenity/shop/tourism
  if (
    tags.amenity === 'services' ||
    tags.tourism === 'theme_park' ||
    tags.tourism === 'aquarium' ||
    tags.tourism === 'zoo' ||
    tags.tourism === 'museum' ||
    tags.tourism === 'hotel' ||
    tags.tourism === 'resort' ||
    tags.tourism === 'attraction' ||
    tags.tourism === 'viewpoint' ||
    tags.tourism === 'camp_site'
  ) {
    score = Math.max(score, 115);
  }

  // Tier 2: Landmarks, shrines/temples, malls, major amenities
  if (
    tags.historic ||
    tags.amenity === 'place_of_worship' ||
    tags.shop === 'mall' ||
    tags.shop === 'department_store' ||
    tags.amenity === 'marketplace' ||
    tags.amenity === 'spa' ||
    tags.amenity === 'public_bath' ||
    tags.amenity === 'theatre' ||
    tags.amenity === 'cinema' ||
    tags.amenity === 'university' ||
    tags.amenity === 'hospital' ||
    tags.leisure === 'stadium' ||
    tags.leisure === 'golf_course' ||
    tags.leisure === 'water_park'
  ) {
    score = Math.max(score, 100);
  }

  // Tier 3: Shops, dining, parks, fuel, convenience stores
  if (
    tags.amenity === 'restaurant' ||
    tags.amenity === 'cafe' ||
    tags.amenity === 'fast_food' ||
    tags.amenity === 'bar' ||
    tags.amenity === 'pub' ||
    tags.amenity === 'fuel' ||
    tags.shop === 'supermarket' ||
    tags.shop === 'convenience' ||
    tags.shop ||
    tags.tourism ||
    tags.leisure === 'park' ||
    tags.leisure === 'garden' ||
    tags.leisure === 'sports_centre' ||
    tags.leisure === 'marina'
  ) {
    score = Math.max(score, 82);
  }

  // Tier 4: Named buildings, offices, other amenities (skip toilets/vending machines)
  if (score === 0) {
    if (
      tags.amenity === 'toilets' ||
      tags.amenity === 'vending_machine' ||
      tags.amenity === 'bench' ||
      tags.amenity === 'waste_basket' ||
      tags.amenity === 'post_box' ||
      tags.amenity === 'bicycle_parking'
    ) {
      return -50;
    }
    if (tags.amenity === 'parking') {
      // Only prefer parking lots if explicitly named SA/PA or landmark parking
      score = /SA|PA|サービスエリア|パーキングエリア|道の駅/.test(name) ? 120 : 35;
    } else if (tags.building && tags.building !== 'yes') {
      score = 62;
    } else if (tags.amenity || tags.leisure || tags.office || tags.building === 'yes') {
      score = 48;
    }
  }

  if (score <= 0) return -1;

  // Keyword boost for Japanese highway stops, stations, airports, roadside stations
  if (/(?:SA|PA|サービスエリア|パーキングエリア|道の駅)(?:（|\(|上り|下り|\s|$)/i.test(name)) {
    score += 35;
  } else if (/(?:空港|国際空港|駅|温泉|ホテル|旅館|城|神社|寺|神宮)$/.test(name)) {
    score += 12;
  }

  return score;
}

/**
 * Picks the highest-relevance named POI from Overpass elements for a target coordinate.
 */
export function pickBestOsmCandidate(
  target: LatLng,
  elements: OverpassElement[],
  maxCenterDistMeters = 380
): string | null {
  let bestName: string | null = null;
  let bestScore = -Infinity;

  for (const el of elements) {
    if (!el.tags) continue;
    const name = getBestTagName(el.tags);
    if (!name) continue;

    const coord = getElementCoord(el);
    if (!coord) continue;

    const distM = haversineMeters(target, coord);
    if (distM > maxCenterDistMeters) continue;

    const tagScore = scoreOsmTags(el.tags, name);
    if (tagScore <= 0) continue;

    // Combine semantic tier score with proximity penalty
    const totalScore = tagScore - distM * 0.35;
    if (totalScore > bestScore) {
      bestScore = totalScore;
      bestName = name;
    }
  }

  return bestName;
}

async function fetchOverpassBatch(
  spots: SpotLookupInput[],
  radiusMeters = 120
): Promise<OverpassElement[]> {
  const statements = spots
    .map(
      (s) => `nwr(around:${radiusMeters},${s.lat.toFixed(5)},${s.lng.toFixed(5)})["name"];`
    )
    .join('\n  ');

  const query = `[out:json][timeout:25];\n(\n  ${statements}\n);\nout center tags;`;

  let lastError: Error | null = null;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 26_000);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      window.clearTimeout(timer);

      if (!res.ok) {
        lastError = new Error(`Overpass API HTTP ${res.status}`);
        continue;
      }

      const data = (await res.json()) as { elements?: OverpassElement[] };
      return Array.isArray(data.elements) ? data.elements : [];
    } catch (err) {
      lastError = err instanceof Error ? err : new Error('Overpass API request failed');
    }
  }

  throw lastError ?? new Error('Overpass APIへの接続に失敗しました。しばらく経ってから再試行してください。');
}

async function fetchNominatimFallback(lat: number, lng: number): Promise<string | null> {
  try {
    const url =
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2` +
      `&lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}&zoom=17&accept-language=ja`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10_000);
    const res = await fetch(url, { signal: controller.signal });
    window.clearTimeout(timer);
    if (!res.ok) return null;

    const json = (await res.json()) as {
      name?: string;
      address?: Record<string, string>;
    };

    if (json.name && json.name.trim()) {
      return json.name.trim();
    }
    const addr = json.address;
    if (!addr) return null;

    const parts = [
      addr.city || addr.town || addr.village || addr.county,
      addr.suburb || addr.neighbourhood || addr.quarter || addr.road,
    ].filter(Boolean);
    return parts.length > 0 ? parts.join(' ') : null;
  } catch {
    return null;
  }
}

/**
 * Looks up facility / POI names via OpenStreetMap Overpass API (free, no API key),
 * automatically excluding home/work coordinates and batching requests politely.
 */
export async function lookupSpotsViaOverpass(
  spots: SpotLookupInput[],
  homeBase: LatLng | null,
  options?: {
    allowNominatimFallback?: boolean;
    onProgress?: (done: number, total: number) => void;
  }
): Promise<SpotLookupResult> {
  // Deduplicate by key and filter out private home/work coordinates
  const seen = new Set<string>();
  const safeSpots: SpotLookupInput[] = [];
  let skippedPrivateCount = 0;

  for (const s of spots) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    if (!isSafeToQueryOsm(s, homeBase)) {
      skippedPrivateCount += 1;
      continue;
    }
    safeSpots.push(s);
  }

  if (safeSpots.length === 0) {
    return {
      resolved: {},
      foundCount: 0,
      skippedPrivateCount,
      queriedCount: 0,
    };
  }

  const resolved: Record<string, string> = {};
  const BATCH_SIZE = 14;
  let processed = 0;

  for (let i = 0; i < safeSpots.length; i += BATCH_SIZE) {
    const batch = safeSpots.slice(i, i + BATCH_SIZE);
    const elements = await fetchOverpassBatch(batch, 120);

    for (const spot of batch) {
      const name = pickBestOsmCandidate(spot, elements);
      if (name) {
        resolved[spot.key] = name;
      }
    }

    processed += batch.length;
    options?.onProgress?.(processed, safeSpots.length);

    // Polite pause between batches when querying multiple chunks
    if (i + BATCH_SIZE < safeSpots.length) {
      await new Promise((r) => window.setTimeout(r, 900));
    }
  }

  // Optional Nominatim fallback for single-spot lookup when Overpass had no named POI within 120m
  if (options?.allowNominatimFallback && safeSpots.length === 1 && !resolved[safeSpots[0].key]) {
    const fallbackName = await fetchNominatimFallback(safeSpots[0].lat, safeSpots[0].lng);
    if (fallbackName) {
      resolved[safeSpots[0].key] = fallbackName;
    }
  }

  return {
    resolved,
    foundCount: Object.keys(resolved).length,
    skippedPrivateCount,
    queriedCount: safeSpots.length,
  };
}
