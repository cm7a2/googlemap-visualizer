import { ChevronLeft, ChevronRight, Compass } from 'lucide-react';
import {
  OUTING_THRESHOLDS_KM,
  type OutingThresholdKm,
  type PeriodFilter,
  type PeriodMode,
} from '../types/timeline';

interface PeriodFilterBarProps {
  period: PeriodFilter;
  availableYears: number[];
  availableMonthsByYear: Record<number, number[]>;
  thresholdKm: OutingThresholdKm;
  onChangePeriod: (next: PeriodFilter) => void;
  onChangeThresholdKm: (km: OutingThresholdKm) => void;
}

export function PeriodFilterBar({
  period,
  availableYears,
  availableMonthsByYear,
  thresholdKm,
  onChangePeriod,
  onChangeThresholdKm,
}: PeriodFilterBarProps) {
  const yearsDesc = availableYears;
  const yearsAsc = [...availableYears].sort((a, b) => a - b);

  const allMonthPairs: Array<{ year: number; month: number }> = [];
  for (const y of yearsAsc) {
    const months = availableMonthsByYear[y] ?? [];
    for (const m of months) {
      allMonthPairs.push({ year: y, month: m });
    }
  }

  const setMode = (mode: PeriodMode) => {
    if (mode === period.mode) return;
    if (mode === 'all') {
      onChangePeriod({ ...period, mode: 'all' });
      return;
    }
    const targetYear = yearsDesc.includes(period.year) ? period.year : (yearsDesc[0] ?? period.year);
    if (mode === 'year') {
      onChangePeriod({ mode: 'year', year: targetYear, month: period.month });
      return;
    }
    const availMonths = availableMonthsByYear[targetYear] ?? [1];
    const targetMonth = availMonths.includes(period.month)
      ? period.month
      : availMonths[availMonths.length - 1];
    onChangePeriod({ mode: 'month', year: targetYear, month: targetMonth });
  };

  const handleYearChange = (year: number) => {
    if (period.mode === 'month') {
      const months = availableMonthsByYear[year] ?? [1];
      const month = months.includes(period.month) ? period.month : months[months.length - 1];
      onChangePeriod({ mode: 'month', year, month });
    } else {
      onChangePeriod({ ...period, year });
    }
  };

  let canPrev = false;
  let canNext = false;
  let onPrev = () => {};
  let onNext = () => {};

  if (period.mode === 'year') {
    const idx = yearsAsc.indexOf(period.year);
    canPrev = idx > 0;
    canNext = idx >= 0 && idx < yearsAsc.length - 1;
    onPrev = () => canPrev && handleYearChange(yearsAsc[idx - 1]);
    onNext = () => canNext && handleYearChange(yearsAsc[idx + 1]);
  } else if (period.mode === 'month') {
    const idx = allMonthPairs.findIndex(
      (p) => p.year === period.year && p.month === period.month
    );
    canPrev = idx > 0;
    canNext = idx >= 0 && idx < allMonthPairs.length - 1;
    onPrev = () =>
      canPrev &&
      onChangePeriod({
        mode: 'month',
        year: allMonthPairs[idx - 1].year,
        month: allMonthPairs[idx - 1].month,
      });
    onNext = () =>
      canNext &&
      onChangePeriod({
        mode: 'month',
        year: allMonthPairs[idx + 1].year,
        month: allMonthPairs[idx + 1].month,
      });
  }

  const currentYearMonths =
    availableMonthsByYear[period.year] ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  return (
    <div className="period-bar" role="region" aria-label="表示期間とおでかけ距離フィルタ">
      <div className="period-bar-inner">
        <div className="period-controls">
          <div className="segmented" role="tablist" aria-label="集計期間">
            <button
              id="filter-mode-all"
              type="button"
              role="tab"
              aria-selected={period.mode === 'all'}
              className={`segmented-btn ${period.mode === 'all' ? 'active' : ''}`}
              onClick={() => setMode('all')}
            >
              全期間
            </button>
            <button
              id="filter-mode-year"
              type="button"
              role="tab"
              aria-selected={period.mode === 'year'}
              className={`segmented-btn ${period.mode === 'year' ? 'active' : ''}`}
              onClick={() => setMode('year')}
            >
              年単位
            </button>
            <button
              id="filter-mode-month"
              type="button"
              role="tab"
              aria-selected={period.mode === 'month'}
              className={`segmented-btn ${period.mode === 'month' ? 'active' : ''}`}
              onClick={() => setMode('month')}
            >
              月単位
            </button>
          </div>

          {period.mode !== 'all' && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <button
                id="btn-period-prev"
                type="button"
                className="stepper-btn"
                aria-label="前の期間"
                disabled={!canPrev}
                onClick={onPrev}
              >
                <ChevronLeft size={16} aria-hidden="true" />
              </button>

              <select
                id="select-period-year"
                aria-label="年を選択"
                className="period-select tabular"
                value={period.year}
                onChange={(e) => handleYearChange(Number(e.target.value))}
              >
                {yearsDesc.map((y) => (
                  <option key={y} value={y}>
                    {y}年
                  </option>
                ))}
              </select>

              {period.mode === 'month' && (
                <select
                  id="select-period-month"
                  aria-label="月を選択"
                  className="period-select tabular"
                  value={period.month}
                  onChange={(e) => onChangePeriod({ ...period, month: Number(e.target.value) })}
                >
                  {currentYearMonths.map((m) => (
                    <option key={m} value={m}>
                      {m}月
                    </option>
                  ))}
                </select>
              )}

              <button
                id="btn-period-next"
                type="button"
                className="stepper-btn"
                aria-label="次の期間"
                disabled={!canNext}
                onClick={onNext}
              >
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {/* Outing distance threshold switcher: 10km / 30km / 50km / 100km+ */}
        <div className="threshold-control">
          <span className="threshold-label">
            <Compass size={14} aria-hidden="true" />
            自宅から:
          </span>
          <div className="segmented" role="radiogroup" aria-label="おでかけ判定距離">
            {OUTING_THRESHOLDS_KM.map((km) => (
              <button
                key={km}
                id={`threshold-${km}km`}
                type="button"
                role="radio"
                aria-checked={thresholdKm === km}
                className={`segmented-btn tabular ${thresholdKm === km ? 'active' : ''}`}
                onClick={() => onChangeThresholdKm(km)}
              >
                {km}km+
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
