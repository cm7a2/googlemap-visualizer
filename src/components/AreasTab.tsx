import {
  Building2,
  ChevronDown,
  ChevronUp,
  Globe,
  Home,
  Map as MapIcon,
  MapPin,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { JAPAN_PREFECTURES } from '../data/gazetteer';
import type {
  MunicipalityStat,
  PrefectureStat,
  TimelineAnalytics,
} from '../types/timeline';
import {
  formatDateRangeJP,
  formatDistanceKm,
  formatDurationMin,
  formatPercent,
} from '../utils/format';

interface AreasTabProps {
  analytics: TimelineAnalytics;
  onFocusMunicipalityOnMap: (muni: MunicipalityStat) => void;
}

type GroupMode = 'municipality' | 'prefecture';
type SortMetric = 'duration' | 'days' | 'count';

function getMuniDur(m: MunicipalityStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? m.outingDurationMin : m.totalDurationMin;
}
function getMuniDays(m: MunicipalityStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? m.outingVisitDays : m.visitDays;
}
function getMuniCount(m: MunicipalityStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? m.outingVisitCount : m.visitCount;
}
function getPrefDur(p: PrefectureStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? p.outingDurationMin : p.totalDurationMin;
}
function getPrefDays(p: PrefectureStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? p.outingVisitDays : p.visitDays;
}
function getPrefCount(p: PrefectureStat, excludeHomeWork: boolean): number {
  return excludeHomeWork ? p.outingVisitCount : p.visitCount;
}

export function AreasTab({ analytics, onFocusMunicipalityOnMap }: AreasTabProps) {
  const [groupMode, setGroupMode] = useState<GroupMode>('municipality');
  const [excludeHomeWork, setExcludeHomeWork] = useState(true);
  const [sortBy, setSortBy] = useState<SortMetric>('duration');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedPref, setExpandedPref] = useState<string | null>(null);
  const [showAll47, setShowAll47] = useState(false);

  const filteredMunicipalities = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = analytics.municipalities.filter((m) => {
      if (excludeHomeWork && m.outingVisitCount === 0) return false;
      if (q) {
        return (
          m.fullLabel.toLowerCase().includes(q) ||
          m.prefecture.toLowerCase().includes(q) ||
          m.municipality.toLowerCase().includes(q)
        );
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'days') {
        return (
          getMuniDays(b, excludeHomeWork) - getMuniDays(a, excludeHomeWork) ||
          getMuniDur(b, excludeHomeWork) - getMuniDur(a, excludeHomeWork)
        );
      }
      if (sortBy === 'count') {
        return (
          getMuniCount(b, excludeHomeWork) - getMuniCount(a, excludeHomeWork) ||
          getMuniDur(b, excludeHomeWork) - getMuniDur(a, excludeHomeWork)
        );
      }
      return (
        getMuniDur(b, excludeHomeWork) - getMuniDur(a, excludeHomeWork) ||
        getMuniDays(b, excludeHomeWork) - getMuniDays(a, excludeHomeWork)
      );
    });
  }, [analytics.municipalities, excludeHomeWork, searchQuery, sortBy]);

  const filteredPrefectures = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = analytics.prefectures.filter((p) => {
      if (excludeHomeWork && p.outingVisitCount === 0) return false;
      if (q) {
        return (
          p.prefecture.toLowerCase().includes(q) ||
          p.municipalities.some((m) => m.municipality.toLowerCase().includes(q))
        );
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'days') {
        return (
          getPrefDays(b, excludeHomeWork) - getPrefDays(a, excludeHomeWork) ||
          getPrefDur(b, excludeHomeWork) - getPrefDur(a, excludeHomeWork)
        );
      }
      if (sortBy === 'count') {
        return (
          getPrefCount(b, excludeHomeWork) - getPrefCount(a, excludeHomeWork) ||
          getPrefDur(b, excludeHomeWork) - getPrefDur(a, excludeHomeWork)
        );
      }
      return (
        getPrefDur(b, excludeHomeWork) - getPrefDur(a, excludeHomeWork) ||
        getPrefDays(b, excludeHomeWork) - getPrefDays(a, excludeHomeWork)
      );
    });
  }, [analytics.prefectures, excludeHomeWork, searchQuery, sortBy]);

  const totalMuniDur = filteredMunicipalities.reduce((s, m) => s + getMuniDur(m, excludeHomeWork), 0);
  const maxMuniDur = Math.max(...filteredMunicipalities.map((m) => getMuniDur(m, excludeHomeWork)), 1);
  const totalPrefDur = filteredPrefectures.reduce((s, p) => s + getPrefDur(p, excludeHomeWork), 0);
  const maxPrefDur = Math.max(...filteredPrefectures.map((p) => getPrefDur(p, excludeHomeWork)), 1);

  const visitedPrefSet = new Set(analytics.visitedPrefectures);
  const domesticMuniCount = analytics.municipalities.filter((m) => m.isDomestic).length;
  const overseasCount = analytics.municipalities.filter((m) => !m.isDomestic).length;

  return (
    <div className="section-stack">
      {/* Area Coverage Summary */}
      <section className="kpi-grid" aria-label="滞在エリアのサマリー">
        <div className="kpi-card">
          <span className="kpi-label">訪問都道府県</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{analytics.visitedPrefectures.length}</span>
            <span className="kpi-unit">/ 47</span>
          </div>
          <span className="kpi-note">
            {overseasCount > 0 ? `＋ 海外 ${overseasCount}エリア` : '国内の到達実績'}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">訪問エリア</span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">{analytics.municipalities.length}</span>
            <span className="kpi-unit">{overseasCount > 0 ? 'エリア' : '市区町村'}</span>
          </div>
          <span className="kpi-note">
            {overseasCount > 0
              ? `国内 ${domesticMuniCount}市区町村 ＋ 海外 ${overseasCount}`
              : '都道府県＋市区町村で自動集約'}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">
            {excludeHomeWork ? 'お出かけ総滞在時間' : '総滞在時間'}
          </span>
          <div className="kpi-value-row">
            <span className="kpi-value tabular">
              {Math.round(totalMuniDur / 60).toLocaleString('ja-JP')}
            </span>
            <span className="kpi-unit">時間</span>
          </div>
          <span className="kpi-note">
            {excludeHomeWork ? '自宅・職場を除いた集計' : '自宅・職場を含む全滞在'}
          </span>
        </div>

        <div className="kpi-card">
          <span className="kpi-label">
            もっとも長く滞在した街
          </span>
          <div className="kpi-value-row">
            <span
              className="kpi-value"
              style={{
                fontSize: 'clamp(1rem, 2.2vw, 1.24rem)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {filteredMunicipalities[0] ? filteredMunicipalities[0].fullLabel : '—'}
            </span>
          </div>
          <span className="kpi-note tabular">
            {filteredMunicipalities[0]
              ? `${formatDurationMin(getMuniDur(filteredMunicipalities[0], excludeHomeWork))} · ${getMuniDays(filteredMunicipalities[0], excludeHomeWork)}日`
              : 'データなし'}
          </span>
        </div>
      </section>

      {/* Main Grouped Stay Duration List */}
      <section className="surface-card" aria-label="都道府県・市区町村ごとの滞在時間ランキング">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              {groupMode === 'municipality'
                ? '都道府県＋市区町村ごとの滞在時間'
                : '都道府県ごとの滞在時間と市区町村内訳'}
            </h2>
            <p className="card-subtitle">
              政令指定都市は市単位（例：神奈川県 川崎市）、東京23区は区単位で自動グルーピング
            </p>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <div className="segmented" role="tablist" aria-label="グルーピング単位">
              <button
                id="areas-group-muni"
                type="button"
                role="tab"
                aria-selected={groupMode === 'municipality'}
                className={`segmented-btn ${groupMode === 'municipality' ? 'active' : ''}`}
                style={{ padding: '4px 11px', minHeight: 30, fontSize: '0.79rem' }}
                onClick={() => setGroupMode('municipality')}
              >
                市区町村ごと
              </button>
              <button
                id="areas-group-pref"
                type="button"
                role="tab"
                aria-selected={groupMode === 'prefecture'}
                className={`segmented-btn ${groupMode === 'prefecture' ? 'active' : ''}`}
                style={{ padding: '4px 11px', minHeight: 30, fontSize: '0.79rem' }}
                onClick={() => setGroupMode('prefecture')}
              >
                都道府県ごと
              </button>
            </div>
          </div>
        </div>

        {/* Filter & Sort Controls */}
        <div className="areas-toolbar">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button
              id="btn-toggle-exclude-home-work"
              type="button"
              className={`filter-chip ${excludeHomeWork ? 'active' : ''}`}
              onClick={() => setExcludeHomeWork((v) => !v)}
            >
              <Home size={13} aria-hidden="true" />
              自宅・職場を除く
            </button>

            <div className="segmented" role="group" aria-label="並び順">
              {(
                [
                  ['duration', '滞在時間順'],
                  ['days', '訪問日数順'],
                  ['count', '回数順'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`segmented-btn ${sortBy === key ? 'active' : ''}`}
                  style={{ padding: '4px 10px', minHeight: 28, fontSize: '0.76rem' }}
                  onClick={() => setSortBy(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <input
            id="areas-search-input"
            type="search"
            className="search-input"
            style={{ maxWidth: 260 }}
            placeholder="都道府県・市区町村で検索..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>

        {/* List Body */}
        {groupMode === 'municipality' ? (
          filteredMunicipalities.length === 0 ? (
            <div className="empty-state">
              該当する滞在エリアがありません。
              {excludeHomeWork && '「自宅・職場を除く」を解除すると自宅・職場の滞在も表示されます。'}
            </div>
          ) : (
            <div className="mode-list" style={{ marginTop: 14 }}>
              {filteredMunicipalities.map((m, idx) => {
                const dur = getMuniDur(m, excludeHomeWork);
                const days = getMuniDays(m, excludeHomeWork);
                const count = getMuniCount(m, excludeHomeWork);
                const share = totalMuniDur > 0 ? dur / totalMuniDur : 0;
                const barWidth = Math.max(2, (dur / maxMuniDur) * 100);

                return (
                  <div key={m.code} className="area-row">
                    <div className="area-rank mono">#{idx + 1}</div>
                    <div style={{ minWidth: 0 }}>
                      <div className="area-title-row">
                        <span className="area-title">
                          {!m.isDomestic && (
                            <Globe
                              size={13}
                              style={{ marginRight: 5, verticalAlign: '-1px', color: '#0284c7' }}
                              aria-hidden="true"
                            />
                          )}
                          {m.fullLabel}
                        </span>
                        {!excludeHomeWork && m.hasHome && (
                          <span className="area-tag home">自宅</span>
                        )}
                        {!excludeHomeWork && m.hasWork && (
                          <span className="area-tag work">職場</span>
                        )}
                        <span className="area-share tabular">{formatPercent(share)}</span>
                      </div>

                      <div className="mode-bar-track" style={{ margin: '6px 0' }}>
                        <div
                          className="mode-bar-fill"
                          style={{
                            width: `${barWidth}%`,
                            backgroundColor:
                              idx < 3
                                ? 'var(--accent)'
                                : m.isDomestic
                                  ? '#2b8a82'
                                  : '#0284c7',
                          }}
                        />
                      </div>

                      <div className="area-meta tabular">
                        <span>{days}日間</span>
                        <span>·</span>
                        <span>滞在 {count}回</span>
                        <span>·</span>
                        <span>{formatDateRangeJP(m.firstVisitDate, m.lastVisitDate)}</span>
                        {m.distanceFromHomeKm !== null && !m.hasHome && m.distanceFromHomeKm >= 1 && (
                          <>
                            <span>·</span>
                            <span>自宅から約 {formatDistanceKm(m.distanceFromHomeKm)}</span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="area-right">
                      <div className="area-duration tabular">{formatDurationMin(dur)}</div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        style={{ padding: '4px 8px', fontSize: '0.76rem', color: 'var(--accent)' }}
                        onClick={() => onFocusMunicipalityOnMap(m)}
                      >
                        <MapIcon size={13} aria-hidden="true" />
                        地図
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : filteredPrefectures.length === 0 ? (
          <div className="empty-state">該当する都道府県がありません。</div>
        ) : (
          <div className="mode-list" style={{ marginTop: 14 }}>
            {filteredPrefectures.map((p, idx) => {
              const dur = getPrefDur(p, excludeHomeWork);
              const days = getPrefDays(p, excludeHomeWork);
              const count = getPrefCount(p, excludeHomeWork);
              const share = totalPrefDur > 0 ? dur / totalPrefDur : 0;
              const barWidth = Math.max(2, (dur / maxPrefDur) * 100);
              const isOpen = expandedPref === p.prefecture;
              const visibleMunis = p.municipalities
                .filter((m) => !excludeHomeWork || m.outingVisitCount > 0)
                .sort((a, b) => getMuniDur(b, excludeHomeWork) - getMuniDur(a, excludeHomeWork));

              return (
                <div key={p.prefecture} className="pref-accordion">
                  <button
                    type="button"
                    className="pref-accordion-head"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedPref(isOpen ? null : p.prefecture)}
                  >
                    <div className="area-rank mono">#{idx + 1}</div>
                    <div style={{ minWidth: 0, textAlign: 'left' }}>
                      <div className="area-title-row">
                        <span className="area-title">
                          {!p.isDomestic && (
                            <Globe
                              size={13}
                              style={{ marginRight: 5, verticalAlign: '-1px', color: '#0284c7' }}
                              aria-hidden="true"
                            />
                          )}
                          {p.prefecture}
                        </span>
                        <span className="area-tag">
                          <Building2 size={11} style={{ marginRight: 3 }} aria-hidden="true" />
                          {visibleMunis.length}市区町村
                        </span>
                        <span className="area-share tabular">{formatPercent(share)}</span>
                      </div>

                      <div className="mode-bar-track" style={{ margin: '6px 0' }}>
                        <div
                          className="mode-bar-fill"
                          style={{
                            width: `${barWidth}%`,
                            backgroundColor: p.isDomestic ? 'var(--accent)' : '#0284c7',
                          }}
                        />
                      </div>

                      <div className="area-meta tabular">
                        <span>{days}日間</span>
                        <span>·</span>
                        <span>滞在 {count}回</span>
                        <span>·</span>
                        <span>{formatDateRangeJP(p.firstVisitDate, p.lastVisitDate)}</span>
                      </div>
                    </div>

                    <div className="area-right">
                      <div className="area-duration tabular">{formatDurationMin(dur)}</div>
                      <span style={{ color: 'var(--ink-muted)' }}>
                        {isOpen ? (
                          <ChevronUp size={16} aria-hidden="true" />
                        ) : (
                          <ChevronDown size={16} aria-hidden="true" />
                        )}
                      </span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="pref-accordion-body">
                      {visibleMunis.map((m) => (
                        <div key={m.code} className="pref-sub-row">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <MapPin size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} aria-hidden="true" />
                            <span style={{ fontWeight: 600, fontSize: '0.86rem' }}>
                              {m.municipality}
                            </span>
                            {!excludeHomeWork && m.hasHome && (
                              <span className="area-tag home">自宅</span>
                            )}
                            {!excludeHomeWork && m.hasWork && (
                              <span className="area-tag work">職場</span>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <span
                              className="tabular"
                              style={{ fontSize: '0.8rem', color: 'var(--ink-secondary)' }}
                            >
                              {formatDurationMin(getMuniDur(m, excludeHomeWork))}（{getMuniDays(m, excludeHomeWork)}日 / {getMuniCount(m, excludeHomeWork)}回）
                            </span>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              style={{ padding: '3px 7px', fontSize: '0.75rem', color: 'var(--accent)' }}
                              onClick={() => onFocusMunicipalityOnMap(m)}
                            >
                              地図
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 47-Prefecture Footprint Checklist */}
      <section className="surface-card" aria-label="47都道府県の足跡">
        <div className="card-header" style={{ marginBottom: 10 }}>
          <div>
            <h2 className="card-title">
              47都道府県の足跡（{analytics.visitedPrefectures.length} / 47）
            </h2>
            <p className="card-subtitle">選択中の期間に訪れた都道府県をハイライト表示</p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => setShowAll47((v) => !v)}
          >
            {showAll47 ? '訪問済のみ表示' : '全47都道府県を表示'}
          </button>
        </div>

        <div className="pref-board">
          {(showAll47 ? JAPAN_PREFECTURES : analytics.visitedPrefectures).map((pref) => {
            const visited = visitedPrefSet.has(pref);
            return (
              <button
                key={pref}
                type="button"
                className={`pref-chip ${visited ? 'visited' : ''}`}
                style={{ opacity: visited ? 1 : 0.42 }}
                disabled={!visited}
                onClick={() => {
                  setGroupMode('prefecture');
                  setExpandedPref(pref);
                }}
              >
                {pref}
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
