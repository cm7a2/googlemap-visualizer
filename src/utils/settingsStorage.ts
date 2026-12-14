import { OUTING_THRESHOLDS_KM, type OutingThresholdKm } from '../types/timeline';
import type {
  CinemaMapTheme,
  CinemaPlaybackSpeed,
  CinemaRotationMode,
} from '../components/TrajectoryCinemaModal';
import type { ExcludedAreaItem, SavedLocationOverride } from '../components/SettingsView';
import type { DatedHomeBase } from './analytics';

export const SETTINGS_COOKIE_KEY = 'odekake_settings_v1';
export const HOME_OVERRIDE_KEY = 'odekake_home_override_v1';
export const HOME_HISTORY_KEY = 'odekake_home_history_v1';
export const WORK_OVERRIDE_KEY = 'odekake_work_override_v1';
export const EXCLUDED_AREAS_KEY = 'odekake_excluded_areas_v1';

export const DEFAULT_OUTING_THRESHOLD_KM: OutingThresholdKm = 10;

const COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 365; // 1 year
const VALID_THEMES: readonly CinemaMapTheme[] = ['dark', 'light', 'detail'];
const VALID_SPEEDS: readonly CinemaPlaybackSpeed[] = [0.5, 0.75, 1, 2];
const VALID_ROTATIONS: readonly CinemaRotationMode[] = ['off', 'subtle', 'dynamic', 'extreme'];

export interface PersistedAppSettings {
  thresholdKm: OutingThresholdKm;
  excludeWorkplaces: boolean;
  hideHomeVicinity: boolean;
  cinemaTheme: CinemaMapTheme;
  cinemaSpeed: CinemaPlaybackSpeed;
  cinemaRotation: CinemaRotationMode;
}

export const DEFAULT_APP_SETTINGS: PersistedAppSettings = {
  thresholdKm: DEFAULT_OUTING_THRESHOLD_KM,
  excludeWorkplaces: true,
  hideHomeVicinity: true,
  cinemaTheme: 'dark',
  cinemaSpeed: 1,
  cinemaRotation: 'dynamic',
};

export function readCookie(name: string, cookieSource?: string): string | null {
  try {
    const raw =
      cookieSource !== undefined
        ? cookieSource
        : typeof document !== 'undefined'
          ? document.cookie
          : '';
    if (!raw) return null;
    const prefix = `${name}=`;
    const parts = raw.split(';');
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function writeCookie(name: string, value: string, maxAgeSec = COOKIE_MAX_AGE_SEC): void {
  try {
    if (typeof document === 'undefined') return;
    const encoded = encodeURIComponent(value);
    if (encoded.length > 3800) return;
    const secure =
      typeof window !== 'undefined' && window.location?.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encoded}; Max-Age=${maxAgeSec}; Path=/; SameSite=Lax${secure}`;
  } catch {
    // Ignore cookie write errors in restricted environments
  }
}

export function deleteCookie(name: string): void {
  try {
    if (typeof document === 'undefined') return;
    document.cookie = `${name}=; Max-Age=0; Path=/; SameSite=Lax`;
  } catch {
    // Ignore cookie errors
  }
}

function readStoredString(key: string): string | null {
  const fromCookie = readCookie(key);
  if (fromCookie !== null) return fromCookie;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // ignore
  }
  return null;
}

function writeStoredString(key: string, value: string): void {
  writeCookie(key, value);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage quota errors
  }
}

function removeStoredString(key: string): void {
  deleteCookie(key);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export function sanitizeAppSettings(raw: unknown): PersistedAppSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_APP_SETTINGS };
  const obj = raw as Record<string, unknown>;

  const thresholdKm = OUTING_THRESHOLDS_KM.includes(obj.thresholdKm as OutingThresholdKm)
    ? (obj.thresholdKm as OutingThresholdKm)
    : DEFAULT_APP_SETTINGS.thresholdKm;

  const excludeWorkplaces =
    typeof obj.excludeWorkplaces === 'boolean'
      ? obj.excludeWorkplaces
      : DEFAULT_APP_SETTINGS.excludeWorkplaces;

  const hideHomeVicinity =
    typeof obj.hideHomeVicinity === 'boolean'
      ? obj.hideHomeVicinity
      : DEFAULT_APP_SETTINGS.hideHomeVicinity;

  const cinemaTheme = VALID_THEMES.includes(obj.cinemaTheme as CinemaMapTheme)
    ? (obj.cinemaTheme as CinemaMapTheme)
    : DEFAULT_APP_SETTINGS.cinemaTheme;

  const cinemaSpeed = VALID_SPEEDS.includes(obj.cinemaSpeed as CinemaPlaybackSpeed)
    ? (obj.cinemaSpeed as CinemaPlaybackSpeed)
    : DEFAULT_APP_SETTINGS.cinemaSpeed;

  const cinemaRotation = VALID_ROTATIONS.includes(obj.cinemaRotation as CinemaRotationMode)
    ? (obj.cinemaRotation as CinemaRotationMode)
    : DEFAULT_APP_SETTINGS.cinemaRotation;

  return {
    thresholdKm,
    excludeWorkplaces,
    hideHomeVicinity,
    cinemaTheme,
    cinemaSpeed,
    cinemaRotation,
  };
}

export function loadAppSettings(): PersistedAppSettings {
  try {
    const raw = readStoredString(SETTINGS_COOKIE_KEY);
    if (!raw) return { ...DEFAULT_APP_SETTINGS };
    return sanitizeAppSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_APP_SETTINGS };
  }
}

export function saveAppSettings(settings: PersistedAppSettings): void {
  writeStoredString(SETTINGS_COOKIE_KEY, JSON.stringify(settings));
}

function isValidLocationOverride(item: unknown): item is SavedLocationOverride {
  if (!item || typeof item !== 'object') return false;
  const obj = item as Record<string, unknown>;
  return (
    typeof obj.lat === 'number' &&
    Number.isFinite(obj.lat) &&
    typeof obj.lng === 'number' &&
    Number.isFinite(obj.lng) &&
    typeof obj.areaLabel === 'string' &&
    typeof obj.source === 'string'
  );
}

export function loadHomeOverride(): SavedLocationOverride | null {
  try {
    const raw = readStoredString(HOME_OVERRIDE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidLocationOverride(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveHomeOverride(next: SavedLocationOverride): void {
  writeStoredString(HOME_OVERRIDE_KEY, JSON.stringify(next));
}

export function clearHomeOverride(): void {
  removeStoredString(HOME_OVERRIDE_KEY);
}

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDatedHomeBase(item: unknown): item is DatedHomeBase {
  if (!isValidLocationOverride(item)) return false;
  const obj = item as unknown as Record<string, unknown>;
  if (typeof obj.id !== 'string' || obj.id.length === 0) return false;
  if (obj.startDate !== undefined && (typeof obj.startDate !== 'string' || (obj.startDate !== '' && !YMD_RE.test(obj.startDate)))) {
    return false;
  }
  if (obj.endDate !== undefined && (typeof obj.endDate !== 'string' || (obj.endDate !== '' && !YMD_RE.test(obj.endDate)))) {
    return false;
  }
  return true;
}

export function loadHomeHistory(): DatedHomeBase[] {
  try {
    const raw = readStoredString(HOME_HISTORY_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter(isValidDatedHomeBase)
          .map((item) => ({
            ...item,
            ...(item.startDate?.trim() ? { startDate: item.startDate.trim() } : { startDate: undefined }),
            ...(item.endDate?.trim() ? { endDate: item.endDate.trim() } : { endDate: undefined }),
          }));
      }
    }
  } catch {
    // ignore malformed history
  }
  // Migrate legacy single home override if present
  const legacy = loadHomeOverride();
  if (legacy) {
    return [
      {
        id: 'home-legacy',
        ...legacy,
      },
    ];
  }
  return [];
}

export function saveHomeHistory(next: DatedHomeBase[]): void {
  if (next.length === 0) {
    clearHomeHistory();
    return;
  }
  writeStoredString(HOME_HISTORY_KEY, JSON.stringify(next));
  // Keep legacy key cleaned up so clear/edit behaves consistently
  removeStoredString(HOME_OVERRIDE_KEY);
}

export function clearHomeHistory(): void {
  removeStoredString(HOME_HISTORY_KEY);
  removeStoredString(HOME_OVERRIDE_KEY);
}

export function loadWorkOverride(): SavedLocationOverride[] | null {
  try {
    const raw = readStoredString(WORK_OVERRIDE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const seen = new Set<string>();
    const deduped: SavedLocationOverride[] = [];
    for (const item of parsed) {
      if (!isValidLocationOverride(item)) continue;
      if (seen.has(item.areaLabel)) continue;
      seen.add(item.areaLabel);
      deduped.push(item);
    }
    return deduped;
  } catch {
    return null;
  }
}

export function saveWorkOverride(next: SavedLocationOverride[]): void {
  writeStoredString(WORK_OVERRIDE_KEY, JSON.stringify(next));
}

export function clearWorkOverride(): void {
  removeStoredString(WORK_OVERRIDE_KEY);
}

export function loadExcludedAreas(): ExcludedAreaItem[] {
  try {
    const raw = readStoredString(EXCLUDED_AREAS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ExcludedAreaItem =>
        Boolean(item) && typeof item.code === 'string' && typeof item.label === 'string'
    );
  } catch {
    return [];
  }
}

export function saveExcludedAreas(next: ExcludedAreaItem[]): void {
  writeStoredString(EXCLUDED_AREAS_KEY, JSON.stringify(next));
}

export const CINEMA_HIDDEN_LOCATIONS_KEY = 'odekake_cinema_hidden_locations_v1';

export interface CinemaHiddenLocation {
  id: string;
  kind: 'spot' | 'municipality';
  label: string;
  /** Municipality code when kind === 'municipality' */
  code?: string;
  /** Coordinates & masking radius (km) when kind === 'spot' */
  lat?: number;
  lng?: number;
  radiusKm?: number;
}

function isValidCinemaHiddenLocation(item: unknown): item is CinemaHiddenLocation {
  if (!item || typeof item !== 'object') return false;
  const obj = item as Record<string, unknown>;
  if (typeof obj.id !== 'string' || !obj.id || typeof obj.label !== 'string' || !obj.label) {
    return false;
  }
  if (obj.kind === 'municipality') {
    return typeof obj.code === 'string' && obj.code.length > 0;
  }
  if (obj.kind === 'spot') {
    return (
      typeof obj.lat === 'number' &&
      Number.isFinite(obj.lat) &&
      typeof obj.lng === 'number' &&
      Number.isFinite(obj.lng)
    );
  }
  return false;
}

export function loadCinemaHiddenLocations(): CinemaHiddenLocation[] {
  try {
    const raw = readStoredString(CINEMA_HIDDEN_LOCATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidCinemaHiddenLocation)
      .map((item) =>
        item.kind === 'spot'
          ? {
              ...item,
              radiusKm:
                typeof item.radiusKm === 'number' && Number.isFinite(item.radiusKm) && item.radiusKm > 0
                  ? item.radiusKm
                  : 0.5,
            }
          : item
      );
  } catch {
    return [];
  }
}

export function saveCinemaHiddenLocations(next: CinemaHiddenLocation[]): void {
  writeStoredString(CINEMA_HIDDEN_LOCATIONS_KEY, JSON.stringify(next));
}
