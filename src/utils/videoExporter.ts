import type * as maplibregl from 'maplibre-gl';
import type { LatLng } from '../types/timeline';
import {
  buildCinemaCameraPlan,
  sampleCinemaCamera,
  type CameraPose,
  type CameraRotationMode,
} from './cinemaCamera';
import {
  buildFixedCalloutOffsets,
  drawGlowingTrajectory,
  drawVideoHudOverlay,
  type FixedCalloutOffset,
} from './cinemaCanvasRenderer';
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

function getCandidateVideoFormats(): SupportedVideoFormat[] {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return [];
  }

  const all: SupportedVideoFormat[] = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E', extension: 'mp4', isMp4: true },
    { mimeType: 'video/mp4;codecs=avc1.4D401E', extension: 'mp4', isMp4: true },
    { mimeType: 'video/mp4;codecs=avc1', extension: 'mp4', isMp4: true },
    { mimeType: 'video/mp4', extension: 'mp4', isMp4: true },
    { mimeType: 'video/webm;codecs=vp9', extension: 'webm', isMp4: false },
    { mimeType: 'video/webm;codecs=vp8', extension: 'webm', isMp4: false },
    { mimeType: 'video/webm', extension: 'webm', isMp4: false },
  ];

  const supported: SupportedVideoFormat[] = [];
  for (const c of all) {
    try {
      if (
        typeof MediaRecorder.isTypeSupported !== 'function' ||
        MediaRecorder.isTypeSupported(c.mimeType)
      ) {
        supported.push(c);
      }
    } catch {
      // Ignore browser quirks
    }
  }
  // Always keep browser-default fallback at the end
  supported.push({ mimeType: '', extension: 'mp4', isMp4: true });
  return supported;
}

export function pickSupportedVideoFormat(): SupportedVideoFormat | null {
  const list = getCandidateVideoFormats();
  return list.length > 0 ? list[0] : null;
}

export interface VideoExportTiming {
  animDurationMs: number;
  closingHoldMs: number;
  totalRecordMs: number;
}

/**
 * Computes deterministic recording duration (animation + closing overview hold)
 * scaled by the user's chosen playback speed.
 */
export function computeVideoExportTiming({
  isPeriodTrack,
  outingCount,
  recommendedExtraMs = 0,
  speed = 1,
  durationMs,
}: {
  isPeriodTrack: boolean;
  outingCount: number;
  recommendedExtraMs?: number;
  speed?: number;
  durationMs?: number;
}): VideoExportTiming {
  const baseTotalMs =
    (durationMs ??
      (isPeriodTrack
        ? Math.min(23000, Math.max(15000, 10800 + outingCount * 760))
        : 12200)) + recommendedExtraMs;
  const safeSpeed = Math.max(0.4, Math.min(2.5, speed || 1));
  const animDurationMs = Math.min(36000, Math.max(6000, Math.round(baseTotalMs / safeSpeed)));
  const closingHoldMs = 650;
  return {
    animDurationMs,
    closingHoldMs,
    totalRecordMs: animDurationMs + closingHoldMs,
  };
}

export interface ExportVideoOptions {
  map: maplibregl.Map;
  track: AnimatedOutingTrack;
  homeBase: LatLng | null;
  isDark: boolean;
  aspect: VideoAspectId;
  speed?: number;
  rotationMode?: CameraRotationMode;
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

function jumpMapAndWaitForRender(
  map: maplibregl.Map,
  pose: CameraPose,
  maxMs = 36
): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    const timer = window.setTimeout(finish, maxMs);
    // Attach listener BEFORE jumpTo so synchronous or immediate next-frame renders are never missed
    map.once('render', () => {
      window.clearTimeout(timer);
      finish();
    });
    map.jumpTo({
      center: [pose.lng, pose.lat],
      zoom: pose.zoom,
      pitch: pose.pitch,
      bearing: pose.bearing,
    });
    map.triggerRepaint();
  });
}

function waitMs(ms: number): Promise<void> {
  if (ms <= 4) {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function poseChanged(a: CameraPose | null, b: CameraPose): boolean {
  if (!a) return true;
  return (
    Math.abs(a.lng - b.lng) > 1e-6 ||
    Math.abs(a.lat - b.lat) > 1e-6 ||
    Math.abs(a.zoom - b.zoom) > 1e-4 ||
    Math.abs(a.pitch - b.pitch) > 1e-3 ||
    Math.abs(a.bearing - b.bearing) > 1e-3
  );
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

function createRecorder(
  stream: MediaStream,
  candidates: SupportedVideoFormat[]
): { recorder: MediaRecorder; selectedFormat: SupportedVideoFormat } {
  let lastErr: unknown = null;

  for (const cand of candidates) {
    const optionVariants: MediaRecorderOptions[] = cand.mimeType
      ? [{ mimeType: cand.mimeType, videoBitsPerSecond: 4_500_000 }, { mimeType: cand.mimeType }]
      : [{}];

    for (const opts of optionVariants) {
      try {
        const rec =
          Object.keys(opts).length > 0 ? new MediaRecorder(stream, opts) : new MediaRecorder(stream);
        return { recorder: rec, selectedFormat: cand };
      } catch (err) {
        lastErr = err;
      }
    }
  }

  throw new Error(
    `動画レコーダーの起動に失敗しました（${lastErr instanceof Error ? lastErr.message : '未対応フォーマット'}）`
  );
}

/**
 * Records the glowing cinema trajectory + live top-left HUD composited over the MapLibre GL
 * WebGL basemap into an Instagram-ready MP4 (or WebM) video Blob/File.
 *
 * Keeps the recording canvas non-occluded in the DOM for Chromium & iOS Safari WebKit
 * captureStream() reliability and records without timeslice so MP4 containers always
 * contain a single complete moov/duration atom without cutting off early.
 */
export async function exportTrajectoryVideo({
  map,
  track,
  homeBase,
  isDark,
  aspect,
  speed = 1,
  rotationMode = 'dynamic',
  durationMs,
  onProgress,
  signal,
}: ExportVideoOptions): Promise<ExportVideoResult> {
  const candidates = getCandidateVideoFormats();
  if (candidates.length === 0) {
    throw new Error('お使いのブラウザは動画書き出し（MediaRecorder）に対応していません。');
  }

  const preset = VIDEO_ASPECT_PRESETS[aspect];
  const outW = preset.width;
  const outH = preset.height;
  const targetRatio = outW / outH;

  // Keep recording canvas unoccluded (high z-index, subtle 1% opacity) so browser compositors
  // never throttle or halt captureStream() mid-recording!
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  outCanvas.style.position = 'fixed';
  outCanvas.style.top = '0';
  outCanvas.style.left = '0';
  outCanvas.style.width = '32px';
  outCanvas.style.height = '32px';
  outCanvas.style.opacity = '0.01';
  outCanvas.style.pointerEvents = 'none';
  outCanvas.style.zIndex = '9999';
  document.body.appendChild(outCanvas);

  const cleanupCanvas = () => {
    if (outCanvas.parentNode) {
      outCanvas.parentNode.removeChild(outCanvas);
    }
  };

  if (typeof outCanvas.captureStream !== 'function') {
    cleanupCanvas();
    throw new Error('このブラウザ環境は動画キャプチャ（captureStream）に未対応です。');
  }

  const ctx = outCanvas.getContext('2d');
  if (!ctx) {
    cleanupCanvas();
    throw new Error('動画描画キャンバスの初期化に失敗しました。');
  }

  // Save current camera so we can restore cleanly after recording
  const prevCenter = map.getCenter();
  const prevZoom = map.getZoom();
  const prevBearing = map.getBearing();
  const prevPitch = map.getPitch();

  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;

  try {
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
    // Start and end due north (bearing 0°) with a subtle bird's-eye angle (18°)
    const exportPitch = 18;
    const exportBearing = 0;
    const exportPadding = {
      top: Math.min(maxHalfH, cropTop + hudSafeTop),
      bottom: Math.min(maxHalfH, cropTop + safeBottom),
      left: Math.min(maxHalfW, cropLeft + safeSide),
      right: Math.min(maxHalfW, cropLeft + safeSide),
    };
    const cam = map.cameraForBounds(
      [
        [minLng, minLat],
        [maxLng, maxLat],
      ],
      {
        padding: exportPadding,
        maxZoom: 10.8,
      }
    );
    if (cam && cam.center) {
      map.jumpTo({
        center: cam.center,
        zoom: Math.max(2, (cam.zoom ?? 6) - 0.28),
        pitch: exportPitch,
        bearing: exportBearing,
      });
    } else {
      map.fitBounds(
        [
          [minLng, minLat],
          [maxLng, maxLat],
        ],
        {
          padding: exportPadding,
          maxZoom: 10.8,
          pitch: exportPitch,
          bearing: exportBearing,
          duration: 0,
        }
      );
    }

    await waitForMapFrame(map, 550);

    if (signal?.aborted) {
      throw new DOMException('キャンセルされました', 'AbortError');
    }

    const overviewCenter = map.getCenter();
    const exportOverview: CameraPose = {
      lng: overviewCenter.lng,
      lat: overviewCenter.lat,
      zoom: map.getZoom(),
      pitch: exportPitch,
      bearing: exportBearing,
    };
    const cameraPlan = buildCinemaCameraPlan(
      track,
      exportOverview,
      {
        width: cropW,
        height: cropH,
      },
      rotationMode
    );

    // Clamp source crop rect strictly inside integer canvas bounds (prevents Safari IndexSizeError!)
    const srcX = Math.max(0, Math.min(mapCanvas.width - 1, Math.floor(cropLeft * devScaleX)));
    const srcY = Math.max(0, Math.min(mapCanvas.height - 1, Math.floor(cropTop * devScaleY)));
    const srcW = Math.max(1, Math.min(mapCanvas.width - srcX, Math.floor(cropW * devScaleX)));
    const srcH = Math.max(1, Math.min(mapCanvas.height - srcY, Math.floor(cropH * devScaleY)));

    const projectToVideo = (lngLat: [number, number]) => {
      const p = map.project(lngLat);
      return {
        x: ((p.x - cropLeft) / Math.max(1, cropW)) * outW,
        y: ((p.y - cropTop) / Math.max(1, cropH)) * outH,
      };
    };

    const scaleFactor = Math.min(outW, outH) / 640;
    const calloutFontSize = Math.max(10, Math.round((outW < 460 ? 10.5 : 11.5) * scaleFactor));
    ctx.save();
    ctx.font = `600 ${calloutFontSize}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;
    const fixedCalloutOffsets: Map<string, FixedCalloutOffset> = buildFixedCalloutOffsets({
      stops: track.stops.map((stop) => ({
        stop,
        pt: projectToVideo([stop.center.lng, stop.center.lat]),
      })),
      width: outW,
      height: outH,
      scaleFactor,
      measureTextWidth: (label) => ctx.measureText(label).width,
    });
    ctx.restore();

    const vignetteGrad = isDark
      ? (() => {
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
          return vig;
        })()
      : null;

    const timing = computeVideoExportTiming({
      isPeriodTrack: track.isPeriodTrack,
      outingCount: track.outingCount,
      recommendedExtraMs: cameraPlan.recommendedExtraMs,
      speed,
      durationMs,
    });

    const drawCompositeFrame = (
      timelineT: number,
      routeProgress: number,
      clockMs: number,
      overnightGlows: Record<string, number>
    ) => {
      ctx.fillStyle = isDark ? '#060e1c' : '#eaeff3';
      ctx.fillRect(0, 0, outW, outH);
      try {
        ctx.drawImage(mapCanvas, srcX, srcY, srcW, srcH, 0, 0, outW, outH);
      } catch {
        // Fallback if WebGL buffer was briefly unavailable
      }

      if (vignetteGrad) {
        ctx.fillStyle = vignetteGrad;
        ctx.fillRect(0, 0, outW, outH);
      }

      const frame = sampleCinemaFrame(track, routeProgress, {
        timelineT,
        stopReachTimelineT: cameraPlan.stopReachTimelineT,
      });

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
        fixedCalloutOffsets,
        overnightGlows,
      });

      drawVideoHudOverlay(
        ctx,
        outW,
        outH,
        track,
        frame,
        timelineT > 0.06 && timelineT < 0.86
      );
    };

    // Paint initial overview frame before attaching captureStream so first frame is never blank
    drawCompositeFrame(0, 0, 0, {});

    const TARGET_FPS = 30;
    const FRAME_INTERVAL_MS = 1000 / TARGET_FPS;
    stream = outCanvas.captureStream(TARGET_FPS);
    const created = createRecorder(stream, candidates);
    recorder = created.recorder;
    const selectedFormat = created.selectedFormat;

    const chunks: BlobPart[] = [];
    let observedChunkMime = '';

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        if (!observedChunkMime && ev.data.type) {
          observedChunkMime = ev.data.type;
        }
        chunks.push(ev.data);
      }
    };

    const stopPromise = new Promise<Blob>((resolve, reject) => {
      let settled = false;
      const finishOk = () => {
        if (settled) return;
        settled = true;
        const resolvedMime =
          observedChunkMime || recorder?.mimeType || selectedFormat.mimeType || 'video/mp4';
        resolve(new Blob(chunks, { type: resolvedMime }));
      };
      const finishErr = (msg: string) => {
        if (settled) return;
        settled = true;
        reject(new Error(msg));
      };

      recorder!.onstop = finishOk;
      recorder!.onerror = (ev) => {
        const detail =
          (ev as { error?: { message?: string } }).error?.message || 'エンコードエラー';
        finishErr(`動画の録画中にエラーが発生しました（${detail}）。`);
      };
    });

    // Start WITHOUT timeslice so MP4/WebM writes a single contiguous container with full duration metadata!
    recorder.start();

    const startWallMs = performance.now();
    let lastPose: CameraPose | null = exportOverview;
    let lastReportedPct = -1;
    let frameIndex = 0;

    while (true) {
      if (signal?.aborted) {
        throw new DOMException('キャンセルされました', 'AbortError');
      }
      if (recorder.state === 'inactive') {
        break;
      }

      const elapsed = performance.now() - startWallMs;
      const timelineT = Math.min(1, elapsed / timing.animDurationMs);
      const camSample = sampleCinemaCamera(cameraPlan, timelineT);

      if (poseChanged(lastPose, camSample.pose)) {
        await jumpMapAndWaitForRender(map, camSample.pose, 34);
        lastPose = camSample.pose;
      }

      drawCompositeFrame(
        timelineT,
        camSample.routeProgress,
        performance.now() - startWallMs,
        camSample.overnightGlows
      );

      frameIndex += 1;
      const pct = Math.min(99, Math.round((elapsed / timing.totalRecordMs) * 100));
      if (pct !== lastReportedPct) {
        lastReportedPct = pct;
        onProgress?.(pct);
      }

      if (elapsed >= timing.totalRecordMs) {
        break;
      }

      // Pace to ~30fps so high-refresh displays don't overflow encoder buffers while slow devices never stall
      const nextTargetMs = frameIndex * FRAME_INTERVAL_MS;
      const waitBudget = nextTargetMs - (performance.now() - startWallMs);
      await waitMs(Math.max(0, Math.min(FRAME_INTERVAL_MS, waitBudget)));
    }

    // Stop cleanly without calling requestData() beforehand (avoids Safari/Chrome MP4 truncation!)
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }

    const blob = await Promise.race([
      stopPromise,
      new Promise<Blob>((_, reject) =>
        window.setTimeout(
          () => reject(new Error('動画の最終書き出しがタイムアウトしました。')),
          12000
        )
      ),
    ]);

    if (blob.size === 0) {
      throw new Error(
        '動画データを生成できませんでした（0バイト）。最新版の Safari または Chrome でお試しください。'
      );
    }

    const resolvedMime = blob.type || recorder.mimeType || selectedFormat.mimeType || 'video/mp4';
    const isMp4 = resolvedMime.toLowerCase().includes('mp4');
    const extension: 'mp4' | 'webm' = isMp4 ? 'mp4' : 'webm';

    onProgress?.(100);

    const filename = `odekake_${sanitizeFilename(track.title)}_${preset.shortLabel.replace(':', 'x')}.${extension}`;
    const blobUrl = URL.createObjectURL(blob);
    const file = new File([blob], filename, { type: resolvedMime });

    let canNativeShare = false;
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function') {
        canNativeShare = navigator.canShare({ files: [file] });
      }
    } catch {
      canNativeShare = false;
    }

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
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
    if (stream) {
      for (const t of stream.getTracks()) {
        t.stop();
      }
    }
    cleanupCanvas();
    map.jumpTo({ center: prevCenter, zoom: prevZoom, bearing: prevBearing, pitch: prevPitch });
  }
}
