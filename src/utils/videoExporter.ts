import type * as maplibregl from 'maplibre-gl';
import type { LatLng } from '../types/timeline';
import { drawGlowingTrajectory, drawVideoHudOverlay } from './cinemaCanvasRenderer';
import { sampleCinemaFrame, type AnimatedOutingTrack } from './routeAnimation';

export type VideoAspectId = 'reels' | 'square' | 'wide';

export interface VideoAspectPreset {
  id: VideoAspectId;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
}

export const VIDEO_ASPECT_PRESETS: Record<VideoAspectId, VideoAspectPreset> = {
  reels: {
    id: 'reels',
    label: '9:16 縦型（Instagram リール）',
    shortLabel: '9:16',
    width: 720,
    height: 1280,
  },
  square: {
    id: 'square',
    label: '1:1 正方形（フィード）',
    shortLabel: '1:1',
    width: 1080,
    height: 1080,
  },
  wide: {
    id: 'wide',
    label: '16:9 横型（ワイド）',
    shortLabel: '16:9',
    width: 1280,
    height: 720,
  },
};

export interface SupportedVideoFormat {
  mimeType: string;
  extension: 'mp4' | 'webm';
  isMp4: boolean;
}

export function pickSupportedVideoFormat(): SupportedVideoFormat | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return null;
  }

  // Prefer plain video/mp4 first (highest compatibility on iOS Safari & modern Chrome/Edge)
  const candidates: Array<{ mimeType: string; extension: 'mp4' | 'webm'; isMp4: boolean }> = [
    { mimeType: 'video/mp4', extension: 'mp4', isMp4: true },
    { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4', isMp4: true },
    { mimeType: 'video/mp4;codecs=avc1', extension: 'mp4', isMp4: true },
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm', isMp4: false },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm', isMp4: false },
    { mimeType: 'video/webm', extension: 'webm', isMp4: false },
  ];

  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) {
        return c;
      }
    } catch {
      // Ignore browser quirks
    }
  }
  return { mimeType: '', extension: 'mp4', isMp4: true };
}

export interface ExportVideoOptions {
  map: maplibregl.Map;
  track: AnimatedOutingTrack;
  homeBase: LatLng | null;
  isDark: boolean;
  aspect: VideoAspectId;
  durationMs?: number;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
}

export interface ExportVideoResult {
  blob: Blob;
  blobUrl: string;
  file: File;
  filename: string;
  extension: 'mp4' | 'webm';
  isMp4: boolean;
  sizeBytes: number;
  canNativeShare: boolean;
}

function sanitizeFilename(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return cleaned || 'outing';
}

function waitForMapFrame(map: maplibregl.Map, maxMs = 500): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const timer = window.setTimeout(finish, maxMs);
    map.once('idle', () => {
      window.clearTimeout(timer);
      finish();
    });
    map.triggerRepaint();
  });
}

export function triggerBlobDownload(blobUrl: string, filename: string): void {
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function isLikelyMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
}

/**
 * Records the glowing cinema trajectory + live top-left HUD composited over the MapLibre GL
 * WebGL basemap into an Instagram-ready MP4 (or WebM) video Blob/File.
 * Returns the Blob URL and File so smartphones can save via fresh-gesture Share Sheet or direct download.
 */
export async function exportTrajectoryVideo({
  map,
  track,
  homeBase,
  isDark,
  aspect,
  durationMs,
  onProgress,
  signal,
}: ExportVideoOptions): Promise<ExportVideoResult> {
  const format = pickSupportedVideoFormat();
  if (!format) {
    throw new Error('お使いのブラウザは動画書き出し（MediaRecorder）に対応していません。');
  }

  const preset = VIDEO_ASPECT_PRESETS[aspect];
  const outW = preset.width;
  const outH = preset.height;
  const targetRatio = outW / outH;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  if (typeof outCanvas.captureStream !== 'function') {
    throw new Error('このブラウザ環境は動画キャプチャ（captureStream）に未対応です。');
  }

  const ctx = outCanvas.getContext('2d');
  if (!ctx) {
    throw new Error('動画描画キャンバスの初期化に失敗しました。');
  }

  // Save current camera so we can restore cleanly after recording
  const prevCenter = map.getCenter();
  const prevZoom = map.getZoom();
  const prevBearing = map.getBearing();
  const prevPitch = map.getPitch();

  const mapCanvas = map.getCanvas();
  const cssW = mapCanvas.clientWidth || mapCanvas.width;
  const cssH = mapCanvas.clientHeight || mapCanvas.height;
  const devScaleX = mapCanvas.width / Math.max(1, cssW);
  const devScaleY = mapCanvas.height / Math.max(1, cssH);

  let cropW: number;
  let cropH: number;
  if (cssW / Math.max(1, cssH) > targetRatio) {
    cropH = cssH;
    cropW = cssH * targetRatio;
  } else {
    cropW = cssW;
    cropH = cssW / targetRatio;
  }
  const cropLeft = (cssW - cropW) / 2;
  const cropTop = (cssH - cropH) / 2;

  const hudSafeTop = Math.round(cropH * (aspect === 'reels' ? 0.24 : 0.28));
  const safeBottom = Math.round(cropH * 0.1);
  const safeSide = Math.round(cropW * 0.11);

  const [[minLng, minLat], [maxLng, maxLat]] = track.bounds;
  const maxHalfW = Math.max(0, cssW / 2 - 48);
  const maxHalfH = Math.max(0, cssH / 2 - 48);
  map.fitBounds(
    [
      [minLng, minLat],
      [maxLng, maxLat],
    ],
    {
      padding: {
        top: Math.min(maxHalfH, cropTop + hudSafeTop),
        bottom: Math.min(maxHalfH, cropTop + safeBottom),
        left: Math.min(maxHalfW, cropLeft + safeSide),
        right: Math.min(maxHalfW, cropLeft + safeSide),
      },
      maxZoom: 11.2,
      duration: 0,
    }
  );

  await waitForMapFrame(map, 550);

  if (signal?.aborted) {
    map.jumpTo({ center: prevCenter, zoom: prevZoom, bearing: prevBearing, pitch: prevPitch });
    throw new DOMException('キャンセルされました', 'AbortError');
  }

  const srcX = cropLeft * devScaleX;
  const srcY = cropTop * devScaleY;
  const srcW = cropW * devScaleX;
  const srcH = cropH * devScaleY;

  const projectToVideo = (lngLat: [number, number]) => {
    const p = map.project(lngLat);
    return {
      x: ((p.x - cropLeft) / Math.max(1, cropW)) * outW,
      y: ((p.y - cropTop) / Math.max(1, cropH)) * outH,
    };
  };

  const animMs =
    durationMs ??
    (track.isPeriodTrack
      ? Math.min(11500, Math.max(7000, 4800 + track.outingCount * 600))
      : 6500);
  const holdEndMs = 900;
  const totalMs = animMs + holdEndMs;

  const stream = outCanvas.captureStream(30);
  const chunks: BlobPart[] = [];

  let recorder: MediaRecorder;
  try {
    const recorderOptions: MediaRecorderOptions = {
      videoBitsPerSecond: 5_000_000,
    };
    if (format.mimeType) {
      recorderOptions.mimeType = format.mimeType;
    }
    recorder = new MediaRecorder(stream, recorderOptions);
  } catch {
    // Graceful fallback if specific codec/bitrate options are rejected by mobile Safari/WebView
    recorder = new MediaRecorder(stream);
  }

  const actualMime = recorder.mimeType || format.mimeType || 'video/mp4';
  const isMp4 = actualMime.toLowerCase().includes('mp4');
  const extension: 'mp4' | 'webm' = isMp4 ? 'mp4' : 'webm';

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: actualMime }));
    };
    recorder.onerror = () => {
      reject(new Error('動画の録画中にエラーが発生しました。'));
    };
  });

  const drawCompositeFrame = (progress: number, clockMs: number) => {
    ctx.fillStyle = isDark ? '#0b1220' : '#eaeff3';
    ctx.fillRect(0, 0, outW, outH);
    try {
      ctx.drawImage(mapCanvas, srcX, srcY, srcW, srcH, 0, 0, outW, outH);
    } catch {
      // Fallback if WebGL buffer was briefly unavailable
    }

    if (isDark) {
      const vig = ctx.createRadialGradient(
        outW / 2,
        outH / 2,
        Math.min(outW, outH) * 0.35,
        outW / 2,
        outH / 2,
        Math.max(outW, outH) * 0.72
      );
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(4,8,16,0.34)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, outW, outH);
    }

    const frame = sampleCinemaFrame(track, progress);
    const scaleFactor = Math.min(outW, outH) / 640;
    drawGlowingTrajectory({
      ctx,
      width: outW,
      height: outH,
      track,
      frame,
      homeBase,
      project: projectToVideo,
      isDark,
      clockMs,
      scaleFactor,
    });

    drawVideoHudOverlay(ctx, outW, outH, track, frame);
  };

  try {
    // Paint frame 0 before starting MediaRecorder so first frame is never blank
    drawCompositeFrame(0, 0);
    // Start WITHOUT a short timeslice — much more reliable for MP4 container muxing on iOS Safari!
    recorder.start();

    const startWallMs = performance.now();

    await new Promise<void>((resolve, reject) => {
      const step = (now: number) => {
        if (signal?.aborted) {
          reject(new DOMException('キャンセルされました', 'AbortError'));
          return;
        }
        const elapsed = now - startWallMs;
        const progress = Math.min(1, elapsed / animMs);
        drawCompositeFrame(progress, elapsed);
        onProgress?.(Math.min(99, Math.round((elapsed / totalMs) * 100)));

        if (elapsed >= totalMs) {
          resolve();
          return;
        }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    const blob = await stopPromise;
    if (blob.size === 0) {
      throw new Error('動画データを生成できませんでした（0バイト）。SafariまたはChromeの最新版でお試しください。');
    }

    onProgress?.(100);

    const filename = `odekake_${sanitizeFilename(track.title)}_${preset.shortLabel.replace(':', 'x')}.${extension}`;
    const blobUrl = URL.createObjectURL(blob);
    const file = new File([blob], filename, { type: actualMime });

    let canNativeShare = false;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function') {
        canNativeShare = navigator.canShare({ files: [file] });
      }
    } catch {
      canNativeShare = false;
    }

    // On desktop browsers, auto-trigger download right away; on smartphones, the Ready Sheet provides fresh-tap Save/Share buttons!
    if (!isLikelyMobileDevice()) {
      triggerBlobDownload(blobUrl, filename);
    }

    return {
      blob,
      blobUrl,
      file,
      filename,
      extension,
      isMp4,
      sizeBytes: blob.size,
      canNativeShare,
    };
  } finally {
    if (recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    for (const t of stream.getTracks()) {
      t.stop();
    }
    map.jumpTo({ center: prevCenter, zoom: prevZoom, bearing: prevBearing, pitch: prevPitch });
  }
}
