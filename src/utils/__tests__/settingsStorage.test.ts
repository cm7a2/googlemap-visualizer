import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_OUTING_THRESHOLD_KM,
  SETTINGS_COOKIE_KEY,
  HOME_OVERRIDE_KEY,
  WORK_OVERRIDE_KEY,
  EXCLUDED_AREAS_KEY,
  clearHomeOverride,
  clearWorkOverride,
  loadAppSettings,
  loadExcludedAreas,
  loadHomeOverride,
  loadWorkOverride,
  readCookie,
  sanitizeAppSettings,
  saveAppSettings,
  saveExcludedAreas,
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

  it('persists home override, work overrides, and excluded areas in cookies', () => {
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
  });
});
