/**
 * Generates a realistic Android Timeline.json structure spanning 2024–2026
 * with daily Tokyo commuting, weekend outings, and domestic/international trips
 * so users can immediately explore all features locally before loading their own file.
 */
export function buildSampleTimelineJson(): Record<string, unknown> {
  const segments: Array<Record<string, unknown>> = [];

  const fmtCoord = (lat: number, lng: number) => `${lat.toFixed(6)}°, ${lng.toFixed(6)}°`;

  const addVisit = (
    startIso: string,
    endIso: string,
    lat: number,
    lng: number,
    placeId: string,
    semanticType = 'UNKNOWN',
    placeName?: string
  ) => {
    segments.push({
      startTime: startIso,
      endTime: endIso,
      startTimeTimezoneUtcOffsetMinutes: 540,
      endTimeTimezoneUtcOffsetMinutes: 540,
      visit: {
        hierarchyLevel: 0,
        probability: 0.94,
        topCandidate: {
          placeId,
          ...(placeName ? { name: placeName } : {}),
          semanticType,
          probability: 0.92,
          placeLocation: { latLng: fmtCoord(lat, lng) },
        },
      },
    });
  };

  const addActivity = (
    startIso: string,
    endIso: string,
    startLat: number,
    startLng: number,
    endLat: number,
    endLng: number,
    type: string,
    distanceMeters: number
  ) => {
    segments.push({
      startTime: startIso,
      endTime: endIso,
      startTimeTimezoneUtcOffsetMinutes: 540,
      endTimeTimezoneUtcOffsetMinutes: 540,
      activity: {
        start: { latLng: fmtCoord(startLat, startLng) },
        end: { latLng: fmtCoord(endLat, endLng) },
        distanceMeters,
        probability: 0.91,
        topCandidate: { type, probability: 0.9 },
      },
    });
  };

  const addPath = (
    startIso: string,
    endIso: string,
    points: Array<{ lat: number; lng: number; time: string }>
  ) => {
    segments.push({
      startTime: startIso,
      endTime: endIso,
      startTimeTimezoneUtcOffsetMinutes: 540,
      endTimeTimezoneUtcOffsetMinutes: 540,
      timelinePath: points.map((p) => ({
        point: fmtCoord(p.lat, p.lng),
        time: p.time,
      })),
    });
  };

  const addTripMemory = (
    startIso: string,
    endIso: string,
    distanceFromOriginKms: number,
    placeIds: string[]
  ) => {
    segments.push({
      startTime: startIso,
      endTime: endIso,
      timelineMemory: {
        trip: {
          distanceFromOriginKms,
          destinations: placeIds.map((pid) => ({ identifier: { placeId: pid } })),
        },
      },
    });
  };

  // Core daily locations (Tokyo)
  const HOME = { lat: 35.6612, lng: 139.6982, id: 'ChIJ_sample_home_shibuya' };
  const WORK = { lat: 35.6812, lng: 139.7654, id: 'ChIJ_sample_work_marunouchi' };
  const GYM = { lat: 35.6585, lng: 139.7042, id: 'ChIJ_sample_gym_shibuya', name: '渋谷フィットネスジム' };
  const CAFE = { lat: 35.6438, lng: 139.6991, id: 'ChIJ_sample_cafe_nakameguro', name: '中目黒ロースタリーカフェ' };
  const PARK = { lat: 35.6717, lng: 139.6949, id: 'ChIJ_sample_yoyogi_park', name: '代々木公園' };
  const YOKOHAMA = { lat: 35.4547, lng: 139.6326, id: 'ChIJ_sample_yokohama', name: '横浜みなとみらい' };
  const KAMAKURA = { lat: 35.3193, lng: 139.5501, id: 'ChIJ_sample_kamakura', name: '鎌倉・小町通り' };
  const KICHIJOJI = { lat: 35.7029, lng: 139.5797, id: 'ChIJ_sample_kichijoji', name: '吉祥寺・井の頭恩賜公園' };
  const HANEDA = { lat: 35.5494, lng: 139.7798, id: 'ChIJ_sample_haneda' };

  // Trip dates set to avoid overlapping daily commute generation
  const tripDates = new Set<string>([
    // 2024 trips
    '2024-05-03', '2024-05-04', '2024-05-05', // Kyoto & Osaka
    '2024-08-12', '2024-08-13', '2024-08-14', '2024-08-15', // Hokkaido (Sapporo & Otaru)
    '2024-11-02', '2024-11-03', // Hakone drive
    // 2025 trips
    '2025-02-22', '2025-02-23', '2025-02-24', // Fukuoka
    '2025-05-03', '2025-05-04', // Karuizawa
    '2025-08-09', '2025-08-10', '2025-08-11', '2025-08-12', // Okinawa
    '2025-11-22', '2025-11-23', '2025-11-24', // Kanazawa
    // 2026 trips
    '2026-03-20', '2026-03-21', '2026-03-22', // Seoul (Overseas)
    '2026-05-03', '2026-05-04', // Nikko
    '2026-08-14', '2026-08-15', '2026-08-16', // Kyoto & Nara
    '2026-10-10', '2026-10-11', // Atami & Izu
  ]);

  // Generate representative daily routines across 2024-04 to 2026-11
  const pad = (n: number) => String(n).padStart(2, '0');
  const startDay = new Date(Date.UTC(2024, 3, 1)); // 2024-04-01
  const endDay = new Date(Date.UTC(2026, 10, 28)); // 2026-11-28

  let dayIdx = 0;
  for (let d = new Date(startDay); d <= endDay; d.setUTCDate(d.getUTCDate() + 1)) {
    dayIdx++;
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const ymd = `${y}-${pad(m)}-${pad(day)}`;
    if (tripDates.has(ymd)) continue;

    // Sample 3-4 days per week for crisp performance while keeping realistic monthly totals
    if (dayIdx % 2 !== 0 && d.getUTCDay() !== 6) continue;

    const dow = d.getUTCDay();
    if (dow >= 1 && dow <= 5) {
      // Weekday: Home -> Walk + Train -> Work -> Gym/Cafe -> Home
      addVisit(`${ymd}T00:00:00+09:00`, `${ymd}T08:10:00+09:00`, HOME.lat, HOME.lng, HOME.id, 'HOME');
      addActivity(`${ymd}T08:10:00+09:00`, `${ymd}T08:22:00+09:00`, HOME.lat, HOME.lng, 35.6580, 139.7016, 'WALKING', 920);
      addActivity(`${ymd}T08:22:00+09:00`, `${ymd}T08:48:00+09:00`, 35.6580, 139.7016, WORK.lat, WORK.lng, 'IN_SUBWAY', 7400);
      addVisit(`${ymd}T08:48:00+09:00`, `${ymd}T18:30:00+09:00`, WORK.lat, WORK.lng, WORK.id, 'WORK');
      addActivity(`${ymd}T18:30:00+09:00`, `${ymd}T18:55:00+09:00`, WORK.lat, WORK.lng, 35.6580, 139.7016, 'IN_SUBWAY', 7400);

      if (dayIdx % 4 === 0) {
        addActivity(`${ymd}T18:55:00+09:00`, `${ymd}T19:05:00+09:00`, 35.6580, 139.7016, GYM.lat, GYM.lng, 'WALKING', 680);
        addVisit(`${ymd}T19:05:00+09:00`, `${ymd}T20:15:00+09:00`, GYM.lat, GYM.lng, GYM.id, 'UNKNOWN', GYM.name);
        addActivity(`${ymd}T20:15:00+09:00`, `${ymd}T20:28:00+09:00`, GYM.lat, GYM.lng, HOME.lat, HOME.lng, 'WALKING', 950);
        addVisit(`${ymd}T20:28:00+09:00`, `${ymd}T23:55:00+09:00`, HOME.lat, HOME.lng, HOME.id, 'HOME');
      } else {
        addActivity(`${ymd}T18:55:00+09:00`, `${ymd}T19:08:00+09:00`, 35.6580, 139.7016, HOME.lat, HOME.lng, 'WALKING', 980);
        addVisit(`${ymd}T19:08:00+09:00`, `${ymd}T23:55:00+09:00`, HOME.lat, HOME.lng, HOME.id, 'HOME');
      }
    } else {
      // Weekend local outing
      addVisit(`${ymd}T00:00:00+09:00`, `${ymd}T10:15:00+09:00`, HOME.lat, HOME.lng, HOME.id, 'HOME');
      const pick = dayIdx % 4;
      if (pick === 0) {
        // Cycling to Yoyogi Park & Nakameguro Cafe
        addActivity(`${ymd}T10:15:00+09:00`, `${ymd}T10:35:00+09:00`, HOME.lat, HOME.lng, PARK.lat, PARK.lng, 'CYCLING', 3400);
        addVisit(`${ymd}T10:35:00+09:00`, `${ymd}T12:15:00+09:00`, PARK.lat, PARK.lng, PARK.id, 'UNKNOWN', PARK.name);
        addActivity(`${ymd}T12:15:00+09:00`, `${ymd}T12:40:00+09:00`, PARK.lat, PARK.lng, CAFE.lat, CAFE.lng, 'CYCLING', 4200);
        addVisit(`${ymd}T12:40:00+09:00`, `${ymd}T14:30:00+09:00`, CAFE.lat, CAFE.lng, CAFE.id, 'UNKNOWN', CAFE.name);
        addActivity(`${ymd}T14:30:00+09:00`, `${ymd}T14:55:00+09:00`, CAFE.lat, CAFE.lng, HOME.lat, HOME.lng, 'WALKING', 2400);
      } else if (pick === 1) {
        // Train to Yokohama
        addActivity(`${ymd}T10:15:00+09:00`, `${ymd}T11:05:00+09:00`, HOME.lat, HOME.lng, YOKOHAMA.lat, YOKOHAMA.lng, 'IN_TRAIN', 28500);
        addVisit(`${ymd}T11:05:00+09:00`, `${ymd}T16:20:00+09:00`, YOKOHAMA.lat, YOKOHAMA.lng, YOKOHAMA.id, 'UNKNOWN', YOKOHAMA.name);
        addActivity(`${ymd}T16:20:00+09:00`, `${ymd}T17:10:00+09:00`, YOKOHAMA.lat, YOKOHAMA.lng, HOME.lat, HOME.lng, 'IN_TRAIN', 28500);
      } else if (pick === 2) {
        // Car drive to Kamakura
        addActivity(`${ymd}T10:15:00+09:00`, `${ymd}T11:35:00+09:00`, HOME.lat, HOME.lng, KAMAKURA.lat, KAMAKURA.lng, 'IN_PASSENGER_VEHICLE', 49000);
        addVisit(`${ymd}T11:35:00+09:00`, `${ymd}T16:40:00+09:00`, KAMAKURA.lat, KAMAKURA.lng, KAMAKURA.id, 'UNKNOWN', KAMAKURA.name);
        addActivity(`${ymd}T16:40:00+09:00`, `${ymd}T18:10:00+09:00`, KAMAKURA.lat, KAMAKURA.lng, HOME.lat, HOME.lng, 'IN_PASSENGER_VEHICLE', 49500);
      } else {
        // Bus + Walk to Kichijoji
        addActivity(`${ymd}T10:15:00+09:00`, `${ymd}T10:55:00+09:00`, HOME.lat, HOME.lng, KICHIJOJI.lat, KICHIJOJI.lng, 'IN_BUS', 13200);
        addVisit(`${ymd}T10:55:00+09:00`, `${ymd}T15:30:00+09:00`, KICHIJOJI.lat, KICHIJOJI.lng, KICHIJOJI.id, 'UNKNOWN', KICHIJOJI.name);
        addActivity(`${ymd}T15:30:00+09:00`, `${ymd}T16:05:00+09:00`, KICHIJOJI.lat, KICHIJOJI.lng, HOME.lat, HOME.lng, 'IN_TRAIN', 13500);
      }
      addVisit(`${ymd}T18:30:00+09:00`, `${ymd}T23:55:00+09:00`, HOME.lat, HOME.lng, HOME.id, 'HOME');
    }
  }

  // --- TRIPS ---

  // 1. 2024-05 GW: Kyoto & Osaka (Shinkansen)
  addActivity('2024-05-03T07:30:00+09:00', '2024-05-03T10:00:00+09:00', WORK.lat, WORK.lng, 34.9858, 135.7588, 'IN_TRAIN', 476000);
  addVisit('2024-05-03T10:15:00+09:00', '2024-05-03T13:30:00+09:00', 34.9949, 135.7850, 'ChIJ_sample_kiyomizu', 'UNKNOWN', '清水寺');
  addActivity('2024-05-03T13:30:00+09:00', '2024-05-03T14:10:00+09:00', 34.9949, 135.7850, 35.0037, 135.7785, 'WALKING', 3200);
  addVisit('2024-05-03T14:10:00+09:00', '2024-05-04T09:00:00+09:00', 35.0085, 135.7681, 'ChIJ_sample_kyoto_hotel', 'UNKNOWN', '京都・四条河原町ホテル');
  addActivity('2024-05-04T09:00:00+09:00', '2024-05-04T09:45:00+09:00', 35.0085, 135.7681, 35.0170, 135.6713, 'IN_TRAIN', 11200);
  addVisit('2024-05-04T09:45:00+09:00', '2024-05-04T14:00:00+09:00', 35.0170, 135.6713, 'ChIJ_sample_arashiyama', 'UNKNOWN', '嵐山・渡月橋');
  addActivity('2024-05-04T14:00:00+09:00', '2024-05-04T15:15:00+09:00', 35.0170, 135.6713, 34.6687, 135.5013, 'IN_TRAIN', 52000);
  addVisit('2024-05-04T15:15:00+09:00', '2024-05-05T11:30:00+09:00', 34.6687, 135.5013, 'ChIJ_sample_osaka_namba', 'UNKNOWN', '道頓堀・難波');
  addVisit('2024-05-05T12:00:00+09:00', '2024-05-05T15:00:00+09:00', 34.6873, 135.5262, 'ChIJ_sample_osaka_castle', 'UNKNOWN', '大阪城公園');
  addActivity('2024-05-05T15:30:00+09:00', '2024-05-05T18:10:00+09:00', 34.7335, 135.5003, WORK.lat, WORK.lng, 'IN_TRAIN', 515000);
  addPath('2024-05-03T07:30:00+09:00', '2024-05-03T10:00:00+09:00', [
    { lat: 35.6812, lng: 139.7671, time: '2024-05-03T07:30:00+09:00' },
    { lat: 35.5074, lng: 139.6176, time: '2024-05-03T07:50:00+09:00' },
    { lat: 35.1709, lng: 136.8815, time: '2024-05-03T09:15:00+09:00' },
    { lat: 34.9858, lng: 135.7588, time: '2024-05-03T10:00:00+09:00' },
  ]);
  addTripMemory('2024-05-03T07:30:00+09:00', '2024-05-05T18:10:00+09:00', 405, ['ChIJ_sample_kyoto_hotel', 'ChIJ_sample_osaka_namba']);

  // 2. 2024-08 Summer: Hokkaido (Sapporo & Otaru, Flight)
  addActivity('2024-08-12T08:00:00+09:00', '2024-08-12T08:40:00+09:00', HOME.lat, HOME.lng, HANEDA.lat, HANEDA.lng, 'IN_TRAIN', 21000);
  addActivity('2024-08-12T09:30:00+09:00', '2024-08-12T11:05:00+09:00', HANEDA.lat, HANEDA.lng, 42.7752, 141.6923, 'FLYING', 820000);
  addActivity('2024-08-12T11:30:00+09:00', '2024-08-12T12:15:00+09:00', 42.7752, 141.6923, 43.0687, 141.3508, 'IN_TRAIN', 46000);
  addVisit('2024-08-12T12:20:00+09:00', '2024-08-13T09:30:00+09:00', 43.0598, 141.3536, 'ChIJ_sample_sapporo_odori', 'UNKNOWN', '札幌・大通公園');
  addActivity('2024-08-13T09:30:00+09:00', '2024-08-13T10:25:00+09:00', 43.0598, 141.3536, 43.1977, 140.9937, 'IN_PASSENGER_VEHICLE', 39000);
  addVisit('2024-08-13T10:25:00+09:00', '2024-08-13T16:30:00+09:00', 43.1995, 141.0018, 'ChIJ_sample_otaru_canal', 'UNKNOWN', '小樽運河');
  addActivity('2024-08-13T16:30:00+09:00', '2024-08-13T17:20:00+09:00', 43.1995, 141.0018, 43.0598, 141.3536, 'IN_PASSENGER_VEHICLE', 39000);
  addVisit('2024-08-13T17:20:00+09:00', '2024-08-15T12:00:00+09:00', 43.0554, 141.3533, 'ChIJ_sample_sapporo_susukino', 'UNKNOWN', '札幌・すすきの');
  addActivity('2024-08-15T14:30:00+09:00', '2024-08-15T16:10:00+09:00', 42.7752, 141.6923, HANEDA.lat, HANEDA.lng, 'FLYING', 820000);
  addTripMemory('2024-08-12T08:00:00+09:00', '2024-08-15T17:00:00+09:00', 831, ['ChIJ_sample_sapporo_odori', 'ChIJ_sample_otaru_canal']);

  // 3. 2024-11 Autumn: Hakone Drive
  addActivity('2024-11-02T08:30:00+09:00', '2024-11-02T10:30:00+09:00', HOME.lat, HOME.lng, 35.2324, 139.1069, 'IN_PASSENGER_VEHICLE', 89000);
  addVisit('2024-11-02T10:30:00+09:00', '2024-11-02T15:00:00+09:00', 35.2442, 139.0196, 'ChIJ_sample_owakudani', 'UNKNOWN', '大涌谷');
  addActivity('2024-11-02T15:00:00+09:00', '2024-11-02T15:40:00+09:00', 35.2442, 139.0196, 35.2043, 139.0252, 'IN_FERRY', 6800);
  addVisit('2024-11-02T15:40:00+09:00', '2024-11-03T11:00:00+09:00', 35.2330, 139.1030, 'ChIJ_sample_hakone_ryokan', 'UNKNOWN', '箱根湯本温泉');
  addActivity('2024-11-03T11:30:00+09:00', '2024-11-03T13:45:00+09:00', 35.2330, 139.1030, HOME.lat, HOME.lng, 'IN_PASSENGER_VEHICLE', 91000);

  // 4. 2025-02 Winter: Fukuoka (Flight)
  addActivity('2025-02-22T09:00:00+09:00', '2025-02-22T10:55:00+09:00', HANEDA.lat, HANEDA.lng, 33.5859, 130.4507, 'FLYING', 882000);
  addVisit('2025-02-22T11:30:00+09:00', '2025-02-23T10:00:00+09:00', 33.5904, 130.4017, 'ChIJ_sample_fukuoka_tenjin', 'UNKNOWN', '福岡・天神');
  addActivity('2025-02-23T10:00:00+09:00', '2025-02-23T10:45:00+09:00', 33.5904, 130.4017, 33.5215, 130.5349, 'IN_TRAIN', 17500);
  addVisit('2025-02-23T10:45:00+09:00', '2025-02-23T14:30:00+09:00', 33.5215, 130.5349, 'ChIJ_sample_dazaifu', 'UNKNOWN', '太宰府天満宮');
  addVisit('2025-02-23T15:30:00+09:00', '2025-02-24T13:00:00+09:00', 33.5898, 130.4207, 'ChIJ_sample_hakata', 'UNKNOWN', '博多駅周辺');
  addActivity('2025-02-24T15:00:00+09:00', '2025-02-24T16:40:00+09:00', 33.5859, 130.4507, HANEDA.lat, HANEDA.lng, 'FLYING', 882000);

  // 5. 2025-05 GW: Karuizawa (Shinkansen + Cycling)
  addActivity('2025-05-03T08:15:00+09:00', '2025-05-03T09:30:00+09:00', WORK.lat, WORK.lng, 36.3426, 138.6350, 'IN_TRAIN', 148000);
  addActivity('2025-05-03T10:00:00+09:00', '2025-05-03T11:00:00+09:00', 36.3426, 138.6350, 36.3578, 138.6345, 'CYCLING', 11500);
  addVisit('2025-05-03T11:00:00+09:00', '2025-05-04T14:30:00+09:00', 36.3578, 138.6345, 'ChIJ_sample_karuizawa', 'UNKNOWN', '旧軽井沢銀座');
  addActivity('2025-05-04T15:30:00+09:00', '2025-05-04T16:45:00+09:00', 36.3426, 138.6350, WORK.lat, WORK.lng, 'IN_TRAIN', 148000);

  // 6. 2025-08 Summer: Okinawa (Naha & Onna Village, Flight + Rental Car)
  addActivity('2025-08-09T08:30:00+09:00', '2025-08-09T11:15:00+09:00', HANEDA.lat, HANEDA.lng, 26.2048, 127.6458, 'FLYING', 1554000);
  addVisit('2025-08-09T12:00:00+09:00', '2025-08-09T16:30:00+09:00', 26.2145, 127.6845, 'ChIJ_sample_naha_kokusai', 'UNKNOWN', '那覇・国際通り');
  addActivity('2025-08-09T16:30:00+09:00', '2025-08-09T17:45:00+09:00', 26.2145, 127.6845, 26.4979, 127.8534, 'IN_PASSENGER_VEHICLE', 54000);
  addVisit('2025-08-09T17:45:00+09:00', '2025-08-11T10:30:00+09:00', 26.4979, 127.8534, 'ChIJ_sample_onna_resort', 'UNKNOWN', '恩納村ビーチリゾート');
  addActivity('2025-08-11T10:30:00+09:00', '2025-08-11T11:30:00+09:00', 26.4979, 127.8534, 26.6943, 127.8779, 'IN_PASSENGER_VEHICLE', 38000);
  addVisit('2025-08-11T11:30:00+09:00', '2025-08-11T16:00:00+09:00', 26.6943, 127.8779, 'ChIJ_sample_churaumi', 'UNKNOWN', '沖縄美ら海水族館');
  addActivity('2025-08-11T16:00:00+09:00', '2025-08-11T17:40:00+09:00', 26.6943, 127.8779, 26.2124, 127.6809, 'IN_PASSENGER_VEHICLE', 88000);
  addVisit('2025-08-11T17:40:00+09:00', '2025-08-12T13:00:00+09:00', 26.2124, 127.6809, 'ChIJ_sample_naha_hotel', 'UNKNOWN', '那覇市内ホテル');
  addActivity('2025-08-12T15:00:00+09:00', '2025-08-12T17:35:00+09:00', 26.2048, 127.6458, HANEDA.lat, HANEDA.lng, 'FLYING', 1554000);
  addTripMemory('2025-08-09T08:30:00+09:00', '2025-08-12T18:00:00+09:00', 1554, ['ChIJ_sample_naha_kokusai', 'ChIJ_sample_onna_resort']);

  // 7. 2025-11 Autumn: Kanazawa (Hokuriku Shinkansen)
  addActivity('2025-11-22T08:30:00+09:00', '2025-11-22T11:05:00+09:00', WORK.lat, WORK.lng, 36.5781, 136.6478, 'IN_TRAIN', 450000);
  addVisit('2025-11-22T11:30:00+09:00', '2025-11-22T16:00:00+09:00', 36.5621, 136.6626, 'ChIJ_sample_kenrokuen', 'UNKNOWN', '兼六園');
  addActivity('2025-11-22T16:00:00+09:00', '2025-11-22T16:30:00+09:00', 36.5621, 136.6626, 36.5712, 136.6565, 'WALKING', 2600);
  addVisit('2025-11-22T16:30:00+09:00', '2025-11-24T13:30:00+09:00', 36.5712, 136.6565, 'ChIJ_sample_kanazawa_hotel', 'UNKNOWN', '金沢・近江町ホテル');
  addActivity('2025-11-24T14:30:00+09:00', '2025-11-24T17:05:00+09:00', 36.5781, 136.6478, WORK.lat, WORK.lng, 'IN_TRAIN', 450000);

  // 8. 2026-03 Spring: Seoul (International Flight)
  addActivity('2026-03-20T09:15:00+09:00', '2026-03-20T11:45:00+09:00', HANEDA.lat, HANEDA.lng, 37.5587, 126.7945, 'FLYING', 1175000);
  addActivity('2026-03-20T12:20:00+09:00', '2026-03-20T13:05:00+09:00', 37.5587, 126.7945, 37.5636, 126.9826, 'IN_SUBWAY', 22000);
  addVisit('2026-03-20T13:10:00+09:00', '2026-03-21T10:00:00+09:00', 37.5636, 126.9826, 'ChIJ_sample_seoul_myeongdong', 'UNKNOWN', '明洞');
  addActivity('2026-03-21T10:00:00+09:00', '2026-03-21T10:35:00+09:00', 37.5636, 126.9826, 37.5796, 126.9770, 'WALKING', 2800);
  addVisit('2026-03-21T10:35:00+09:00', '2026-03-21T16:00:00+09:00', 37.5796, 126.9770, 'ChIJ_sample_gyeongbokgung', 'UNKNOWN', '景福宮');
  addVisit('2026-03-21T17:00:00+09:00', '2026-03-22T12:30:00+09:00', 37.5445, 127.0560, 'ChIJ_sample_seoul_seongsu', 'UNKNOWN', '聖水洞');
  addActivity('2026-03-22T15:30:00+09:00', '2026-03-22T17:45:00+09:00', 37.5587, 126.7945, HANEDA.lat, HANEDA.lng, 'FLYING', 1175000);
  addTripMemory('2026-03-20T09:15:00+09:00', '2026-03-22T18:00:00+09:00', 1158, ['ChIJ_sample_seoul_myeongdong']);

  // 9. 2026-05 GW: Nikko (Car)
  addActivity('2026-05-03T07:45:00+09:00', '2026-05-03T10:15:00+09:00', HOME.lat, HOME.lng, 36.7581, 139.5988, 'IN_PASSENGER_VEHICLE', 152000);
  addVisit('2026-05-03T10:15:00+09:00', '2026-05-03T15:00:00+09:00', 36.7581, 139.5988, 'ChIJ_sample_nikko_toshogu', 'UNKNOWN', '日光東照宮');
  addVisit('2026-05-03T16:00:00+09:00', '2026-05-04T11:30:00+09:00', 36.7422, 139.4960, 'ChIJ_sample_chuzenji', 'UNKNOWN', '中禅寺湖');
  addActivity('2026-05-04T12:00:00+09:00', '2026-05-04T14:40:00+09:00', 36.7422, 139.4960, HOME.lat, HOME.lng, 'IN_PASSENGER_VEHICLE', 158000);

  // 10. 2026-08 Summer: Kyoto & Nara (Shinkansen)
  addActivity('2026-08-14T08:00:00+09:00', '2026-08-14T10:15:00+09:00', WORK.lat, WORK.lng, 34.9858, 135.7588, 'IN_TRAIN', 476000);
  addVisit('2026-08-14T10:30:00+09:00', '2026-08-15T09:00:00+09:00', 35.0116, 135.7681, 'ChIJ_sample_kyoto_hotel', 'UNKNOWN', '京都・四条河原町ホテル');
  addActivity('2026-08-15T09:00:00+09:00', '2026-08-15T09:50:00+09:00', 35.0116, 135.7681, 34.6851, 135.8430, 'IN_TRAIN', 42000);
  addVisit('2026-08-15T09:50:00+09:00', '2026-08-15T16:00:00+09:00', 34.6851, 135.8430, 'ChIJ_sample_nara_park', 'UNKNOWN', '奈良公園');
  addVisit('2026-08-15T17:00:00+09:00', '2026-08-16T14:00:00+09:00', 35.0116, 135.7681, 'ChIJ_sample_kyoto_hotel', 'UNKNOWN', '京都・四条河原町ホテル');
  addActivity('2026-08-16T14:30:00+09:00', '2026-08-16T16:45:00+09:00', 34.9858, 135.7588, WORK.lat, WORK.lng, 'IN_TRAIN', 476000);

  // 11. 2026-10 Autumn: Atami & Izu (Car)
  addActivity('2026-10-10T09:00:00+09:00', '2026-10-10T11:10:00+09:00', HOME.lat, HOME.lng, 35.0962, 139.0717, 'IN_PASSENGER_VEHICLE', 105000);
  addVisit('2026-10-10T11:10:00+09:00', '2026-10-11T12:00:00+09:00', 35.0962, 139.0717, 'ChIJ_sample_atami', 'UNKNOWN', '熱海温泉');
  addActivity('2026-10-11T12:30:00+09:00', '2026-10-11T14:50:00+09:00', 35.0962, 139.0717, HOME.lat, HOME.lng, 'IN_PASSENGER_VEHICLE', 108000);

  return {
    semanticSegments: segments,
    rawSignals: [],
    userLocationProfile: {
      frequentPlaces: [
        {
          placeId: HOME.id,
          placeLocation: fmtCoord(HOME.lat, HOME.lng),
          label: 'HOME',
        },
        {
          placeId: WORK.id,
          placeLocation: fmtCoord(WORK.lat, WORK.lng),
          label: 'WORK',
        },
      ],
    },
  };
}
