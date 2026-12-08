import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import type { PeriodFilter, PeriodMode } from '../types/timeline';
import { formatPeriodLabel } from '../utils/format';

interface PeriodFilterBarProps {
  period: PeriodFilter;
  availableYears: number[];
  availableMonthsByYear: Record<number, number[]>;
  minDate: string | null;
  maxDate: string | null;
  visitCount: number;
  activityCount: number;
  onChange: (next: PeriodFilter) => void;
}

export function PeriodFilterBar({
  period,
  availableYears,
  availableMonthsByYear,
  minDate,
  maxDate,
  visitCount,
  activityCount,
  onChange,
}: PeriodFilterBarProps) {
  const yearsDesc = availableYears;
  const yearsAsc = [...availableYears].sort((a, b) => a - b);

  // Build ordered list of (year, month) pairs for month stepping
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
      onChange({ ...period, mode: 'all' });
      return;
    }
    const targetYear = yearsDesc.includes(period.year) ? period.year : (yearsDesc[0] ?? period.year);
    if (mode === 'year') {
      onChange({ mode: 'year', year: targetYear, month: period.month });
      return;
    }
    const availMonths = availableMonthsByYear[targetYear] ?? [1];
    const targetMonth = availMonths.includes(period.month)
      ? period.month
      : availMonths[availMonths.length - 1];
    onChange({ mode: 'month', year: targetYear, month: targetMonth });
  };

  const handleYearChange = (year: number) => {
    if (period.mode === 'month') {
      const months = availableMonthsByYear[year] ?? [1];
      const month = months.includes(period.month) ? period.month : months[months.length - 1];
      onChange({ mode: 'month', year, month });
    } else {
      onChange({ ...period, year });
    }
  };

  // Prev / Next stepping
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
      onChange({
        mode: 'month',
        year: allMonthPairs[idx - 1].year,
        month: allMonthPairs[idx - 1].month,
      });
    onNext = () =>
      canNext &&
      onChange({
        mode: 'month',
        year: allMonthPairs[idx + 1].year,
        month: allMonthPairs[idx + 1].month,
      });
  }

  const currentYearMonths = availableMonthsByYear[period.year] ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

  return (
    <div className="period-bar" role="region" aria-label="表示期間フィルタ">
      <div className="period-bar-inner">
        <div className="period-controls">
          <div className="segmented" role="tablist" aria-label="集計単位">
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
                  onChange={(e) => onChange({ ...period, month: Number(e.target.value) })}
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

        <div className="period-summary tabular">
          <Calendar size={14} aria-hidden="true" />
          <span>{formatPeriodLabel(period, minDate, maxDate)}</span>
          <span aria-hidden="true">·</span>
          <span>
            滞在 {visitCount.toLocaleString('ja-JP')}件 / 移動 {activityCount.toLocaleString('ja-JP')}件
          </span>
        </div>
      </div>
    </div>
  );
}
