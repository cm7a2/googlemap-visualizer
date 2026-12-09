import { Check, Download, Image as ImageIcon, Share2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  SUMMARY_IMAGE_ASPECTS,
  SUMMARY_IMAGE_THEMES,
  exportSummaryPosterPng,
  renderSummaryPosterToCanvas,
  type SummaryImageAspectId,
  type SummaryImageThemeId,
  type SummaryPosterInput,
} from '../utils/summaryImageRenderer';
import { triggerBlobDownload } from '../utils/videoExporter';

interface SummaryImageCardProps {
  input: SummaryPosterInput;
}

export function SummaryImageCard({ input }: SummaryImageCardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [aspect, setAspect] = useState<SummaryImageAspectId>('story');
  const [theme, setTheme] = useState<SummaryImageThemeId>('midnight');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Re-render poster immediately whenever period, filter, aspect, or theme changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderSummaryPosterToCanvas(canvas, input, aspect, theme);
  }, [input, aspect, theme]);

  const showTempStatus = (msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => {
      setStatusMsg((curr) => (curr === msg ? null : curr));
    }, 2800);
  };

  const handleDownload = async () => {
    const canvas = canvasRef.current;
    if (!canvas || isBusy) return;
    setIsBusy(true);
    try {
      const { blob, filename } = await exportSummaryPosterPng(canvas, input.period, aspect);
      const url = URL.createObjectURL(blob);
      triggerBlobDownload(url, filename);
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      showTempStatus('PNG画像を保存しました');
    } catch (err) {
      showTempStatus(err instanceof Error ? err.message : '画像の保存に失敗しました');
    } finally {
      setIsBusy(false);
    }
  };

  const handleShare = async () => {
    const canvas = canvasRef.current;
    if (!canvas || isBusy) return;
    setIsBusy(true);
    try {
      const { blob, file, filename, canNativeShare } = await exportSummaryPosterPng(
        canvas,
        input.period,
        aspect
      );
      if (canNativeShare) {
        await navigator.share({
          files: [file],
          title: 'おでかけ振り返りサマリ',
        });
        showTempStatus('共有シートを開きました');
      } else {
        const url = URL.createObjectURL(blob);
        triggerBlobDownload(url, filename);
        window.setTimeout(() => URL.revokeObjectURL(url), 4000);
        showTempStatus('PNG画像をダウンロードしました');
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        showTempStatus('共有できませんでした。「PNG画像を保存」をお試しください');
      }
    } finally {
      setIsBusy(false);
    }
  };

  const preset = SUMMARY_IMAGE_ASPECTS[aspect];
  const canShareApi =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <section className="surface-card summary-poster-card" aria-label="SNS振り返りサマリ画像">
      <div className="card-header">
        <div>
          <h2 className="card-title" style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <ImageIcon size={17} style={{ color: 'var(--accent)' }} aria-hidden="true" />
            SNS振り返りサマリ画像
          </h2>
          <p className="card-subtitle">
            移動距離・都道府県・市区町村・おでかけ日数を1枚のポスター画像にまとめます（完全ローカル生成）
          </p>
        </div>

        <div className="summary-poster-actions">
          {canShareApi && (
            <button
              id="btn-share-summary-image"
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isBusy}
              onClick={handleShare}
            >
              <Share2 size={14} aria-hidden="true" />
              SNSで共有
            </button>
          )}
          <button
            id="btn-download-summary-image"
            type="button"
            className="btn btn-primary btn-sm"
            disabled={isBusy}
            onClick={handleDownload}
          >
            <Download size={14} aria-hidden="true" />
            PNG画像を保存
          </button>
        </div>
      </div>

      <div className="summary-poster-body">
        <div className="summary-poster-controls">
          <div className="summary-control-group">
            <span className="summary-control-label">画像サイズ</span>
            <div className="segmented" role="tablist" aria-label="サマリ画像サイズ">
              {Object.values(SUMMARY_IMAGE_ASPECTS).map((p) => (
                <button
                  key={p.id}
                  id={`summary-aspect-${p.id}`}
                  type="button"
                  role="tab"
                  aria-selected={aspect === p.id}
                  className={`segmented-btn ${aspect === p.id ? 'active' : ''}`}
                  style={{ padding: '5px 11px', minHeight: 30, fontSize: '0.78rem' }}
                  onClick={() => setAspect(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="summary-control-group">
            <span className="summary-control-label">デザインテーマ</span>
            <div className="segmented" role="tablist" aria-label="サマリ画像テーマ">
              {Object.values(SUMMARY_IMAGE_THEMES).map((t) => (
                <button
                  key={t.id}
                  id={`summary-theme-${t.id}`}
                  type="button"
                  role="tab"
                  aria-selected={theme === t.id}
                  className={`segmented-btn ${theme === t.id ? 'active' : ''}`}
                  style={{ padding: '5px 11px', minHeight: 30, fontSize: '0.78rem' }}
                  onClick={() => setTheme(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="summary-poster-meta tabular">
            <span>
              出力解像度: {preset.width} × {preset.height} px（PNG）
            </span>
            {input.hideHomeVicinity && <span>· 自宅周辺5kmマスク適用中</span>}
          </div>

          {statusMsg && (
            <div className="summary-poster-status" role="status" aria-live="polite">
              <Check size={14} aria-hidden="true" />
              <span>{statusMsg}</span>
            </div>
          )}
        </div>

        <div className="summary-poster-preview-stage">
          <canvas
            ref={canvasRef}
            id="summary-poster-canvas"
            className={`summary-poster-canvas aspect-${aspect}`}
            aria-label="おでかけ振り返りサマリ画像のプレビュー"
          />
        </div>
      </div>
    </section>
  );
}
