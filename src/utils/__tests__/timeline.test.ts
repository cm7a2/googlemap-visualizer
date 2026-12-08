import { describe, expect, it } from 'vitest';
import { TRANSPORT_META } from '../../types/timeline';
import {
  computeTimelineAnalytics,
  detectAllTrips,
  detectHomeBase,
} from '../analytics';
import { lookupOfflineArea, parseLatLng } from '../geo';
import { isSafeToQueryOsm, pickBestOsmCandidate } from '../overpass';
import { buildSampleTimelineJson } from '../sampleData';
import { parseTimelineFiles } from '../timelineParser';

describe('geo utilities', () => {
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

  it('resolves domestic Japanese and international coordinates offline', () => {
    const kyoto = lookupOfflineArea(35.0116, 135.7681);
    expect(kyoto.prefecture).toBe('京都府');
    expect(kyoto.isDomestic).toBe(true);

    const seoul = lookupOfflineArea(37.5636, 126.9826);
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
          hierarchyLevel: '1', // nested visit should be skipped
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
    expect(parsed.visits[0].localDate).toBe('2025-04-10');
    expect(parsed.activities).toHaveLength(1);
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
    expect(parsed.activities[0].distanceMeters).toBe(476000);
  });

  it('parses Android Timeline.json sample, filters periods, and detects trips accurately', () => {
    const sample = buildSampleTimelineJson();
    const parsed = parseTimelineFiles([{ name: 'Timeline.json', data: sample }]);
    expect(parsed.formats).toEqual(['android-timeline']);
    expect(parsed.availableYears).toEqual([2026, 2025, 2024]);

    const home = detectHomeBase(parsed);
    expect(home).not.toBeNull();
    expect(home?.areaLabel).toContain('東京都');

    const allTrips = detectAllTrips(parsed, home, 50, {});
    expect(allTrips.length).toBeGreaterThanOrEqual(10);
    expect(allTrips.some((t) => t.prefectures.includes('北海道'))).toBe(true);
    expect(allTrips.some((t) => t.prefectures.includes('沖縄県'))).toBe(true);
    expect(allTrips.some((t) => t.isInternational && t.countries.includes('韓国'))).toBe(true);

    // Filter to 2025年8月 (Okinawa trip)
    const aug2025 = computeTimelineAnalytics(
      parsed,
      { mode: 'month', year: 2025, month: 8 },
      home,
      allTrips,
      {}
    );
    expect(aug2025.trips).toHaveLength(1);
    expect(aug2025.trips[0].prefectures).toContain('沖縄県');
    expect(aug2025.timeSeries).toHaveLength(31);
    expect(aug2025.transportStats.some((s) => s.mode === 'flight')).toBe(true);

    // Filter to 2024年
    const y2024 = computeTimelineAnalytics(
      parsed,
      { mode: 'year', year: 2024, month: 1 },
      home,
      allTrips,
      {}
    );
    expect(y2024.timeSeries).toHaveLength(12);
    expect(y2024.trips.length).toBeGreaterThanOrEqual(3);
  });
});

describe('transport labels and Overpass POI lookup', () => {
  it('uses concise Japanese labels for transport modes', () => {
    expect(TRANSPORT_META.walk.label).toBe('徒歩');
    expect(TRANSPORT_META.train.label).toBe('電車');
    expect(TRANSPORT_META.car.label).toBe('車');
    expect(TRANSPORT_META.ferry.label).toBe('フェリー');
    expect(TRANSPORT_META.ferry.shortLabel).toBe('フェリー');
  });

  it('blocks home, work, and coordinates within 400m of homeBase from external queries', () => {
    const homeBase = { lat: 35.6612, lng: 139.6982 };
    expect(isSafeToQueryOsm({ key: '1', lat: 35.6612, lng: 139.6982, semanticType: 'home' }, homeBase)).toBe(false);
    expect(isSafeToQueryOsm({ key: '2', lat: 35.6812, lng: 139.7654, semanticType: 'work' }, homeBase)).toBe(false);
    // ~100m away from homeBase should still be excluded
    expect(isSafeToQueryOsm({ key: '3', lat: 35.6620, lng: 139.6985, semanticType: 'other' }, homeBase)).toBe(false);
    // Far away highway PA should be allowed
    expect(isSafeToQueryOsm({ key: '4', lat: 35.4621, lng: 139.3865, semanticType: 'other' }, homeBase)).toBe(true);
  });

  it('prioritizes highway PA/SA facilities over motorways and toilets in Overpass results', () => {
    const target = { lat: 35.4621, lng: 139.3865 };
    const picked = pickBestOsmCandidate(target, [
      {
        type: 'way',
        id: 1,
        center: { lat: 35.4621, lon: 139.3865 },
        tags: { highway: 'motorway', name: '東名高速道路' },
      },
      {
        type: 'node',
        id: 2,
        lat: 35.4621,
        lon: 139.3865,
        tags: { amenity: 'toilets', name: 'トイレ' },
      },
      {
        type: 'way',
        id: 3,
        center: { lat: 35.4632, lon: 139.3872 },
        tags: { highway: 'services', name: 'Ebina SA', 'name:ja': '海老名サービスエリア（下り）' },
      },
      {
        type: 'node',
        id: 4,
        lat: 35.4622,
        lon: 139.3866,
        tags: { shop: 'convenience', name: 'ファミリーマート' },
      },
    ]);
    expect(picked).toBe('海老名サービスエリア（下り）');
  });
});

