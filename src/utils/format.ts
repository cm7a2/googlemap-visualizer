import type { PeriodFilter } from '../types/timeline';

export function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '0 km';
  if (km < 1) {
    return `${Math.round(km * 1000).toLocaleString('ja-JP')} m`;
  }
  if (km < 10) {
    return `${km.toFixed(2)} km`;
  }
  if (km < 100) {
    return `${km.toFixed(1)} km`;
  }
  return `${Math.round(km).toLocaleString('ja-JP')} km`;
}

export function formatDistanceNumber(km: number): { value: string; unit: string } {
  if (!Number.isFinite(km) || km <= 0) return { value: '0', unit: 'km' };
  if (km < 1) {
    return { value: Math.round(km * 1000).toLocaleString('ja-JP'), unit: 'm' };
  }
  if (km < 100) {
    return { value: km.toFixed(1), unit: 'km' };
  }
  return { value: Math.round(km).toLocaleString('ja-JP'), unit: 'km' };
}

export function formatDurationMin(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0分';
  const totalMin = Math.round(minutes);
  if (totalMin < 60) return `${totalMin}分`;
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours >= 100) {
    return `${hours.toLocaleString('ja-JP')}時間`;
  }
  return mins === 0 ? `${hours}時間` : `${hours}時間${mins}分`;
}

export function formatDurationHours(minutes: number): { value: string; unit: string } {
  if (!Number.isFinite(minutes) || minutes <= 0) return { value: '0', unit: '時間' };
  if (minutes < 60) {
    return { value: String(Math.round(minutes)), unit: '分' };
  }
  const hours = minutes / 60;
  if (hours < 10) {
    return { value: hours.toFixed(1), unit: '時間' };
  }
  return { value: Math.round(hours).toLocaleString('ja-JP'), unit: '時間' };
}

export function formatPercent(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%';
  const pct = share * 100;
  if (pct < 0.1) return '<0.1%';
  if (pct < 10) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

const WEEKDAY_JP = ['日', '月', '火', '水', '木', '金', '土'];

/** Returns the Japanese weekday label (e.g. "土") for a calendar date (Y/M/D, timezone independent). */
export function weekdayJP(y: number, m: number, d: number): string {
  return WEEKDAY_JP[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

function weekdayOfMs(ms: number): string {
  return WEEKDAY_JP[new Date(ms).getDay()];
}

export function formatDateJP(ymd: string): string {
  const parts = ymd.split('-');
  if (parts.length !== 3) return ymd;
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!y || !m || !d) return ymd;
  return `${y}年${m}月${d}日(${weekdayJP(y, m, d)})`;
}

export function formatDateRangeJP(startYmd: string, endYmd: string): string {
  if (startYmd === endYmd) return formatDateJP(startYmd);
  const s = startYmd.split('-').map(Number);
  const e = endYmd.split('-').map(Number);
  if (s.length !== 3 || e.length !== 3) return `${startYmd} 〜 ${endYmd}`;
  const sw = weekdayJP(s[0], s[1], s[2]);
  const ew = weekdayJP(e[0], e[1], e[2]);
  if (s[0] === e[0] && s[1] === e[1]) {
    return `${s[0]}年${s[1]}月${s[2]}日(${sw})〜${e[2]}日(${ew})`;
  }
  if (s[0] === e[0]) {
    return `${s[0]}年${s[1]}月${s[2]}日(${sw})〜${e[1]}月${e[2]}日(${ew})`;
  }
  return `${s[0]}年${s[1]}月${s[2]}日(${sw})〜${e[0]}年${e[1]}月${e[2]}日(${ew})`;
}

export function formatTimeHM(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatPeriodLabel(period: PeriodFilter, minDate: string | null, maxDate: string | null): string {
  if (period.mode === 'all') {
    if (minDate && maxDate) {
      return `全期間（${minDate.slice(0, 7).replace('-', '/')} 〜 ${maxDate.slice(0, 7).replace('-', '/')}）`;
    }
    return '全期間';
  }
  if (period.mode === 'year') {
    return `${period.year}年`;
  }
  return `${period.year}年${period.month}月`;
}

export function buildGoogleMapsLink(lat: number, lng: number, placeId?: string): string {
  const base = `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;
  if (placeId) {
    return `${base}&query_place_id=${encodeURIComponent(placeId)}`;
  }
  return base;
}

export function formatTripDurationBadge(days: number, nights: number): string {
  if (nights <= 0 || days <= 1) return '日帰り';
  return `${nights}泊${days}日`;
}

export function formatStayWindowJP(startMs: number, endMs: number): string {
  const s = new Date(startMs);
  const e = new Date(endMs);
  const sy = s.getFullYear();
  const sm = s.getMonth() + 1;
  const sd = s.getDate();
  const ey = e.getFullYear();
  const em = e.getMonth() + 1;
  const ed = e.getDate();
  const sTime = formatTimeHM(startMs);
  const eTime = formatTimeHM(endMs);
  const sw = weekdayOfMs(startMs);
  const ew = weekdayOfMs(endMs);

  if (sy === ey && sm === em && sd === ed) {
    return `${sy}年${sm}月${sd}日(${sw}) ${sTime} 〜 ${eTime}`;
  }
  if (sy === ey) {
    return `${sy}年${sm}月${sd}日(${sw}) ${sTime} 〜 ${em}月${ed}日(${ew}) ${eTime}`;
  }
  return `${sy}年${sm}月${sd}日(${sw}) ${sTime} 〜 ${ey}年${em}月${ed}日(${ew}) ${eTime}`;
}

