import {
  Building2,
  Check,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Pencil,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DetectedTrip } from '../types/timeline';
import { buildGoogleMapsLink, formatDurationMin } from '../utils/format';
import {
  extractOutingPlaceTargets,
  fetchGooglePlaceNamesBatch,
  parseImportedPlaceNameJson,
  type BatchPlaceFetchProgress,
  type ResolvedPlaceEntry,
} from '../utils/placeNameResolver';

interface PlaceNameSettingsCardProps {
  trips: DetectedTrip[];
  googleApiKey: string;
  onSaveGoogleApiKey: (apiKey: string) => void;
  placeNameEntries: Record<string, ResolvedPlaceEntry>;
  onSaveManualPlaceName: (placeKey: string, name: string) => void;
  onResolveApiPlaceName: (placeKey: string, entry: ResolvedPlaceEntry) => void;
  onDeletePlaceName: (placeKey: string) => void;
  onClearApiCache: () => void;
  onImportPlaceNames: (entries: Record<string, ResolvedPlaceEntry>) => void;
}

type SpotFilterMode = 'all' | 'unnamed' | 'named';
type BatchLimitOption = 20 | 50 | 100 | 0; // 0 = all

const SOURCE_BADGE_META: Record<
  'manual' | 'google_places' | 'json',
  { label: string; className: string }
> = {
  manual: { label: '手動', className: 'place-source-badge manual' },
  google_places: { label: 'API', className: 'place-source-badge api' },
  json: { label: 'JSON', className: 'place-source-badge json' },
};

export function PlaceNameSettingsCard({
  trips,
  googleApiKey,
  onSaveGoogleApiKey,
  placeNameEntries,
  onSaveManualPlaceName,
  onResolveApiPlaceName,
  onDeletePlaceName,
  onClearApiCache,
  onImportPlaceNames,
}: PlaceNameSettingsCardProps) {
  const [apiKeyDraft, setApiKeyDraft] = useState(googleApiKey);
  const [showApiKey, setShowApiKey] = useState(false);
  const [apiKeySavedFlash, setApiKeySavedFlash] = useState(false);
  const [batchLimit, setBatchLimit] = useState<BatchLimitOption>(50);

  const [isFetching, setIsFetching] = useState(false);
  const [fetchProgress, setFetchProgress] = useState<BatchPlaceFetchProgress | null>(null);
  const [statusMessage, setStatusMessage] = useState<{
    kind: 'ok' | 'err' | 'info';
    text: string;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [spotQuery, setSpotQuery] = useState('');
  const [spotFilter, setSpotFilter] = useState<SpotFilterMode>('all');
  const [visibleLimit, setVisibleLimit] = useState(30);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState('');
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const targets = useMemo(
    () => extractOutingPlaceTargets(trips, placeNameEntries),
    [trips, placeNameEntries]
  );

  const namedCount = useMemo(
    () => targets.filter((t) => t.nameSource !== 'none').length,
    [targets]
  );
  const fetchablePending = useMemo(
    () => targets.filter((t) => t.nameSource === 'none' && t.hasFetchablePlaceId),
    [targets]
  );
  const apiCacheCount = useMemo(
    () =>
      Object.values(placeNameEntries).filter((e) => e.source === 'google_places').length,
    [placeNameEntries]
  );
  const savedTotalCount = Object.keys(placeNameEntries).length;

  const filteredTargets = useMemo(() => {
    const q = spotQuery.trim().toLowerCase();
    return targets.filter((t) => {
      if (spotFilter === 'unnamed' && t.nameSource !== 'none') return false;
      if (spotFilter === 'named' && t.nameSource === 'none') return false;
      if (!q) return true;
      return (
        (t.currentName && t.currentName.toLowerCase().includes(q)) ||
        t.areaLabel.toLowerCase().includes(q) ||
        (t.category && t.category.toLowerCase().includes(q))
      );
    });
  }, [targets, spotFilter, spotQuery]);

  const effectiveKey = apiKeyDraft.trim() || googleApiKey.trim();
  const plannedFetchCount =
    batchLimit === 0
      ? fetchablePending.length
      : Math.min(batchLimit, fetchablePending.length);

  const handleSaveKey = () => {
    onSaveGoogleApiKey(apiKeyDraft.trim());
    setApiKeySavedFlash(true);
    window.setTimeout(() => setApiKeySavedFlash(false), 1800);
  };

  const handleClearKey = () => {
    setApiKeyDraft('');
    onSaveGoogleApiKey('');
    setStatusMessage({ kind: 'info', text: '保存されていた API キーを削除しました。' });
  };

  const handleStartBatchFetch = async () => {
    const keyToUse = effectiveKey;
    if (!keyToUse) {
      setStatusMessage({
        kind: 'err',
        text: '先に Google Places API (New) の API キーを入力してください。',
      });
      return;
    }
    if (keyToUse !== googleApiKey) {
      onSaveGoogleApiKey(keyToUse);
    }
    if (plannedFetchCount === 0) {
      setStatusMessage({
        kind: 'info',
        text: 'API 取得対象の未設定スポット（placeId あり）はありません。',
      });
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsFetching(true);
    setStatusMessage(null);
    setFetchProgress({
      completed: 0,
      total: plannedFetchCount,
      resolvedCount: 0,
      skippedCount: 0,
      failedCount: 0,
    });

    const outcome = await fetchGooglePlaceNamesBatch({
      apiKey: keyToUse,
      targets: fetchablePending,
      maxCount: plannedFetchCount,
      signal: controller.signal,
      onProgress: (p) => setFetchProgress(p),
      onResolved: (placeKey, entry) => onResolveApiPlaceName(placeKey, entry),
    });

    abortRef.current = null;
    setIsFetching(false);

    if (outcome.fatalError) {
      setStatusMessage({
        kind: 'err',
        text:
          outcome.resolvedCount > 0
            ? `${outcome.resolvedCount}件取得後に中断しました: ${outcome.fatalError}`
            : outcome.fatalError,
      });
    } else if (outcome.aborted) {
      setStatusMessage({
        kind: 'info',
        text: `取得を停止しました（${outcome.resolvedCount}件の場所名を保存済み）。`,
      });
    } else {
      const skippedText = outcome.skippedCount > 0 ? ` / 該当なし ${outcome.skippedCount}件` : '';
      const failedText = outcome.failedCount > 0 ? ` / 失敗 ${outcome.failedCount}件` : '';
      setStatusMessage({
        kind: 'ok',
        text: `${outcome.resolvedCount}件の場所名を取得しキャッシュに保存しました${skippedText}${failedText}。`,
      });
    }
  };

  const handleStopFetch = () => {
    abortRef.current?.abort();
  };

  const handleExportJson = () => {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      entries: placeNameEntries,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `odekake-place-names-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parseImportedPlaceNameJson(text);
      const count = Object.keys(imported).length;
      if (count === 0) {
        setStatusMessage({
          kind: 'err',
          text: '読み込める場所名データが見つかりませんでした。',
        });
        return;
      }
      onImportPlaceNames(imported);
      setStatusMessage({
        kind: 'ok',
        text: `${count}件の場所名データを読み込みました。`,
      });
    } catch {
      setStatusMessage({
        kind: 'err',
        text: 'JSON ファイルの読み込みに失敗しました。形式をご確認ください。',
      });
    } finally {
      if (importInputRef.current) {
        importInputRef.current.value = '';
      }
    }
  };

  const beginEdit = (placeKey: string, initialName?: string) => {
    setEditingKey(placeKey);
    setEditingDraft(initialName ?? '');
  };

  const commitEdit = () => {
    if (!editingKey) return;
    const trimmed = editingDraft.trim();
    if (trimmed) {
      onSaveManualPlaceName(editingKey, trimmed);
    }
    setEditingKey(null);
    setEditingDraft('');
  };

  return (
    <section
      id="settings-place-names"
      className="surface-card"
      aria-label="場所名の取得・管理"
    >
      <div className="card-header">
        <div>
          <h2 className="card-title summary-card-heading">
            <Building2 size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
            場所名（スポット）の取得・管理
          </h2>
          <p className="card-subtitle">
            Google Places API (New) による自動取得、または手動ラベル登録でスポット別の分析・ランキングが有効になります
          </p>
        </div>
        <span className="summary-count-pill tabular">
          {namedCount} / {targets.length} 取得済み
        </span>
      </div>

      {/* 1. Google Places API (New) Opt-in Section */}
      <div className="place-api-box">
        <div className="place-api-head">
          <strong className="place-api-title">
            <KeyRound size={14} style={{ color: 'var(--accent)' }} aria-hidden="true" />
            Google Places API (New) 自動取得（任意）
          </strong>
          <span className="place-api-privacy-pill">キー・取得結果はこのブラウザ内のみ保存</span>
        </div>
        <p className="place-api-desc">
          Google Cloud Console で <strong>Places API (New)</strong> を有効化した API キーを入力すると、お出かけ先スポットの{' '}
          <code>placeId</code> から施設名（<code>displayName</code>）を取得してブラウザにキャッシュします（1度取得した場所は再通信しません）。
        </p>

        <div className="place-api-key-row">
          <div className="picker-search-input-box place-api-input-wrap">
            <input
              id="input-google-places-api-key"
              type={showApiKey ? 'text' : 'password'}
              className="picker-text-input mono"
              placeholder="AIzaSy...（Google Maps Platform APIキー）"
              autoComplete="off"
              spellCheck={false}
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
            />
            <button
              type="button"
              className="btn-icon-subtle"
              style={{ width: 26, height: 26, border: 'none', background: 'transparent' }}
              title={showApiKey ? 'キーを隠す' : 'キーを表示'}
              aria-label={showApiKey ? 'APIキーを隠す' : 'APIキーを表示'}
              onClick={() => setShowApiKey((v) => !v)}
            >
              {showApiKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </button>
          </div>
          <button
            id="btn-save-google-api-key"
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={apiKeyDraft.trim() === googleApiKey}
            onClick={handleSaveKey}
          >
            <Check size={13} aria-hidden="true" />
            {apiKeySavedFlash ? '保存済み' : '保存'}
          </button>
          {(googleApiKey || apiKeyDraft) && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleClearKey}
            >
              クリア
            </button>
          )}
        </div>

        <div className="place-api-fetch-bar">
          <div className="place-api-limit-group">
            <span className="place-api-limit-label">1回の取得上限</span>
            <div className="segmented" role="radiogroup" aria-label="1回の取得上限">
              {([20, 50, 100, 0] as const).map((lim) => (
                <button
                  key={lim}
                  type="button"
                  role="radio"
                  aria-checked={batchLimit === lim}
                  className={`segmented-btn tabular ${batchLimit === lim ? 'active' : ''}`}
                  style={{ padding: '3px 8px', minHeight: 26, fontSize: '0.73rem' }}
                  disabled={isFetching}
                  onClick={() => setBatchLimit(lim)}
                >
                  {lim === 0 ? 'すべて' : `${lim}件`}
                </button>
              ))}
            </div>
          </div>

          {isFetching ? (
            <button
              id="btn-stop-place-fetch"
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleStopFetch}
            >
              <Square size={12} aria-hidden="true" />
              取得を停止
            </button>
          ) : (
            <button
              id="btn-fetch-place-names"
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!effectiveKey || plannedFetchCount === 0}
              onClick={handleStartBatchFetch}
            >
              <Sparkles size={13} aria-hidden="true" />
              {plannedFetchCount > 0
                ? `未取得スポットを取得 (${plannedFetchCount}件)`
                : fetchablePending.length === 0
                  ? '未取得の placeId はありません'
                  : '未取得スポットを取得'}
            </button>
          )}
        </div>

        {isFetching && fetchProgress && (
          <div className="place-fetch-progress">
            <div className="place-fetch-progress-head tabular">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Loader2 size={13} className="spin-icon" aria-hidden="true" />
                取得中 {fetchProgress.completed} / {fetchProgress.total} 件
                {fetchProgress.currentAreaLabel ? `（${fetchProgress.currentAreaLabel}）` : ''}
              </span>
              <span>成功 {fetchProgress.resolvedCount}件</span>
            </div>
            <div className="region-bar-track">
              <div
                className="region-bar-fill"
                style={{
                  width: `${Math.round((fetchProgress.completed / Math.max(1, fetchProgress.total)) * 100)}%`,
                }}
              />
            </div>
          </div>
        )}

        {statusMessage && (
          <div className={`place-status-banner ${statusMessage.kind}`} role="status">
            <span>{statusMessage.text}</span>
            <button
              type="button"
              className="btn-icon-subtle"
              style={{ width: 22, height: 22, border: 'none', background: 'transparent' }}
              aria-label="メッセージを閉じる"
              onClick={() => setStatusMessage(null)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <div className="settings-divider" />

      {/* 2. Spot List & Manual Labeling */}
      <div className="place-manual-section">
        <div className="place-manual-toolbar">
          <div className="picker-search-input-box" style={{ flex: 1, minWidth: 200 }}>
            <Search size={14} aria-hidden="true" />
            <input
              type="text"
              className="picker-text-input"
              placeholder="場所名・市区町村で絞り込み..."
              value={spotQuery}
              onChange={(e) => {
                setSpotQuery(e.target.value);
                setVisibleLimit(30);
              }}
            />
          </div>
          <div className="segmented" role="tablist" aria-label="スポット表示フィルタ">
            <button
              type="button"
              role="tab"
              aria-selected={spotFilter === 'all'}
              className={`segmented-btn tabular ${spotFilter === 'all' ? 'active' : ''}`}
              style={{ padding: '4px 9px', minHeight: 28, fontSize: '0.74rem' }}
              onClick={() => setSpotFilter('all')}
            >
              すべて ({targets.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={spotFilter === 'unnamed'}
              className={`segmented-btn tabular ${spotFilter === 'unnamed' ? 'active' : ''}`}
              style={{ padding: '4px 9px', minHeight: 28, fontSize: '0.74rem' }}
              onClick={() => setSpotFilter('unnamed')}
            >
              未設定 ({targets.length - namedCount})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={spotFilter === 'named'}
              className={`segmented-btn tabular ${spotFilter === 'named' ? 'active' : ''}`}
              style={{ padding: '4px 9px', minHeight: 28, fontSize: '0.74rem' }}
              onClick={() => setSpotFilter('named')}
            >
              取得済み ({namedCount})
            </button>
          </div>
        </div>

        {filteredTargets.length === 0 ? (
          <p className="settings-muted-note">
            {targets.length === 0
              ? '現在のお出かけ条件に該当するスポットがありません。'
              : '条件に一致するスポットがありません。'}
          </p>
        ) : (
          <div className="place-target-list">
            {filteredTargets.slice(0, visibleLimit).map((t) => {
              const isEditing = editingKey === t.placeKey;
              const badge = t.nameSource !== 'none' ? SOURCE_BADGE_META[t.nameSource] : null;
              const hasSavedEntry = Boolean(placeNameEntries[t.placeKey]);

              return (
                <div key={t.placeKey} className="place-target-row">
                  {isEditing ? (
                    <div className="place-target-edit-row">
                      <input
                        type="text"
                        className="picker-text-input place-inline-input"
                        placeholder="例：箱根湯本温泉、〇〇カフェ"
                        value={editingDraft}
                        autoFocus
                        onChange={(e) => setEditingDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitEdit();
                          } else if (e.key === 'Escape') {
                            setEditingKey(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={!editingDraft.trim()}
                        onClick={commitEdit}
                      >
                        <Check size={13} aria-hidden="true" />
                        保存
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setEditingKey(null)}
                      >
                        キャンセル
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="place-target-info">
                        <div className="place-target-name-line">
                          <span
                            className={`place-target-name ${t.currentName ? '' : 'unnamed'}`}
                          >
                            {t.currentName ?? '（場所名未設定）'}
                          </span>
                          {badge && <span className={badge.className}>{badge.label}</span>}
                          {t.category && (
                            <span className="place-category-tag">{t.category}</span>
                          )}
                        </div>
                        <div className="place-target-meta tabular">
                          <span>{t.areaLabel}</span>
                          <span>
                            お出かけ {t.outingCount}回 · 滞在 {formatDurationMin(t.durationMin)}
                          </span>
                        </div>
                      </div>

                      <div className="place-target-actions">
                        <a
                          href={buildGoogleMapsLink(t.lat, t.lng, t.placeId)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn-icon-subtle"
                          title="Google マップでこの地点を確認"
                          aria-label={`${t.currentName ?? t.areaLabel} をGoogleマップで確認`}
                        >
                          <ExternalLink size={13} aria-hidden="true" />
                        </a>
                        <button
                          type="button"
                          className="btn-icon-subtle"
                          title={t.currentName ? '場所名を編集' : '場所名を登録'}
                          aria-label={`${t.currentName ?? t.areaLabel} の場所名を編集`}
                          onClick={() => beginEdit(t.placeKey, t.currentName)}
                        >
                          <Pencil size={13} aria-hidden="true" />
                        </button>
                        {hasSavedEntry && (
                          <button
                            type="button"
                            className="btn-icon-subtle danger"
                            title="保存された場所名を削除"
                            aria-label={`${t.currentName ?? t.areaLabel} の保存済み場所名を削除`}
                            onClick={() => onDeletePlaceName(t.placeKey)}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}

            {filteredTargets.length > visibleLimit && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ alignSelf: 'center', marginTop: 4 }}
                onClick={() => setVisibleLimit((n) => n + 40)}
              >
                さらに表示（残り {filteredTargets.length - visibleLimit}件）
              </button>
            )}
          </div>
        )}
      </div>

      {/* 3. Dictionary Backup / Restore / Cache Clear */}
      <div className="place-dict-footer">
        <input
          ref={importInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleImportFile(e.target.files?.[0] ?? null);
          }}
        />
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={savedTotalCount === 0}
          onClick={handleExportJson}
        >
          <Download size={13} aria-hidden="true" />
          場所名JSONを書き出し ({savedTotalCount})
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => importInputRef.current?.click()}
        >
          <Upload size={13} aria-hidden="true" />
          JSONを読み込み
        </button>
        {apiCacheCount > 0 && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              onClearApiCache();
              setStatusMessage({
                kind: 'info',
                text: `API キャッシュ（${apiCacheCount}件）を削除しました（手動登録は保持されます）。`,
              });
            }}
          >
            <Trash2 size={13} aria-hidden="true" />
            APIキャッシュ削除 ({apiCacheCount})
          </button>
        )}
      </div>
    </section>
  );
}
