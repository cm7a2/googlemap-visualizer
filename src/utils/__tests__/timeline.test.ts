import { describe, expect, it } from 'vitest';
import { OUTING_THRESHOLDS_KM, TRANSPORT_META } from '../../types/timeline';
import {
  JAPAN_REGIONS,
  aggregateMunicipalities,
  aggregateOutingAreas,
  aggregateOutingPlaces,
  buildOutingTimeSeries,
  computeFirstTimeVisits,
  computePeriodMonthCount,
  computeSummaryInsights,
  computeTimelineAnalytics,
  detectAllTrips,
  detectHomeBase,
  detectWorkBases,
  extractFrequentStayCandidates,
  getPrefectureSortIndex,
  resolveHomeBaseForDate,
  tripHasOutingPlace,
} from '../analytics';
import { formatDateJP, formatDateRangeJP } from '../format';
import {
  buildCinemaCameraPlan,
  latToMercatorY,
  lngToMercatorX,
  sampleCinemaCamera,
} from '../cinemaCamera';
import {
  computeStableCalloutPlacements,
  resolveVisibleCalloutOverlaps,
} from '../cinemaCanvasRenderer';
import { haversineKm, parseLatLng } from '../geo';
import {
  getMunicipalityBounds,
  getPrefectureMunicipalityPolygons,
  lookupMunicipality,
  searchMunicipalities,
} from '../municipalityLookup';
import {
  areNavStatesEqual,
  areVisibleNavStatesEqual,
  createHistoryEnvelope,
  parseHistoryEnvelope,
  type AppNavState,
} from '../appHistory';
import {
  MAX_PERSISTENT_CINEMA_STOPS,
  MIN_PERSISTENT_STOP_STAY_MIN,
  buildDistanceCircleGeoJson,
  buildOutingRouteTrack,
  buildPeriodOutingTrack,
  buildPinnedSpotsFromTrips,
  clipPolylineOutsideRadius,
  isPersistentCinemaStop,
  sampleCinemaFrame,
  sampleTrackAtProgress,
  sanitizeLegWaypoints,
  selectPersistentCinemaStopCodes,
  smoothPolylineCatmullRom,
} from '../routeAnimation';
import { buildSampleTimelineJson } from '../sampleData';
import {
  extractOutingPlaceTargets,
  fetchGooglePlaceNamesBatch,
  parseImportedPlaceNameJson,
  toCustomNamesMap,
  type ResolvedPlaceEntry,
} from '../placeNameResolver';
import {
  DARK_MAP_PALETTE,
  buildMapBaseStyle,
  customizeOpenFreeMapStyle,
} from '../mapStyles';
import {
  computeSummaryCardMetrics,
  formatDistanceScaleComparison,
} from '../summaryImageRenderer';
import { parseTimelineFiles } from '../timelineParser';
import { computeVideoExportTiming } from '../videoExporter';

describe('geo & offline Japan 1,751-municipality point-in-polygon lookup', () => {
  it('parses Android degree string, iOS geo URI, and Takeout E7 coordinates', () => {
    expect(parseLatLng('35.6812°, 139.7671°')).toEqual({ lat: 35.6812, lng: 139.7671 });
    expect(parseLatLng('geo:34.693809,135.496447')).toEqual({ lat: 34.693809, lng: 135.496447 });
    expect(parseLatLng({ latitudeE7: 356812360, longitudeE7: 1397671250 })).toEqual({
      lat: 35.681236,
      lng: 139.767125,
    });
    expect(parseLatLng({ latLng: '43.0618°, 141.3545°' })).toEqual({
      lat: 43.0618,
      lng: 141.3545,
    });
  });

  it('resolves exact Japanese 都道府県 + 市区町村 offline (unifying designated cities like 川崎市)', () => {
    // Kawasaki Station (Kawasaki-ku) and Musashi-Kosugi (Nakahara-ku) should BOTH unify to 神奈川県 川崎市
    const kawasakiSt = lookupMunicipality(35.5314, 139.6969);
    const kosugi = lookupMunicipality(35.5761, 139.6596);
    expect(kawasakiSt.prefecture).toBe('神奈川県');
    expect(kawasakiSt.municipality).toBe('川崎市');
    expect(kawasakiSt.fullLabel).toBe('神奈川県 川崎市');
    expect(kosugi.fullLabel).toBe('神奈川県 川崎市');
    expect(kawasakiSt.code).toBe(kosugi.code);

    // Tokyo 23 wards stay cleanly separated by ward
    const shibuya = lookupMunicipality(35.6580, 139.7016);
    expect(shibuya.fullLabel).toBe('東京都 渋谷区');

    // Kyoto & Okinawa resorts
    const kyoto = lookupMunicipality(35.0116, 135.7681);
    expect(kyoto.fullLabel).toBe('京都府 京都市');

    const onna = lookupMunicipality(26.4979, 127.8534);
    expect(onna.fullLabel).toBe('沖縄県 恩納村');

    // International fallback
    const seoul = lookupMunicipality(37.5636, 126.9826);
    expect(seoul.country).toBe('韓国');
    expect(seoul.isDomestic).toBe(false);
  });
});

describe('timelineParser across all formats', () => {
  it('parses iOS location-history.json bare array format', () => {
    const iosJson = [
      {
        startTime: '2025-04-10T09:00:00.000+09:00',
        endTime: '2025-04-10T18:00:00.000+09:00',
        visit: {
          hierarchyLevel: '0',
          probability: '0.93',
          topCandidate: {
            placeID: 'ChIJ_work_osaka',
            semanticType: 'Work',
            placeLocation: 'geo:34.693809,135.496447',
          },
        },
      },
      {
        startTime: '2025-04-10T09:00:00.000+09:00',
        endTime: '2025-04-10T18:00:00.000+09:00',
        visit: {
          hierarchyLevel: '1',
          topCandidate: {
            placeID: 'ChIJ_nested',
            semanticType: 'Unknown',
            placeLocation: 'geo:34.693809,135.496447',
          },
        },
      },
      {
        startTime: '2025-04-10T18:00:00.000+09:00',
        endTime: '2025-04-10T18:15:00.000+09:00',
        activity: {
          start: 'geo:34.693809,135.496447',
          end: 'geo:34.702485,135.495951',
          distanceMeters: '950.5',
          topCandidate: {
            type: 'walking',
            probability: '0.88',
          },
        },
      },
    ];

    const parsed = parseTimelineFiles([{ name: 'location-history.json', data: iosJson }]);
    expect(parsed.formats).toEqual(['ios-location-history']);
    expect(parsed.visits).toHaveLength(1);
    expect(parsed.visits[0].placeId).toBe('ChIJ_work_osaka');
    expect(parsed.visits[0].semanticType).toBe('work');
    expect(parsed.activities[0].mode).toBe('walk');
    expect(parsed.activities[0].distanceMeters).toBeCloseTo(950.5);
  });

  it('parses legacy Google Takeout Semantic Location History format', () => {
    const takeoutJson = {
      timelineObjects: [
        {
          placeVisit: {
            location: {
              latitudeE7: 356812360,
              longitudeE7: 1397671250,
              placeId: 'ChIJ_tokyo_station',
              name: '東京駅',
              address: '東京都千代田区丸の内',
            },
            duration: {
              startTimestamp: '2024-07-01T10:00:00.000+09:00',
              endTimestamp: '2024-07-01T11:00:00.000+09:00',
            },
          },
        },
        {
          activitySegment: {
            startLocation: { latitudeE7: 356812360, longitudeE7: 1397671250 },
            endLocation: { latitudeE7: 350116360, longitudeE7: 1357680290 },
            duration: {
              startTimestamp: '2024-07-01T11:00:00.000+09:00',
              endTimestamp: '2024-07-01T13:15:00.000+09:00',
            },
            distance: 476000,
            activityType: 'IN_TRAIN',
          },
        },
      ],
    };

    const parsed = parseTimelineFiles([{ name: '2024_JULY.json', data: takeoutJson }]);
    expect(parsed.formats).toEqual(['takeout-semantic']);
    expect(parsed.visits[0].placeName).toBe('東京駅');
    expect(parsed.activities[0].mode).toBe('train');
  });

  it('groups multiple distinct spots inside 神奈川県 川崎市 into a single municipality with summed stay duration', () => {
    const data = parseTimelineFiles([
      {
        name: 'kawasaki.json',
        data: [
          {
            startTime: '2026-06-01T10:00:00+09:00',
            endTime: '2026-06-01T12:00:00+09:00',
            visit: {
              hierarchyLevel: '0',
              topCandidate: { placeID: 'p1', placeLocation: 'geo:35.5314,139.6969' }, // 川崎駅
            },
          },
          {
            startTime: '2026-06-02T14:00:00+09:00',
            endTime: '2026-06-02T15:30:00+09:00',
            visit: {
              hierarchyLevel: '0',
              topCandidate: { placeID: 'p2', placeLocation: 'geo:35.5761,139.6596' }, // 武蔵小杉
            },
          },
          {
            startTime: '2026-06-02T22:00:00+09:00',
            endTime: '2026-06-03T07:00:00+09:00',
            visit: {
              hierarchyLevel: '0',
              topCandidate: {
                placeID: 'p_home',
                semanticType: 'HOME',
                placeLocation: 'geo:35.5800,139.6550', // 自宅 in 川崎市
              },
            },
          },
        ],
      },
    ]);

    const munis = aggregateMunicipalities(data.visits, null);
    expect(munis).toHaveLength(1);
    expect(munis[0].fullLabel).toBe('神奈川県 川崎市');
    expect(munis[0].visitCount).toBe(3);
    expect(munis[0].totalDurationMin).toBe(120 + 90 + 540);
    // Excluding HOME leaves exactly the 2 outing visits (210 min)
    expect(munis[0].outingVisitCount).toBe(2);
    expect(munis[0].outingDurationMin).toBe(210);
    expect(munis[0].hasHome).toBe(true);
  });

  it('parses Android Timeline.json sample, filters periods, and computes municipality/prefecture analytics', () => {
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    expect(parsed.formats).toEqual(['android-timeline']);
    expect(parsed.availableYears).toEqual([2026, 2025, 2024]);

    const home = detectHomeBase(parsed);
    expect(home?.areaLabel).toBe('東京都 渋谷区');

    const allTrips = detectAllTrips(parsed, home, 50, {});
    expect(allTrips.length).toBeGreaterThanOrEqual(10);

    const aug2025 = computeTimelineAnalytics(
      parsed,
      { mode: 'month', year: 2025, month: 8 },
      home,
      allTrips,
      {}
    );
    expect(aug2025.trips).toHaveLength(1);
    expect(aug2025.trips[0].prefectures).toContain('沖縄県');
    expect(aug2025.municipalities.some((m) => m.fullLabel === '沖縄県 恩納村')).toBe(true);
    expect(aug2025.prefectures.some((p) => p.prefecture === '沖縄県')).toBe(true);
  });
});

describe('transport labels', () => {
  it('uses concise Japanese labels for transport modes', () => {
    expect(TRANSPORT_META.walk.label).toBe('徒歩');
    expect(TRANSPORT_META.train.label).toBe('電車');
    expect(TRANSPORT_META.car.label).toBe('車');
    expect(TRANSPORT_META.ferry.label).toBe('フェリー');
    expect(TRANSPORT_META.ferry.shortLabel).toBe('フェリー');
  });
});

describe('outing map thresholds (10/30/50/100km) & trajectory animation', () => {
  it('supports 10/30/50/100km thresholds, excludes work commutes, and groups destinations by municipality', () => {
    expect([...OUTING_THRESHOLDS_KM]).toEqual([5, 10, 30, 50, 100]);

    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);

    const t10 = detectAllTrips(parsed, home, 10, {});
    const t30 = detectAllTrips(parsed, home, 30, {});
    const t50 = detectAllTrips(parsed, home, 50, {});
    const t100 = detectAllTrips(parsed, home, 100, {});

    // Decreasing threshold reveals progressively more local outings (10km+ >= 30km+ >= 50km+ >= 100km+)
    expect(t10.length).toBeGreaterThan(t30.length);
    expect(t30.length).toBeGreaterThan(t50.length);
    expect(t50.length).toBeGreaterThanOrEqual(t100.length);

    // Every outing carries grouped 都道府県・市区町村 summaries and excludes work visits
    for (const trip of t10) {
      expect(trip.municipalities.length).toBeGreaterThanOrEqual(1);
      expect(trip.visits.every((v) => v.semanticType !== 'work')).toBe(true);
    }

    const areas = aggregateOutingAreas(t50);
    expect(areas.prefectures.length).toBeGreaterThan(0);
    expect(areas.municipalities.some((m) => m.fullLabel === '沖縄県 恩納村')).toBe(true);
  });

  it('builds continuous animated route tracks and geodesic home rings', () => {
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const trips = detectAllTrips(parsed, home, 50, {});

    const okinawa = trips.find((t) => t.prefectures.includes('沖縄県'));
    expect(okinawa).toBeDefined();

    const track = buildOutingRouteTrack(okinawa!, home);
    expect(track.legs.length).toBeGreaterThan(0);
    expect(track.totalLengthKm).toBeGreaterThan(1000);
    expect(track.legs.some((l) => l.isFlight)).toBe(true);

    const startSample = sampleTrackAtProgress(track, 0);
    const midSample = sampleTrackAtProgress(track, 0.5);
    const endSample = sampleTrackAtProgress(track, 1);

    expect(startSample.traveledKm).toBeCloseTo(0);
    expect(midSample.completedRoutes.features.length).toBeGreaterThan(0);
    expect(midSample.traveledKm).toBeGreaterThan(0);
    expect(endSample.traveledKm).toBeCloseTo(track.totalLengthKm);
    expect(endSample.reachedStopCodes.size).toBe(track.stops.length);

    const ring = buildDistanceCircleGeoJson(home!, 30);
    expect(ring.features).toHaveLength(1);
    expect(ring.features[0].geometry.type).toBe('Polygon');
  });

  it('smooths jagged coordinates with Catmull-Rom spline and builds chronological full-year tracks', () => {
    const raw: [number, number][] = [
      [139.7, 35.6],
      [138.9, 35.2],
      [136.9, 35.1],
      [135.7, 35.0],
    ];
    const smoothed = smoothPolylineCatmullRom(raw, 8);
    expect(smoothed.length).toBeGreaterThan(raw.length * 4);
    expect(smoothed[0]).toEqual(raw[0]);
    expect(smoothed[smoothed.length - 1]).toEqual(raw[raw.length - 1]);

    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const all50 = detectAllTrips(parsed, home, 50, {});
    const trips2025 = all50.filter((t) => t.startDate.startsWith('2025'));

    const yearTrack = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡');
    expect(yearTrack).not.toBeNull();
    expect(yearTrack!.isPeriodTrack).toBe(true);
    expect(yearTrack!.outingCount).toBe(trips2025.length);
    expect(yearTrack!.totalLengthKm).toBeGreaterThan(2500);

    const frameMid = sampleCinemaFrame(yearTrack!, 0.5);
    expect(frameMid.tailCoords.length).toBeGreaterThanOrEqual(2);
    expect(frameMid.traveledKm).toBeGreaterThan(1000);
    expect(frameMid.activeOutingTitle.length).toBeGreaterThan(0);
  });

  it('requires >= 5 min stays, preserves 北海道 in multi-prefecture titles, labels offshore ferry as 海上, and strips ferry backtrack glitches', () => {
    // 1. Visits < 5 min excluded while >= 5 min included; 北海道 + 青森県 keeps 北海道 (not 北海!)
    const ferryTripJson = [
      {
        startTime: '2026-07-01T00:00:00+09:00',
        endTime: '2026-07-01T07:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // Brief 4-minute pass-through stop in 茨城県 大洗町 -> must NOT be counted as stayed municipality
      {
        startTime: '2026-07-01T18:00:00+09:00',
        endTime: '2026-07-01T18:04:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:36.3131,140.5747' },
        },
      },
      // Exact 5-minute stay in 茨城県 水戸市 -> MUST be counted as stayed municipality (>= 5 min)
      {
        startTime: '2026-07-01T17:10:00+09:00',
        endTime: '2026-07-01T17:15:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:36.3708,140.4760' },
        },
      },
      // Ferry crossing Oarai -> Tomakomai across open ocean
      {
        startTime: '2026-07-01T19:00:00+09:00',
        endTime: '2026-07-02T13:30:00+09:00',
        activity: {
          start: 'geo:36.3131,140.5747',
          end: 'geo:42.6345,141.6305',
          distanceMeters: '750000',
          topCandidate: { type: 'IN_FERRY' },
        },
      },
      // Stay in 北海道 苫小牧市 (25h — longest stay prefecture!)
      {
        startTime: '2026-07-02T14:00:00+09:00',
        endTime: '2026-07-03T15:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:42.6362,141.6054' },
        },
      },
      // Stay in 青森県 青森市 (14h)
      {
        startTime: '2026-07-03T20:00:00+09:00',
        endTime: '2026-07-04T10:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:40.8222,140.7474' },
        },
      },
    ];

    const parsed = parseTimelineFiles([{ name: 'ferry.json', data: ferryTripJson }]);
    const home = detectHomeBase(parsed);
    const trips = detectAllTrips(parsed, home, 50, {});
    expect(trips).toHaveLength(1);
    expect(trips[0].title).toBe('北海道旅行');
    // 4-minute Oarai stop must be excluded everywhere; 5-minute Mito stay is excluded from counted outing areas (< 60 min)
    // but retained in stopMunicipalities (>= 5 min) for trajectory animation pins
    expect(trips[0].municipalities.some((m) => m.municipality.includes('大洗'))).toBe(false);
    expect(trips[0].municipalities.some((m) => m.municipality.includes('水戸'))).toBe(false);
    expect(trips[0].prefectures).not.toContain('茨城県');
    expect(trips[0].stopMunicipalities?.some((m) => m.municipality.includes('大洗'))).toBe(false);
    expect(trips[0].stopMunicipalities?.some((m) => m.municipality.includes('水戸'))).toBe(true);

    // 2. Offshore ferry midpoint should display 海上 (never 海外)
    const track = buildOutingRouteTrack(trips[0], home);
    const ferryLeg = track.legs.find((l) => l.mode === 'ferry');
    expect(ferryLeg).toBeDefined();
    const ferryMidProgress =
      (ferryLeg!.startCumKm + ferryLeg!.legLengthKm * 0.5) / track.totalLengthKm;
    const midFrame = sampleCinemaFrame(track, ferryMidProgress);
    expect(midFrame.currentAreaLabel).toBe('海上');

    // 3. Ferry GPS signal-loss backtracking correction
    const start = { lat: 36.3131, lng: 140.5747 }; // Oarai
    const end = { lat: 42.6345, lng: 141.6305 }; // Tomakomai
    const noisyWaypoints = [
      { lat: 37.8, lng: 141.3, timeMs: 1_000_000 },
      { lat: 39.2, lng: 142.3, timeMs: 5_000_000 },
      // Glitch: signal cut snaps backward to 36.5 (near Oarai!)
      { lat: 36.5, lng: 140.7, timeMs: 6_000_000 },
      // Glitch: wild sideways cell-tower outlier far inland
      { lat: 39.5, lng: 138.0, timeMs: 7_000_000 },
      { lat: 40.9, lng: 141.9, timeMs: 10_000_000 },
    ];
    const sanitized = sanitizeLegWaypoints(start, noisyWaypoints, end, 'ferry');
    // Verify latitudes increase monotonically (zero backward bounce!)
    for (let i = 1; i < sanitized.length; i++) {
      expect(sanitized[i][1]).toBeGreaterThanOrEqual(sanitized[i - 1][1]);
    }
    // Verify both glitch points were dropped
    expect(sanitized.some(([, lat]) => Math.abs(lat - 36.5) < 0.05)).toBe(false);
    expect(sanitized.some(([lng]) => Math.abs(lng - 138.0) < 0.05)).toBe(false);

    // 4. Overnight ferry departure (7/1 19:00 -> 7/2 13:30) and overnight stay (7/3 -> 7/4) count all 4 days (3泊4日)
    expect(trips[0].startDate).toBe('2026-07-01');
    expect(trips[0].endDate).toBe('2026-07-04');
    expect(trips[0].nights).toBe(3);
    expect(trips[0].days).toBe(4);
    // Both midnight-crossing municipalities (Tomakomai & Aomori) must be flagged as overnight stays,
    // while the 5-minute Mito stay remains a non-overnight pin in trajectory stops
    const muniByName = new Map(trips[0].municipalities.map((m) => [m.municipality, m]));
    expect(muniByName.get('苫小牧市')?.isOvernight).toBe(true);
    expect(muniByName.get('青森市')?.isOvernight).toBe(true);
    expect(muniByName.has('水戸市')).toBe(false);
    const stopByName = new Map(track.stops.map((s) => [s.shortLabel, s]));
    expect(stopByName.get('水戸市')?.isOvernight).toBe(false);
    const endFrame = sampleCinemaFrame(track, 1);
    expect(endFrame.stopStates.length).toBe(3);
    expect(endFrame.stopStates.filter((s) => s.isOvernight)).toHaveLength(2);

    // 5. Single overnight stay in Karuizawa (2025-05-03 11:00 -> 2025-05-04 14:30) must be 1泊2日 and titled 長野旅行!
    const sample = buildSampleTimelineJson();
    const parsedSample = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const sampleHome = detectHomeBase(parsedSample);
    const sampleTrips = detectAllTrips(parsedSample, sampleHome, 50, {});
    const karuizawa = sampleTrips.find((t) => t.startDate === '2025-05-03');
    expect(karuizawa).toBeDefined();
    expect(karuizawa!.endDate).toBe('2025-05-04');
    expect(karuizawa!.nights).toBe(1);
    expect(karuizawa!.days).toBe(2);
    expect(karuizawa!.title).toBe('長野旅行');
    expect(karuizawa!.municipalities.some((m) => m.isOvernight)).toBe(true);

    // Hokkaido (2024-08-12 -> 2024-08-15) must be 3泊4日 and titled 北海道旅行!
    const hokkaido = sampleTrips.find((t) => t.startDate === '2024-08-12');
    expect(hokkaido).toBeDefined();
    expect(hokkaido!.endDate).toBe('2024-08-15');
    expect(hokkaido!.nights).toBe(3);
    expect(hokkaido!.days).toBe(4);
    expect(hokkaido!.title).toBe('北海道旅行');
    expect(hokkaido!.municipalities.some((m) => m.isOvernight)).toBe(true);
  });

  it('auto-detects untagged weekday workplaces and excludes both office and nearby weekday lunches from outings', () => {
    // Home in Kawasaki (35.5314, 139.6969); untagged Office in Marunouchi (35.6812, 139.7654, ~18km away!)
    // plus weekday lunch 450m from the office, and a genuine weekend trip to Kamakura (~31km away)
    const weekdays = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04', '2026-06-05'];
    const entries: Array<Record<string, unknown>> = [];
    for (const d of weekdays) {
      entries.push(
        {
          startTime: `${d}T00:00:00+09:00`,
          endTime: `${d}T07:30:00+09:00`,
          visit: {
            hierarchyLevel: '0',
            topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.5314,139.6969' },
          },
        },
        // Untagged office visit (no WORK tag!) — 9 hours
        {
          startTime: `${d}T09:00:00+09:00`,
          endTime: `${d}T12:00:00+09:00`,
          visit: {
            hierarchyLevel: '0',
            topCandidate: { placeLocation: 'geo:35.6812,139.7654' },
          },
        },
        // Nearby lunch restaurant ~450m away from office
        {
          startTime: `${d}T12:05:00+09:00`,
          endTime: `${d}T12:55:00+09:00`,
          visit: {
            hierarchyLevel: '0',
            topCandidate: { placeLocation: 'geo:35.6775,139.7630' },
          },
        },
        {
          startTime: `${d}T13:00:00+09:00`,
          endTime: `${d}T18:30:00+09:00`,
          visit: {
            hierarchyLevel: '0',
            topCandidate: { placeLocation: 'geo:35.6812,139.7654' },
          },
        }
      );
    }
    // Genuine Saturday outing to Kamakura
    entries.push({
      startTime: '2026-06-06T11:00:00+09:00',
      endTime: '2026-06-06T16:30:00+09:00',
      visit: {
        hierarchyLevel: '0',
        topCandidate: { placeLocation: 'geo:35.3193,139.5501' },
      },
    });

    const parsed = parseTimelineFiles([{ name: 'commute.json', data: entries }]);
    const home = detectHomeBase(parsed);
    const workBases = detectWorkBases(parsed, home);

    expect(workBases.length).toBeGreaterThanOrEqual(1);
    expect(workBases[0].areaLabel).toBe('東京都 千代田区');

    const trips10 = detectAllTrips(parsed, home, 10, {}, workBases);
    // All 5 weekday office commutes AND all 5 weekday office lunches are excluded — only Saturday Kamakura remains!
    expect(trips10).toHaveLength(1);
    expect(trips10[0].startDate).toBe('2026-06-06');
    expect(trips10[0].title).toContain('鎌倉市');
    expect(trips10[0].municipalities[0].isOvernight).toBe(false);

    // Manual area exclusion removes Kamakura too when selected
    const kamakuraCode = trips10[0].municipalities[0].code;
    const tripsAfterManualExclude = detectAllTrips(parsed, home, 10, {}, workBases, [kamakuraCode]);
    expect(tripsAfterManualExclude).toHaveLength(0);
  });

  it('locks leader-line callout bubble positions identically across animation progress (0px drift)', () => {
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const all50 = detectAllTrips(parsed, home, 50, {});
    const trips2025 = all50.filter((t) => t.startDate.startsWith('2025'));
    const yearTrack = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡')!;

    // Simulate a narrow smartphone viewport (375x667) with stationary map projection
    const [[minLng, minLat], [maxLng, maxLat]] = yearTrack.bounds;
    const spanLng = Math.max(0.01, maxLng - minLng);
    const spanLat = Math.max(0.01, maxLat - minLat);
    const project = (lngLat: [number, number]) => ({
      x: 40 + ((lngLat[0] - minLng) / spanLng) * 295,
      y: 180 + ((maxLat - lngLat[1]) / spanLat) * 380,
    });

    const solveAt = (progress: number) => {
      const frame = sampleCinemaFrame(yearTrack, progress);
      return computeStableCalloutPlacements({
        stops: frame.stopStates.map((stop) => ({
          stop,
          pt: project([stop.center.lng, stop.center.lat]),
        })),
        width: 375,
        height: 667,
        scaleFactor: 1,
        measureTextWidth: (label) => label.length * 10,
      });
    };

    const early = solveAt(0.25);
    const mid = solveAt(0.6);
    const end = solveAt(1.0);

    expect(early.length).toBeGreaterThan(2);
    expect(mid.length).toBe(early.length);
    expect(end.length).toBe(early.length);

    for (let i = 0; i < early.length; i++) {
      expect(mid[i].stop.code).toBe(early[i].stop.code);
      expect(end[i].stop.code).toBe(early[i].stop.code);
      expect(mid[i].box).toEqual(early[i].box);
      expect(end[i].box).toEqual(early[i].box);
    }
  });

  it('flags overnight stays only when crossing midnight with >= 9 hours at the location', () => {
    const entries = [
      {
        startTime: '2026-09-01T00:00:00+09:00',
        endTime: '2026-09-01T07:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // 1. Long daytime-only stay (10h, same day) in 神奈川県 鎌倉市 -> NOT overnight
      {
        startTime: '2026-09-01T09:00:00+09:00',
        endTime: '2026-09-01T19:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:35.3193,139.5501' },
        },
      },
      // 2. Short midnight-crossing stop (6h: 22:00 -> 04:00) in 静岡県 熱海市 -> NOT overnight (< 9h!)
      {
        startTime: '2026-09-01T22:00:00+09:00',
        endTime: '2026-09-02T04:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:35.0963,139.0717' },
        },
      },
      // 3. Genuine overnight hotel stay split at midnight (22:00 -> 23:59 + 00:00 -> 08:00 = 10h) in 静岡県 伊東市 -> OVERNIGHT!
      {
        startTime: '2026-09-02T22:00:00+09:00',
        endTime: '2026-09-02T23:59:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeID: 'ChIJ_ito_hotel', placeLocation: 'geo:34.9672,139.1008' },
        },
      },
      {
        startTime: '2026-09-03T00:00:00+09:00',
        endTime: '2026-09-03T08:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeID: 'ChIJ_ito_hotel', placeLocation: 'geo:34.9672,139.1008' },
        },
      },
      // 4. Single 9.5h midnight-crossing stay (21:30 -> 07:00) in 静岡県 下田市 -> OVERNIGHT!
      {
        startTime: '2026-09-03T21:30:00+09:00',
        endTime: '2026-09-04T07:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:34.6793,138.9453' },
        },
      },
    ];

    const parsed = parseTimelineFiles([{ name: 'overnight9h.json', data: entries }]);
    const home = detectHomeBase(parsed);
    const trips = detectAllTrips(parsed, home, 30, {});
    expect(trips).toHaveLength(1);

    const byMuni = new Map(trips[0].municipalities.map((m) => [m.municipality, m]));
    expect(byMuni.get('鎌倉市')?.isOvernight).toBe(false);
    expect(byMuni.get('熱海市')?.isOvernight).toBe(false);
    expect(byMuni.get('伊東市')?.isOvernight).toBe(true);
    expect(byMuni.get('下田市')?.isOvernight).toBe(true);

    // Track bounds must enclose the FULL polygon extents of every visited domestic municipality
    const track = buildOutingRouteTrack(trips[0], home);
    const [[tMinLng, tMinLat], [tMaxLng, tMaxLat]] = track.bounds;
    for (const m of trips[0].municipalities) {
      const mb = getMunicipalityBounds(m.code);
      expect(mb).not.toBeNull();
      expect(tMinLng).toBeLessThanOrEqual(mb![0][0]);
      expect(tMinLat).toBeLessThanOrEqual(mb![0][1]);
      expect(tMaxLng).toBeGreaterThanOrEqual(mb![1][0]);
      expect(tMaxLat).toBeGreaterThanOrEqual(mb![1][1]);
    }
  });

  it('choreographs 3-phase cinema camera (overview -> smooth zoomed follow -> overview) and keeps full-year tail compact', () => {
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const all50 = detectAllTrips(parsed, home, 50, {});
    const trips2025 = all50.filter((t) => t.startDate.startsWith('2025'));
    const yearTrack = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡')!;

    // Comet tail must stay bounded (<= 28 vertices) for smooth 60fps rendering on full-year tracks
    const midFrame = sampleCinemaFrame(yearTrack, 0.55);
    expect(midFrame.tailCoords.length).toBeLessThanOrEqual(28);
    expect(midFrame.tailCoords.length).toBeGreaterThanOrEqual(2);

    const overview = { lng: 136.5, lat: 34.5, zoom: 4.5, pitch: 38, bearing: -6 };
    const vw = 375;
    const vh = 667;
    const plan = buildCinemaCameraPlan(yearTrack, overview, { width: vw, height: vh });

    // Phase 1: Opening shows exact full overview
    const start = sampleCinemaCamera(plan, 0);
    expect(start.phase).toBe('opening');
    expect(start.routeProgress).toBe(0);
    expect(start.pose).toEqual(overview);

    // Phase 2: Mid-journey smoothly zooms in to follow the moving beam
    const mid = sampleCinemaCamera(plan, 0.48);
    expect(mid.phase).toBe('follow');
    expect(mid.pose.zoom).toBeGreaterThan(overview.zoom + 0.3);

    // Smoothness + Zero-Clip containment check on a narrow 375x667 portrait smartphone across all 101 steps!
    let maxZoomStep = 0;
    for (let k = 0; k <= 100; k++) {
      const sampleCam = sampleCinemaCamera(plan, k / 100);
      if (k > 0) {
        const prevCam = sampleCinemaCamera(plan, (k - 1) / 100);
        maxZoomStep = Math.max(maxZoomStep, Math.abs(sampleCam.pose.zoom - prevCam.pose.zoom));
      }

      const f = sampleCinemaFrame(yearTrack, sampleCam.routeProgress);
      const worldPx = 512 * Math.pow(2, sampleCam.pose.zoom);
      const dxPx = Math.abs(lngToMercatorX(f.headPoint[0]) - lngToMercatorX(sampleCam.pose.lng)) * worldPx;
      const dyPx = Math.abs(latToMercatorY(f.headPoint[1]) - latToMercatorY(sampleCam.pose.lat)) * worldPx;
      // Moving head orb must ALWAYS remain comfortably inside the 375x667 viewport!
      expect(dxPx).toBeLessThan(vw * 0.46);
      expect(dyPx).toBeLessThan(vh * 0.44);
    }
    expect(maxZoomStep).toBeLessThan(0.5);

    // Phase 3: Closing cleanly pulls back to exact full overview
    const end = sampleCinemaCamera(plan, 1);
    expect(end.phase).toBe('closing');
    expect(end.routeProgress).toBe(1);
    expect(end.pose).toEqual(overview);

    // Every pin in a dense 20-stop cluster on a 375x667 screen must receive a callout label (zero nameless pins!)
    const denseStops = Array.from({ length: 20 }, (_, i) => ({
      stop: {
        code: `muni-${i}`,
        shortLabel: `市区町村${i + 1}`,
        isOvernight: i % 5 === 0,
        durationMin: 60 + i * 25,
      },
      pt: {
        x: 120 + (i % 5) * 32,
        y: 230 + Math.floor(i / 5) * 36,
      },
    }));
    const densePlacements = computeStableCalloutPlacements({
      stops: denseStops,
      width: vw,
      height: vh,
      scaleFactor: 1,
      measureTextWidth: (label) => label.length * 10,
    });
    expect(densePlacements).toHaveLength(20);

    // Overnight stays keep visibilityAlpha === 1 permanently while non-overnight stays fade in then fade out to 0!
    const dayStop = yearTrack.stops.find((s) => !s.isOvernight && s.reachProgress < 0.72);
    const overnightStop = yearTrack.stops.find((s) => s.isOvernight && s.reachProgress < 0.85);
    expect(dayStop).toBeDefined();
    expect(overnightStop).toBeDefined();
    expect(overnightStop!.stays.length).toBeGreaterThanOrEqual(1);
    expect(overnightStop!.stays[0].endMs).toBeGreaterThan(overnightStop!.stays[0].startMs);

    // Right after dayStop arrival -> clearly visible
    const dayReachT = plan.stopReachTimelineT.get(dayStop!.code)!;
    const frameAtDay = sampleCinemaFrame(yearTrack, Math.min(1, dayStop!.reachProgress + 0.025), {
      timelineT: Math.min(0.8, dayReachT + 0.02),
      stopReachTimelineT: plan.stopReachTimelineT,
    });
    const dayStateVisible = frameAtDay.stopStates.find((s) => s.code === dayStop!.code);
    expect(dayStateVisible?.visibilityAlpha).toBeGreaterThan(0.8);

    // At the end of the track (closing overview) -> ALL overnight AND >= 2h stays stay permanently visible at 1,
    // while brief (< 2h) stops have faded completely to 0!
    const frameEnd = sampleCinemaFrame(yearTrack, 1.0, {
      timelineT: 0.95,
      stopReachTimelineT: plan.stopReachTimelineT,
    });
    for (const s of frameEnd.stopStates) {
      if (isPersistentCinemaStop(s)) {
        expect(s.visibilityAlpha).toBe(1);
      } else {
        expect(s.visibilityAlpha).toBe(0);
      }
    }

    // Continuous stay-duration speed modulation: strictly increasing (ZERO hard pauses!),
    // naturally slower around overnight stays than average speed, with warm overnightGlows peak!
    expect(plan.overnightGlowNodes.length).toBeGreaterThanOrEqual(1);
    const firstGlowNode = plan.overnightGlowNodes[0];
    const tBefore = Math.max(0.08, firstGlowNode.reachT - 0.015);
    const tAt = firstGlowNode.reachT;
    const tAfter = Math.min(0.84, firstGlowNode.reachT + 0.015);
    const sBefore = sampleCinemaCamera(plan, tBefore);
    const sAt = sampleCinemaCamera(plan, tAt);
    const sAfter = sampleCinemaCamera(plan, tAfter);
    // Strictly moving forward (never frozen at a hard stop!)
    expect(sAt.routeProgress).toBeGreaterThan(sBefore.routeProgress);
    expect(sAfter.routeProgress).toBeGreaterThan(sAt.routeProgress);
    // Noticeably slower than uniform transit pace (dp/dt < 1 / 0.8 = 1.25) while gliding through overnight stay
    const localSpeed = (sAfter.routeProgress - sBefore.routeProgress) / (tAfter - tBefore);
    expect(localSpeed).toBeLessThan(1.0);
    // Existing overnight callout receives warm luminous glow peak at reachT
    expect(sAt.overnightGlows[firstGlowNode.stopCode]).toBeGreaterThan(0.95);
  });

  it('applies north-up start/end framing and smooth dual-axis rotation across off / subtle / dynamic modes', () => {
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const all50 = detectAllTrips(parsed, home, 50, {});
    const trips2025 = all50.filter((t) => t.startDate.startsWith('2025'));
    const yearTrack = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡')!;

    const northOverview = { lng: 136.5, lat: 34.5, zoom: 4.5, pitch: 18, bearing: 0 };
    const vw = 375;
    const vh = 667;

    const planOff = buildCinemaCameraPlan(yearTrack, northOverview, { width: vw, height: vh }, 'off');
    const planSubtle = buildCinemaCameraPlan(yearTrack, northOverview, { width: vw, height: vh }, 'subtle');
    const planDynamic = buildCinemaCameraPlan(yearTrack, northOverview, { width: vw, height: vh }, 'dynamic');

    // All three presets start and end strictly facing due north (bearing 0°) at overview pitch (18°)
    for (const plan of [planOff, planSubtle, planDynamic]) {
      expect(sampleCinemaCamera(plan, 0).pose).toEqual(northOverview);
      expect(sampleCinemaCamera(plan, 1).pose).toEqual(northOverview);
    }

    const inspectPlan = (plan: ReturnType<typeof buildCinemaCameraPlan>) => {
      let maxAbsBearing = 0;
      let maxBearingStep = 0;
      let maxPitch = 0;
      for (let k = 0; k <= 100; k++) {
        const cur = sampleCinemaCamera(plan, k / 100);
        maxAbsBearing = Math.max(maxAbsBearing, Math.abs(cur.pose.bearing));
        maxPitch = Math.max(maxPitch, cur.pose.pitch);
        if (k > 0) {
          const prev = sampleCinemaCamera(plan, (k - 1) / 100);
          maxBearingStep = Math.max(maxBearingStep, Math.abs(cur.pose.bearing - prev.pose.bearing));
        }
        // Moving head orb stays safely within the rotated frame
        const f = sampleCinemaFrame(yearTrack, cur.routeProgress);
        const worldPx = 512 * Math.pow(2, cur.pose.zoom);
        const dxPx = (lngToMercatorX(f.headPoint[0]) - lngToMercatorX(cur.pose.lng)) * worldPx;
        const dyPx = (latToMercatorY(f.headPoint[1]) - latToMercatorY(cur.pose.lat)) * worldPx;
        const rad = (-cur.pose.bearing * Math.PI) / 180;
        const rx = Math.abs(dxPx * Math.cos(rad) - dyPx * Math.sin(rad));
        const ry = Math.abs(dxPx * Math.sin(rad) + dyPx * Math.cos(rad));
        expect(rx).toBeLessThan(vw * 0.48);
        expect(ry).toBeLessThan(vh * 0.46);
      }
      return { maxAbsBearing, maxBearingStep, maxPitch };
    };

    const statsOff = inspectPlan(planOff);
    const statsSubtle = inspectPlan(planSubtle);
    const statsDynamic = inspectPlan(planDynamic);

    // OFF: strictly north-up (bearing 0°) throughout the entire playback
    expect(statsOff.maxAbsBearing).toBe(0);
    expect(statsOff.maxPitch).toBeLessThanOrEqual(25);

    // SUBTLE: smooth gentle XY rotation (within ±18° bearing, ~45° pitch)
    expect(statsSubtle.maxAbsBearing).toBeGreaterThan(2);
    expect(statsSubtle.maxAbsBearing).toBeLessThanOrEqual(18.5);
    expect(statsSubtle.maxBearingStep).toBeLessThan(3.5);
    expect(statsSubtle.maxPitch).toBeGreaterThan(40);
    expect(statsSubtle.maxPitch).toBeLessThanOrEqual(52);

    // DYNAMIC: noticeably stronger dual-axis rotation than subtle (within ±38° bearing, <= 59° pitch)
    expect(statsDynamic.maxAbsBearing).toBeGreaterThan(statsSubtle.maxAbsBearing + 3);
    expect(statsDynamic.maxAbsBearing).toBeLessThanOrEqual(38.5);
    expect(statsDynamic.maxBearingStep).toBeLessThan(6.5);
    expect(statsDynamic.maxPitch).toBeGreaterThan(50);
    expect(statsDynamic.maxPitch).toBeLessThanOrEqual(59.1);
  });

  it('prevents overlapping visible callouts, masks routes within 5km of home, and toggles workplace exclusion', () => {
    // 1. Overlapping clamped callouts are cleanly resolved with zero overlap
    const stacked = [
      {
        stop: { code: 'a', isOvernight: true, durationMin: 720, visibilityAlpha: 1 },
        pt: { x: 180, y: 200 },
        box: { x: 140, y: 180, w: 80, h: 21 },
      },
      {
        stop: { code: 'b', isOvernight: true, durationMin: 600, visibilityAlpha: 1 },
        pt: { x: 185, y: 204 },
        box: { x: 142, y: 182, w: 80, h: 21 },
      },
      {
        stop: { code: 'c', isOvernight: false, durationMin: 90, visibilityAlpha: 0.9 },
        pt: { x: 182, y: 202 },
        box: { x: 141, y: 181, w: 80, h: 21 },
      },
    ];
    const resolved = resolveVisibleCalloutOverlaps(stacked, 375, 667, 1);
    expect(resolved.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < resolved.length; i++) {
      for (let j = i + 1; j < resolved.length; j++) {
        const a = resolved[i].box;
        const b = resolved[j].box;
        const overlaps =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps).toBe(false);
      }
    }

    // 2. Home 5km privacy clipping hides all route coordinates within 5km of homeBase
    const home = { lat: 35.6612, lng: 139.6982 };
    const lineFromHome: [number, number][] = [
      [139.6982, 35.6612], // 0 km (home)
      [139.7100, 35.6700], // ~1.4 km (inside 5km)
      [139.7300, 35.6850], // ~3.9 km (inside 5km)
      [139.8000, 35.7200], // ~11.3 km (outside 5km)
      [139.9000, 35.7800], // ~22.5 km (outside 5km)
    ];
    const clipped = clipPolylineOutsideRadius(lineFromHome, home, 5);
    expect(clipped).toHaveLength(1);
    for (const [lng, lat] of clipped[0]) {
      expect(haversineKm(home, { lat, lng })).toBeGreaterThanOrEqual(4.95);
    }

    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const sampleHome = detectHomeBase(parsed)!;
    const trips = detectAllTrips(parsed, sampleHome, 50, {});
    const maskedTrack = buildOutingRouteTrack(trips[0], sampleHome, 5);
    for (const leg of maskedTrack.legs) {
      for (const [lng, lat] of leg.coords) {
        expect(haversineKm(sampleHome, { lat, lng })).toBeGreaterThanOrEqual(4.95);
      }
    }

    // 3. Workplace exclusion toggle OFF (includeWorkVisits: true) shows tagged work visits too
    const workData = parseTimelineFiles([
      {
        name: 'work-toggle.json',
        data: [
          {
            startTime: '2026-06-01T00:00:00+09:00',
            endTime: '2026-06-01T07:00:00+09:00',
            visit: {
              hierarchyLevel: '0',
              topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.5314,139.6969' },
            },
          },
          {
            startTime: '2026-06-01T09:00:00+09:00',
            endTime: '2026-06-01T18:00:00+09:00',
            visit: {
              hierarchyLevel: '0',
              topCandidate: { semanticType: 'WORK', placeLocation: 'geo:35.6812,139.7654' },
            },
          },
        ],
      },
    ]);
    const h = detectHomeBase(workData);
    const wb = detectWorkBases(workData, h);
    expect(detectAllTrips(workData, h, 10, {}, wb, [], { includeWorkVisits: false })).toHaveLength(
      0
    );
    expect(detectAllTrips(workData, h, 10, {}, [], [], { includeWorkVisits: true })).toHaveLength(
      1
    );
  });

  it('builds high-contrast dark map styles, non-truncated video export timing, and Year-in-Review summary metrics', () => {
    // 1. Dark mode sea vs land separation
    const darkStyle = buildMapBaseStyle('dark', 'cinema');
    const bgLayer = darkStyle.layers.find((l) => l.id === 'bg-ocean');
    const landLayer = darkStyle.layers.find((l) => l.id === 'japan-land-dark-fill');
    const borderLayer = darkStyle.layers.find((l) => l.id === 'japan-land-dark-border');
    expect(bgLayer).toBeDefined();
    expect(landLayer).toBeDefined();
    expect(borderLayer).toBeDefined();
    expect(DARK_MAP_PALETTE.oceanBg).not.toBe(DARK_MAP_PALETTE.landFill);

    // 2. Video export timing preserves full duration + closing overview hold (never truncating around ~3s)
    const periodTiming = computeVideoExportTiming({
      isPeriodTrack: true,
      outingCount: 8,
      recommendedExtraMs: 2200,
      speed: 1,
    });
    expect(periodTiming.animDurationMs).toBeGreaterThanOrEqual(10000);
    expect(periodTiming.closingHoldMs).toBeGreaterThanOrEqual(450);
    expect(periodTiming.totalRecordMs).toBe(
      periodTiming.animDurationMs + periodTiming.closingHoldMs
    );

    const fastTiming = computeVideoExportTiming({
      isPeriodTrack: false,
      outingCount: 1,
      speed: 2,
    });
    expect(fastTiming.animDurationMs).toBeGreaterThanOrEqual(4500);

    // 3. Year-in-Review SNS summary card metrics + distance scale comparison
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const all30 = detectAllTrips(parsed, home, 30, {});
    const analytics2025 = computeTimelineAnalytics(
      parsed,
      { mode: 'year', year: 2025, month: 1 },
      home,
      all30,
      {}
    );
    const areas2025 = aggregateOutingAreas(analytics2025.trips);
    const summaryMetrics = computeSummaryCardMetrics({
      period: { mode: 'year', year: 2025, month: 1 },
      trips: analytics2025.trips,
      prefectures: areas2025.prefectures,
      overseasCountries: areas2025.overseasCountries,
      municipalities: areas2025.municipalities,
      totalPeriodDistanceKm: analytics2025.totalDistanceKm,
      timeSeries: analytics2025.timeSeries,
      transportStats: analytics2025.transportStats,
      homeBase: home,
      hideHomeVicinity: true,
      overnightOnly: false,
      thresholdKm: 30,
    });

    expect(summaryMetrics.eyebrow).toBe('2025 YEAR IN REVIEW');
    expect(summaryMetrics.totalDistanceKm).toBeGreaterThan(1000);
    expect(summaryMetrics.outingDays).toBeGreaterThan(0);
    expect(summaryMetrics.prefectureCount).toBeGreaterThan(0);
    expect(summaryMetrics.municipalityCount).toBeGreaterThan(0);
    expect(summaryMetrics.monthlyBars).toHaveLength(12);
    expect(summaryMetrics.overnightTrips).toBeGreaterThan(0);
    expect(formatDistanceScaleComparison(4500)).toContain('日本列島');
    expect(formatDistanceScaleComparison(25000)).toContain('地球');
  });

  it('computes monthly-average denominators, JIS-sorted first-time prefectures/municipalities, summary insights, and settings location search', () => {
    // 1. All 7 Japan regions cover exact 47 prefectures
    const totalPrefCount = JAPAN_REGIONS.reduce((sum, r) => sum + r.prefectures.length, 0);
    expect(totalPrefCount).toBe(47);

    // 2. Offline Japanese municipality search for Settings location picker
    const shibuya = searchMunicipalities('渋谷区');
    expect(shibuya.some((m) => m.prefecture === '東京都' && m.municipality === '渋谷区')).toBe(true);
    const sapporo = searchMunicipalities('札幌');
    expect(sapporo.some((m) => m.prefecture === '北海道' && m.municipality === '札幌市')).toBe(true);

    // 3. Synthetic multi-year dataset: 2024 visits 京都府 京都市 & 神奈川県 鎌倉市;
    //    2025 revisits 神奈川県 鎌倉市 (repeat!) and first-visits 沖縄県 那覇市 + 北海道 札幌市 + 神奈川県 箱根町 (new muni in repeat pref!)
    const entries = [
      // Home in Tokyo Setagaya across 2024-01..2025-06
      {
        startTime: '2024-01-05T22:00:00+09:00',
        endTime: '2024-01-06T07:30:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6466,139.6532' } },
      },
      {
        startTime: '2024-05-10T10:00:00+09:00',
        endTime: '2024-05-10T15:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { placeLocation: 'geo:35.3192,139.5467' } }, // 神奈川県 鎌倉市
      },
      {
        startTime: '2024-11-02T11:00:00+09:00',
        endTime: '2024-11-03T10:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { placeLocation: 'geo:35.0116,135.7681' } }, // 京都府 京都市
      },
      {
        startTime: '2025-01-05T22:00:00+09:00',
        endTime: '2025-01-06T07:30:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6466,139.6532' } },
      },
      // 2025-03: Repeat visit to 鎌倉市 + first visit to 箱根町 (same 神奈川県)
      {
        startTime: '2025-03-15T10:00:00+09:00',
        endTime: '2025-03-15T12:30:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { placeLocation: 'geo:35.3192,139.5467' } }, // 神奈川県 鎌倉市 (repeat)
      },
      {
        startTime: '2025-03-15T14:00:00+09:00',
        endTime: '2025-03-15T17:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { placeLocation: 'geo:35.2040,139.0250' } }, // 神奈川県 箱根町 (new muni)
      },
      // 2025-05: First visit to 沖縄県 那覇市 (southernmost)
      {
        startTime: '2025-05-03T12:00:00+09:00',
        endTime: '2025-05-04T11:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { placeLocation: 'geo:26.2124,127.6809' } },
      },
      // 2025-06: First visit to 北海道 札幌市 (northernmost)
      {
        startTime: '2025-06-14T11:00:00+09:00',
        endTime: '2025-06-15T10:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { placeLocation: 'geo:43.0618,141.3545' } },
      },
    ];

    const parsed = parseTimelineFiles([{ name: 'first_visit.json', data: entries }]);
    const home = detectHomeBase(parsed);
    const all30 = detectAllTrips(parsed, home, 30, {});

    // Period month count: 2025 spans Jan..Jun -> 6 months; all spans 2024-01..2025-06 -> 18 months
    expect(computePeriodMonthCount(parsed, { mode: 'year', year: 2025, month: 1 })).toBe(6);
    expect(computePeriodMonthCount(parsed, { mode: 'all', year: 2025, month: 1 })).toBe(18);
    expect(computePeriodMonthCount(parsed, { mode: 'month', year: 2025, month: 6 })).toBe(1);

    const analytics2025 = computeTimelineAnalytics(
      parsed,
      { mode: 'year', year: 2025, month: 1 },
      home,
      all30,
      {}
    );
    const first2025 = computeFirstTimeVisits(
      all30,
      analytics2025.trips,
      { mode: 'year', year: 2025, month: 1 }
    );

    // ALL visited prefectures in 2025 are returned in North -> South order (北海道, 神奈川県, 沖縄県),
    // with ONLY 北海道 and 沖縄県 highlighted as first-time visits (神奈川県 was already visited in 2024)!
    expect(first2025.prefectures.map((p) => p.prefecture)).toEqual(['北海道', '神奈川県', '沖縄県']);
    expect(first2025.prefectures.filter((p) => p.isFirstVisit).map((p) => p.prefecture)).toEqual([
      '北海道',
      '沖縄県',
    ]);
    expect(first2025.firstTimePrefectureCount).toBe(2);

    // ALL visited municipalities in 2025 are returned grouped in North -> South prefecture order,
    // with 鎌倉市 marked isFirstVisit=false (repeat from 2024) and 箱根町/札幌市/那覇市 marked isFirstVisit=true!
    expect(first2025.municipalityGroups.map((g) => g.prefecture)).toEqual([
      '北海道',
      '神奈川県',
      '沖縄県',
    ]);
    const kGroup = first2025.municipalityGroups.find((g) => g.prefecture === '神奈川県')!;
    expect(kGroup.items.map((m) => m.municipality).sort()).toEqual(['箱根町', '鎌倉市'].sort());
    expect(kGroup.items.filter((m) => m.isFirstVisit).map((m) => m.municipality)).toEqual(['箱根町']);
    expect(kGroup.firstTimeCount).toBe(1);
    expect(first2025.firstTimeMunicipalityCount).toBe(3);
    expect(first2025.totalMunicipalityCount).toBe(4);
    expect(getPrefectureSortIndex('北海道')).toBeLessThan(getPrefectureSortIndex('神奈川県'));
    expect(getPrefectureSortIndex('神奈川県')).toBeLessThan(getPrefectureSortIndex('沖縄県'));

    // Summary insights
    const areas2025 = aggregateOutingAreas(analytics2025.trips);
    const insights = computeSummaryInsights(
      analytics2025.trips,
      areas2025.prefectures.map((p) => p.prefecture)
    );
    expect(insights.overnightCount).toBe(2);
    expect(insights.dayTripCount).toBe(1);
    expect(insights.farthestTrip?.prefectures).toContain('沖縄県');
    expect(insights.regions.find((r) => r.id === 'hokkaido-tohoku')?.visitedCount).toBe(1);
    expect(insights.regions.find((r) => r.id === 'kyushu-okinawa')?.visitedCount).toBe(1);
    expect(insights.weekdays.reduce((s, w) => s + w.count, 0)).toBe(analytics2025.trips.length);
    expect(insights.seasons.reduce((s, b) => s + b.count, 0)).toBe(analytics2025.trips.length);

    // Frequent stay candidates for Settings picker (deduplicated per municipality)
    const candidates = extractFrequentStayCandidates(parsed, 5);
    expect(candidates.length).toBeGreaterThanOrEqual(2);
    expect(candidates.some((c) => c.areaLabel.includes('世田谷区'))).toBe(true);
    expect(new Set(candidates.map((c) => c.code)).size).toBe(candidates.length);

    // Municipality coverage totals sum cleanly across all 7 regions AND all 47 prefectures to exact official 1,741
    // (Hokkaido = 179 excluding the 6 Northern Territories villages; Tokyo = 62; Okinawa = 41)
    expect(insights.totalDomesticMunicipalities).toBe(1741);
    expect(insights.visitedDomesticMunicipalityCount).toBe(4);
    const regionMuniSum = insights.regions.reduce((s, r) => s + r.totalMunicipalityCount, 0);
    expect(regionMuniSum).toBe(1741);
    const visitedRegionMuniSum = insights.regions.reduce((s, r) => s + r.visitedMunicipalityCount, 0);
    expect(visitedRegionMuniSum).toBe(insights.visitedDomesticMunicipalityCount);
    expect(insights.prefectureMuniProgress).toHaveLength(47);
    expect(insights.prefectureMuniProgress.reduce((s, p) => s + p.totalCount, 0)).toBe(1741);
    expect(insights.prefectureMuniProgress.find((p) => p.prefecture === '北海道')?.totalCount).toBe(179);
    expect(insights.prefectureMuniProgress.find((p) => p.prefecture === '東京都')?.totalCount).toBe(62);
    expect(insights.prefectureMuniProgress.find((p) => p.prefecture === '沖縄県')?.totalCount).toBe(41);
    const kanagawaProgress = insights.prefectureMuniProgress.find((p) => p.prefecture === '神奈川県')!;
    expect(kanagawaProgress.visitedCount).toBe(2);
    expect(kanagawaProgress.totalCount).toBe(33);
  });

  it('deduplicates multiple workplace buildings inside the same municipality and applies extreme rotation + overnight close-up zoom', () => {
    // 1. Two separate offices inside 東京都 港区 (> 1km apart) collapse to ONE 東京都 港区 entry while still excluding both!
    const minatoEntries: unknown[] = [
      {
        startTime: '2025-07-01T22:00:00+09:00',
        endTime: '2025-07-02T07:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.5500,139.5000' } }, // 横浜市 (home)
      },
      // Office A in Minato-ku (Shinbashi/Toranomon)
      {
        startTime: '2025-07-02T09:00:00+09:00',
        endTime: '2025-07-02T17:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { semanticType: 'WORK', placeLocation: 'geo:35.6662,139.7503' } },
      },
      // Office B in Minato-ku (Roppongi, ~2km away from Office A, still 港区!)
      {
        startTime: '2025-07-03T09:00:00+09:00',
        endTime: '2025-07-03T17:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { semanticType: 'WORK', placeLocation: 'geo:35.6628,139.7314' } },
      },
      // Untaggged weekday stay right next to Office B -> must STILL be excluded via merged spots!
      {
        startTime: '2025-07-04T10:00:00+09:00',
        endTime: '2025-07-04T15:00:00+09:00',
        visit: { hierarchyLevel: '0', topCandidate: { placeLocation: 'geo:35.6630,139.7318' } },
      },
    ];
    const workParsed = parseTimelineFiles([{ name: 'minato_work.json', data: minatoEntries }]);
    const workHome = detectHomeBase(workParsed);
    const workBases = detectWorkBases(workParsed, workHome);
    const minatoBases = workBases.filter((w) => w.areaLabel === '東京都 港区');
    expect(minatoBases).toHaveLength(1);
    expect(minatoBases[0].spots?.length).toBeGreaterThanOrEqual(2);
    // Both Office A and Office B (and untagged visit at Office B) are excluded from 10km+ outings
    expect(detectAllTrips(workParsed, workHome, 10, {}, workBases)).toHaveLength(0);

    // 2. Cinema camera extreme rotation (回転:超強) + overnight stay close-up zoom boost
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const all50 = detectAllTrips(parsed, home, 50, {});
    const trips2025 = all50.filter((t) => t.startDate.startsWith('2025'));
    const yearTrack = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡')!;

    const northOverview = { lng: 136.5, lat: 34.5, zoom: 4.5, pitch: 18, bearing: 0 };
    const vw = 375;
    const vh = 667;
    const planDynamic = buildCinemaCameraPlan(yearTrack, northOverview, { width: vw, height: vh }, 'dynamic');
    const planExtreme = buildCinemaCameraPlan(yearTrack, northOverview, { width: vw, height: vh }, 'extreme');

    // Extreme starts and ends strictly north-up
    expect(sampleCinemaCamera(planExtreme, 0).pose).toEqual(northOverview);
    expect(sampleCinemaCamera(planExtreme, 1).pose).toEqual(northOverview);

    let maxDynamicBearing = 0;
    let maxExtremeBearing = 0;
    let maxExtremePitch = 0;
    for (let k = 0; k <= 100; k++) {
      const dCam = sampleCinemaCamera(planDynamic, k / 100);
      const eCam = sampleCinemaCamera(planExtreme, k / 100);
      maxDynamicBearing = Math.max(maxDynamicBearing, Math.abs(dCam.pose.bearing));
      maxExtremeBearing = Math.max(maxExtremeBearing, Math.abs(eCam.pose.bearing));
      maxExtremePitch = Math.max(maxExtremePitch, eCam.pose.pitch);

      // Head orb remains inside rotated viewport even at extreme bearing/pitch
      const f = sampleCinemaFrame(yearTrack, eCam.routeProgress);
      const worldPx = 512 * Math.pow(2, eCam.pose.zoom);
      const dxPx = (lngToMercatorX(f.headPoint[0]) - lngToMercatorX(eCam.pose.lng)) * worldPx;
      const dyPx = (latToMercatorY(f.headPoint[1]) - latToMercatorY(eCam.pose.lat)) * worldPx;
      const rad = (-eCam.pose.bearing * Math.PI) / 180;
      const rx = Math.abs(dxPx * Math.cos(rad) - dyPx * Math.sin(rad));
      const ry = Math.abs(dxPx * Math.sin(rad) + dyPx * Math.cos(rad));
      expect(rx).toBeLessThan(vw * 0.48);
      expect(ry).toBeLessThan(vh * 0.46);
    }

    expect(maxExtremeBearing).toBeGreaterThan(maxDynamicBearing + 8);
    expect(maxExtremeBearing).toBeLessThanOrEqual(73);
    expect(maxExtremePitch).toBeGreaterThan(60);
    expect(maxExtremePitch).toBeLessThanOrEqual(66.5);

    // Overnight stay close-up zoom: zoom at overnight stop reachT is visibly closer than overview & general follow baseline
    expect(planExtreme.overnightGlowNodes.length).toBeGreaterThanOrEqual(1);
    const overnightZooms = planExtreme.overnightGlowNodes.map(
      (n) => sampleCinemaCamera(planExtreme, n.reachT).pose.zoom
    );
    const maxOvernightZoom = Math.max(...overnightZooms);
    const baseFollowMax = Math.min(
      10.8,
      northOverview.zoom + Math.max(0.45, Math.min(2.3, (10.4 - northOverview.zoom) * 0.52))
    );
    expect(maxOvernightZoom).toBeGreaterThan(baseFollowMax + 0.5);
  });

  it('returns official prefecture municipality polygons excluding Northern Territories (Hokkaido = 179)', () => {
    const hokkaido = getPrefectureMunicipalityPolygons('北海道');
    expect(hokkaido).toHaveLength(179);
    expect(hokkaido.some((m) => m.code >= '01695' && m.code <= '01700')).toBe(false);
    expect(hokkaido.some((m) => m.municipality === '札幌市')).toBe(true);

    const kanagawa = getPrefectureMunicipalityPolygons('神奈川県');
    expect(kanagawa).toHaveLength(33);
    expect(kanagawa.every((m) => m.polygons.length > 0)).toBe(true);
  });

  it('counts outings only for municipalities stayed >= 60 min while showing >= 5 min pins in trajectory animation', () => {
    const entries = [
      // Home in Shibuya
      {
        startTime: '2026-08-01T00:00:00+09:00',
        endTime: '2026-08-01T08:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // Day 1: Quick 45-min errand in Kamakura (< 60 min) -> must NOT count as an outing!
      {
        startTime: '2026-08-01T10:00:00+09:00',
        endTime: '2026-08-01T10:45:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:35.3193,139.5501' },
        },
      },
      {
        startTime: '2026-08-01T12:00:00+09:00',
        endTime: '2026-08-02T08:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // Day 2: Outing with 20-min stop in Fujisawa (5..59m), 4-min pass-through in Chigasaki (<5m),
      // and two 35-min visits in Kamakura (total 70 min >= 60 min!)
      {
        startTime: '2026-08-02T09:30:00+09:00',
        endTime: '2026-08-02T09:50:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:35.3390,139.4900' }, // 藤沢市 (20 min)
        },
      },
      {
        startTime: '2026-08-02T10:00:00+09:00',
        endTime: '2026-08-02T10:04:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:35.3338,139.4048' }, // 茅ヶ崎市 (4 min)
        },
      },
      {
        startTime: '2026-08-02T10:30:00+09:00',
        endTime: '2026-08-02T11:05:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:35.3193,139.5501' }, // 鎌倉市 (35 min)
        },
      },
      {
        startTime: '2026-08-02T11:20:00+09:00',
        endTime: '2026-08-02T11:55:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { placeLocation: 'geo:35.3167,139.5356' }, // 鎌倉市 (35 min -> total 70 min!)
        },
      },
    ];

    const parsed = parseTimelineFiles([{ name: 'stay_tiers.json', data: entries }]);
    const home = detectHomeBase(parsed);
    const trips = detectAllTrips(parsed, home, 10, {});

    // Only Day 2 qualifies (Day 1's 45-min trip has no >= 60 min municipality)
    expect(trips).toHaveLength(1);
    expect(trips[0].startDate).toBe('2026-08-02');
    // Counted outing areas: ONLY 鎌倉市 (70 min >= 60 min)
    expect(trips[0].municipalities.map((m) => m.municipality)).toEqual(['鎌倉市']);
    const areas = aggregateOutingAreas(trips);
    expect(areas.municipalities.map((m) => m.municipality)).toEqual(['鎌倉市']);

    // Trajectory animation pins: BOTH 鎌倉市 (70 min) AND 藤沢市 (20 min >= 5 min), excluding 茅ヶ崎市 (4 min < 5 min)
    const singleTrack = buildOutingRouteTrack(trips[0], home);
    const singleStopNames = singleTrack.stops.map((s) => s.shortLabel);
    expect(singleStopNames).toContain('鎌倉市');
    expect(singleStopNames).toContain('藤沢市');
    expect(singleStopNames).not.toContain('茅ヶ崎市');

    const periodTrack = buildPeriodOutingTrack(trips, home, '2026年の軌跡')!;
    const periodStopNames = periodTrack.stops.map((s) => s.shortLabel);
    expect(periodStopNames).toContain('鎌倉市');
    expect(periodStopNames).toContain('藤沢市');
    expect(periodStopNames).not.toContain('茅ヶ崎市');
  });

  it('supports 5km outing threshold and aggregates/filters named places when placeName is present', () => {
    const entries = [
      // Home in Shibuya (35.6612, 139.6982)
      {
        startTime: '2025-12-01T00:00:00+09:00',
        endTime: '2025-12-01T09:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // 2025-12-01: ~7.5km from Shibuya -> Futako-Tamagawa (2h stay, named) -> counted at 5km+, excluded at 10km+
      {
        startTime: '2025-12-01T10:00:00+09:00',
        endTime: '2025-12-01T12:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_futako',
            name: '二子玉川ライズ',
            placeLocation: 'geo:35.6119,139.6272',
          },
        },
      },
      {
        startTime: '2025-12-01T13:00:00+09:00',
        endTime: '2026-01-10T09:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // 2026-01-10: Revisit 二子玉川ライズ (90m) + First-time visit to 駒沢公園 (70m, ~5.5km) + unnamed visit (80m)
      {
        startTime: '2026-01-10T10:00:00+09:00',
        endTime: '2026-01-10T11:30:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_futako',
            name: '二子玉川ライズ',
            placeLocation: 'geo:35.6119,139.6272',
          },
        },
      },
      {
        startTime: '2026-01-10T12:00:00+09:00',
        endTime: '2026-01-10T13:10:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_komazawa',
            name: '駒沢オリンピック公園',
            placeLocation: 'geo:35.6263,139.6615',
          },
        },
      },
      {
        startTime: '2026-01-10T14:00:00+09:00',
        endTime: '2026-01-10T15:20:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_unnamed_spot',
            placeLocation: 'geo:35.6200,139.6400',
          },
        },
      },
    ];

    const parsed = parseTimelineFiles([{ name: 'places_5km.json', data: entries }]);
    const home = detectHomeBase(parsed);

    const trips10 = detectAllTrips(parsed, home, 10, {});
    expect(trips10).toHaveLength(0);

    const trips5 = detectAllTrips(parsed, home, 5, {});
    expect(trips5).toHaveLength(2);

    // Full-period place aggregation: 二子玉川ライズ (2 outings, 210m) & 駒沢オリンピック公園 (1 outing, 70m); unnamed excluded
    const allPlaces = aggregateOutingPlaces(trips5, trips5, 'all');
    expect(allPlaces.map((p) => p.placeName)).toEqual(['二子玉川ライズ', '駒沢オリンピック公園']);
    expect(allPlaces[0].outingCount).toBe(2);
    expect(allPlaces[0].durationMin).toBe(210);
    expect(allPlaces[1].outingCount).toBe(1);
    expect(allPlaces[1].durationMin).toBe(70);

    // Year-scoped (2026) first-visit highlighting: 二子玉川ライズ is repeat (false), 駒沢オリンピック公園 is first-time (true)
    const trips2026 = trips5.filter((t) => t.startDate.startsWith('2026'));
    const places2026 = aggregateOutingPlaces(trips2026, trips5, 'year');
    const byName2026 = new Map(places2026.map((p) => [p.placeName, p]));
    expect(byName2026.get('二子玉川ライズ')?.isFirstVisit).toBe(false);
    expect(byName2026.get('駒沢オリンピック公園')?.isFirstVisit).toBe(true);

    // tripHasOutingPlace filters accurately
    const futakoKey = allPlaces[0].key;
    const komazawaKey = allPlaces[1].key;
    expect(trips5.filter((t) => tripHasOutingPlace(t, futakoKey))).toHaveLength(2);
    expect(trips5.filter((t) => tripHasOutingPlace(t, komazawaKey))).toHaveLength(1);
  });

  it('resolves unnamed placeIds via Google Places API (New), preserves manual overrides, and imports JSON dictionaries', async () => {
    const entries = [
      {
        startTime: '2026-04-01T00:00:00+09:00',
        endTime: '2026-04-01T08:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // Unnamed real-looking placeId 1 (3h) -> should be fetched
      {
        startTime: '2026-04-01T10:00:00+09:00',
        endTime: '2026-04-01T13:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJCewJkL2LGGAR3Qmk0vCTGkg',
            placeLocation: 'geo:35.3193,139.5501',
          },
        },
      },
      // Unnamed real-looking placeId 2 (2h) -> already manually labeled -> must NOT be fetched
      {
        startTime: '2026-04-01T13:30:00+09:00',
        endTime: '2026-04-01T15:30:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ51cu8IcbXWARiRtXIothAS4',
            placeLocation: 'geo:35.3167,139.5356',
          },
        },
      },
      // Unnamed real-looking placeId 3 (1h) -> returns 404 -> skipped cleanly
      {
        startTime: '2026-04-01T16:00:00+09:00',
        endTime: '2026-04-01T17:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJRetiredPlaceId123456789',
            placeLocation: 'geo:35.3250,139.5560',
          },
        },
      },
    ];

    const parsed = parseTimelineFiles([{ name: 'ondevice.json', data: entries }]);
    const home = detectHomeBase(parsed);
    const trips = detectAllTrips(parsed, home, 10, {});
    expect(trips).toHaveLength(1);

    const existingEntries: Record<string, ResolvedPlaceEntry> = {
      ChIJ51cu8IcbXWARiRtXIothAS4: {
        name: 'お気に入りカフェ',
        source: 'manual',
        updatedAt: 1_700_000_000_000,
      },
    };

    const targets = extractOutingPlaceTargets(trips, existingEntries);
    expect(targets).toHaveLength(3);
    expect(targets[0].placeId).toBe('ChIJCewJkL2LGGAR3Qmk0vCTGkg');
    expect(targets[0].nameSource).toBe('none');
    expect(targets[0].hasFetchablePlaceId).toBe(true);
    expect(targets[1].nameSource).toBe('manual');
    expect(targets[1].currentName).toBe('お気に入りカフェ');

    const calledUrls: string[] = [];
    const calledFieldMasks: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calledUrls.push(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calledFieldMasks.push(headers['X-Goog-FieldMask'] ?? '');

      if (url.includes('ChIJCewJkL2LGGAR3Qmk0vCTGkg')) {
        return new Response(
          JSON.stringify({
            displayName: { text: '鶴岡八幡宮' },
            primaryTypeDisplayName: { text: '神社' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: { message: 'Not found' } }), { status: 404 });
    };

    const mergedEntries: Record<string, ResolvedPlaceEntry> = { ...existingEntries };
    const outcome = await fetchGooglePlaceNamesBatch({
      apiKey: 'AIzaSyTestKey123456',
      targets,
      fetchImpl: mockFetch,
      onResolved: (key, entry) => {
        mergedEntries[key] = entry;
      },
    });

    // Only the 2 unnamed targets were requested; manually labeled placeId was NOT requested
    expect(calledUrls).toHaveLength(2);
    expect(calledUrls.some((u) => u.includes('ChIJ51cu8IcbXWARiRtXIothAS4'))).toBe(false);
    expect(calledFieldMasks.every((m) => m === 'displayName,primaryTypeDisplayName')).toBe(true);
    expect(outcome.resolvedCount).toBe(1);
    expect(outcome.skippedCount).toBe(1);
    expect(outcome.fatalError).toBeUndefined();
    expect(mergedEntries['ChIJCewJkL2LGGAR3Qmk0vCTGkg']?.name).toBe('鶴岡八幡宮');
    expect(mergedEntries['ChIJCewJkL2LGGAR3Qmk0vCTGkg']?.category).toBe('神社');

    // Resolved + manual names immediately power aggregateOutingPlaces
    const customMap = toCustomNamesMap(mergedEntries);
    const places = aggregateOutingPlaces(trips, trips, 'all', customMap);
    expect(places.map((p) => p.placeName)).toEqual(['鶴岡八幡宮', 'お気に入りカフェ']);

    // Resolved + manual names ALSO flow into trajectory animation pins, stays, and live HUD label —
    // keeping every distinct spot in the same municipality as its own pin!
    const namedTrips = detectAllTrips(parsed, home, 10, customMap);
    const namedTrack = buildOutingRouteTrack(namedTrips[0], home);
    expect(namedTrack.stops).toHaveLength(3);
    expect(namedTrack.stops.map((s) => s.shortLabel)).toEqual([
      '鶴岡八幡宮',
      'お気に入りカフェ',
      '鎌倉市',
    ]);
    expect(namedTrack.stops[0].primaryPlaceName).toBe('鶴岡八幡宮');
    expect(namedTrack.stops[1].primaryPlaceName).toBe('お気に入りカフェ');
    expect(namedTrack.stops[0].stays.some((s) => s.placeName === '鶴岡八幡宮')).toBe(true);
    expect(namedTrack.stops[1].stays.some((s) => s.placeName === 'お気に入りカフェ')).toBe(true);
    const arrivalFrame = sampleCinemaFrame(namedTrack, namedTrack.stops[0].reachProgress);
    expect(arrivalFrame.currentAreaLabel).toContain('鎌倉市');
    expect(arrivalFrame.currentAreaLabel).toContain('鶴岡八幡宮');

    // Fatal 403 auth error fails fast with a clear Japanese message
    const forbiddenFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'Places API (New) has not been used' } }), {
        status: 403,
      });
    const errOutcome = await fetchGooglePlaceNamesBatch({
      apiKey: 'AIzaSyBadKey',
      targets,
      fetchImpl: forbiddenFetch,
    });
    expect(errOutcome.fatalError).toContain('403');
    expect(errOutcome.fatalError).toContain('Places API (New)');

    // JSON backup/restore round-trip
    const imported = parseImportedPlaceNameJson(JSON.stringify({ version: 1, entries: mergedEntries }));
    expect(imported['ChIJCewJkL2LGGAR3Qmk0vCTGkg']?.name).toBe('鶴岡八幡宮');
    expect(imported['ChIJ51cu8IcbXWARiRtXIothAS4']?.source).toBe('manual');
  });

  it('displays every stay/itinerary spot from outing cards in trajectory animations (same-municipality spots, missing-activity splicing, chronological arrival, late stops)', () => {
    // 1. Sample 2024-05 Kyoto & Osaka has 5 spots across 2 municipalities, with NO activity segment to 大阪城公園
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const trips50 = detectAllTrips(parsed, home, 50, {});

    const kyotoOsaka = trips50.find((t) => t.startDate === '2024-05-03')!;
    expect(kyotoOsaka).toBeDefined();
    const koTrack = buildOutingRouteTrack(kyotoOsaka, home, 5);
    expect(koTrack.stops.map((s) => s.primaryPlaceName)).toEqual([
      '清水寺',
      '京都・四条河原町ホテル',
      '嵐山・渡月橋',
      '道頓堀・難波',
      '大阪城公園',
    ]);
    // Overnight flags apply accurately per spot (only hotels/lodging spots are overnight!)
    const byName = new Map(koTrack.stops.map((s) => [s.primaryPlaceName, s]));
    expect(byName.get('清水寺')?.isOvernight).toBe(false);
    expect(byName.get('京都・四条河原町ホテル')?.isOvernight).toBe(true);
    expect(byName.get('嵐山・渡月橋')?.isOvernight).toBe(false);
    expect(byName.get('道頓堀・難波')?.isOvernight).toBe(true);
    expect(byName.get('大阪城公園')?.isOvernight).toBe(false);

    // Route legs MUST actually pass through 大阪城公園 even though JSON omitted the activity to it!
    const osakaCastle = byName.get('大阪城公園')!;
    let minCastleDistKm = Infinity;
    for (const leg of koTrack.legs) {
      for (const [lng, lat] of leg.coords) {
        minCastleDistKm = Math.min(minCastleDistKm, haversineKm(osakaCastle.center, { lat, lng }));
      }
    }
    expect(minCastleDistKm).toBeLessThan(0.15);

    // Chronological arrival order across all 5 spots must be strictly non-decreasing
    for (let i = 1; i < koTrack.stops.length; i++) {
      expect(koTrack.stops[i].reachProgress).toBeGreaterThanOrEqual(
        koTrack.stops[i - 1].reachProgress
      );
    }

    // Hakone (2 spots in 箱根町) & Seoul (3 spots in Seoul) & Nikko (2 spots in 日光市) all preserve every spot!
    const hakone = trips50.find((t) => t.startDate === '2024-11-02')!;
    expect(buildOutingRouteTrack(hakone, home, 5).stops.map((s) => s.primaryPlaceName)).toEqual([
      '大涌谷',
      '箱根湯本温泉',
    ]);
    const seoul = trips50.find((t) => t.startDate === '2026-03-20')!;
    expect(buildOutingRouteTrack(seoul, home, 5).stops.map((s) => s.primaryPlaceName)).toEqual([
      '明洞',
      '景福宮',
      '聖水洞',
    ]);
    const nikko = trips50.find((t) => t.startDate === '2026-05-03')!;
    expect(buildOutingRouteTrack(nikko, home, 5).stops.map((s) => s.primaryPlaceName)).toEqual([
      '日光東照宮',
      '中禅寺湖',
    ]);

    // 2. Out-and-back trip where return leg passes closer to outbound Stop A than outbound leg did,
    //    plus a late non-overnight stop near the end of travel
    const outAndBackEntries = [
      {
        startTime: '2026-11-01T00:00:00+09:00',
        endTime: '2026-11-01T08:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // Outbound activity stops slightly offset (~200m) from Stop A
      {
        startTime: '2026-11-01T08:00:00+09:00',
        endTime: '2026-11-01T09:00:00+09:00',
        activity: {
          start: 'geo:35.6612,139.6982',
          end: 'geo:35.4562,139.6335',
          distanceMeters: '28000',
          topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
        },
      },
      {
        startTime: '2026-11-01T09:00:00+09:00',
        endTime: '2026-11-01T10:30:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_stop_a',
            name: '横浜赤レンガ倉庫',
            placeLocation: 'geo:35.4526,139.6429',
          },
        },
      },
      // Continue to Stop B (Kamakura)
      {
        startTime: '2026-11-01T10:30:00+09:00',
        endTime: '2026-11-01T11:30:00+09:00',
        activity: {
          start: 'geo:35.4526,139.6429',
          end: 'geo:35.3193,139.5501',
          distanceMeters: '21000',
          topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
        },
      },
      {
        startTime: '2026-11-01T11:30:00+09:00',
        endTime: '2026-11-01T14:30:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_stop_b',
            name: '鎌倉大仏',
            placeLocation: 'geo:35.3167,139.5356',
          },
        },
      },
      // Return leg passes RIGHT ON TOP of Stop A coordinates at 15:30!
      {
        startTime: '2026-11-01T14:30:00+09:00',
        endTime: '2026-11-01T15:30:00+09:00',
        activity: {
          start: 'geo:35.3167,139.5356',
          end: 'geo:35.4526,139.6429',
          distanceMeters: '21000',
          topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
        },
      },
      {
        startTime: '2026-11-01T15:30:00+09:00',
        endTime: '2026-11-01T16:30:00+09:00',
        activity: {
          start: 'geo:35.4526,139.6429',
          end: 'geo:35.6612,139.6982',
          distanceMeters: '28000',
          topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
        },
      },
    ];
    const obParsed = parseTimelineFiles([{ name: 'out_back.json', data: outAndBackEntries }]);
    const obHome = detectHomeBase(obParsed);
    const obTrips = detectAllTrips(obParsed, obHome, 10, {});
    expect(obTrips).toHaveLength(1);
    const obTrack = buildOutingRouteTrack(obTrips[0], obHome, 5);
    const stopA = obTrack.stops.find((s) => s.primaryPlaceName === '横浜赤レンガ倉庫')!;
    const stopB = obTrack.stops.find((s) => s.primaryPlaceName === '鎌倉大仏')!;
    expect(stopA).toBeDefined();
    expect(stopB).toBeDefined();
    // Stop A MUST trigger on outbound arrival BEFORE Stop B (not on the return leg!)
    expect(stopA.reachProgress).toBeLessThan(stopB.reachProgress);
    expect(stopA.reachProgress).toBeLessThan(0.5);

    // 3. Clustered 4 spots in one city all resolve cleanly with zero overlap and zero dropped callouts
    const cluster4 = [
      {
        stop: { code: '26100#1', isOvernight: true, durationMin: 900, visibilityAlpha: 1 },
        pt: { x: 185, y: 260 },
        box: { x: 145, y: 240, w: 96, h: 21 },
      },
      {
        stop: { code: '26100#2', isOvernight: false, durationMin: 180, visibilityAlpha: 1 },
        pt: { x: 188, y: 262 },
        box: { x: 146, y: 241, w: 72, h: 21 },
      },
      {
        stop: { code: '26100#3', isOvernight: false, durationMin: 150, visibilityAlpha: 1 },
        pt: { x: 182, y: 258 },
        box: { x: 144, y: 239, w: 84, h: 21 },
      },
      {
        stop: { code: '26100#4', isOvernight: false, durationMin: 90, visibilityAlpha: 0.9 },
        pt: { x: 186, y: 264 },
        box: { x: 145, y: 242, w: 76, h: 21 },
      },
    ];
    const resolvedCluster = resolveVisibleCalloutOverlaps(cluster4, 375, 667, 1);
    expect(resolvedCluster).toHaveLength(4);
    for (let i = 0; i < resolvedCluster.length; i++) {
      for (let j = i + 1; j < resolvedCluster.length; j++) {
        const a = resolvedCluster[i].box;
        const b = resolvedCluster[j].box;
        const overlaps =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps).toBe(false);
      }
    }
  });

  it('keeps >= 2h stays permanently visible like overnight stays while fading < 2h stops, and serializes browser back/forward history states cleanly', () => {
    expect(MIN_PERSISTENT_STOP_STAY_MIN).toBe(120);

    // 1. Outing with: 45m brief stop (< 2h), 115m stop (< 2h), exact 120m (2h) stop, 180m (3h) stop, and overnight stay
    const entries = [
      {
        startTime: '2026-10-10T00:00:00+09:00',
        endTime: '2026-10-10T07:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: { semanticType: 'HOME', placeLocation: 'geo:35.6612,139.6982' },
        },
      },
      // 45 min stop (< 2h -> should fade out at closing)
      {
        startTime: '2026-10-10T08:30:00+09:00',
        endTime: '2026-10-10T09:15:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_brief_45',
            name: '海老名SA',
            placeLocation: 'geo:35.4245,139.3910',
          },
        },
      },
      // 115 min stop (just under 2h -> should fade out at closing)
      {
        startTime: '2026-10-10T10:00:00+09:00',
        endTime: '2026-10-10T11:55:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_brief_115',
            name: '小田原城',
            placeLocation: 'geo:35.2509,139.1536',
          },
        },
      },
      // Exact 120 min (2h) stop -> MUST stay permanently visible!
      {
        startTime: '2026-10-10T12:30:00+09:00',
        endTime: '2026-10-10T14:30:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_stay_120',
            name: '彫刻の森美術館',
            placeLocation: 'geo:35.2448,139.0512',
          },
        },
      },
      // 180 min (3h) stop -> MUST stay permanently visible!
      {
        startTime: '2026-10-10T15:00:00+09:00',
        endTime: '2026-10-10T18:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_stay_180',
            name: '芦ノ湖テラス',
            placeLocation: 'geo:35.2043,139.0252',
          },
        },
      },
      // Overnight stay -> MUST stay permanently visible!
      {
        startTime: '2026-10-10T19:00:00+09:00',
        endTime: '2026-10-11T09:00:00+09:00',
        visit: {
          hierarchyLevel: '0',
          topCandidate: {
            placeId: 'ChIJ_hotel_hakone',
            name: '箱根温泉旅館',
            placeLocation: 'geo:35.2330,139.1030',
          },
        },
      },
    ];

    const parsed = parseTimelineFiles([{ name: 'persistent_2h.json', data: entries }]);
    const home = detectHomeBase(parsed);
    const trips = detectAllTrips(parsed, home, 10, {});
    expect(trips).toHaveLength(1);

    const track = buildOutingRouteTrack(trips[0], home, 5);
    const overview = { lng: 139.3, lat: 35.4, zoom: 8.5, pitch: 18, bearing: 0 };
    const plan = buildCinemaCameraPlan(track, overview, { width: 390, height: 780 });

    // Brief 45m stop appears clearly right after arrival
    const brief45 = track.stops.find((s) => s.primaryPlaceName === '海老名SA')!;
    const brief45ReachT = plan.stopReachTimelineT.get(brief45.code)!;
    const midBriefFrame = sampleCinemaFrame(track, Math.min(1, brief45.reachProgress + 0.02), {
      timelineT: Math.min(0.84, brief45ReachT + 0.025),
      stopReachTimelineT: plan.stopReachTimelineT,
    });
    expect(
      midBriefFrame.stopStates.find((s) => s.code === brief45.code)?.visibilityAlpha
    ).toBeGreaterThan(0.8);

    // At closing overview (timelineT = 0.95): >= 120m stays + overnight stay remain at 1, < 120m stops fade to 0
    const closingFrame = sampleCinemaFrame(track, 1.0, {
      timelineT: 0.95,
      stopReachTimelineT: plan.stopReachTimelineT,
    });
    const byName = new Map(closingFrame.stopStates.map((s) => [s.primaryPlaceName, s]));
    expect(byName.get('海老名SA')?.visibilityAlpha).toBe(0);
    expect(byName.get('小田原城')?.visibilityAlpha).toBe(0);
    expect(byName.get('彫刻の森美術館')?.visibilityAlpha).toBe(1);
    expect(byName.get('芦ノ湖テラス')?.visibilityAlpha).toBe(1);
    expect(byName.get('箱根温泉旅館')?.visibilityAlpha).toBe(1);

    // Also verified without timelineT at progress === 1
    const rawEnd = sampleCinemaFrame(track, 1.0);
    const rawByName = new Map(rawEnd.stopStates.map((s) => [s.primaryPlaceName, s]));
    expect(rawByName.get('海老名SA')?.visibilityAlpha).toBe(0);
    expect(rawByName.get('彫刻の森美術館')?.visibilityAlpha).toBe(1);
    expect(rawByName.get('箱根温泉旅館')?.visibilityAlpha).toBe(1);

    // 2. Browser Back/Forward History API state helpers
    const baseNav: AppNavState = {
      activeTab: 'summary',
      cinemaSelection: { kind: 'period' },
      period: { mode: 'year', year: 2025, month: 1 },
      areaFilter: null,
      overnightOnly: false,
      mapModalPref: null,
    };
    const modalNav: AppNavState = { ...baseNav, mapModalPref: '北海道' };
    const outingFilteredNav: AppNavState = {
      ...baseNav,
      activeTab: 'outings',
      areaFilter: { kind: 'place', value: 'ChIJ_test', label: '清水寺' },
      overnightOnly: true,
    };
    const tripCinemaNav: AppNavState = {
      ...outingFilteredNav,
      activeTab: 'animation',
      cinemaSelection: { kind: 'trip', tripId: 'trip-2025-05-03-0' },
    };

    // Envelope round-trip preserves every field accurately and rejects foreign state
    for (const s of [baseNav, modalNav, outingFilteredNav, tripCinemaNav]) {
      const roundTripped = parseHistoryEnvelope(createHistoryEnvelope(s));
      expect(roundTripped).not.toBeNull();
      expect(areNavStatesEqual(roundTripped!, s)).toBe(true);
    }
    expect(parseHistoryEnvelope(null)).toBeNull();
    expect(parseHistoryEnvelope({ unrelated: true })).toBeNull();
    expect(parseHistoryEnvelope({ __odekakeNav: 1, nav: { activeTab: 'bogus' } })).toBeNull();

    // Real user transitions are distinct (trigger pushState for Browser Back)
    expect(areVisibleNavStatesEqual(baseNav, modalNav)).toBe(false);
    expect(areVisibleNavStatesEqual(baseNav, outingFilteredNav)).toBe(false);
    expect(areVisibleNavStatesEqual(outingFilteredNav, tripCinemaNav)).toBe(false);

    // Background cleanup while on settings tab does NOT create phantom Back steps
    const settingsBefore: AppNavState = { ...tripCinemaNav, activeTab: 'settings' };
    const settingsAfterCleanup: AppNavState = {
      ...settingsBefore,
      cinemaSelection: { kind: 'period' },
      areaFilter: null,
    };
    expect(areNavStatesEqual(settingsBefore, settingsAfterCleanup)).toBe(false);
    expect(areVisibleNavStatesEqual(settingsBefore, settingsAfterCleanup)).toBe(true);
  });

  it('localizes OpenFreeMap vector styles to Japanese and avoids tile.openstreetmap.org in fallback styles', () => {
    const mockStyle = {
      version: 8,
      sources: { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#111111' } },
        { id: 'water', type: 'fill', source: 'openmaptiles', paint: { 'fill-color': '#222222' } },
        {
          id: 'label_city',
          type: 'symbol',
          source: 'openmaptiles',
          layout: { 'text-field': ['coalesce', ['get', 'name_en'], ['get', 'name']] },
        },
        {
          id: 'highway_shield_motorway',
          type: 'symbol',
          source: 'openmaptiles',
          layout: { 'text-field': ['get', 'ref'] },
        },
      ],
    };

    const darkLocalized = customizeOpenFreeMapStyle(
      mockStyle as unknown as Parameters<typeof customizeOpenFreeMapStyle>[0],
      'dark'
    );
    const layers = darkLocalized.layers;
    const bgLayer = layers.find((l) => l.id === 'background');
    const waterLayer = layers.find((l) => l.id === 'water');
    const cityLayer = layers.find((l) => l.id === 'label_city');
    const shieldLayer = layers.find((l) => l.id === 'highway_shield_motorway');

    expect((bgLayer as { paint?: Record<string, unknown> })?.paint?.['background-color']).toBe(
      '#162338'
    );
    expect((waterLayer as { paint?: Record<string, unknown> })?.paint?.['fill-color']).toBe(
      '#050c18'
    );
    expect(
      (cityLayer as { layout?: Record<string, unknown> })?.layout?.['text-field']
    ).toEqual(['coalesce', ['get', 'name:ja'], ['get', 'name:nonlatin'], ['get', 'name']]);
    // Highway route shield (`ref`) is untouched
    expect(
      (shieldLayer as { layout?: Record<string, unknown> })?.layout?.['text-field']
    ).toEqual(['get', 'ref']);

    // Verify zero tile.openstreetmap.org in any fallback style and GSI tiles used for light/detail
    for (const theme of ['dark', 'light', 'detail'] as const) {
      for (const variant of ['cinema', 'overview'] as const) {
        const serialized = JSON.stringify(buildMapBaseStyle(theme, variant));
        expect(serialized).not.toContain('tile.openstreetmap.org');
        if (theme !== 'dark') {
          expect(serialized).toContain('cyberjapandata.gsi.go.jp');
        }
      }
    }
  });

  it('caps persistent trajectory callouts to top 7 ranked by distance and stay duration', () => {
    const home = { lat: 35.6612, lng: 139.6982 }; // Shibuya
    const candidates = [
      { code: 's1', center: { lat: 35.45, lng: 139.63 }, isOvernight: false, durationMin: 140 }, // ~25km, 2.3h
      { code: 's2', center: { lat: 35.32, lng: 139.55 }, isOvernight: false, durationMin: 150 }, // ~40km, 2.5h
      { code: 's3', center: { lat: 35.23, lng: 139.1 }, isOvernight: false, durationMin: 180 }, // ~73km, 3h
      { code: 's4', center: { lat: 36.75, lng: 139.6 }, isOvernight: true, durationMin: 720 }, // ~121km, 12h
      { code: 's5', center: { lat: 35.01, lng: 135.76 }, isOvernight: true, durationMin: 960 }, // ~365km, 16h
      { code: 's6', center: { lat: 43.06, lng: 141.35 }, isOvernight: true, durationMin: 1200 }, // ~830km, 20h
      { code: 's7', center: { lat: 26.21, lng: 127.68 }, isOvernight: true, durationMin: 1440 }, // ~1550km, 24h
      { code: 's8', center: { lat: 33.59, lng: 130.4 }, isOvernight: true, durationMin: 840 }, // ~880km, 14h
      { code: 's9', center: { lat: 38.26, lng: 140.87 }, isOvernight: true, durationMin: 660 }, // ~305km, 11h
      { code: 's10', center: { lat: 36.56, lng: 136.65 }, isOvernight: true, durationMin: 780 }, // ~290km, 13h
      { code: 's11', center: { lat: 35.69, lng: 139.77 }, isOvernight: false, durationMin: 130 }, // ~7km, 2.2h
      { code: 's12', center: { lat: 35.8, lng: 139.5 }, isOvernight: false, durationMin: 125 }, // ~23km, 2.1h
    ];

    const selected = selectPersistentCinemaStopCodes(candidates, home, MAX_PERSISTENT_CINEMA_STOPS);
    expect(selected.size).toBe(MAX_PERSISTENT_CINEMA_STOPS);
    expect(MAX_PERSISTENT_CINEMA_STOPS).toBe(7);
    // Far & long-stay destinations must be in top 7
    expect(selected.has('s7')).toBe(true); // Okinawa
    expect(selected.has('s6')).toBe(true); // Sapporo
    expect(selected.has('s8')).toBe(true); // Fukuoka
    expect(selected.has('s5')).toBe(true); // Kyoto
    expect(selected.has('s10')).toBe(true); // Kanazawa
    expect(selected.has('s9')).toBe(true); // Sendai
    expect(selected.has('s4')).toBe(true); // Nikko
    // Close short-stay stops must be excluded from top 7
    expect(selected.has('s11')).toBe(false);
    expect(selected.has('s12')).toBe(false);
    expect(selected.has('s1')).toBe(false);
  });

  it('aligns Summary total distance, Outing TimeSeries, and Trajectory Animation distance 100% and honors cinema hidden locations', () => {
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    const home = detectHomeBase(parsed);
    const all10 = detectAllTrips(parsed, home, 10, {});
    const trips2025 = all10.filter((t) => t.startDate.startsWith('2025'));
    expect(trips2025.length).toBeGreaterThan(0);

    // 1. Single outing distance matches trip.totalMoveDistanceKm even with 5km home privacy mask
    const single = trips2025[0];
    const singleTrack = buildOutingRouteTrack(single, home, 5);
    expect(singleTrack.totalLengthKm).toBeCloseTo(single.totalMoveDistanceKm, 4);
    expect(sampleCinemaFrame(singleTrack, 1).traveledKm).toBeCloseTo(single.totalMoveDistanceKm, 4);

    // 2. Period track distance matches sum(trips.totalMoveDistanceKm) & buildOutingTimeSeries total
    const expectedSumKm = trips2025.reduce((s, t) => s + t.totalMoveDistanceKm, 0);
    const periodTrack = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡', 5)!;
    expect(periodTrack.totalLengthKm).toBeCloseTo(expectedSumKm, 4);
    expect(sampleCinemaFrame(periodTrack, 1).traveledKm).toBeCloseTo(expectedSumKm, 4);

    // Persistent stop cap <= 7 on full-year period track
    const persistentStops = periodTrack.stops.filter((s) => s.isPersistent);
    expect(persistentStops.length).toBeLessThanOrEqual(MAX_PERSISTENT_CINEMA_STOPS);
    const endFrame = sampleCinemaFrame(periodTrack, 1);
    const visibleAtEnd = endFrame.stopStates.filter((s) => s.visibilityAlpha > 0.01);
    expect(visibleAtEnd.length).toBe(persistentStops.length);

    const outingTs = buildOutingTimeSeries(
      trips2025,
      { mode: 'year', year: 2025, month: 1 },
      parsed.availableYears
    );
    const tsSumKm = outingTs.reduce((s, b) => s + b.totalDistanceKm, 0);
    expect(tsSumKm).toBeCloseTo(expectedSumKm, 4);

    // 3. Cinema hidden locations filter out both municipality targets and spot targets without breaking distance alignment
    const targetStop = periodTrack.stops[0];
    expect(targetStop).toBeDefined();
    const targetMuniCode = targetStop.municipalityCode ?? targetStop.code;
    const hiddenByMuni = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡', 5, [
      { id: `muni:${targetMuniCode}`, kind: 'municipality', code: targetMuniCode, label: targetStop.fullLabel },
    ])!;
    expect(
      hiddenByMuni.stops.some((s) => s.code === targetStop.code || s.municipalityCode === targetMuniCode)
    ).toBe(false);
    expect(hiddenByMuni.totalLengthKm).toBeCloseTo(expectedSumKm, 4);

    const hiddenBySpot = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡', 5, [
      {
        id: `spot:${targetStop.center.lat.toFixed(4)},${targetStop.center.lng.toFixed(4)}`,
        kind: 'spot',
        label: targetStop.fullLabel,
        lat: targetStop.center.lat,
        lng: targetStop.center.lng,
        radiusKm: 0.5,
      },
    ])!;
    expect(hiddenBySpot.stops.some((s) => s.code === targetStop.code)).toBe(false);

    // Same-named spot hidden even when the saved coordinates are far from the stop center
    if (targetStop.primaryPlaceName) {
      const hiddenByName = buildPeriodOutingTrack(trips2025, home, '2025年のおでかけ軌跡', 5, [
        {
          id: 'spot:far',
          kind: 'spot',
          label: `${targetStop.primaryPlaceName}（${targetStop.fullLabel}）`,
          lat: 0,
          lng: 0,
          radiusKm: 0.5,
        },
      ])!;
      expect(hiddenByName.stops.some((s) => s.primaryPlaceName === targetStop.primaryPlaceName)).toBe(
        false
      );
    }

    // 4. Label-free Pinned Spots builder preserves all stayed spots outside home mask
    const pinned = buildPinnedSpotsFromTrips(trips2025, home, 5);
    expect(pinned.length).toBeGreaterThan(0);
    expect(pinned.every((p) => p.stays.length > 0)).toBe(true);
  });

  it('evaluates outing distances against period-scoped home locations when the user moved mid-timeline', () => {
    const tokyoHome = {
      id: 'home-tokyo',
      lat: 35.6812,
      lng: 139.7671,
      areaLabel: '東京都 千代田区',
      source: '手動設定',
      endDate: '2025-05-31',
    };
    const osakaHome = {
      id: 'home-osaka',
      lat: 34.7024,
      lng: 135.4959,
      areaLabel: '大阪府 大阪市北区',
      source: '手動設定',
      startDate: '2025-06-01',
    };
    const homeHistory = [tokyoHome, osakaHome];

    expect(resolveHomeBaseForDate('2025-03-10', null, homeHistory)?.areaLabel).toBe('東京都 千代田区');
    expect(resolveHomeBaseForDate('2025-07-10', null, homeHistory)?.areaLabel).toBe('大阪府 大阪市北区');

    const parsed = parseTimelineFiles([
      {
        name: 'move_test.json',
        data: {
          semanticSegments: [
            // March: living in Tokyo, staying near Tokyo -> NOT an outing
            {
              startTime: '2025-03-10T10:00:00+09:00',
              endTime: '2025-03-10T13:00:00+09:00',
              visit: {
                topCandidate: {
                  semanticType: 'UNKNOWN',
                  placeLocation: { latLng: '35.6820°, 139.7680°' },
                },
              },
            },
            // March: living in Tokyo, visiting Osaka -> IS an outing
            {
              startTime: '2025-03-20T10:00:00+09:00',
              endTime: '2025-03-20T16:00:00+09:00',
              visit: {
                topCandidate: {
                  semanticType: 'UNKNOWN',
                  placeLocation: { latLng: '34.7024°, 135.4959°' },
                },
              },
            },
            // July: moved to Osaka, staying near Osaka -> NOT an outing
            {
              startTime: '2025-07-10T10:00:00+09:00',
              endTime: '2025-07-10T15:00:00+09:00',
              visit: {
                topCandidate: {
                  semanticType: 'UNKNOWN',
                  placeLocation: { latLng: '34.7030°, 135.4960°' },
                },
              },
            },
            // July: moved to Osaka, visiting Tokyo -> IS an outing
            {
              startTime: '2025-07-20T10:00:00+09:00',
              endTime: '2025-07-20T16:00:00+09:00',
              visit: {
                topCandidate: {
                  semanticType: 'UNKNOWN',
                  placeLocation: { latLng: '35.6812°, 139.7671°' },
                },
              },
            },
          ],
        },
      },
    ]);

    const trips = detectAllTrips(parsed, null, 10, {}, [], [], { homeHistory });
    expect(trips.map((t) => t.startDate)).toEqual(['2025-07-20', '2025-03-20']);
  });

  it('appends Japanese weekdays to formatted dates and date ranges', () => {
    // 2025-01-01 is Wednesday (水), 2025-01-03 is Friday (金)
    expect(formatDateJP('2025-01-01')).toBe('2025年1月1日(水)');
    expect(formatDateRangeJP('2025-01-01', '2025-01-03')).toBe('2025年1月1日(水)〜3日(金)');
  });
});


