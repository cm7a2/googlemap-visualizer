import { AlertCircle, FileJson, Lock, ShieldCheck, Smartphone, Sparkles, Upload } from 'lucide-react';
import { useRef, useState } from 'react';

interface ImportViewProps {
  onSelectFiles: (files: File[]) => void;
  onLoadSample: () => void;
  isParsing: boolean;
  progress: { stage: string; percent: number } | null;
  error: string | null;
}

export function ImportView({
  onSelectFiles,
  onLoadSample,
  isParsing,
  progress,
  error,
}: ImportViewProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFileList = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    onSelectFiles(files);
  };

  return (
    <div className="import-wrap">
      <section className="import-hero">
        <h1>おでかけの軌跡を、地図アニメーションで振り返る</h1>
        <p>
          GoogleマップのタイムラインJSONから、自宅から一定距離（10km / 30km / 50km / 100km以上）のおでかけを自動抽出。都道府県・市区町村ごとにグルーピングし、カードを選ぶだけで移動軌跡を地図上でアニメーション再生します。
        </p>
      </section>

      <div className="privacy-banner" role="note" aria-label="プライバシー保護の説明">
        <ShieldCheck size={22} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
        <div>
          <strong>完全ローカル処理・サーバ送信ゼロ</strong>
          選択されたJSONファイルはお使いのブラウザメモリ内のみで解析されます。位置情報や滞在履歴が外部サーバにアップロードされることは一切ありません。
        </div>
      </div>

      {error && (
        <div className="error-banner" role="alert">
          <AlertCircle size={19} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
          <div>{error}</div>
        </div>
      )}

      {isParsing && progress ? (
        <div className="progress-card" aria-live="polite">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <strong style={{ fontSize: '0.96rem' }}>タイムラインを解析中...</strong>
            <span className="mono" style={{ fontSize: '0.86rem', color: 'var(--accent)' }}>
              {progress.percent}%
            </span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${progress.percent}%` }} />
          </div>
          <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--ink-secondary)' }}>
            {progress.stage}
          </p>
        </div>
      ) : (
        <div
          id="timeline-file-dropzone"
          className={`dropzone ${dragging ? 'dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            handleFileList(e.dataTransfer.files);
          }}
        >
          <input
            ref={inputRef}
            id="timeline-file-input"
            type="file"
            accept=".json,application/json"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              handleFileList(e.target.files);
              e.target.value = '';
            }}
          />

          <div className="dropzone-icon">
            <FileJson size={28} aria-hidden="true" />
          </div>
          <h2>タイムラインJSONファイルを選択</h2>
          <p className="dropzone-desc">
            スマホの「ファイル」から選択、またはPCではここにドラッグ＆ドロップできます
          </p>

          <div className="dropzone-actions">
            <button
              id="btn-select-json"
              type="button"
              className="btn btn-primary"
              onClick={() => inputRef.current?.click()}
            >
              <Upload size={17} aria-hidden="true" />
              JSONファイルを選択
            </button>

            <button
              id="btn-load-sample"
              type="button"
              className="btn btn-secondary"
              onClick={onLoadSample}
            >
              <Sparkles size={17} aria-hidden="true" />
              サンプルデータで試す
            </button>
          </div>

          <p className="dropzone-formats">
            対応形式: Android <code className="mono">Timeline.json</code> ／ iPhone{' '}
            <code className="mono">location-history.json</code> ／ 旧Google Takeout（月別JSON 複数選択可）
          </p>
        </div>
      )}

      <section aria-label="スマホからのエクスポート手順">
        <h2
          style={{
            margin: '4px 0 10px',
            fontSize: '0.92rem',
            fontWeight: 700,
            color: 'var(--ink-secondary)',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <Smartphone size={16} aria-hidden="true" />
          スマホからJSONを書き出す手順
        </h2>
        <div className="guide-grid">
          <div className="guide-box">
            <h3>iPhone（iOS）の場合</h3>
            <ol className="guide-steps">
              <li>Googleマップアプリを開き、右上のプロフィールアイコンをタップ</li>
              <li>「設定」→「個人的なコンテンツ」または「位置情報とプライバシー」を開く</li>
              <li>「タイムラインデータをエクスポート」をタップ</li>
              <li>「ファイルに保存」で <code className="mono">location-history.json</code> を保存</li>
            </ol>
          </div>
          <div className="guide-box">
            <h3>Androidの場合</h3>
            <ol className="guide-steps">
              <li>端末の「設定」アプリを開き、「位置情報」→「位置情報サービス」へ</li>
              <li>「タイムライン」を開き、対象のGoogleアカウントを選択</li>
              <li>「タイムラインデータをエクスポート」をタップして続行</li>
              <li>端末内に保存された <code className="mono">Timeline.json</code> を選択</li>
            </ol>
          </div>
        </div>
      </section>

      <p
        style={{
          margin: '2px 0 0',
          fontSize: '0.78rem',
          color: 'var(--ink-muted)',
          display: 'flex',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <Lock size={14} aria-hidden="true" />
        エリア名（都道府県・主要都市）の判定も内蔵辞書でオフライン実行するため、座標の外部送信は行いません。
      </p>
    </div>
  );
}
