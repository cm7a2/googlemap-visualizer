import { useState } from 'react';
import {
  TRANSPORT_META,
  TRANSPORT_ORDER,
  type PeriodMode,
  type TimeSeriesBucket,
} from '../types/timeline';
import { formatDistanceKm, formatDurationMin } from '../utils/format';

interface TimeSeriesChartProps {
  buckets: TimeSeriesBucket[];
  periodMode: PeriodMode;
  onDrillDown?: (year: number, month?: number) => void;
}

export function TimeSeriesChart({
  buckets,
  periodMode,
  onDrillDown,
}: TimeSeriesChartProps) {
  const [activeKey, setActiveKey] = useState<string | null>(null);

  if (buckets.length === 0) {
    return <div className="empty-state">この期間の移動推移データがありません。</div>;
  }

  const maxKm = Math.max(...buckets.map((b) => b.totalDistanceKm), 1);

  // Modes actually present in this chart
  const activeModes = TRANSPORT_ORDER.filter((m) =>
    buckets.some((b) => b.byModeKm[m] > 0)
  );

  // Responsive SVG geometry
  const barCount = buckets.length;
  const minSlotWidth = barCount > 15 ? 24 : 52;
  const chartWidth = Math.max(560, barCount * minSlotWidth + 68);
  const chartHeight = 230;
  const padLeft = 50;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 34;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const slotW = plotW / barCount;
  const barW = Math.min(40, Math.max(10, slotW * 0.62));

  // Nice Y-axis grid ticks
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
    value: maxKm * frac,
    y: padTop + plotH * (1 - frac),
  }));

  const selectedBucket =
    buckets.find((b) => b.key === activeKey) ??
    buckets.reduce(
      (best, curr) => (curr.totalDistanceKm > best.totalDistanceKm ? curr : best),
      buckets[0]
    );

  const canDrill = periodMode !== 'month' && Boolean(onDrillDown);

  return (
    <div>
      <div className="chart-scroll">
        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          width="100%"
          height={chartHeight}
          style={{ minWidth: barCount > 16 ? `${chartWidth}px` : undefined, display: 'block' }}
          role="img"
          aria-label="期間ごとの移動距離推移グラフ"
        >
          {/* Horizontal gridlines & labels */}
          {yTicks.map((t, idx) => (
            <g key={idx}>
              <line
                x1={padLeft}
                x2={chartWidth - padRight}
                y1={t.y}
                y2={t.y}
                stroke={idx === 0 ? 'rgba(22,32,44,0.18)' : 'rgba(22,32,44,0.07)'}
                strokeDasharray={idx === 0 ? undefined : '3 3'}
              />
              <text
                x={padLeft - 8}
                y={t.y + 4}
                textAnchor="end"
                fontSize="11"
                fill="#7b8796"
                className="mono"
              >
                {t.value >= 1000
                  ? `${(t.value / 1000).toFixed(1)}k`
                  : t.value >= 10
                    ? Math.round(t.value)
                    : t.value.toFixed(1)}
              </text>
            </g>
          ))}

          {/* Stacked Bars */}
          {buckets.map((bucket, idx) => {
            const xCenter = padLeft + idx * slotW + slotW / 2;
            const xBar = xCenter - barW / 2;
            const isSelected = selectedBucket?.key === bucket.key;
            let accKm = 0;

            return (
              <g
                key={bucket.key}
                style={{ cursor: canDrill && bucket.drillYear ? 'pointer' : 'default' }}
                onMouseEnter={() => setActiveKey(bucket.key)}
                onClick={() => {
                  setActiveKey(bucket.key);
                  if (canDrill && bucket.drillYear && onDrillDown) {
                    onDrillDown(bucket.drillYear, bucket.drillMonth);
                  }
                }}
              >
                {/* Invisible hit target */}
                <rect
                  x={padLeft + idx * slotW}
                  y={padTop}
                  width={slotW}
                  height={plotH}
                  fill={isSelected ? 'rgba(15, 118, 110, 0.06)' : 'transparent'}
                  rx={4}
                />

                {activeModes.map((mode) => {
                  const val = bucket.byModeKm[mode];
                  if (val <= 0) return null;
                  const segH = Math.max(1.5, (val / maxKm) * plotH);
                  const yTop = padTop + plotH - ((accKm + val) / maxKm) * plotH;
                  accKm += val;
                  return (
                    <rect
                      key={mode}
                      x={xBar}
                      y={yTop}
                      width={barW}
                      height={segH}
                      fill={TRANSPORT_META[mode].color}
                      rx={1.5}
                    />
                  );
                })}

                {/* X-axis label */}
                {(barCount <= 16 || idx % 2 === 0 || idx === barCount - 1) && (
                  <text
                    x={xCenter}
                    y={chartHeight - 10}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight={isSelected ? '700' : '500'}
                    fill={isSelected ? '#0f766e' : '#64748b'}
                  >
                    {bucket.label}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Interactive selected bucket summary */}
      {selectedBucket && (
        <div className="chart-tooltip-bar">
          <div>
            <strong>{selectedBucket.label}</strong>
            <span style={{ marginLeft: 10 }} className="tabular">
              移動距離 <strong>{formatDistanceKm(selectedBucket.totalDistanceKm)}</strong>
            </span>
            <span style={{ marginLeft: 10, color: 'var(--ink-secondary)' }} className="tabular">
              移動時間 {formatDurationMin(selectedBucket.totalDurationMin)}
            </span>
            <span style={{ marginLeft: 10, color: 'var(--ink-secondary)' }} className="tabular">
              滞在 {selectedBucket.visitCount}件
            </span>
          </div>
          {canDrill && selectedBucket.drillYear && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ color: 'var(--accent)', padding: '3px 8px' }}
              onClick={() =>
                onDrillDown?.(selectedBucket.drillYear!, selectedBucket.drillMonth)
              }
            >
              {selectedBucket.label}を詳しく見る →
            </button>
          )}
        </div>
      )}

      {/* Legend */}
      <div className="chart-legend" aria-label="移動手段の凡例">
        {activeModes.map((mode) => (
          <span key={mode} className="legend-item">
            <span className="legend-dot" style={{ backgroundColor: TRANSPORT_META[mode].color }} />
            {TRANSPORT_META[mode].shortLabel}
          </span>
        ))}
      </div>
    </div>
  );
}
