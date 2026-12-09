import type { DetectedTrip } from '../types/timeline';
import { getVisitPlaceKey, MIN_STAY_DURATION_MIN } from './analytics';
import { lookupMunicipality } from './municipalityLookup';

export const GOOGLE_PLACES_API_KEY_STORAGE_KEY = 'odekake_google_places_api_key_v1';
export const PLACE_NAMES_STORAGE_KEY = 'odekake_place_names_cache_v1';

export type PlaceNameSource = 'manual' | 'google_places';

export interface ResolvedPlaceEntry {
  name: string;
  source: PlaceNameSource;
  category?: string;
  updatedAt: number;
}

export interface OutingPlaceTarget {
  placeKey: string;
  placeId?: string;
  hasFetchablePlaceId: boolean;
  currentName?: string;
  category?: string;
  nameSource: 'manual' | 'google_places' | 'json' | 'none';
  areaLabel: string;
  outingCount: number;
  visitCount: number;
  durationMin: number;
  lat: number;
  lng: number;
}

export interface GooglePlaceFetchResult {
  name: string;
  category?: string;
}

export interface BatchPlaceFetchProgress {
  completed: number;
  total: number;
  resolvedCount: number;
  skippedCount: number;
  failedCount: number;
  currentAreaLabel?: string;
}

export interface BatchPlaceFetchOutcome {
  resolvedCount: number;
  skippedCount: number;
  failedCount: number;
  aborted: boolean;
  fatalError?: string;
}

export function loadGooglePlacesApiKey(): string {
  try {
    return window.localStorage.getItem(GOOGLE_PLACES_API_KEY_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveGooglePlacesApiKey(apiKey: string): void {
  try {
    const trimmed = apiKey.trim();
    if (trimmed) {
      window.localStorage.setItem(GOOGLE_PLACES_API_KEY_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(GOOGLE_PLACES_API_KEY_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function loadPlaceNameEntries(): Record<string, ResolvedPlaceEntry> {
  try {
    const raw = window.localStorage.getItem(PLACE_NAMES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return sanitizePlaceNameEntries(parsed);
  } catch {
    return {};
  }
}

export function savePlaceNameEntries(entries: Record<string, ResolvedPlaceEntry>): void {
  try {
    window.localStorage.setItem(PLACE_NAMES_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // ignore storage errors
  }
}

export function sanitizePlaceNameEntries(raw: unknown): Record<string, ResolvedPlaceEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, ResolvedPlaceEntry> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = key.trim();
    if (!cleanKey) continue;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) {
        result[cleanKey] = { name: trimmed, source: 'manual', updatedAt: Date.now() };
      }
      continue;
    }
    if (value && typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      const name = typeof obj.name === 'string' ? obj.name.trim() : '';
      if (!name) continue;
      const source: PlaceNameSource =
        obj.source === 'google_places' ? 'google_places' : 'manual';
      const category =
        typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim() : undefined;
      const updatedAt =
        typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
          ? obj.updatedAt
          : Date.now();
      result[cleanKey] = { name, source, ...(category ? { category } : {}), updatedAt };
    }
  }
  return result;
}

export function parseImportedPlaceNameJson(rawText: string): Record<string, ResolvedPlaceEntry> {
  const parsed = JSON.parse(rawText) as unknown;
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const obj = parsed as Record<string, unknown>;
    if (obj.entries && typeof obj.entries === 'object') {
      return sanitizePlaceNameEntries(obj.entries);
    }
  }
  return sanitizePlaceNameEntries(parsed);
}

export function toCustomNamesMap(
  entries: Record<string, ResolvedPlaceEntry>
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const [key, entry] of Object.entries(entries)) {
    const trimmed = entry.name.trim();
    if (trimmed) {
      map[key] = trimmed;
    }
  }
  return map;
}

/**
 * Returns true if the placeId looks like a real Google Place ID suitable for Places API (New).
 * Excludes synthetic demo IDs (`ChIJ_sample_*`).
 */
export function isRealGooglePlaceId(placeId?: string): boolean {
  if (!placeId) return false;
  const trimmed = placeId.trim();
  if (trimmed.length < 10) return false;
  if (trimmed.startsWith('ChIJ_sample_')) return false;
  return /^[A-Za-z0-9_-]+$/.test(trimmed);
}

/**
 * Extracts unique outing spots from detected trips, sorted by outing frequency & total stay time,
 * annotated with their current resolved name source (`manual` / `google_places` / `json` / `none`).
 */
export function extractOutingPlaceTargets(
  trips: DetectedTrip[],
  entries: Record<string, ResolvedPlaceEntry>
): OutingPlaceTarget[] {
  const map = new Map<
    string,
    {
      placeKey: string;
      placeId?: string;
      jsonName?: string;
      areaLabel: string;
      outingIds: Set<string>;
      visitCount: number;
      durationMin: number;
      latSum: number;
      lngSum: number;
      wSum: number;
    }
  >();

  for (const trip of trips) {
    for (const v of trip.visits) {
      if (v.semanticType === 'home' || v.durationMin < MIN_STAY_DURATION_MIN) continue;
      const placeKey = getVisitPlaceKey(v);
      const w = Math.max(v.durationMin, 15);
      const existing = map.get(placeKey);
      const jsonName = v.placeName?.trim() || undefined;

      if (existing) {
        existing.outingIds.add(trip.id);
        existing.visitCount += 1;
        existing.durationMin += v.durationMin;
        if (!existing.placeId && v.placeId) existing.placeId = v.placeId;
        if (!existing.jsonName && jsonName) existing.jsonName = jsonName;
        existing.latSum += v.lat * w;
        existing.lngSum += v.lng * w;
        existing.wSum += w;
      } else {
        const area = lookupMunicipality(v.lat, v.lng);
        map.set(placeKey, {
          placeKey,
          placeId: v.placeId,
          jsonName,
          areaLabel: area.fullLabel,
          outingIds: new Set([trip.id]),
          visitCount: 1,
          durationMin: v.durationMin,
          latSum: v.lat * w,
          lngSum: v.lng * w,
          wSum: w,
        });
      }
    }
  }

  return Array.from(map.values())
    .map((item) => {
      const saved = entries[item.placeKey];
      let currentName: string | undefined;
      let category: string | undefined;
      let nameSource: OutingPlaceTarget['nameSource'] = 'none';

      if (saved && saved.name.trim()) {
        currentName = saved.name.trim();
        category = saved.category;
        nameSource = saved.source;
      } else if (item.jsonName) {
        currentName = item.jsonName;
        nameSource = 'json';
      }

      return {
        placeKey: item.placeKey,
        placeId: item.placeId,
        hasFetchablePlaceId: isRealGooglePlaceId(item.placeId),
        currentName,
        category,
        nameSource,
        areaLabel: item.areaLabel,
        outingCount: item.outingIds.size,
        visitCount: item.visitCount,
        durationMin: item.durationMin,
        lat: item.latSum / Math.max(item.wSum, 1),
        lng: item.lngSum / Math.max(item.wSum, 1),
      };
    })
    .sort(
      (a, b) =>
        b.outingCount - a.outingCount ||
        b.durationMin - a.durationMin ||
        b.visitCount - a.visitCount
    );
}

class PlacesApiFatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlacesApiFatalError';
  }
}

/**
 * Fetches minimal place details (`displayName` & `primaryTypeDisplayName`) for a single Google Place ID
 * using the CORS-enabled Google Places API (New) REST endpoint.
 */
export async function fetchSingleGooglePlaceName(
  placeId: string,
  apiKey: string,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch
): Promise<GooglePlaceFetchResult | null> {
  const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=ja`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      'X-Goog-Api-Key': apiKey.trim(),
      'X-Goog-FieldMask': 'displayName,primaryTypeDisplayName',
    },
    signal,
  });

  if (res.status === 404) {
    return null;
  }

  if (!res.ok) {
    let detail = '';
    try {
      const errBody = (await res.json()) as { error?: { message?: string; status?: string } };
      detail = errBody.error?.message ?? errBody.error?.status ?? '';
    } catch {
      // ignore parse failure
    }

    if (res.status === 401 || res.status === 403) {
      throw new PlacesApiFatalError(
        `Google Places API 認証エラー (${res.status}): APIキーの権限、または Google Cloud で「Places API (New)」が有効になっているか確認してください。${detail ? ` (${detail})` : ''}`
      );
    }
    if (res.status === 400 && /API key/i.test(detail)) {
      throw new PlacesApiFatalError(
        `APIキーが無効です: 正しい Google Maps Platform API キーを入力してください。${detail ? ` (${detail})` : ''}`
      );
    }
    if (res.status === 429) {
      throw new PlacesApiFatalError(
        'Google Places API のリクエスト上限（429）に達しました。少し待ってから残りを再開してください（取得済み分は保存されています）。'
      );
    }
    // Single-spot 400 (e.g. malformed or retired placeId) -> skip gracefully
    if (res.status === 400) {
      return null;
    }
    throw new Error(`HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }

  const data = (await res.json()) as {
    displayName?: { text?: string };
    primaryTypeDisplayName?: { text?: string };
  };
  const name = data.displayName?.text?.trim();
  if (!name) return null;
  const category = data.primaryTypeDisplayName?.text?.trim() || undefined;
  return { name, category };
}

/**
 * Resolves unnamed outing spots via Google Places API (New) with concurrency limiting,
 * incremental local persistence callback, abort support, and fatal-error fail-fast.
 */
export async function fetchGooglePlaceNamesBatch(options: {
  apiKey: string;
  targets: OutingPlaceTarget[];
  maxCount?: number;
  concurrency?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  onProgress?: (progress: BatchPlaceFetchProgress) => void;
  onResolved?: (placeKey: string, entry: ResolvedPlaceEntry) => void;
}): Promise<BatchPlaceFetchOutcome> {
  const {
    apiKey,
    targets,
    maxCount = targets.length,
    concurrency = 4,
    signal,
    fetchImpl = fetch,
    onProgress,
    onResolved,
  } = options;

  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    return {
      resolvedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      aborted: false,
      fatalError: 'Google Places API キーを入力してください。',
    };
  }

  const queue = targets
    .filter((t) => t.nameSource === 'none' && t.hasFetchablePlaceId && Boolean(t.placeId))
    .slice(0, Math.max(0, maxCount));

  if (queue.length === 0) {
    return { resolvedCount: 0, skippedCount: 0, failedCount: 0, aborted: false };
  }

  let cursor = 0;
  let completed = 0;
  let resolvedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let fatalError: string | undefined;
  let aborted = false;

  const internalAbort = new AbortController();
  const onExternalAbort = () => {
    aborted = true;
    internalAbort.abort();
  };
  signal?.addEventListener('abort', onExternalAbort, { once: true });

  const workerCount = Math.min(Math.max(1, concurrency), queue.length);

  const runWorker = async () => {
    while (true) {
      if (internalAbort.signal.aborted || fatalError) return;
      const idx = cursor++;
      if (idx >= queue.length) return;
      const target = queue[idx];
      if (!target.placeId) {
        skippedCount += 1;
        completed += 1;
        continue;
      }

      try {
        const res = await fetchSingleGooglePlaceName(
          target.placeId,
          trimmedKey,
          internalAbort.signal,
          fetchImpl
        );
        if (res && res.name) {
          resolvedCount += 1;
          onResolved?.(target.placeKey, {
            name: res.name,
            source: 'google_places',
            ...(res.category ? { category: res.category } : {}),
            updatedAt: Date.now(),
          });
        } else {
          skippedCount += 1;
        }
      } catch (err) {
        if (
          internalAbort.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        ) {
          aborted = true;
          return;
        }
        if (err instanceof PlacesApiFatalError) {
          fatalError = err.message;
          internalAbort.abort();
          return;
        }
        failedCount += 1;
      } finally {
        if (!fatalError && !aborted) {
          completed += 1;
          onProgress?.({
            completed,
            total: queue.length,
            resolvedCount,
            skippedCount,
            failedCount,
            currentAreaLabel: target.areaLabel,
          });
        }
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
  }

  return {
    resolvedCount,
    skippedCount,
    failedCount,
    aborted,
    fatalError,
  };
}
