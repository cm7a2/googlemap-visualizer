import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { PeriodFilter, PeriodMode } from '../types/timeline';

interface PeriodFilterBarProps {
  period: PeriodFilter;
  availableYears: number[];
  availableMonthsByYear: Record<number, number[]>;
  onChangePeriod: (next: PeriodFilter) => void;
}

export function PeriodFilterBar({
  period,
  availableYears,
  availableMonthsByYear,
  onChangePeriod,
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

  const monthOptions = [...allMonthPairs].reverse();
  if (!monthOptions.some((p) => p.year === period.year && p.month === period.month)) {
    monthOptions.unshift({ year: period.year, month: period.month });
  }

  return (
    <div className="period-controls" role="region" aria-label="表示期間フィルタ">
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
        <div className="period-stepper-group">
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

          {period.mode === 'year' ? (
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
          ) : (
            // 年月を1つのプルダウンに統合（狭い画面でも1行で見切れずに表示）
            <select
              id="select-period-month"
              aria-label="年月を選択"
              className="period-select tabular"
              value={`${period.year}-${period.month}`}
              onChange={(e) => {
                const [y, m] = e.target.value.split('-').map(Number);
                onChangePeriod({ mode: 'month', year: y, month: m });
              }}
            >
              {monthOptions.map((p) => (
                <option key={`${p.year}-${p.month}`} value={`${p.year}-${p.month}`}>
                  {p.year}年{p.month}月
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
  );
}
