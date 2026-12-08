import { describe, expect, it } from 'vitest';
import { OUTING_THRESHOLDS_KM, TRANSPORT_META } from '../../types/timeline';
import {
  aggregateMunicipalities,
  aggregateOutingAreas,
  computeTimelineAnalytics,
  detectAllTrips,
  detectHomeBase,
} from '../analytics';
import { parseLatLng } from '../geo';
import { lookupMunicipality } from '../municipalityLookup';
import {
  buildDistanceCircleGeoJson,
  buildOutingRouteTrack,
  buildPeriodOutingTrack,
  sampleCinemaFrame,
  sampleTrackAtProgress,
  smoothPolylineCatmullRom,
} from '../routeAnimation';
import { buildSampleTimelineJson } from '../sampleData';
import { parseTimelineFiles } from '../timelineParser';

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
    expect([...OUTING_THRESHOLDS_KM]).toEqual([10, 30, 50, 100]);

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
});
