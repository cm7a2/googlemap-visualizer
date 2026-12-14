import { afterEach, describe, expect, it } from 'vitest';
import {
  CINEMA_HIDDEN_LOCATIONS_KEY,
  DEFAULT_APP_SETTINGS,
  DEFAULT_OUTING_THRESHOLD_KM,
  SETTINGS_COOKIE_KEY,
  HOME_HISTORY_KEY,
  HOME_OVERRIDE_KEY,
  WORK_OVERRIDE_KEY,
  EXCLUDED_AREAS_KEY,
  clearHomeHistory,
  clearHomeOverride,
  clearWorkOverride,
  loadAppSettings,
  loadCinemaHiddenLocations,
  loadExcludedAreas,
  loadHomeHistory,
  loadHomeOverride,
  loadWorkOverride,
  readCookie,
  sanitizeAppSettings,
  saveAppSettings,
  saveCinemaHiddenLocations,
  saveExcludedAreas,
  saveHomeHistory,
  saveHomeOverride,
  saveWorkOverride,
} from '../settingsStorage';

function createMockDocumentCookie() {
  const store = new Map<string, string>();
  const mockDoc = {
    get cookie(): string {
      return Array.from(store.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    },
    set cookie(raw: string) {
      const [pair, ...attrs] = raw.split(';');
      const eqIdx = pair.indexOf('=');
      if (eqIdx < 0) return;
      const key = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1).trim();
      const maxAgeAttr = attrs.find((a) => a.trim().toLowerCase().startsWith('max-age='));
      if (maxAgeAttr && Number(maxAgeAttr.split('=')[1]) <= 0) {
        store.delete(key);
      } else {
        store.set(key, val);
      }
    },
  };
  return { mockDoc, store };
}

describe('settingsStorage (cookie persistence & 10km+ default)', () => {
  const originalDocument = globalThis.document;

  afterEach(() => {
    if (originalDocument === undefined) {
      // @ts-expect-error restore undefined document in node test env
      delete globalThis.document;
    } else {
      globalThis.document = originalDocument;
    }
  });

  it('defaults outing threshold to 10km+', () => {
    expect(DEFAULT_OUTING_THRESHOLD_KM).toBe(10);
    expect(DEFAULT_APP_SETTINGS.thresholdKm).toBe(10);
    expect(sanitizeAppSettings(null).thresholdKm).toBe(10);
    expect(sanitizeAppSettings({ thresholdKm: 999 }).thresholdKm).toBe(10);
  });

  it('reads cookies cleanly from raw cookie strings', () => {
    const raw = `foo=bar; ${SETTINGS_COOKIE_KEY}=${encodeURIComponent(JSON.stringify({ thresholdKm: 50 }))}; baz=1`;
    const value = readCookie(SETTINGS_COOKIE_KEY, raw);
    expect(value).toBe('{"thresholdKm":50}');
  });

  it('saves and loads app settings via document.cookie', () => {
    const { mockDoc, store } = createMockDocumentCookie();
    // @ts-expect-error mock minimal document.cookie
    globalThis.document = mockDoc;

    expect(loadAppSettings()).toEqual(DEFAULT_APP_SETTINGS);

    saveAppSettings({
      thresholdKm: 50,
      excludeWorkplaces: false,
      hideHomeVicinity: false,
      cinemaTheme: 'light',
      cinemaSpeed: 2,
      cinemaRotation: 'subtle',
    });

    expect(store.has(SETTINGS_COOKIE_KEY)).toBe(true);
    expect(loadAppSettings()).toEqual({
      thresholdKm: 50,
      excludeWorkplaces: false,
      hideHomeVicinity: false,
      cinemaTheme: 'light',
      cinemaSpeed: 2,
      cinemaRotation: 'subtle',
    });
  });

  it('persists home override, work overrides, excluded areas, and cinema hidden locations in cookies', () => {
    const { mockDoc, store } = createMockDocumentCookie();
    // @ts-expect-error mock minimal document.cookie
    globalThis.document = mockDoc;

    const home = {
      lat: 35.6812,
      lng: 139.7671,
      areaLabel: '東京都 千代田区',
      source: '手動設定',
    };
    saveHomeOverride(home);
    expect(store.has(HOME_OVERRIDE_KEY)).toBe(true);
    expect(loadHomeOverride()).toEqual(home);
    clearHomeOverride();
    expect(loadHomeOverride()).toBeNull();

    const works = [
      { lat: 35.658, lng: 139.7016, areaLabel: '東京都 渋谷区', source: '手動設定' },
    ];
    saveWorkOverride(works);
    expect(store.has(WORK_OVERRIDE_KEY)).toBe(true);
    expect(loadWorkOverride()).toEqual(works);
    clearWorkOverride();
    expect(loadWorkOverride()).toBeNull();

    const excluded = [{ code: '13113', label: '東京都 渋谷区' }];
    saveExcludedAreas(excluded);
    expect(store.has(EXCLUDED_AREAS_KEY)).toBe(true);
    expect(loadExcludedAreas()).toEqual(excluded);

    const hidden = [
      { id: 'muni:14204', kind: 'municipality' as const, code: '14204', label: '神奈川県 鎌倉市' },
      {
        id: 'spot:35.3193,139.5501',
        kind: 'spot' as const,
        label: '実家',
        lat: 35.3193,
        lng: 139.5501,
        radiusKm: 2,
      },
    ];
    saveCinemaHiddenLocations(hidden);
    expect(store.has(CINEMA_HIDDEN_LOCATIONS_KEY)).toBe(true);
    expect(loadCinemaHiddenLocations()).toEqual(hidden);
  });

  it('persists period-scoped home history and migrates legacy single home override', () => {
    const { mockDoc, store } = createMockDocumentCookie();
    // @ts-expect-error mock minimal document.cookie
    globalThis.document = mockDoc;

    // Legacy migration
    saveHomeOverride({
      lat: 35.6812,
      lng: 139.7671,
      areaLabel: '東京都 千代田区',
      source: '手動設定',
    });
    const migrated = loadHomeHistory();
    expect(migrated).toHaveLength(1);
    expect(migrated[0].areaLabel).toBe('東京都 千代田区');
    expect(migrated[0].startDate).toBeUndefined();

    // Multi-period history
    const history = [
      {
        id: 'home-tokyo',
        lat: 35.6812,
        lng: 139.7671,
        areaLabel: '東京都 千代田区',
        source: '手動設定',
        endDate: '2024-03-31',
      },
      {
        id: 'home-osaka',
        lat: 34.7024,
        lng: 135.4959,
        areaLabel: '大阪府 大阪市北区',
        source: '手動設定',
        startDate: '2024-04-01',
      },
    ];
    saveHomeHistory(history);
    expect(store.has(HOME_HISTORY_KEY)).toBe(true);
    expect(store.has(HOME_OVERRIDE_KEY)).toBe(false);
    expect(loadHomeHistory()).toEqual(history);

    clearHomeHistory();
    expect(loadHomeHistory()).toEqual([]);
  });
});
