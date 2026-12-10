export interface LatLng {
  lat: number;
  lng: number;
}

export type TransportMode =
  | 'walk'
  | 'train'
  | 'car'
  | 'bus'
  | 'bicycle'
  | 'flight'
  | 'ferry'
  | 'other';

export type SemanticPlaceType =
  | 'home'
  | 'work'
  | 'searched'
  | 'other';

export type SourceFormat =
  | 'android-timeline'
  | 'ios-location-history'
  | 'takeout-semantic'
  | 'takeout-records'
  | 'mixed';

export interface VisitRecord {
  id: string;
  startMs: number;
  endMs: number;
  durationMin: number;
  localDate: string; // YYYY-MM-DD of startTime in local timezone
  endLocalDate: string; // YYYY-MM-DD of endTime in local timezone
  localYear: number;
  localMonth: number; // 1-12
  lat: number;
  lng: number;
  placeId?: string;
  placeName?: string;
  address?: string;
  semanticType: SemanticPlaceType;
  probability?: number;
}

export interface ActivityRecord {
  id: string;
  startMs: number;
  endMs: number;
  durationMin: number;
  localDate: string; // YYYY-MM-DD of startTime
  endLocalDate: string; // YYYY-MM-DD of endTime
  localYear: number;
  localMonth: number; // 1-12
  mode: TransportMode;
  rawMode: string;
  distanceMeters: number;
  start?: LatLng;
  end?: LatLng;
  waypoints?: LatLng[];
  probability?: number;
}

export interface PathPoint {
  lat: number;
  lng: number;
  timeMs: number;
}

export interface PathSegment {
  id: string;
  startMs: number;
  endMs: number;
  localDate: string;
  localYear: number;
  localMonth: number;
  points: PathPoint[];
}

export interface TripMemoryHint {
  startMs: number;
  endMs: number;
  localStartDate: string;
  localEndDate: string;
  distanceFromOriginKms?: number;
  destinationPlaceIds: string[];
}

export interface FrequentPlace {
  placeId?: string;
  lat: number;
  lng: number;
  semanticType: SemanticPlaceType;
}

export interface ParsedTimelineData {
  sourceFiles: string[];
  formats: SourceFormat[];
  visits: VisitRecord[];
  activities: ActivityRecord[];
  paths: PathSegment[];
  tripHints: TripMemoryHint[];
  frequentPlaces: FrequentPlace[];
  minDate: string | null;
  maxDate: string | null;
  availableYears: number[];
  availableMonthsByYear: Record<number, number[]>;
  rawSegmentCount: number;
}

export type PeriodMode = 'all' | 'year' | 'month';

export interface PeriodFilter {
  mode: PeriodMode;
  year: number;
  month: number; // 1-12
}

export interface GeoAreaInfo {
  label: string;
  prefecture: string;
  country: string;
  region: string;
  isDomestic: boolean;
  distanceKm: number;
}

export interface TransportModeStat {
  mode: TransportMode;
  label: string;
  distanceKm: number;
  durationMin: number;
  count: number;
  distanceShare: number;
  durationShare: number;
  avgSpeedKmh: number;
  avgDistanceKm: number;
}

export interface TimeSeriesBucket {
  key: string; // e.g., "2025", "2025-04", "04-12"
  label: string; // e.g., "2025", "4月", "12日"
  totalDistanceKm: number;
  totalDurationMin: number;
  visitCount: number;
  byModeKm: Record<TransportMode, number>;
  drillYear?: number;
  drillMonth?: number;
}

export interface AggregatedPlace {
  id: string;
  placeId?: string;
  lat: number;
  lng: number;
  semanticType: SemanticPlaceType;
  displayName: string;
  areaLabel: string;
  prefecture: string;
  country: string;
  isDomestic: boolean;
  customName?: string;
  osmName?: string;
  visitCount: number;
  totalDurationMin: number;
  firstVisitDate: string;
  lastVisitDate: string;
  distanceFromHomeKm: number | null;
  visits: VisitRecord[];
}

export interface TripDayItem {
  type: 'visit' | 'activity';
  startMs: number;
  endMs: number;
  durationMin: number;
  title: string;
  subtitle?: string;
  placeKey?: string;
  mode?: TransportMode;
  distanceKm?: number;
  lat?: number;
  lng?: number;
}

export interface TripDaySchedule {
  date: string;
  items: TripDayItem[];
}

export const OUTING_THRESHOLDS_KM = [5, 10, 30, 50, 100] as const;
export type OutingThresholdKm = (typeof OUTING_THRESHOLDS_KM)[number];

export type OutingAreaFilter =
  | { kind: 'pref'; value: string }
  | { kind: 'muni'; value: string }
  | { kind: 'place'; value: string; label?: string };

export interface MunicipalityStayWindow {
  startMs: number;
  endMs: number;
  durationMin: number;
  isOvernight: boolean;
  /** Resolved spot/place name when available (manual / Google Places API / JSON) */
  placeName?: string;
}

export interface TripMunicipalitySummary {
  code: string;
  /** Real municipality code when `code` is a per-spot unique stop ID */
  municipalityCode?: string;
  prefecture: string;
  municipality: string;
  fullLabel: string;
  country: string;
  isDomestic: boolean;
  isOvernight: boolean;
  durationMin: number;
  visitCount: number;
  center: LatLng;
  stays: MunicipalityStayWindow[];
  /** Distinct resolved place names in this municipality/spot, ordered by stay duration DESC */
  placeNames?: string[];
}

export interface DetectedTrip {
  id: string;
  title: string;
  startDate: string;
  endDate: string;
  startMs: number;
  endMs: number;
  days: number;
  nights: number;
  prefectures: string[];
  countries: string[];
  /** お出かけとしてカウントされる地域（合計60分以上滞在した市区町村） */
  municipalities: TripMunicipalitySummary[];
  /** 軌跡アニメーションでピン表示する滞在地域（5分以上滞在した市区町村） */
  stopMunicipalities?: TripMunicipalitySummary[];
  /** 軌跡アニメーションでピン表示する個別滞在スポット（5分以上滞在・同一地点のみ統合） */
  stopSpots?: TripMunicipalitySummary[];
  isInternational: boolean;
  maxDistanceFromHomeKm: number;
  totalMoveDistanceKm: number;
  totalStayDurationMin: number;
  modesUsed: TransportMode[];
  visitCount: number;
  uniqueSpotCount: number;
  center: LatLng;
  bounds: [LatLng, LatLng];
  visits: VisitRecord[];
  activities: ActivityRecord[];
  paths: PathSegment[];
  schedule: TripDaySchedule[];
  fromMemoryHint: boolean;
}

export interface MunicipalityStat {
  code: string;
  prefecture: string;
  municipality: string;
  fullLabel: string; // e.g. "神奈川県 川崎市" / "東京都 渋谷区"
  country: string;
  isDomestic: boolean;
  totalDurationMin: number;
  visitCount: number;
  visitDays: number;
  outingDurationMin: number; // excludes HOME & WORK visits
  outingVisitCount: number;
  outingVisitDays: number;
  hasHome: boolean;
  hasWork: boolean;
  firstVisitDate: string;
  lastVisitDate: string;
  center: LatLng;
  distanceFromHomeKm: number | null;
}

export interface PrefectureStat {
  prefecture: string;
  country: string;
  isDomestic: boolean;
  totalDurationMin: number;
  outingDurationMin: number;
  visitCount: number;
  outingVisitCount: number;
  visitDays: number;
  outingVisitDays: number;
  municipalityCount: number;
  municipalities: MunicipalityStat[];
  firstVisitDate: string;
  lastVisitDate: string;
  center: LatLng;
}

export interface TimelineAnalytics {
  visits: VisitRecord[];
  activities: ActivityRecord[];
  paths: PathSegment[];
  totalDistanceKm: number;
  totalMoveDurationMin: number;
  totalStayDurationMin: number;
  activeDays: number;
  uniquePlacesCount: number;
  transportStats: TransportModeStat[];
  timeSeries: TimeSeriesBucket[];
  places: AggregatedPlace[];
  municipalities: MunicipalityStat[];
  prefectures: PrefectureStat[];
  homeBase: (LatLng & { areaLabel: string; source: string }) | null;
  trips: DetectedTrip[];
  visitedPrefectures: string[];
  visitedCountries: string[];
  longestActivity: ActivityRecord | null;
  mostActiveBucket: TimeSeriesBucket | null;
  weekdayDistanceKm: number;
  weekendDistanceKm: number;
}

export const TRANSPORT_META: Record<
  TransportMode,
  { label: string; shortLabel: string; color: string; bgTint: string }
> = {
  walk: { label: '徒歩', shortLabel: '徒歩', color: '#0F766E', bgTint: '#CCFBF1' },
  train: { label: '電車', shortLabel: '電車', color: '#2563EB', bgTint: '#DBEAFE' },
  car: { label: '車', shortLabel: '車', color: '#D97706', bgTint: '#FEF3C7' },
  bus: { label: 'バス', shortLabel: 'バス', color: '#7C3AED', bgTint: '#EDE9FE' },
  bicycle: { label: '自転車', shortLabel: '自転車', color: '#16A34A', bgTint: '#DCFCE7' },
  flight: { label: '飛行機', shortLabel: '飛行機', color: '#0284C7', bgTint: '#E0F2FE' },
  ferry: { label: 'フェリー', shortLabel: 'フェリー', color: '#0891B2', bgTint: '#CFFAFE' },
  other: { label: 'その他', shortLabel: 'その他', color: '#64748B', bgTint: '#F1F5F9' },
};

export const TRANSPORT_ORDER: TransportMode[] = [
  'walk',
  'train',
  'car',
  'bus',
  'bicycle',
  'flight',
  'ferry',
  'other',
];
