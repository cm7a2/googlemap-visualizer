import type { OutingAreaFilter, PeriodFilter } from '../types/timeline';

export type AppTab = 'summary' | 'outings' | 'animation' | 'image' | 'settings';

export type CinemaSelection =
  | { kind: 'trip'; tripId: string }
  | { kind: 'period' };

export interface AppNavState {
  activeTab: AppTab;
  cinemaSelection: CinemaSelection;
  period: PeriodFilter;
  areaFilter: OutingAreaFilter | null;
  overnightOnly: boolean;
  mapModalPref: string | null;
}

const VALID_TABS = new Set<AppTab>(['summary', 'outings', 'animation', 'image', 'settings']);
const VALID_PERIOD_MODES = new Set<PeriodFilter['mode']>(['all', 'year', 'month']);
const VALID_AREA_KINDS = new Set<OutingAreaFilter['kind']>(['pref', 'muni', 'place']);

export interface AppHistoryEnvelope {
  __odekakeNav: 1;
  nav: AppNavState;
}

export function createHistoryEnvelope(nav: AppNavState): AppHistoryEnvelope {
  return {
    __odekakeNav: 1,
    nav: {
      activeTab: nav.activeTab,
      cinemaSelection:
        nav.cinemaSelection.kind === 'trip'
          ? { kind: 'trip', tripId: nav.cinemaSelection.tripId }
          : { kind: 'period' },
      period: {
        mode: nav.period.mode,
        year: nav.period.year,
        month: nav.period.month,
      },
      areaFilter: nav.areaFilter
        ? {
            kind: nav.areaFilter.kind,
            value: nav.areaFilter.value,
            ...(nav.areaFilter.kind === 'place' && nav.areaFilter.label
              ? { label: nav.areaFilter.label }
              : {}),
          }
        : null,
      overnightOnly: nav.overnightOnly,
      mapModalPref: nav.mapModalPref,
    },
  };
}

export function parseHistoryEnvelope(raw: unknown): AppNavState | null {
  if (!raw || typeof raw !== 'object') return null;
  const envelope = raw as Record<string, unknown>;
  if (envelope.__odekakeNav !== 1 || !envelope.nav || typeof envelope.nav !== 'object') {
    return null;
  }

  const nav = envelope.nav as Record<string, unknown>;
  if (typeof nav.activeTab !== 'string' || !VALID_TABS.has(nav.activeTab as AppTab)) {
    return null;
  }

  const rawCinema = nav.cinemaSelection as Record<string, unknown> | undefined;
  let cinemaSelection: CinemaSelection = { kind: 'period' };
  if (rawCinema && typeof rawCinema === 'object') {
    if (rawCinema.kind === 'trip' && typeof rawCinema.tripId === 'string' && rawCinema.tripId) {
      cinemaSelection = { kind: 'trip', tripId: rawCinema.tripId };
    } else if (rawCinema.kind === 'period') {
      cinemaSelection = { kind: 'period' };
    } else {
      return null;
    }
  } else {
    return null;
  }

  const rawPeriod = nav.period as Record<string, unknown> | undefined;
  if (
    !rawPeriod ||
    typeof rawPeriod !== 'object' ||
    typeof rawPeriod.mode !== 'string' ||
    !VALID_PERIOD_MODES.has(rawPeriod.mode as PeriodFilter['mode']) ||
    typeof rawPeriod.year !== 'number' ||
    !Number.isFinite(rawPeriod.year) ||
    typeof rawPeriod.month !== 'number' ||
    !Number.isFinite(rawPeriod.month)
  ) {
    return null;
  }

  let areaFilter: OutingAreaFilter | null = null;
  if (nav.areaFilter !== null && nav.areaFilter !== undefined) {
    if (typeof nav.areaFilter !== 'object') return null;
    const af = nav.areaFilter as Record<string, unknown>;
    if (
      typeof af.kind !== 'string' ||
      !VALID_AREA_KINDS.has(af.kind as OutingAreaFilter['kind']) ||
      typeof af.value !== 'string'
    ) {
      return null;
    }
    if (af.kind === 'place') {
      areaFilter = {
        kind: 'place',
        value: af.value,
        ...(typeof af.label === 'string' ? { label: af.label } : {}),
      };
    } else {
      areaFilter = {
        kind: af.kind as 'pref' | 'muni',
        value: af.value,
      };
    }
  }

  if (typeof nav.overnightOnly !== 'boolean') return null;
  if (nav.mapModalPref !== null && typeof nav.mapModalPref !== 'string') return null;

  return {
    activeTab: nav.activeTab as AppTab,
    cinemaSelection,
    period: {
      mode: rawPeriod.mode as PeriodFilter['mode'],
      year: rawPeriod.year,
      month: rawPeriod.month,
    },
    areaFilter,
    overnightOnly: nav.overnightOnly,
    mapModalPref: nav.mapModalPref,
  };
}

function arePeriodsEqual(a: PeriodFilter, b: PeriodFilter): boolean {
  if (a.mode !== b.mode) return false;
  if (a.mode === 'all') return true;
  if (a.year !== b.year) return false;
  return a.mode === 'year' || a.month === b.month;
}

function areAreaFiltersEqual(a: OutingAreaFilter | null, b: OutingAreaFilter | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.kind === b.kind && a.value === b.value;
}

function areCinemaSelectionsEqual(a: CinemaSelection, b: CinemaSelection): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'trip' && b.kind === 'trip') {
    return a.tripId === b.tripId;
  }
  return true;
}

export function areNavStatesEqual(a: AppNavState, b: AppNavState): boolean {
  return (
    a.activeTab === b.activeTab &&
    areCinemaSelectionsEqual(a.cinemaSelection, b.cinemaSelection) &&
    arePeriodsEqual(a.period, b.period) &&
    areAreaFiltersEqual(a.areaFilter, b.areaFilter) &&
    a.overnightOnly === b.overnightOnly &&
    a.mapModalPref === b.mapModalPref
  );
}

/**
 * Compares only the state fields that affect the currently visible screen so background
 * cleanup (e.g. resetting cinemaSelection while editing settings) replaces history in-place
 * rather than pushing phantom duplicate Back steps.
 */
export function areVisibleNavStatesEqual(a: AppNavState, b: AppNavState): boolean {
  if (a.activeTab !== b.activeTab) return false;
  if (a.activeTab === 'settings') return true;

  if (!arePeriodsEqual(a.period, b.period)) return false;

  if (a.activeTab === 'summary') {
    return a.mapModalPref === b.mapModalPref;
  }
  if (a.activeTab === 'outings') {
    return (
      areAreaFiltersEqual(a.areaFilter, b.areaFilter) && a.overnightOnly === b.overnightOnly
    );
  }
  if (a.activeTab === 'animation') {
    return (
      areCinemaSelectionsEqual(a.cinemaSelection, b.cinemaSelection) &&
      areAreaFiltersEqual(a.areaFilter, b.areaFilter) &&
      a.overnightOnly === b.overnightOnly
    );
  }
  // 'image'
  return a.overnightOnly === b.overnightOnly;
}
