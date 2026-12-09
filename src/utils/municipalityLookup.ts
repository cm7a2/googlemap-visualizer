import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import rawTopoJson from '../data/japanMunicipalities.topo.json';
import { GAZETTEER } from '../data/gazetteer';
import type { LatLng } from '../types/timeline';
import { haversineKm } from './geo';

export interface MunicipalityLookupResult {
  code: string;
  prefecture: string;
  municipality: string;
  fullLabel: string;
  country: string;
  isDomestic: boolean;
}

interface RawProps {
  N03_001?: string | null;
  N03_002?: string | null;
  N03_003?: string | null;
  N03_004?: string | null;
  N03_007?: string | null;
}

interface IndexedMunicipality {
  code: string;
  prefecture: string;
  municipality: string;
  fullLabel: string;
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
  center: LatLng;
  /** Array of polygons; each polygon is [outerRing, ...holeRings]; each ring is [lng, lat][] */
  polygons: number[][][][];
  geometry: GeoJSON.Geometry;
}

const GRID_STEP = 0.5;

let indexedList: IndexedMunicipality[] | null = null;
let byCodeMap: Map<string, IndexedMunicipality> | null = null;
let spatialGrid: Map<string, IndexedMunicipality[]> | null = null;
const resultCache = new Map<string, MunicipalityLookupResult>();

function gridKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

function initMunicipalityIndex() {
  if (indexedList && byCodeMap && spatialGrid) return;

  const topo = rawTopoJson as unknown as Topology<{
    'N03-21_210101': GeometryCollection<RawProps>;
  }>;
  const objectKey = Object.keys(topo.objects)[0] as 'N03-21_210101';
  const fc = feature(topo, topo.objects[objectKey]);

  const list: IndexedMunicipality[] = [];
  const codeMap = new Map<string, IndexedMunicipality>();
  const grid = new Map<string, IndexedMunicipality[]>();

  for (const feat of fc.features) {
    const props = feat.properties ?? {};
    const prefecture = (props.N03_001 ?? '').trim();
    const municipality = (props.N03_004 || props.N03_003 || '').trim();
    if (!prefecture || !municipality || !feat.geometry) continue;

    const code = (props.N03_007 ?? `${prefecture}:${municipality}`).trim();
    const fullLabel = `${prefecture} ${municipality}`;

    let polygons: number[][][][] = [];
    if (feat.geometry.type === 'Polygon') {
      polygons = [feat.geometry.coordinates as number[][][]];
    } else if (feat.geometry.type === 'MultiPolygon') {
      polygons = feat.geometry.coordinates as number[][][][];
    } else {
      continue;
    }

    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;

    // Pick centroid from largest polygon ring so islands don't skew the center
    let largestRingArea = -1;
    let bestCenterLng = 0;
    let bestCenterLat = 0;

    for (const poly of polygons) {
      const outer = poly[0];
      if (!outer || outer.length < 3) continue;
      let rMinLng = Infinity;
      let rMinLat = Infinity;
      let rMaxLng = -Infinity;
      let rMaxLat = -Infinity;
      let sumLng = 0;
      let sumLat = 0;
      for (const pt of outer) {
        const lng = pt[0];
        const lat = pt[1];
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < rMinLng) rMinLng = lng;
        if (lng > rMaxLng) rMaxLng = lng;
        if (lat < rMinLat) rMinLat = lat;
        if (lat > rMaxLat) rMaxLat = lat;
        sumLng += lng;
        sumLat += lat;
      }
      const approxArea = (rMaxLng - rMinLng) * (rMaxLat - rMinLat);
      if (approxArea > largestRingArea) {
        largestRingArea = approxArea;
        bestCenterLng = sumLng / outer.length;
        bestCenterLat = sumLat / outer.length;
      }
    }

    if (!Number.isFinite(minLng)) continue;

    const item: IndexedMunicipality = {
      code,
      prefecture,
      municipality,
      fullLabel,
      minLng,
      minLat,
      maxLng,
      maxLat,
      center: { lat: bestCenterLat, lng: bestCenterLng },
      polygons,
      geometry: feat.geometry,
    };

    list.push(item);
    codeMap.set(code, item);

    const gx0 = Math.floor(minLng / GRID_STEP);
    const gx1 = Math.floor(maxLng / GRID_STEP);
    const gy0 = Math.floor(minLat / GRID_STEP);
    const gy1 = Math.floor(maxLat / GRID_STEP);
    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        const key = gridKey(gx, gy);
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(item);
      }
    }
  }

  indexedList = list;
  byCodeMap = codeMap;
  spatialGrid = grid;
}

function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lng: number, lat: number, poly: number[][][]): boolean {
  if (poly.length === 0 || !pointInRing(lng, lat, poly[0])) return false;
  for (let i = 1; i < poly.length; i++) {
    if (pointInRing(lng, lat, poly[i])) return false;
  }
  return true;
}

function pointInMunicipality(lng: number, lat: number, m: IndexedMunicipality): boolean {
  if (lng < m.minLng || lng > m.maxLng || lat < m.minLat || lat > m.maxLat) {
    return false;
  }
  for (const poly of m.polygons) {
    if (pointInPolygon(lng, lat, poly)) return true;
  }
  return false;
}

function lookupOverseasFallback(lat: number, lng: number): MunicipalityLookupResult {
  const target: LatLng = { lat, lng };
  let best = GAZETTEER.find((g) => !g.isDomestic) ?? GAZETTEER[0];
  let bestDist = Infinity;

  for (const entry of GAZETTEER) {
    if (entry.isDomestic) continue;
    if (Math.abs(entry.lat - lat) > 10 || Math.abs(entry.lng - lng) > 12) continue;
    const dist = haversineKm(target, entry);
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }

  if (best && !best.isDomestic && bestDist <= Math.max(best.radiusKm * 2.5, 120)) {
    return {
      code: `intl:${best.country}:${best.name}`,
      prefecture: best.country,
      municipality: best.name,
      fullLabel: `${best.country} ${best.name}`,
      country: best.country,
      isDomestic: false,
    };
  }

  const rounded = `${lat.toFixed(1)},${lng.toFixed(1)}`;
  return {
    code: `intl:other:${rounded}`,
    prefecture: '海外',
    municipality: `海外エリア (${lat.toFixed(1)}°, ${lng.toFixed(1)}°)`,
    fullLabel: `海外 (${lat.toFixed(1)}°, ${lng.toFixed(1)}°)`,
    country: '海外',
    isDomestic: false,
  };
}

/**
 * Returns true if (lat, lng) lies strictly inside one of the 1,751 Japanese land municipality polygons
 * (without applying the 18km coastal fallback). Used to label offshore ferry positions as "海上".
 */
export function isInsideJapaneseLandPolygon(lat: number, lng: number): boolean {
  initMunicipalityIndex();
  if (!spatialGrid) return false;
  if (lat < 23.8 || lat > 45.9 || lng < 122.4 || lng > 146.5) return false;

  const gx = Math.floor(lng / GRID_STEP);
  const gy = Math.floor(lat / GRID_STEP);
  const candidates = spatialGrid.get(gridKey(gx, gy));
  if (!candidates) return false;

  for (const m of candidates) {
    if (pointInMunicipality(lng, lat, m)) return true;
  }
  return false;
}

/**
 * Resolves any coordinate to an exact Japanese 都道府県 + 市区町村 (1,751 municipalities,
 * designated cities unified e.g. 神奈川県 川崎市, Tokyo 23 wards individual e.g. 東京都 渋谷区)
 * completely offline using official MLIT/SmartNews TopoJSON boundaries.
 */
export function lookupMunicipality(lat: number, lng: number): MunicipalityLookupResult {
  const cacheKey = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  const cached = resultCache.get(cacheKey);
  if (cached) return cached;

  initMunicipalityIndex();

  const inJapanBox = lat >= 23.8 && lat <= 45.9 && lng >= 122.4 && lng <= 146.5;
  let result: MunicipalityLookupResult | null = null;

  if (inJapanBox && spatialGrid) {
    const gx = Math.floor(lng / GRID_STEP);
    const gy = Math.floor(lat / GRID_STEP);
    const candidates = spatialGrid.get(gridKey(gx, gy));

    // 1. Exact point-in-polygon check
    if (candidates) {
      for (const m of candidates) {
        if (pointInMunicipality(lng, lat, m)) {
          result = {
            code: m.code,
            prefecture: m.prefecture,
            municipality: m.municipality,
            fullLabel: m.fullLabel,
            country: '日本',
            isDomestic: true,
          };
          break;
        }
      }
    }

    // 2. Coastal / reclaimed land / airport fallback: check nearby grid cells within 18 km
    if (!result) {
      const target: LatLng = { lat, lng };
      let nearest: IndexedMunicipality | null = null;
      let nearestDist = 18; // max 18 km for offshore airports/bridges/piers

      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const cell = spatialGrid.get(gridKey(gx + dx, gy + dy));
          if (!cell) continue;
          for (const m of cell) {
            // Distance to bbox clamped point (handles large municipalities accurately)
            const clampedLat = Math.max(m.minLat, Math.min(m.maxLat, lat));
            const clampedLng = Math.max(m.minLng, Math.min(m.maxLng, lng));
            const bboxDist = haversineKm(target, { lat: clampedLat, lng: clampedLng });
            if (bboxDist > nearestDist) continue;
            const centerDist = haversineKm(target, m.center);
            const scoreDist = bboxDist * 0.75 + centerDist * 0.25;
            if (scoreDist < nearestDist) {
              nearestDist = scoreDist;
              nearest = m;
            }
          }
        }
      }

      if (nearest) {
        result = {
          code: nearest.code,
          prefecture: nearest.prefecture,
          municipality: nearest.municipality,
          fullLabel: nearest.fullLabel,
          country: '日本',
          isDomestic: true,
        };
      }
    }
  }

  if (!result) {
    result = lookupOverseasFallback(lat, lng);
  }

  if (resultCache.size > 12_000) {
    resultCache.clear();
  }
  resultCache.set(cacheKey, result);
  return result;
}

/**
 * Builds a GeoJSON FeatureCollection of visited Japanese municipalities for
 * MapLibre GL choropleth fill visualization.
 */
export function buildVisitedMunicipalitiesGeoJson(
  items: Array<{
    code: string;
    fullLabel: string;
    prefecture: string;
    municipality: string;
    durationMin: number;
    visitDays: number;
    visitCount: number;
    intensity: number; // 0..1 normalized
    isHomeOrWork: boolean;
  }>
): GeoJSON.FeatureCollection {
  initMunicipalityIndex();
  const features: GeoJSON.Feature[] = [];

  if (!byCodeMap) {
    return { type: 'FeatureCollection', features };
  }

  for (const item of items) {
    const m = byCodeMap.get(item.code);
    if (!m) continue;
    features.push({
      type: 'Feature',
      properties: {
        code: item.code,
        fullLabel: item.fullLabel,
        prefecture: item.prefecture,
        municipality: item.municipality,
        durationMin: Math.round(item.durationMin),
        visitDays: item.visitDays,
        visitCount: item.visitCount,
        intensity: item.intensity,
        isHomeOrWork: item.isHomeOrWork,
      },
      geometry: m.geometry,
    });
  }

  return {
    type: 'FeatureCollection',
    features,
  };
}

let allJapanFcCache: GeoJSON.FeatureCollection | null = null;

/**
 * Returns a lightweight FeatureCollection of all 1,751 Japanese municipalities
 * for crisp offline-capable vector landmass & administrative borders in MapLibre GL.
 */
export function getAllJapanMunicipalitiesGeoJson(): GeoJSON.FeatureCollection {
  if (allJapanFcCache) return allJapanFcCache;
  initMunicipalityIndex();
  allJapanFcCache = {
    type: 'FeatureCollection',
    features: (indexedList ?? []).map((m) => ({
      type: 'Feature',
      properties: { code: m.code, prefecture: m.prefecture },
      geometry: m.geometry,
    })),
  };
  return allJapanFcCache;
}

/**
 * Returns the full geographic bounding box [[minLng, minLat], [maxLng, maxLat]]
 * of a domestic Japanese municipality polygon in O(1) time.
 */
export function getMunicipalityBounds(
  code: string
): [[number, number], [number, number]] | null {
  initMunicipalityIndex();
  const m = byCodeMap?.get(code);
  if (!m) return null;
  return [
    [m.minLng, m.minLat],
    [m.maxLng, m.maxLat],
  ];
}

export interface MunicipalitySearchItem {
  code: string;
  prefecture: string;
  municipality: string;
  fullLabel: string;
  center: LatLng;
}

/**
 * Searches all 1,751 Japanese municipalities offline by prefecture or municipality name.
 */
export function searchMunicipalities(
  query: string,
  limit = 20
): MunicipalitySearchItem[] {
  initMunicipalityIndex();
  const q = query.trim().replace(/\s+/g, '');
  if (!q || !indexedList) return [];

  const exactPrefix: MunicipalitySearchItem[] = [];
  const partial: MunicipalitySearchItem[] = [];

  for (const m of indexedList) {
    const compact = `${m.prefecture}${m.municipality}`;
    if (m.municipality.startsWith(q) || compact.startsWith(q)) {
      exactPrefix.push({
        code: m.code,
        prefecture: m.prefecture,
        municipality: m.municipality,
        fullLabel: m.fullLabel,
        center: m.center,
      });
    } else if (compact.includes(q) || m.fullLabel.includes(query.trim())) {
      partial.push({
        code: m.code,
        prefecture: m.prefecture,
        municipality: m.municipality,
        fullLabel: m.fullLabel,
        center: m.center,
      });
    }
  }

  exactPrefix.sort((a, b) => a.code.localeCompare(b.code));
  partial.sort((a, b) => a.code.localeCompare(b.code));
  return [...exactPrefix, ...partial].slice(0, limit);
}

const NORTHERN_TERRITORIES_CODES = new Set([
  '01695', // 色丹村
  '01696', // 泊村
  '01697', // 留夜別村
  '01698', // 留別村
  '01699', // 紗那村
  '01700', // 蘂取村
]);

function isOfficialCoverageMunicipality(code: string, municipality: string): boolean {
  if (!municipality || municipality === '所属未定地') return false;
  if (NORTHERN_TERRITORIES_CODES.has(code)) return false;
  return true;
}

let prefMuniCountsCache: Record<string, number> | null = null;
let totalOfficialMuniCountCache: number | null = null;

function initOfficialCounts(): void {
  if (prefMuniCountsCache && totalOfficialMuniCountCache !== null) return;
  const topo = rawTopoJson as unknown as Topology<{
    'N03-21_210101': GeometryCollection<RawProps>;
  }>;
  const objectKey = Object.keys(topo.objects)[0] as 'N03-21_210101';
  const geoms = topo.objects[objectKey].geometries;
  const counts: Record<string, number> = {};
  let total = 0;

  for (const g of geoms) {
    const props = g.properties ?? {};
    const prefecture = (props.N03_001 ?? '').trim();
    const municipality = (props.N03_004 || props.N03_003 || '').trim();
    const code = (props.N03_007 ?? '').trim();
    if (!prefecture || !isOfficialCoverageMunicipality(code, municipality)) continue;
    counts[prefecture] = (counts[prefecture] ?? 0) + 1;
    total += 1;
  }

  prefMuniCountsCache = counts;
  totalOfficialMuniCountCache = total;
}

/**
 * Returns the exact official total number of Japanese municipalities (1,741, excluding
 * 所属未定地 and the 6 Northern Territories villages).
 */
export function getTotalDomesticMunicipalityCount(): number {
  initOfficialCounts();
  return totalOfficialMuniCountCache ?? 1741;
}

/**
 * Returns the exact official number of municipalities in each Japanese prefecture
 * (e.g., 北海道: 179, 東京都: 62, 神奈川県: 33, 沖縄県: 41).
 */
export function getDomesticMunicipalityCountsByPrefecture(): Record<string, number> {
  initOfficialCounts();
  return prefMuniCountsCache ?? {};
}

export interface PrefectureMunicipalityPolygon {
  code: string;
  prefecture: string;
  municipality: string;
  fullLabel: string;
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
  center: LatLng;
  polygons: number[][][][];
}

/**
 * Returns all official municipality polygon geometries inside a given Japanese prefecture
 * for crisp offline SVG choropleth map popups.
 */
export function getPrefectureMunicipalityPolygons(
  prefecture: string
): PrefectureMunicipalityPolygon[] {
  initMunicipalityIndex();
  if (!indexedList) return [];
  return indexedList
    .filter(
      (m) => m.prefecture === prefecture && isOfficialCoverageMunicipality(m.code, m.municipality)
    )
    .map((m) => ({
      code: m.code,
      prefecture: m.prefecture,
      municipality: m.municipality,
      fullLabel: m.fullLabel,
      minLng: m.minLng,
      minLat: m.minLat,
      maxLng: m.maxLng,
      maxLat: m.maxLat,
      center: m.center,
      polygons: m.polygons,
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
}


