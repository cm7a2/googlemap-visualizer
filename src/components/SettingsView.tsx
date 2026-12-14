import {
  Building2,
  Check,
  Compass,
  EyeOff,
  FolderOpen,
  Home,
  MapPin,
  Orbit,
  Plus,
  RotateCcw,
  Search,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  OUTING_THRESHOLDS_KM,
  type DetectedTrip,
  type OutingThresholdKm,
} from '../types/timeline';
import type {
  DatedHomeBase,
  FrequentStayCandidate,
  HomeBaseInfo,
  WorkBaseInfo,
} from '../utils/analytics';
import { CAMERA_ROTATION_PRESETS } from '../utils/cinemaCamera';
import { formatDateJP } from '../utils/format';
import {
  lookupMunicipality,
  searchMunicipalities,
  type MunicipalitySearchItem,
} from '../utils/municipalityLookup';
import type { ResolvedPlaceEntry } from '../utils/placeNameResolver';
import { buildPinnedSpotsFromTrips } from '../utils/routeAnimation';
import type { CinemaHiddenLocation } from '../utils/settingsStorage';
import { PlaceNameSettingsCard } from './PlaceNameSettingsCard';
import type {
  CinemaPlaybackSpeed,
  CinemaRotationMode,
} from './TrajectoryCinemaModal';

export interface SavedLocationOverride {
  lat: number;
  lng: number;
  areaLabel: string;
  source: string;
}

export interface ExcludedAreaItem {
  code: string;
  label: string;
}

interface SettingsViewProps {
  sourceFiles: string[];
  visitCount: number;
  activityCount: number;
  // Home (supports multiple period-scoped homes for moves)
  activeHome: HomeBaseInfo | null;
  detectedHome: HomeBaseInfo | null;
  homeHistory: DatedHomeBase[];
  isHomeCustomized: boolean;
  onAddHomeEntry: (loc: SavedLocationOverride, startDate?: string, endDate?: string) => void;
  onUpdateHomeEntryPeriod: (id: string, startDate?: string, endDate?: string) => void;
  onRemoveHomeEntry: (id: string) => void;
  onResetHome: () => void;
  // Workplaces
  activeWorkBases: WorkBaseInfo[];
  detectedWorkBases: WorkBaseInfo[];
  isWorkCustomized: boolean;
  onAddWorkBase: (next: SavedLocationOverride) => void;
  onRemoveWorkBase: (index: number) => void;
  onResetWorkBases: () => void;
  // Frequent stay candidates from timeline
  frequentCandidates: FrequentStayCandidate[];
  // Outing detection & exclusions
  thresholdKm: OutingThresholdKm;
  onChangeThresholdKm: (km: OutingThresholdKm) => void;
  excludeWorkplaces: boolean;
  onToggleExcludeWorkplaces: () => void;
  excludedAreas: ExcludedAreaItem[];
  onExcludeArea: (code: string, label: string) => void;
  onRestoreArea: (code: string) => void;
  // Place name resolution (Google Places API + manual)
  allTrips: DetectedTrip[];
  googleApiKey: string;
  onSaveGoogleApiKey: (apiKey: string) => void;
  placeNameEntries: Record<string, ResolvedPlaceEntry>;
  onSaveManualPlaceName: (placeKey: string, name: string) => void;
  onResolveApiPlaceName: (placeKey: string, entry: ResolvedPlaceEntry) => void;
  onDeletePlaceName: (placeKey: string) => void;
  onClearApiCache: () => void;
  onImportPlaceNames: (entries: Record<string, ResolvedPlaceEntry>) => void;
  // Privacy
  hideHomeVicinity: boolean;
  onToggleHideHomeVicinity: () => void;
  // Cinema animation defaults & hidden locations
  cinemaSpeed: CinemaPlaybackSpeed;
  onChangeCinemaSpeed: (speed: CinemaPlaybackSpeed) => void;
  cinemaRotation: CinemaRotationMode;
  onChangeCinemaRotation: (mode: CinemaRotationMode) => void;
  cinemaHiddenLocations: CinemaHiddenLocation[];
  onAddCinemaHiddenLocation: (item: CinemaHiddenLocation) => void;
  onRemoveCinemaHiddenLocation: (id: string) => void;
  // Data
  onResetData: () => void;
}

type PickerTab = 'frequent' | 'search' | 'coords';

interface LocationPickerProps {
  title: string;
  confirmLabel: string;
  initialLat?: number;
  initialLng?: number;
  frequentCandidates: FrequentStayCandidate[];
  onSelect: (loc: SavedLocationOverride) => void;
  onCancel: () => void;
}

function LocationPickerPanel({
  title,
  confirmLabel,
  initialLat,
  initialLng,
  frequentCandidates,
  onSelect,
  onCancel,
}: LocationPickerProps) {
  const [tab, setTab] = useState<PickerTab>(
    frequentCandidates.length > 0 ? 'frequent' : 'search'
  );
  const [query, setQuery] = useState('');
  const [latText, setLatText] = useState(
    initialLat !== undefined ? initialLat.toFixed(5) : ''
  );
  const [lngText, setLngText] = useState(
    initialLng !== undefined ? initialLng.toFixed(5) : ''
  );
  const [coordError, setCoordError] = useState<string | null>(null);

  const searchResults: MunicipalitySearchItem[] = useMemo(
    () => (tab === 'search' ? searchMunicipalities(query, 18) : []),
    [tab, query]
  );

  const handleCoordSubmit = () => {
    const lat = Number(latText.trim());
    const lng = Number(lngText.trim());
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      setCoordError('有効な緯度（-90〜90）・経度（-180〜180）を入力してください。');
      return;
    }
    setCoordError(null);
    const area = lookupMunicipality(lat, lng);
    onSelect({
      lat,
      lng,
      areaLabel: area.fullLabel,
      source: '手動設定（座標指定）',
    });
  };

  return (
    <div className="location-picker-panel">
      <div className="location-picker-head">
        <strong>{title}</strong>
        <button
          type="button"
          className="btn-icon-subtle"
          aria-label="編集を閉じる"
          onClick={onCancel}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="segmented" role="tablist" aria-label="地点の選択方法">
        {frequentCandidates.length > 0 && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'frequent'}
            className={`segmented-btn ${tab === 'frequent' ? 'active' : ''}`}
            style={{ padding: '5px 10px', minHeight: 30, fontSize: '0.76rem' }}
            onClick={() => setTab('frequent')}
          >
            よく滞在する場所
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'search'}
          className={`segmented-btn ${tab === 'search' ? 'active' : ''}`}
          style={{ padding: '5px 10px', minHeight: 30, fontSize: '0.76rem' }}
          onClick={() => setTab('search')}
        >
          市区町村を検索
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'coords'}
          className={`segmented-btn ${tab === 'coords' ? 'active' : ''}`}
          style={{ padding: '5px 10px', minHeight: 30, fontSize: '0.76rem' }}
          onClick={() => setTab('coords')}
        >
          緯度・経度入力
        </button>
      </div>

      {tab === 'frequent' && (
        <div className="picker-candidates-list">
          {frequentCandidates.map((c) => (
            <button
              key={c.id}
              type="button"
              className="picker-candidate-row"
              onClick={() =>
                onSelect({
                  lat: c.lat,
                  lng: c.lng,
                  areaLabel: c.areaLabel,
                  source: '手動設定（滞在履歴から選択）',
                })
              }
            >
              <div className="picker-candidate-main">
                <span className="picker-candidate-name">{c.areaLabel}</span>
                <span className="picker-candidate-sub tabular">
                  {c.hint} · {c.lat.toFixed(4)}, {c.lng.toFixed(4)}
                </span>
              </div>
              <span className="picker-select-pill">選択</span>
            </button>
          ))}
        </div>
      )}

      {tab === 'search' && (
        <div className="picker-search-wrap">
          <div className="picker-search-input-box">
            <Search size={14} aria-hidden="true" />
            <input
              type="text"
              className="picker-text-input"
              placeholder="都道府県・市区町村名を入力（例: 渋谷区、横浜市、札幌）"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {query.trim().length > 0 && (
            <div className="picker-candidates-list">
              {searchResults.length === 0 ? (
                <div className="summary-empty-note" style={{ padding: '12px' }}>
                  該当する市区町村が見つかりませんでした。
                </div>
              ) : (
                searchResults.map((m) => (
                  <button
                    key={m.code}
                    type="button"
                    className="picker-candidate-row"
                    onClick={() =>
                      onSelect({
                        lat: m.center.lat,
                        lng: m.center.lng,
                        areaLabel: m.fullLabel,
                        source: '手動設定（市区町村指定）',
                      })
                    }
                  >
                    <div className="picker-candidate-main">
                      <span className="picker-candidate-name">{m.fullLabel}</span>
                      <span className="picker-candidate-sub tabular">
                        代表座標 {m.center.lat.toFixed(4)}, {m.center.lng.toFixed(4)}
                      </span>
                    </div>
                    <span className="picker-select-pill">選択</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'coords' && (
        <div className="picker-coords-form">
          <div className="picker-coords-inputs">
            <label className="picker-field">
              <span>緯度 (Latitude)</span>
              <input
                type="text"
                inputMode="decimal"
                className="picker-text-input tabular"
                placeholder="例: 35.68123"
                value={latText}
                onChange={(e) => setLatText(e.target.value)}
              />
            </label>
            <label className="picker-field">
              <span>経度 (Longitude)</span>
              <input
                type="text"
                inputMode="decimal"
                className="picker-text-input tabular"
                placeholder="例: 139.76712"
                value={lngText}
                onChange={(e) => setLngText(e.target.value)}
              />
            </label>
          </div>
          {coordError && <p className="picker-error">{coordError}</p>}
          <div className="picker-coords-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleCoordSubmit}
            >
              <Check size={14} aria-hidden="true" />
              {confirmLabel}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onCancel}
            >
              キャンセル
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const SPEED_OPTIONS: readonly CinemaPlaybackSpeed[] = [0.5, 0.75, 1, 2];

export function SettingsView({
  sourceFiles,
  visitCount,
  activityCount,
  activeHome,
  detectedHome,
  homeHistory,
  isHomeCustomized,
  onAddHomeEntry,
  onUpdateHomeEntryPeriod,
  onRemoveHomeEntry,
  onResetHome,
  activeWorkBases,
  detectedWorkBases,
  isWorkCustomized,
  onAddWorkBase,
  onRemoveWorkBase,
  onResetWorkBases,
  frequentCandidates,
  thresholdKm,
  onChangeThresholdKm,
  excludeWorkplaces,
  onToggleExcludeWorkplaces,
  excludedAreas,
  onExcludeArea,
  onRestoreArea,
  allTrips,
  googleApiKey,
  onSaveGoogleApiKey,
  placeNameEntries,
  onSaveManualPlaceName,
  onResolveApiPlaceName,
  onDeletePlaceName,
  onClearApiCache,
  onImportPlaceNames,
  hideHomeVicinity,
  onToggleHideHomeVicinity,
  cinemaSpeed,
  onChangeCinemaSpeed,
  cinemaRotation,
  onChangeCinemaRotation,
  cinemaHiddenLocations,
  onAddCinemaHiddenLocation,
  onRemoveCinemaHiddenLocation,
  onResetData,
}: SettingsViewProps) {
  const [editingHome, setEditingHome] = useState(false);
  const [newHomeStartDate, setNewHomeStartDate] = useState('');
  const [newHomeEndDate, setNewHomeEndDate] = useState('');
  const [addingWork, setAddingWork] = useState(false);
  const [excludeQuery, setExcludeQuery] = useState('');
  const [addingCinemaHidden, setAddingCinemaHidden] = useState(false);
  const [hiddenPickerTab, setHiddenPickerTab] = useState<'spots' | 'municipality' | 'coords'>('spots');
  const [hiddenSpotQuery, setHiddenSpotQuery] = useState('');
  const [hiddenMuniQuery, setHiddenMuniQuery] = useState('');
  const [hiddenRadiusKm, setHiddenRadiusKm] = useState<number>(0.5);
  const [hiddenCoordLabel, setHiddenCoordLabel] = useState('');
  const [hiddenLatText, setHiddenLatText] = useState('');
  const [hiddenLngText, setHiddenLngText] = useState('');
  const [hiddenCoordError, setHiddenCoordError] = useState<string | null>(null);

  const excludeResults = useMemo(
    () => (excludeQuery.trim() ? searchMunicipalities(excludeQuery, 8) : []),
    [excludeQuery]
  );

  const hiddenMuniResults = useMemo(
    () => (hiddenMuniQuery.trim() ? searchMunicipalities(hiddenMuniQuery, 8) : []),
    [hiddenMuniQuery]
  );

  const cinemaSpotCandidates = useMemo(() => {
    const allSpots = buildPinnedSpotsFromTrips(allTrips, null, 0).sort(
      (a, b) => b.durationMin - a.durationMin || b.visitCount - a.visitCount
    );
    const q = hiddenSpotQuery.trim().toLowerCase();
    if (!q) return allSpots.slice(0, 30);
    return allSpots
      .filter((s) => {
        const text = `${s.primaryPlaceName ?? ''} ${s.placeNames.join(' ')} ${s.fullLabel}`.toLowerCase();
        return text.includes(q);
      })
      .slice(0, 30);
  }, [allTrips, hiddenSpotQuery]);

  return (
    <div className="section-stack settings-page" role="tabpanel" aria-label="設定">
      {/* 1. Outing Threshold & Excluded Areas (Most Basic Setting First) */}
      <section id="settings-detection" className="surface-card" aria-label="おでかけ判定・除外エリア">
        <div className="card-header">
          <div>
            <h2 className="card-title summary-card-heading">
              <Compass size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
              おでかけ判定・除外エリア
            </h2>
            <p className="card-subtitle">
              おでかけとして集計する自宅からの距離基準と、除外したいエリアを管理します（設定はCookieに自動保存）
            </p>
          </div>
        </div>

        <div className="settings-row-item">
          <div className="settings-row-text">
            <strong>おでかけ判定距離（自宅から）</strong>
            <span>自宅からこの距離以上離れ、1時間以上滞在した地域をおでかけとして集計します（既定: 10km+ / 軌跡では5分以上の滞在にピン表示）</span>
          </div>
          <div className="segmented" role="radiogroup" aria-label="自宅からの距離しきい値">
            {OUTING_THRESHOLDS_KM.map((km) => (
              <button
                key={km}
                id={`settings-threshold-${km}`}
                type="button"
                role="radio"
                aria-checked={thresholdKm === km}
                className={`segmented-btn tabular ${thresholdKm === km ? 'active' : ''}`}
                style={{ padding: '5px 10px', minHeight: 30, fontSize: '0.78rem' }}
                onClick={() => onChangeThresholdKm(km)}
              >
                {km}km+
              </button>
            ))}
          </div>
        </div>

        <div className="settings-divider" />

        <div className="settings-excluded-section">
          <div className="settings-row-text" style={{ marginBottom: 8 }}>
            <strong>手動で除外する市区町村</strong>
            <span>実家や定期的な訪問先など、おでかけ集計に含めたくない市区町村を除外できます</span>
          </div>

          <div className="picker-search-input-box" style={{ maxWidth: 420 }}>
            <Search size={14} aria-hidden="true" />
            <input
              type="text"
              className="picker-text-input"
              placeholder="除外したい市区町村を検索して追加..."
              value={excludeQuery}
              onChange={(e) => setExcludeQuery(e.target.value)}
            />
          </div>

          {excludeResults.length > 0 && (
            <div className="picker-candidates-list" style={{ marginTop: 8, maxWidth: 420 }}>
              {excludeResults.map((m) => {
                const already = excludedAreas.some((a) => a.code === m.code);
                return (
                  <button
                    key={m.code}
                    type="button"
                    className="picker-candidate-row"
                    disabled={already}
                    onClick={() => {
                      onExcludeArea(m.code, m.fullLabel);
                      setExcludeQuery('');
                    }}
                  >
                    <span className="picker-candidate-name">{m.fullLabel}</span>
                    <span className="picker-select-pill">
                      {already ? '除外済み' : '除外に追加'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {excludedAreas.length > 0 ? (
            <div className="excluded-area-chips">
              {excludedAreas.map((area) => (
                <button
                  key={area.code}
                  type="button"
                  className="work-exclude-pill manual"
                  title={`${area.label}の除外を解除`}
                  onClick={() => onRestoreArea(area.code)}
                >
                  <EyeOff size={11} aria-hidden="true" />
                  <span>{area.label}</span>
                  <X size={11} aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : (
            <p className="settings-muted-note">手動除外されている市区町村はありません。</p>
          )}
        </div>
      </section>

      {/* 2. Home Location Settings (supports multiple period-scoped homes for moves) */}
      <section id="settings-home" className="surface-card" aria-label="自宅地点の設定">
        <div className="card-header">
          <div>
            <h2 className="card-title summary-card-heading">
              <Home size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
              自宅の設定地点（期間指定対応）
            </h2>
            <p className="card-subtitle">
              引っ越し等で自宅が変わった場合も期間ごとに登録できます。各日付のおでかけ距離判定と自宅周辺マスクに反映されます（Cookieに保存）
            </p>
          </div>
          <div className="settings-head-actions">
            {isHomeCustomized && (
              <button
                id="btn-reset-home"
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onResetHome();
                  setEditingHome(false);
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />
                自動検出に戻す
              </button>
            )}
            <button
              id="btn-edit-home"
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => {
                setEditingHome((v) => !v);
                setNewHomeStartDate('');
                setNewHomeEndDate('');
              }}
            >
              {isHomeCustomized ? (
                <Plus size={13} aria-hidden="true" />
              ) : (
                <MapPin size={13} aria-hidden="true" />
              )}
              {editingHome ? '閉じる' : isHomeCustomized ? '自宅を追加' : '地点を変更・追加'}
            </button>
          </div>
        </div>

        {homeHistory.length > 0 ? (
          <div className="location-card-list">
            {[...homeHistory]
              .sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''))
              .map((entry) => {
                const periodSummary =
                  entry.startDate && entry.endDate
                    ? `${formatDateJP(entry.startDate)} 〜 ${formatDateJP(entry.endDate)}`
                    : entry.startDate
                      ? `${formatDateJP(entry.startDate)} 〜 現在`
                      : entry.endDate
                        ? `〜 ${formatDateJP(entry.endDate)}`
                        : '全期間（指定なし）';
                return (
                  <div key={entry.id} className="location-card-item home-period-card-item">
                    <div className="location-card-main">
                      <div className="location-card-title-row">
                        <strong>{entry.areaLabel}</strong>
                        <span className="location-badge manual">手動設定</span>
                        <span className="home-period-pill tabular">{periodSummary}</span>
                      </div>
                      <div className="location-card-meta tabular">
                        <span>
                          緯度 {entry.lat.toFixed(5)} / 経度 {entry.lng.toFixed(5)}
                        </span>
                        <span>· {entry.source}</span>
                      </div>
                      <div className="home-period-editor">
                        <label className="home-period-field">
                          <span>開始日</span>
                          <input
                            type="date"
                            className="home-date-input tabular"
                            aria-label={`${entry.areaLabel}の開始日`}
                            value={entry.startDate ?? ''}
                            onChange={(e) =>
                              onUpdateHomeEntryPeriod(
                                entry.id,
                                e.target.value || undefined,
                                entry.endDate
                              )
                            }
                          />
                        </label>
                        <span className="home-period-tilde" aria-hidden="true">
                          〜
                        </span>
                        <label className="home-period-field">
                          <span>終了日</span>
                          <input
                            type="date"
                            className="home-date-input tabular"
                            aria-label={`${entry.areaLabel}の終了日`}
                            value={entry.endDate ?? ''}
                            onChange={(e) =>
                              onUpdateHomeEntryPeriod(
                                entry.id,
                                entry.startDate,
                                e.target.value || undefined
                              )
                            }
                          />
                        </label>
                        {(entry.startDate || entry.endDate) && (
                          <button
                            type="button"
                            className="btn-link-subtle"
                            onClick={() => onUpdateHomeEntryPeriod(entry.id, undefined, undefined)}
                          >
                            期間クリア
                          </button>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-icon-subtle danger"
                      aria-label={`${entry.areaLabel}を削除`}
                      onClick={() => onRemoveHomeEntry(entry.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            {detectedHome && (
              <div className="location-card-sub" style={{ paddingLeft: 4 }}>
                自動検出の候補: {detectedHome.areaLabel}（{detectedHome.lat.toFixed(4)},{' '}
                {detectedHome.lng.toFixed(4)}）
                {homeHistory.some((h) => h.startDate || h.endDate)
                  ? ' ※指定期間外の日付には自動検出地点が使用されます'
                  : ''}
              </div>
            )}
          </div>
        ) : activeHome ? (
          <div className="location-card-item">
            <div className="location-card-main">
              <div className="location-card-title-row">
                <strong>{activeHome.areaLabel}</strong>
                <span className="location-badge auto">自動検出</span>
              </div>
              <div className="location-card-meta tabular">
                <span>
                  緯度 {activeHome.lat.toFixed(5)} / 経度 {activeHome.lng.toFixed(5)}
                </span>
                <span>· {activeHome.source}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="summary-empty-note">
            自宅地点が未検出です。「地点を変更・追加」から手動で設定できます。
          </div>
        )}

        {editingHome && (
          <div className="home-add-wrap">
            <div className="home-add-period-box">
              <div className="home-add-period-title">
                適用期間（任意・空欄で制限なし）
              </div>
              <div className="home-period-editor">
                <label className="home-period-field">
                  <span>開始日</span>
                  <input
                    id="input-new-home-start"
                    type="date"
                    className="home-date-input tabular"
                    value={newHomeStartDate}
                    onChange={(e) => setNewHomeStartDate(e.target.value)}
                  />
                </label>
                <span className="home-period-tilde" aria-hidden="true">
                  〜
                </span>
                <label className="home-period-field">
                  <span>終了日</span>
                  <input
                    id="input-new-home-end"
                    type="date"
                    className="home-date-input tabular"
                    value={newHomeEndDate}
                    onChange={(e) => setNewHomeEndDate(e.target.value)}
                  />
                </label>
              </div>
            </div>
            <LocationPickerPanel
              title="自宅地点を選択"
              confirmLabel="この座標を自宅に追加"
              initialLat={activeHome?.lat}
              initialLng={activeHome?.lng}
              frequentCandidates={frequentCandidates}
              onSelect={(loc) => {
                onAddHomeEntry(
                  loc,
                  newHomeStartDate.trim() || undefined,
                  newHomeEndDate.trim() || undefined
                );
                setEditingHome(false);
                setNewHomeStartDate('');
                setNewHomeEndDate('');
              }}
              onCancel={() => setEditingHome(false)}
            />
          </div>
        )}
      </section>

      {/* 3. Workplace Location Settings */}
      <section id="settings-work" className="surface-card" aria-label="職場地点の設定">
        <div className="card-header">
          <div>
            <h2 className="card-title summary-card-heading">
              <Building2 size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
              職場・通勤先の設定地点
            </h2>
            <p className="card-subtitle">
              登録した職場とその周辺の平日滞在を通勤として自動除外できます
            </p>
          </div>
          <div className="settings-head-actions">
            {isWorkCustomized && (
              <button
                id="btn-reset-work"
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  onResetWorkBases();
                  setAddingWork(false);
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />
                自動検出に戻す
              </button>
            )}
            <button
              id="btn-add-work"
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setAddingWork((v) => !v)}
            >
              <Plus size={14} aria-hidden="true" />
              {addingWork ? '閉じる' : '職場を追加'}
            </button>
          </div>
        </div>

        <div className="settings-row-item">
          <div className="settings-row-text">
            <strong>職場・通勤先をおでかけから除外する</strong>
            <span>ONの場合、下記の職場地点への通勤・平日ランチ等をおでかけ集計から除外します</span>
          </div>
          <button
            id="settings-toggle-exclude-work"
            type="button"
            role="switch"
            aria-checked={excludeWorkplaces}
            className={`privacy-toggle-chip ${excludeWorkplaces ? 'active' : ''}`}
            onClick={onToggleExcludeWorkplaces}
          >
            <span>{excludeWorkplaces ? 'ON' : 'OFF'}</span>
            <span className="toggle-track" aria-hidden="true">
              <span className="toggle-thumb" />
            </span>
          </button>
        </div>

        {activeWorkBases.length === 0 ? (
          <div className="summary-empty-note" style={{ marginTop: 10 }}>
            設定されている職場地点はありません。必要に応じて「職場を追加」から登録できます。
            {isWorkCustomized && detectedWorkBases.length > 0 && (
              <span>
                {' '}
                （自動検出候補: {detectedWorkBases.map((w) => w.areaLabel).join(' / ')}）
              </span>
            )}
          </div>
        ) : (
          <div className="location-list-stack">
            {activeWorkBases.map((w, idx) => (
              <div key={`${w.lat.toFixed(4)}-${w.lng.toFixed(4)}-${idx}`} className="location-card-item">
                <div className="location-card-main">
                  <div className="location-card-title-row">
                    <strong>{w.areaLabel}</strong>
                    <span className={`location-badge ${isWorkCustomized ? 'manual' : 'auto'}`}>
                      {isWorkCustomized ? 'カスタム' : '自動検出'}
                    </span>
                  </div>
                  <div className="location-card-meta tabular">
                    <span>
                      緯度 {w.lat.toFixed(5)} / 経度 {w.lng.toFixed(5)}
                    </span>
                    <span>· {w.source}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn-icon-danger"
                  aria-label={`${w.areaLabel} を職場から削除`}
                  title="この職場地点を削除"
                  onClick={() => onRemoveWorkBase(idx)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}

        {addingWork && (
          <LocationPickerPanel
            title="職場地点を追加"
            confirmLabel="この座標を職場に追加"
            frequentCandidates={frequentCandidates}
            onSelect={(loc) => {
              onAddWorkBase(loc);
              setAddingWork(false);
            }}
            onCancel={() => setAddingWork(false)}
          />
        )}
      </section>

      {/* 4. Privacy Settings */}
      <section id="settings-privacy" className="surface-card" aria-label="プライバシー設定">
        <div className="card-header">
          <div>
            <h2 className="card-title summary-card-heading">
              <Shield size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
              プライバシー設定
            </h2>
            <p className="card-subtitle">
              SNS共有や動画書き出し時に自宅付近の位置情報を保護します
            </p>
          </div>
        </div>

        <div className="settings-row-item">
          <div className="settings-row-text">
            <strong>自宅周辺5kmの経路・ピンを非表示</strong>
            <span>軌跡アニメーション・動画書き出しで自宅付近を自動でマスクします</span>
          </div>
          <button
            id="settings-toggle-hide-home"
            type="button"
            role="switch"
            aria-checked={hideHomeVicinity}
            className={`privacy-toggle-chip ${hideHomeVicinity ? 'active' : ''}`}
            onClick={onToggleHideHomeVicinity}
          >
            <span>{hideHomeVicinity ? 'ON' : 'OFF'}</span>
            <span className="toggle-track" aria-hidden="true">
              <span className="toggle-thumb" />
            </span>
          </button>
        </div>
      </section>

      {/* 5. Cinema Animation Defaults */}
      <section id="settings-privacy-cinema" className="surface-card" aria-label="軌跡アニメーション設定">
        <div className="card-header">
          <div>
            <h2 className="card-title summary-card-heading">
              <Orbit size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
              軌跡アニメーション設定
            </h2>
            <p className="card-subtitle">
              カメラ動作・再生速度の既定設定を変更できます
            </p>
          </div>
        </div>

        <div className="settings-row-item">
          <div className="settings-row-text">
            <strong>カメラ回転の強度</strong>
            <span>追従中のXY軸回転（開始・終了時は常に北向き）</span>
          </div>
          <div className="segmented" role="tablist" aria-label="カメラ回転の強度">
            {(['off', 'subtle', 'dynamic', 'extreme'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={cinemaRotation === mode}
                className={`segmented-btn ${cinemaRotation === mode ? 'active' : ''}`}
                style={{ padding: '5px 10px', minHeight: 30, fontSize: '0.76rem', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                onClick={() => onChangeCinemaRotation(mode)}
              >
                <Orbit size={12} aria-hidden="true" />
                {CAMERA_ROTATION_PRESETS[mode].label}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-divider" />

        <div className="settings-row-item">
          <div className="settings-row-text">
            <strong>軌跡アニメーションの再生速度</strong>
            <span>通常再生および動画書き出しのデフォルト速度</span>
          </div>
          <div className="segmented" role="tablist" aria-label="再生速度">
            {SPEED_OPTIONS.map((sp) => (
              <button
                key={sp}
                type="button"
                role="tab"
                aria-selected={cinemaSpeed === sp}
                className={`segmented-btn tabular ${cinemaSpeed === sp ? 'active' : ''}`}
                style={{ padding: '5px 10px', minHeight: 30, fontSize: '0.76rem' }}
                onClick={() => onChangeCinemaSpeed(sp)}
              >
                {sp}x
              </button>
            ))}
          </div>
        </div>

        <div className="settings-divider" />

        <div id="settings-cinema-hidden-locations" className="settings-excluded-section">
          <div className="settings-row-item" style={{ marginBottom: 10 }}>
            <div className="settings-row-text">
              <strong>軌跡アニメーションに表示したくない地点</strong>
              <span>
                実家や特定のスポットなど、サマリ集計には残しつつ軌跡アニメーション・動画に表示したくない地点を設定できます
              </span>
            </div>
            <button
              id="btn-add-cinema-hidden"
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                setAddingCinemaHidden((v) => !v);
                setHiddenCoordError(null);
              }}
            >
              {addingCinemaHidden ? (
                <>
                  <X size={13} aria-hidden="true" />
                  閉じる
                </>
              ) : (
                <>
                  <Plus size={13} aria-hidden="true" />
                  地点を追加
                </>
              )}
            </button>
          </div>

          {addingCinemaHidden && (
            <div id="cinema-hidden-picker" className="location-picker-panel" style={{ marginBottom: 12 }}>
              <div className="location-picker-head">
                <strong>非表示にする地点を選択</strong>
                <button
                  type="button"
                  className="btn-icon-subtle"
                  aria-label="ピッカーを閉じる"
                  onClick={() => setAddingCinemaHidden(false)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              <div className="segmented" role="tablist" style={{ marginBottom: 10 }}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={hiddenPickerTab === 'spots'}
                  className={`segmented-btn ${hiddenPickerTab === 'spots' ? 'active' : ''}`}
                  style={{ fontSize: '0.75rem', padding: '5px 10px' }}
                  onClick={() => setHiddenPickerTab('spots')}
                >
                  滞在スポットから選択
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={hiddenPickerTab === 'municipality'}
                  className={`segmented-btn ${hiddenPickerTab === 'municipality' ? 'active' : ''}`}
                  style={{ fontSize: '0.75rem', padding: '5px 10px' }}
                  onClick={() => setHiddenPickerTab('municipality')}
                >
                  市区町村で指定
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={hiddenPickerTab === 'coords'}
                  className={`segmented-btn ${hiddenPickerTab === 'coords' ? 'active' : ''}`}
                  style={{ fontSize: '0.75rem', padding: '5px 10px' }}
                  onClick={() => setHiddenPickerTab('coords')}
                >
                  座標を指定
                </button>
              </div>

              {hiddenPickerTab !== 'municipality' && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    marginBottom: 10,
                    flexWrap: 'wrap',
                    fontSize: '0.76rem',
                    color: 'var(--ink-muted)',
                  }}
                >
                  <span>非表示にする範囲:</span>
                  <div className="segmented" role="radiogroup" aria-label="非表示半径">
                    {[
                      { km: 0.5, label: '半径500m' },
                      { km: 2, label: '半径2km' },
                      { km: 5, label: '半径5km' },
                    ].map((opt) => (
                      <button
                        key={opt.km}
                        type="button"
                        role="radio"
                        aria-checked={hiddenRadiusKm === opt.km}
                        className={`segmented-btn ${hiddenRadiusKm === opt.km ? 'active' : ''}`}
                        style={{ fontSize: '0.72rem', padding: '3px 9px', minHeight: 26 }}
                        onClick={() => setHiddenRadiusKm(opt.km)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {hiddenPickerTab === 'spots' && (
                <div className="picker-search-wrap">
                  <div className="picker-search-input-box" style={{ marginBottom: 8 }}>
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="text"
                      className="picker-text-input"
                      placeholder="スポット名・市区町村名で絞り込み..."
                      value={hiddenSpotQuery}
                      onChange={(e) => setHiddenSpotQuery(e.target.value)}
                    />
                  </div>
                  <div className="picker-candidates-list" style={{ maxHeight: 220, overflowY: 'auto' }}>
                    {cinemaSpotCandidates.length === 0 ? (
                      <div className="summary-empty-note" style={{ padding: '12px' }}>
                        該当する滞在スポットがありません。
                      </div>
                    ) : (
                      cinemaSpotCandidates.map((spot) => {
                        const displayLabel = spot.primaryPlaceName
                          ? `${spot.primaryPlaceName}（${spot.municipality}）`
                          : spot.fullLabel;
                        const spotId = `spot:${spot.center.lat.toFixed(4)},${spot.center.lng.toFixed(4)}`;
                        const already = cinemaHiddenLocations.some((h) => h.id === spotId);
                        return (
                          <button
                            key={spot.id}
                            type="button"
                            className="picker-candidate-row"
                            disabled={already}
                            onClick={() => {
                              onAddCinemaHiddenLocation({
                                id: spotId,
                                kind: 'spot',
                                label: displayLabel,
                                lat: spot.center.lat,
                                lng: spot.center.lng,
                                radiusKm: hiddenRadiusKm,
                              });
                            }}
                          >
                            <div className="picker-candidate-main">
                              <span className="picker-candidate-name">{displayLabel}</span>
                              <span className="picker-candidate-sub tabular">
                                {spot.fullLabel} · {spot.visitCount}回訪問
                              </span>
                            </div>
                            <span className="picker-select-pill">
                              {already ? '設定済み' : '非表示に追加'}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {hiddenPickerTab === 'municipality' && (
                <div className="picker-search-wrap">
                  <div className="picker-search-input-box">
                    <Search size={14} aria-hidden="true" />
                    <input
                      type="text"
                      className="picker-text-input"
                      placeholder="非表示にしたい市区町村を検索（例: 鎌倉市、渋谷区）"
                      value={hiddenMuniQuery}
                      onChange={(e) => setHiddenMuniQuery(e.target.value)}
                    />
                  </div>
                  {hiddenMuniResults.length > 0 && (
                    <div className="picker-candidates-list" style={{ marginTop: 8 }}>
                      {hiddenMuniResults.map((m) => {
                        const muniId = `muni:${m.code}`;
                        const already = cinemaHiddenLocations.some((h) => h.id === muniId);
                        return (
                          <button
                            key={m.code}
                            type="button"
                            className="picker-candidate-row"
                            disabled={already}
                            onClick={() => {
                              onAddCinemaHiddenLocation({
                                id: muniId,
                                kind: 'municipality',
                                code: m.code,
                                label: m.fullLabel,
                              });
                              setHiddenMuniQuery('');
                            }}
                          >
                            <span className="picker-candidate-name">{m.fullLabel}</span>
                            <span className="picker-select-pill">
                              {already ? '設定済み' : '非表示に追加'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {hiddenPickerTab === 'coords' && (
                <div className="picker-coords-form">
                  <label className="picker-field" style={{ marginBottom: 8 }}>
                    <span>表示名（任意）</span>
                    <input
                      type="text"
                      className="picker-text-input"
                      placeholder="例: 実家、友人の家"
                      value={hiddenCoordLabel}
                      onChange={(e) => setHiddenCoordLabel(e.target.value)}
                    />
                  </label>
                  <div className="picker-coords-inputs">
                    <label className="picker-field">
                      <span>緯度 (Latitude)</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        className="picker-text-input tabular"
                        placeholder="例: 35.68123"
                        value={hiddenLatText}
                        onChange={(e) => setHiddenLatText(e.target.value)}
                      />
                    </label>
                    <label className="picker-field">
                      <span>経度 (Longitude)</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        className="picker-text-input tabular"
                        placeholder="例: 139.76712"
                        value={hiddenLngText}
                        onChange={(e) => setHiddenLngText(e.target.value)}
                      />
                    </label>
                  </div>
                  {hiddenCoordError && <p className="picker-error-text">{hiddenCoordError}</p>}
                  <div className="picker-coords-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        const lat = Number(hiddenLatText.trim());
                        const lng = Number(hiddenLngText.trim());
                        if (
                          !Number.isFinite(lat) ||
                          !Number.isFinite(lng) ||
                          lat < -90 ||
                          lat > 90 ||
                          lng < -180 ||
                          lng > 180
                        ) {
                          setHiddenCoordError('有効な緯度（-90〜90）と経度（-180〜180）を入力してください。');
                          return;
                        }
                        setHiddenCoordError(null);
                        const muni = lookupMunicipality(lat, lng);
                        const label = hiddenCoordLabel.trim() || `${muni.fullLabel}付近`;
                        onAddCinemaHiddenLocation({
                          id: `spot:${lat.toFixed(4)},${lng.toFixed(4)}`,
                          kind: 'spot',
                          label,
                          lat,
                          lng,
                          radiusKm: hiddenRadiusKm,
                        });
                        setHiddenCoordLabel('');
                        setHiddenLatText('');
                        setHiddenLngText('');
                      }}
                    >
                      <Check size={14} aria-hidden="true" />
                      非表示地点に追加
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {cinemaHiddenLocations.length > 0 ? (
            <div className="excluded-area-chips">
              {cinemaHiddenLocations.map((loc) => (
                <button
                  key={loc.id}
                  type="button"
                  className="work-exclude-pill manual"
                  title={`${loc.label} の非表示を解除`}
                  onClick={() => onRemoveCinemaHiddenLocation(loc.id)}
                >
                  <EyeOff size={11} aria-hidden="true" />
                  <span>
                    {loc.label}
                    {loc.kind === 'spot'
                      ? `（半径${(loc.radiusKm ?? 0.5) < 1 ? `${Math.round((loc.radiusKm ?? 0.5) * 1000)}m` : `${loc.radiusKm}km`}）`
                      : ''}
                  </span>
                  <X size={11} aria-hidden="true" />
                </button>
              ))}
            </div>
          ) : (
            <p className="settings-muted-note">
              軌跡アニメーションで非表示に設定されている地点はありません。
            </p>
          )}
        </div>
      </section>

      {/* 6. Place Name Resolution (Advanced: Google Places API New + Manual Labels) */}
      <PlaceNameSettingsCard
        trips={allTrips}
        googleApiKey={googleApiKey}
        onSaveGoogleApiKey={onSaveGoogleApiKey}
        placeNameEntries={placeNameEntries}
        onSaveManualPlaceName={onSaveManualPlaceName}
        onResolveApiPlaceName={onResolveApiPlaceName}
        onDeletePlaceName={onDeletePlaceName}
        onClearApiCache={onClearApiCache}
        onImportPlaceNames={onImportPlaceNames}
      />

      {/* 7. Data Management */}
      <section id="settings-data" className="surface-card" aria-label="読み込みデータ管理">
        <div className="settings-row-item">
          <div className="settings-row-text">
            <strong>読み込み中のタイムラインデータ</strong>
            <span className="tabular">
              {sourceFiles.join(', ')}（滞在 {visitCount.toLocaleString('ja-JP')}件 · 移動{' '}
              {activityCount.toLocaleString('ja-JP')}件）
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onResetData}
          >
            <FolderOpen size={14} aria-hidden="true" />
            ファイルを変更
          </button>
        </div>
      </section>
    </div>
  );
}
