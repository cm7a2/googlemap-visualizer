import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Orbit,
  Pause,
  Play,
  RotateCcw,
  Share2,
  Video,
  X,
} from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import type { HomeBaseInfo } from '../utils/analytics';
import {
  CAMERA_ROTATION_PRESETS,
  buildCinemaCameraPlan,
  evaluateTimelineProgress,
  sampleCinemaCamera,
  timelineToRouteProgress,
  type CameraPose,
  type CameraRotationMode,
  type CinemaCameraPlan,
} from '../utils/cinemaCamera';
import {
  buildFixedCalloutOffsets,
  drawGlowingTrajectory,
  formatCinemaDateParts,
  formatCinemaDistanceKm,
  type FixedCalloutOffset,
  type RenderedCalloutHit,
} from '../utils/cinemaCanvasRenderer';
import { formatDurationMin, formatStayWindowJP } from '../utils/format';
import {
  buildMapBaseStyle,
  findFirstSymbolLayerId,
  loadMapStyle,
  type MapTheme,
} from '../utils/mapStyles';
import { buildVisitedMunicipalitiesGeoJson } from '../utils/municipalityLookup';
import {
  sampleCinemaFrame,
  type AnimatedOutingTrack,
  type TrackStop,
} from '../utils/routeAnimation';
import {
  VIDEO_ASPECT_PRESETS,
  exportTrajectoryVideo,
  type ExportVideoResult,
  type VideoAspectId,
} from '../utils/videoExporter';

export type CinemaMapTheme = MapTheme;
export type CinemaPlaybackSpeed = 0.5 | 0.75 | 1 | 2;
export type CinemaRotationMode = CameraRotationMode;

export interface CinemaOutingNav {
  currentIndex: number;
  totalCount: number;
  prevTitle: string | null;
  nextTitle: string | null;
  unitLabel?: string;
  onPrev: () => void;
  onNext: () => void;
}

type PlaybackSpeed = CinemaPlaybackSpeed;

interface TrajectoryCinemaModalProps {
  track: AnimatedOutingTrack;
  homeBase: HomeBaseInfo | null;
  outingNav?: CinemaOutingNav;
  initialSpeed?: CinemaPlaybackSpeed;
  onSpeedChange?: (speed: CinemaPlaybackSpeed) => void;
  initialRotationMode?: CinemaRotationMode;
  onRotationModeChange?: (mode: CinemaRotationMode) => void;
  /** When true, renders inline as the Trajectory Animation tab page above the bottom nav bar */
  embedded?: boolean;
  /** Label/callback to jump back from a single outing track to the full period track */
  periodSwitchLabel?: string;
  onSwitchToPeriod?: () => void;
  onClose?: () => void;
}

export function TrajectoryCinemaModal({
  track,
  homeBase,
  outingNav,
  initialSpeed = 1,
  onSpeedChange,
  initialRotationMode = 'dynamic',
  onRotationModeChange,
  embedded = false,
  periodSwitchLabel,
  onSwitchToPeriod,
  onClose,
}: TrajectoryCinemaModalProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef(false);

  const [styleLoadedTick, setStyleLoadedTick] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);

  // Playback state — starts paused at overview until the user presses the center play button
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [autoCamera, setAutoCamera] = useState(true);
  const [rotationMode, setRotationModeState] = useState<CinemaRotationMode>(initialRotationMode);
  const setRotationMode = useCallback(
    (updater: CinemaRotationMode | ((curr: CinemaRotationMode) => CinemaRotationMode)) => {
      setRotationModeState((curr) => {
        const next = typeof updater === 'function' ? updater(curr) : updater;
        onRotationModeChange?.(next);
        return next;
      });
    },
    [onRotationModeChange]
  );
  const [speed, setSpeedState] = useState<PlaybackSpeed>(initialSpeed);
  const setSpeed = useCallback(
    (updater: PlaybackSpeed | ((curr: PlaybackSpeed) => PlaybackSpeed)) => {
      setSpeedState((curr) => {
        const next = typeof updater === 'function' ? updater(curr) : updater;
        onSpeedChange?.(next);
        return next;
      });
    },
    [onSpeedChange]
  );
  const [hudProgress, setHudProgress] = useState(0);
  const [hudTimeMs, setHudTimeMs] = useState(track.startMs);
  const [hudDistanceKm, setHudDistanceKm] = useState(0);
  const [hudAreaLabel, setHudAreaLabel] = useState(
    track.stops[0]?.fullLabel ?? homeBase?.areaLabel ?? ''
  );
  const [hudOutingTitle, setHudOutingTitle] = useState(track.legs[0]?.outingTitle ?? track.title);

  const [selectedPin, setSelectedPin] = useState<{
    stop: TrackStop;
    x: number;
    y: number;
    stageW: number;
    stageH: number;
  } | null>(null);

  // Direct DOM refs for zero-React-rerender 60fps HUD telemetry during active playback
  const hudDateElRef = useRef<HTMLSpanElement>(null);
  const hudTimeElRef = useRef<HTMLSpanElement>(null);
  const hudDistElRef = useRef<HTMLSpanElement>(null);
  const hudLocationRowRef = useRef<HTMLDivElement>(null);
  const hudAreaElRef = useRef<HTMLSpanElement>(null);
  const hudOutingElRef = useRef<HTMLSpanElement>(null);
  const sliderElRef = useRef<HTMLInputElement>(null);

  // Video export state
  const [videoAspect, setVideoAspect] = useState<VideoAspectId>('reels');
  const [isExporting, setIsExporting] = useState(false);
  const [exportPercent, setExportPercent] = useState(0);
  const [exportedVideo, setExportedVideo] = useState<ExportVideoResult | null>(null);
  const [exportMessage, setExportMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null
  );
  const exportAbortRef = useRef<AbortController | null>(null);
  const exportedVideoUrlRef = useRef<string | null>(null);

  // progressRef tracks normalized cinema timelineT (0..1): opening overview -> zoomed follow -> closing overview
  const progressRef = useRef(0);
  const cameraTimelineTRef = useRef(0);
  const isPlayingRef = useRef(false);
  const autoCameraRef = useRef(true);
  const rotationModeRef = useRef<CinemaRotationMode>(initialRotationMode);
  const overviewPoseRef = useRef<CameraPose | null>(null);
  const cameraPlanRef = useRef<CinemaCameraPlan | null>(null);
  const fixedCalloutsRef = useRef<Map<string, FixedCalloutOffset> | undefined>(undefined);
  const renderedCalloutsRef = useRef<RenderedCalloutHit[]>([]);
  const lastCameraPoseRef = useRef<CameraPose | null>(null);
  const isExportingRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const speedRef = useRef<PlaybackSpeed>(initialSpeed);
  const rafRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef(0);
  const smoothedDtRef = useRef(16.67);
  const lastHudSyncMsRef = useRef(0);
  const lastIdleDrawMsRef = useRef(0);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    rotationModeRef.current = rotationMode;
  }, [rotationMode]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    autoCameraRef.current = autoCamera;
  }, [autoCamera]);

  useEffect(() => {
    isExportingRef.current = isExporting;
  }, [isExporting]);

  const isFullscreenRef = useRef(false);
  useEffect(() => {
    isFullscreenRef.current = isFullscreen;
    const t = window.setTimeout(() => mapRef.current?.resize(), 60);
    if (embedded && isFullscreen) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        window.clearTimeout(t);
        document.body.style.overflow = prev;
      };
    }
    return () => window.clearTimeout(t);
  }, [isFullscreen, embedded]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Visited municipality choropleth GeoJSON for this track
  const choroplethGeo = useMemo(() => {
    return buildVisitedMunicipalitiesGeoJson(
      track.municipalities
        .filter((m) => m.isDomestic)
        .map((m) => ({
          code: m.code,
          fullLabel: m.fullLabel,
          prefecture: m.prefecture,
          municipality: m.municipality,
          durationMin: m.durationMin,
          visitDays: 1,
          visitCount: m.visitCount,
          intensity: 1,
          isHomeOrWork: false,
        }))
    );
  }, [track]);

  // Mount/unmount ONLY: lock background scroll (modal only), Escape key, and abort/revoke on unmount
  useEffect(() => {
    const prevOverflow = !embedded ? document.body.style.overflow : null;
    if (!embedded) {
      document.body.style.overflow = 'hidden';
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (isExportingRef.current) return;
      if (e.key === 'Escape') {
        if (!embedded) {
          onCloseRef.current?.();
        } else if (isFullscreenRef.current) {
          isPlayingRef.current = false;
          setIsPlaying(false);
          setIsFullscreen(false);
        } else {
          setSelectedPin(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      if (prevOverflow !== null) {
        document.body.style.overflow = prevOverflow;
      }
      window.removeEventListener('keydown', onKeyDown);
      exportAbortRef.current?.abort();
      if (exportedVideoUrlRef.current) {
        URL.revokeObjectURL(exportedVideoUrlRef.current);
        exportedVideoUrlRef.current = null;
      }
    };
  }, [embedded]);

  // Draw one glowing light-beam frame onto the HiDPI 2D overlay canvas
  const renderOverlayFrame = useCallback(
    (timelineT: number, clockMs: number, syncReactHud: boolean) => {
      const map = mapRef.current;
      const canvas = overlayCanvasRef.current;
      if (!map || !canvas) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = canvas.clientWidth;
      const cssH = canvas.clientHeight;
      if (cssW <= 0 || cssH <= 0) return;

      const targetW = Math.round(cssW * dpr);
      const targetH = Math.round(cssH * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const plan = cameraPlanRef.current;
      const { routeProgress, overnightGlows } = plan
        ? evaluateTimelineProgress(plan, timelineT)
        : { routeProgress: timelineToRouteProgress(timelineT), overnightGlows: {} };
      const frame = sampleCinemaFrame(track, routeProgress, {
        timelineT,
        stopReachTimelineT: plan?.stopReachTimelineT,
      });

      const calloutHits: RenderedCalloutHit[] = [];

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      drawGlowingTrajectory({
        ctx,
        width: cssW,
        height: cssH,
        track,
        frame,
        homeBase,
        project: (lngLat) => map.project(lngLat),
        isDark: true,
        clockMs,
        scaleFactor: 1,
        fixedCalloutOffsets: fixedCalloutsRef.current,
        overnightGlows,
        renderedCalloutsOut: calloutHits,
      });

      ctx.restore();
      renderedCalloutsRef.current = calloutHits;

      const showLocationHud = timelineT > 0.06 && timelineT < 0.86;
      if (hudLocationRowRef.current) {
        const nextDisplay = showLocationHud ? '' : 'none';
        if (hudLocationRowRef.current.style.display !== nextDisplay) {
          hudLocationRowRef.current.style.display = nextDisplay;
        }
      }

      const now = performance.now();
      if (syncReactHud) {
        lastHudSyncMsRef.current = now;
        setHudProgress(timelineT);
        setHudTimeMs(frame.currentTimeMs);
        setHudDistanceKm(frame.traveledKm);
        setHudAreaLabel(frame.currentAreaLabel);
        setHudOutingTitle(frame.activeOutingTitle);
        if (sliderElRef.current) {
          sliderElRef.current.value = String(Math.round(timelineT * 1000));
        }
      } else if (now - lastHudSyncMsRef.current > 60) {
        // Direct DOM text updates during 60fps playback -> ZERO React re-render overhead!
        lastHudSyncMsRef.current = now;
        const { dateLine, timeLine } = formatCinemaDateParts(frame.currentTimeMs);
        if (hudDateElRef.current) hudDateElRef.current.textContent = dateLine;
        if (hudTimeElRef.current) hudTimeElRef.current.textContent = timeLine;
        if (hudDistElRef.current) {
          hudDistElRef.current.textContent = formatCinemaDistanceKm(frame.traveledKm);
        }
        if (hudAreaElRef.current) hudAreaElRef.current.textContent = frame.currentAreaLabel;
        if (hudOutingElRef.current) {
          hudOutingElRef.current.textContent = frame.activeOutingTitle;
          hudOutingElRef.current.style.display = frame.activeOutingTitle ? '' : 'none';
        }
        if (sliderElRef.current) sliderElRef.current.value = String(Math.round(timelineT * 1000));
      }
    },
    [track, homeBase]
  );

  // Apply cinema camera pose for a given timelineT; returns true if MapLibre camera moved
  const applyCameraForTimeline = useCallback((timelineT: number): boolean => {
    const map = mapRef.current;
    const plan = cameraPlanRef.current;
    if (!map || !plan || !autoCameraRef.current) return false;

    const { pose } = sampleCinemaCamera(plan, timelineT);
    const prev = lastCameraPoseRef.current;
    const moved =
      !prev ||
      Math.abs(prev.lng - pose.lng) > 1e-6 ||
      Math.abs(prev.lat - pose.lat) > 1e-6 ||
      Math.abs(prev.zoom - pose.zoom) > 1e-4 ||
      Math.abs(prev.pitch - pose.pitch) > 1e-3 ||
      Math.abs(prev.bearing - pose.bearing) > 1e-3;

    if (!moved) return false;

    lastCameraPoseRef.current = pose;
    cameraTimelineTRef.current = timelineT;
    map.jumpTo({
      center: [pose.lng, pose.lat],
      zoom: pose.zoom,
      pitch: pose.pitch,
      bearing: pose.bearing,
    });
    return true;
  }, []);

  // Initialize fullscreen MapLibre GL map (dark-only OpenFreeMap vector tiles + automatic GSI fallback)
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    let cancelled = false;
    let map: maplibregl.Map | null = null;
    let fellBackToGsi = false;
    const abortController = new AbortController();

    styleReadyRef.current = false;
    overviewPoseRef.current = null;
    cameraPlanRef.current = null;
    fixedCalloutsRef.current = undefined;
    lastCameraPoseRef.current = null;

    let hasFittedOnce = false;
    // Start and end due north (bearing 0°) with a subtle bird's-eye angle (18°)
    const OVERVIEW_PITCH = 18;
    const OVERVIEW_BEARING = 0;

    void loadMapStyle('dark', 'cinema', abortController.signal).then((initialStyle) => {
      if (cancelled || !mapContainerRef.current) return;

      let instance: maplibregl.Map;
      try {
        instance = new maplibregl.Map({
          container: mapContainerRef.current,
          style: initialStyle,
          center: [137.8, 36.2],
          zoom: 5.2,
          pitch: OVERVIEW_PITCH,
          bearing: OVERVIEW_BEARING,
          maxPitch: 68,
          fadeDuration: 0,
          refreshExpiredTiles: false,
          maxTileCacheSize: 96,
          attributionControl: false,
          canvasContextAttributes: {
            preserveDrawingBuffer: true,
            antialias: true,
          },
        });
      } catch {
        setMapError('お使いのブラウザ環境ではWebGLマップを表示できませんでした。');
        return;
      }
      map = instance;

      instance.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
      instance.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');

      const fitTrackCameraAndPlan = () => {
        const [[minLng, minLat], [maxLng, maxLat]] = track.bounds;
        const b = new maplibregl.LngLatBounds([minLng, minLat], [maxLng, maxLat]);
        if (b.isEmpty()) return;

        const isNarrow = window.innerWidth < 640;
        const padding = {
          top: isNarrow ? 182 : 132,
          bottom: isNarrow ? 132 : 120,
          left: isNarrow ? 44 : 112,
          right: isNarrow ? 44 : 96,
        };
        const cam = instance.cameraForBounds(b, {
          padding,
          maxZoom: 10.8,
        });

        if (cam && cam.center) {
          const adjustedZoom = Math.max(2, (cam.zoom ?? 6) - (isNarrow ? 0.34 : 0.26));
          instance.jumpTo({
            center: cam.center,
            zoom: adjustedZoom,
            pitch: OVERVIEW_PITCH,
            bearing: OVERVIEW_BEARING,
          });
        } else {
          instance.fitBounds(b, {
            padding,
            maxZoom: 10.8,
            pitch: OVERVIEW_PITCH,
            bearing: OVERVIEW_BEARING,
            duration: 0,
          });
        }

        const ovCenter = instance.getCenter();
        const overviewPose: CameraPose = {
          lng: ovCenter.lng,
          lat: ovCenter.lat,
          zoom: instance.getZoom(),
          pitch: OVERVIEW_PITCH,
          bearing: OVERVIEW_BEARING,
        };
        const canvas = overlayCanvasRef.current;
        const cssW = canvas?.clientWidth || window.innerWidth;
        const cssH = canvas?.clientHeight || window.innerHeight;
        overviewPoseRef.current = overviewPose;
        lastCameraPoseRef.current = overviewPose;
        cameraPlanRef.current = buildCinemaCameraPlan(
          track,
          overviewPose,
          {
            width: cssW,
            height: cssH,
          },
          rotationModeRef.current
        );

        // Pre-solve fixed callout relative offsets ONCE at the full-overview framing so labels never flip during zoom/pan!
        if (canvas) {
          const ctx = canvas.getContext('2d');
          if (ctx && cssW > 0 && cssH > 0) {
            const fontSize = Math.max(10, Math.round(cssW < 460 ? 10.5 : 11.5));
            ctx.save();
            ctx.font = `600 ${fontSize}px "Noto Sans JP", "Plus Jakarta Sans", sans-serif`;
            fixedCalloutsRef.current = buildFixedCalloutOffsets({
              stops: track.stops.map((stop) => ({
                stop,
                pt: instance.project([stop.center.lng, stop.center.lat]),
              })),
              width: cssW,
              height: cssH,
              scaleFactor: 1,
              measureTextWidth: (label) => ctx.measureText(label).width,
            });
            ctx.restore();
          }
        }
      };

      instance.on('style.load', () => {
        styleReadyRef.current = true;
        if (!hasFittedOnce) {
          hasFittedOnce = true;
          fitTrackCameraAndPlan();
        }
        setStyleLoadedTick((n) => n + 1);
      });

      instance.on('load', () => {
        if (!hasFittedOnce) {
          hasFittedOnce = true;
          fitTrackCameraAndPlan();
        }
        renderOverlayFrame(progressRef.current, performance.now(), true);
      });

      // Automatic GSI fallback if OpenFreeMap vector source fails at runtime
      instance.on('error', (ev) => {
        const srcId = (ev as { sourceId?: string }).sourceId;
        if (!fellBackToGsi && srcId === 'openmaptiles') {
          fellBackToGsi = true;
          styleReadyRef.current = false;
          instance.setStyle(buildMapBaseStyle('dark', 'cinema'));
        }
      });

      // Yield auto-camera immediately if the user manually pans, zooms, or rotates the map
      const yieldAutoCamera = (e: { originalEvent?: unknown }) => {
        if (e.originalEvent && autoCameraRef.current && !isExportingRef.current) {
          autoCameraRef.current = false;
          setAutoCamera(false);
        }
      };
      instance.on('dragstart', yieldAutoCamera);
      instance.on('wheel', yieldAutoCamera);
      instance.on('rotatestart', yieldAutoCamera);
      instance.on('pitchstart', yieldAutoCamera);

      // 0-frame lockstep: redraw 2D glowing overlay immediately whenever WebGL finishes painting a frame!
      const syncOnRender = () => {
        if (isExportingRef.current) return;
        const drawT = autoCameraRef.current ? cameraTimelineTRef.current : progressRef.current;
        renderOverlayFrame(drawT, performance.now(), false);
      };
      instance.on('render', syncOnRender);
      instance.on('resize', () => {
        if (!isExportingRef.current && autoCameraRef.current) {
          fitTrackCameraAndPlan();
        }
        syncOnRender();
      });

      mapRef.current = instance;
    });

    return () => {
      cancelled = true;
      abortController.abort();
      styleReadyRef.current = false;
      map?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track]);

  // Rebuild camera plan immediately when the user switches camera rotation strength (OFF / 弱 / 中 / 強)
  useEffect(() => {
    const overviewPose = overviewPoseRef.current;
    if (!overviewPose) return;
    if (cameraPlanRef.current?.rotationMode === rotationMode) return;

    const canvas = overlayCanvasRef.current;
    const cssW = canvas?.clientWidth || window.innerWidth;
    const cssH = canvas?.clientHeight || window.innerHeight;
    cameraPlanRef.current = buildCinemaCameraPlan(
      track,
      overviewPose,
      { width: cssW, height: cssH },
      rotationMode
    );
    lastCameraPoseRef.current = null;
    applyCameraForTimeline(progressRef.current);
    renderOverlayFrame(progressRef.current, performance.now(), false);
  }, [rotationMode, track, applyCameraForTimeline, renderOverlayFrame]);

  // Add visited municipality polygons onto the cinema MapLibre style (underneath vector place labels!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const src = map.getSource('cinema-munis') as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(choroplethGeo);
    } else {
      const beforeId = findFirstSymbolLayerId(map);
      map.addSource('cinema-munis', {
        type: 'geojson',
        data: choroplethGeo,
        maxzoom: 9,
        tolerance: 0.6,
        buffer: 24,
      });
      map.addLayer(
        {
          id: 'cinema-munis-fill',
          type: 'fill',
          source: 'cinema-munis',
          paint: {
            'fill-color': '#14b8a6',
            'fill-opacity': 0.34,
          },
        },
        beforeId
      );
      map.addLayer(
        {
          id: 'cinema-munis-outline',
          type: 'line',
          source: 'cinema-munis',
          paint: {
            'line-color': '#2dd4bf',
            'line-width': 1.2,
            'line-opacity': 0.72,
          },
        },
        beforeId
      );
    }

    renderOverlayFrame(progressRef.current, performance.now(), false);
  }, [styleLoadedTick, choroplethGeo, renderOverlayFrame]);

  // Continuous 60fps requestAnimationFrame loop driving smooth 3-phase cinema camera & glowing trajectory
  useEffect(() => {
    // Calm, legible 3-phase duration so close-up overnight zooms & camera rotations feel smooth rather than rushed
    const baseCoreMs = track.isPeriodTrack
      ? Math.min(26000, Math.max(16500, 11500 + track.outingCount * 850))
      : Math.min(16500, Math.max(11500, 9800 + track.legs.length * 600));

    lastFrameMsRef.current = performance.now();
    smoothedDtRef.current = 16.67;

    const tick = (now: number) => {
      const rawDt = Math.min(48, Math.max(4, now - lastFrameMsRef.current));
      lastFrameMsRef.current = now;
      // Exponentially smooth frame delta to prevent micro-stutters from single slow frames
      const dt = Math.min(32, Math.max(8, smoothedDtRef.current * 0.72 + rawDt * 0.28));
      smoothedDtRef.current = dt;
      const baseDurationMs = baseCoreMs + (cameraPlanRef.current?.recommendedExtraMs ?? 0);

      if (isPlayingRef.current && !isExporting) {
        const next = Math.min(1, progressRef.current + (dt * speedRef.current) / baseDurationMs);
        progressRef.current = next;
        const movedCamera = applyCameraForTimeline(next);
        // When camera moved, map.on('render') fires on the exact WebGL paint to draw in 0-frame lockstep;
        // draw directly only when camera is holding steady (opening/closing holds or manual camera) or finishing.
        if (!movedCamera || next >= 1) {
          cameraTimelineTRef.current = next;
          renderOverlayFrame(next, now, next >= 1);
        }
        if (next >= 1) {
          isPlayingRef.current = false;
          setIsPlaying(false);
        }
      } else if (!isExporting && now - lastIdleDrawMsRef.current >= 42) {
        // Keep the starburst orb gently breathing at ~24fps while paused without saturating GPU
        lastIdleDrawMsRef.current = now;
        renderOverlayFrame(progressRef.current, now, false);
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [track, isExporting, renderOverlayFrame, applyCameraForTimeline]);

  const handleTogglePlay = () => {
    if (isExporting) return;
    if (isPlaying) {
      isPlayingRef.current = false;
      setIsPlaying(false);
      renderOverlayFrame(progressRef.current, performance.now(), true);
    } else {
      if (progressRef.current >= 0.995) {
        progressRef.current = 0;
        cameraTimelineTRef.current = 0;
        autoCameraRef.current = true;
        setAutoCamera(true);
        applyCameraForTimeline(0);
        renderOverlayFrame(0, performance.now(), true);
      }
      isPlayingRef.current = true;
      setIsPlaying(true);
      if (embedded) setIsFullscreen(true);
    }
  };

  const handleExitFullscreen = () => {
    if (isExporting) return;
    isPlayingRef.current = false;
    setIsPlaying(false);
    setIsFullscreen(false);
  };

  const handleReplay = () => {
    if (isExporting) return;
    progressRef.current = 0;
    cameraTimelineTRef.current = 0;
    autoCameraRef.current = true;
    setAutoCamera(true);
    applyCameraForTimeline(0);
    renderOverlayFrame(0, performance.now(), true);
    isPlayingRef.current = true;
    setIsPlaying(true);
  };

  const handleScrub = (val: number) => {
    if (isExporting) return;
    const t = Math.max(0, Math.min(1, val / 1000));
    isPlayingRef.current = false;
    setIsPlaying(false);
    progressRef.current = t;
    cameraTimelineTRef.current = t;
    applyCameraForTimeline(t);
    renderOverlayFrame(t, performance.now(), true);
  };

  const handleToggleAutoCamera = () => {
    if (isExporting) return;
    const next = !autoCamera;
    autoCameraRef.current = next;
    setAutoCamera(next);
    if (next) {
      lastCameraPoseRef.current = null;
      applyCameraForTimeline(progressRef.current);
    } else if (cameraPlanRef.current && mapRef.current) {
      // Switching off auto-camera cleanly shows the full overview so the user can inspect freely
      const ov = cameraPlanRef.current.overview;
      mapRef.current.easeTo({
        center: [ov.lng, ov.lat],
        zoom: ov.zoom,
        pitch: ov.pitch,
        bearing: ov.bearing,
        duration: 500,
      });
    }
  };

  const cycleSpeed = () => {
    setSpeed((curr) => (curr === 0.5 ? 0.75 : curr === 0.75 ? 1 : curr === 1 ? 2 : 0.5));
  };

  const cycleRotationMode = () => {
    setRotationMode((curr) =>
      curr === 'subtle'
        ? 'dynamic'
        : curr === 'dynamic'
          ? 'extreme'
          : curr === 'extreme'
            ? 'off'
            : 'subtle'
    );
  };

  const handleDismissExportedVideo = () => {
    if (exportedVideoUrlRef.current) {
      URL.revokeObjectURL(exportedVideoUrlRef.current);
      exportedVideoUrlRef.current = null;
    }
    setExportedVideo(null);
  };

  const handleNativeShare = async () => {
    if (!exportedVideo) return;
    try {
      await navigator.share({
        files: [exportedVideo.file],
        title: track.title,
      });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setExportMessage({
          kind: 'err',
          text: '共有シートを開けませんでした。下の「端末にダウンロード」をお試しください。',
        });
      }
    }
  };

  const handleExportVideo = async () => {
    const map = mapRef.current;
    if (!map || isExporting) return;

    handleDismissExportedVideo();
    setExportMessage(null);
    setExportPercent(0);
    setIsExporting(true);
    isPlayingRef.current = false;
    setIsPlaying(false);

    const controller = new AbortController();
    exportAbortRef.current = controller;

    try {
      const result = await exportTrajectoryVideo({
        map,
        track,
        homeBase,
        isDark: true,
        aspect: videoAspect,
        speed,
        rotationMode,
        onProgress: (pct) => setExportPercent(pct),
        signal: controller.signal,
      });

      exportedVideoUrlRef.current = result.blobUrl;
      setExportedVideo(result);
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setExportMessage({
          kind: 'err',
          text:
            err instanceof Error
              ? err.message
              : '動画の書き出しに失敗しました。別ブラウザでお試しください。',
        });
      }
    } finally {
      setIsExporting(false);
      exportAbortRef.current = null;
      renderOverlayFrame(progressRef.current, performance.now(), true);
    }
  };

  const handleStageClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (isExporting || exportedVideo) return;

    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, input, select, a, .cinema-playback-dock, .cinema-top-actions, .cinema-telemetry-hud, .cinema-pin-popup, .maplibregl-ctrl'
      )
    ) {
      return;
    }

    const map = mapRef.current;
    if (!map) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const tapX = e.clientX - rect.left;
    const tapY = e.clientY - rect.top;

    // 1. Hit-test rendered place-name callout bubbles first (topmost drawn wins)
    const callouts = renderedCalloutsRef.current;
    const padHit = 6;
    for (let i = callouts.length - 1; i >= 0; i--) {
      const hit = callouts[i];
      const { box } = hit;
      if (
        tapX >= box.x - padHit &&
        tapX <= box.x + box.w + padHit &&
        tapY >= box.y - padHit &&
        tapY <= box.y + box.h + padHit
      ) {
        const stop = track.stops.find((s) => s.code === hit.stopCode);
        if (stop) {
          setSelectedPin({
            stop,
            x: box.x + box.w / 2,
            y: box.y + box.h / 2,
            stageW: rect.width,
            stageH: rect.height,
          });
          return;
        }
      }
    }

    // 2. Hit-test ALL destination pins permanently (30px touch radius — pins never disappear!)
    let bestStop: TrackStop | null = null;
    let bestPt: { x: number; y: number } | null = null;
    let bestScore = 30;

    for (const stop of track.stops) {
      const pt = map.project([stop.center.lng, stop.center.lat]);
      const d = Math.hypot(pt.x - tapX, pt.y - tapY);
      // Slight 2px priority for larger overnight pins drawn on top when two pins overlap
      const score = stop.isOvernight ? Math.max(0, d - 2) : d;
      if (d < 30 && score < bestScore) {
        bestScore = score;
        bestStop = stop;
        bestPt = pt;
      }
    }

    if (bestStop && bestPt) {
      setSelectedPin({
        stop: bestStop,
        x: bestPt.x,
        y: bestPt.y,
        stageW: rect.width,
        stageH: rect.height,
      });
    } else {
      setSelectedPin(null);
    }
  };

  const { dateLine, timeLine } = formatCinemaDateParts(hudTimeMs);
  const distText = formatCinemaDistanceKm(hudDistanceKm);

  const navUnit = outingNav?.unitLabel ?? 'おでかけ';

  return (
    <div
      id="trajectory-cinema-modal"
      className={
        embedded
          ? `cinema-tab-shell${isFullscreen ? ' cinema-fullscreen' : ''}`
          : 'cinema-modal-backdrop'
      }
      role={embedded ? 'region' : 'dialog'}
      aria-modal={embedded ? undefined : 'true'}
      aria-label={`${track.title} の移動軌跡アニメーション`}
    >
      {/* MapLibre GL Canvas + Synchronized 60fps Glowing Light-Beam Overlay */}
      <div className="cinema-stage" onClick={handleStageClick}>
        <div ref={mapContainerRef} id="cinema-map-canvas" className="cinema-map-layer" />
        <canvas ref={overlayCanvasRef} id="cinema-glow-canvas" className="cinema-overlay-canvas" />
        {mapError && (
          <div className="cinema-toast err" role="alert">
            <span>{mapError}</span>
          </div>
        )}

        {/* Pin & Callout Detail Popup (tap any pin or place-name bubble for 地名 + 滞在日時) */}
        {selectedPin && !isExporting && !exportedVideo && (() => {
          const vw = selectedPin.stageW || 390;
          const vh = selectedPin.stageH || 780;
          const popupW = Math.min(290, vw - 24);
          const left = Math.max(12, Math.min(vw - popupW - 12, selectedPin.x - popupW / 2));
          const minTop = left < 310 ? 186 : 64;
          const preferAbove = selectedPin.y - 156 >= minTop;
          const top = preferAbove
            ? Math.max(minTop, selectedPin.y - 152)
            : Math.min(Math.max(minTop, vh - 210), Math.max(minTop, selectedPin.y + 18));
          const stays = selectedPin.stop.stays;
          const hasNamedStays = stays.some((s) => Boolean(s.placeName));
          const preferredStays =
            selectedPin.stop.isOvernight && !hasNamedStays
              ? stays.filter((s) => s.isOvernight)
              : stays;
          const displayStays = (preferredStays.length > 0 ? preferredStays : stays).slice(0, 6);
          const singlePlaceName =
            selectedPin.stop.placeNames?.length === 1 ? selectedPin.stop.placeNames[0] : undefined;

          return (
            <div
              id="cinema-pin-popup"
              className="cinema-pin-popup"
              role="dialog"
              aria-label={`${singlePlaceName ?? selectedPin.stop.fullLabel} の滞在日時`}
              style={{ left, top }}
            >
              <div className="cinema-pin-popup-head">
                <div className="cinema-pin-popup-title-wrap">
                  <div className="cinema-pin-popup-title">
                    <span>{singlePlaceName ?? selectedPin.stop.fullLabel}</span>
                    <span
                      className={`cinema-pin-popup-badge ${selectedPin.stop.isOvernight ? 'overnight' : 'day'}`}
                    >
                      {selectedPin.stop.isOvernight ? '宿泊' : '滞在'}
                    </span>
                  </div>
                  {singlePlaceName && (
                    <div className="cinema-pin-popup-sub">{selectedPin.stop.fullLabel}</div>
                  )}
                </div>
                <button
                  type="button"
                  className="cinema-toast-close"
                  aria-label="ポップアップを閉じる"
                  onClick={() => setSelectedPin(null)}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>

              <div className="cinema-pin-popup-stays">
                {displayStays.map((s, idx) => (
                  <div key={`${s.startMs}-${idx}`} className="cinema-pin-popup-stay-row tabular">
                    {s.placeName && !singlePlaceName && (
                      <span className="cinema-pin-popup-stay-place">{s.placeName}</span>
                    )}
                    <span>{formatStayWindowJP(s.startMs, s.endMs)}</span>
                    <span className="cinema-pin-popup-stay-dur">
                      滞在 {formatDurationMin(s.durationMin)}
                      {s.isOvernight ? '（宿泊）' : ''}
                    </span>
                  </div>
                ))}
                {stays.length > displayStays.length && (
                  <div className="cinema-pin-popup-stay-dur" style={{ paddingLeft: 4 }}>
                    ほか {stays.length - displayStays.length}件の滞在
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* Left (昔) / Right (最近) Navigation Buttons */}
        {outingNav && !isExporting && !exportedVideo && (
          <>
            <button
              id="cinema-nav-prev"
              type="button"
              className="cinema-nav-arrow prev"
              aria-label={outingNav.prevTitle ? `前の${navUnit}（昔）: ${outingNav.prevTitle}` : `これより前の${navUnit}はありません`}
              title={outingNav.prevTitle ? `昔へ: ${outingNav.prevTitle}` : undefined}
              disabled={!outingNav.prevTitle}
              onClick={() => {
                setSelectedPin(null);
                outingNav.onPrev();
              }}
            >
              <ChevronLeft size={22} aria-hidden="true" />
            </button>
            <button
              id="cinema-nav-next"
              type="button"
              className="cinema-nav-arrow next"
              aria-label={outingNav.nextTitle ? `次の${navUnit}（最近）: ${outingNav.nextTitle}` : `これより新しい${navUnit}はありません`}
              title={outingNav.nextTitle ? `最近へ: ${outingNav.nextTitle}` : undefined}
              disabled={!outingNav.nextTitle}
              onClick={() => {
                setSelectedPin(null);
                outingNav.onNext();
              }}
            >
              <ChevronRight size={22} aria-hidden="true" />
            </button>
          </>
        )}

        {/* TOP-LEFT CINEMA HUD: 年月日・日時・移動距離・現在地 */}
        <div id="cinema-telemetry-hud" className="cinema-telemetry-hud">
          <div className="cinema-hud-tag">
            <span className="live-dot" aria-hidden="true" />
            <span>{track.title}</span>
            {outingNav && (
              <span className="cinema-hud-counter tabular">
                {outingNav.currentIndex + 1} / {outingNav.totalCount}
              </span>
            )}
          </div>

          <div className="cinema-hud-datetime tabular">
            <span ref={hudDateElRef} id="cinema-hud-date" className="cinema-hud-date">
              {dateLine}
            </span>
            <span ref={hudTimeElRef} id="cinema-hud-time" className="cinema-hud-time mono">
              {timeLine}
            </span>
          </div>

          <div className="cinema-hud-distance-row">
            <span className="cinema-hud-distance-label">移動距離</span>
            <span ref={hudDistElRef} id="cinema-hud-distance" className="cinema-hud-distance mono">
              {distText}
            </span>
          </div>

          <div
            ref={hudLocationRowRef}
            className="cinema-hud-location"
            style={{ display: hudProgress > 0.06 && hudProgress < 0.86 ? undefined : 'none' }}
          >
            <span ref={hudAreaElRef} id="cinema-hud-area">
              {hudAreaLabel}
            </span>
            {track.isPeriodTrack && (
              <span
                ref={hudOutingElRef}
                className="cinema-hud-outing-chip"
                style={{ display: hudOutingTitle ? undefined : 'none' }}
              >
                {hudOutingTitle}
              </span>
            )}
          </div>

          {track.stops.length > 0 && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                marginTop: 5,
                fontSize: '0.68rem',
                color: '#cbd5e1',
              }}
            >
              {track.stops.some((s) => s.isOvernight) && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background: '#f97316',
                      boxShadow: '0 0 6px rgba(249, 115, 22, 0.75)',
                      display: 'inline-block',
                    }}
                  />
                  宿泊
                </span>
              )}
              {track.stops.some((s) => !s.isOvernight) && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      background: '#2dd4bf',
                      boxShadow: '0 0 5px rgba(45, 212, 191, 0.7)',
                      display: 'inline-block',
                    }}
                  />
                  滞在
                </span>
              )}
              <span style={{ opacity: 0.78 }}>ピンタップで詳細</span>
            </div>
          )}
        </div>

        {/* TOP-RIGHT CONTROLS: Video Download, Period Switch / Close */}
        <div className="cinema-top-actions">
          {embedded && !track.isPeriodTrack && onSwitchToPeriod && (
            <button
              id="btn-switch-period-cinema"
              type="button"
              className="cinema-period-return-btn"
              disabled={isExporting}
              onClick={onSwitchToPeriod}
            >
              <RotateCcw size={13} aria-hidden="true" />
              <span>{periodSwitchLabel ?? '期間全体へ'}</span>
            </button>
          )}

          <div className="cinema-glass-group cinema-export-group">
            <select
              id="cinema-video-aspect"
              aria-label="動画の画面比率"
              className="cinema-aspect-select"
              value={videoAspect}
              disabled={isExporting}
              onChange={(e) => setVideoAspect(e.target.value as VideoAspectId)}
            >
              {Object.values(VIDEO_ASPECT_PRESETS).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>

            {isExporting ? (
              <button
                id="btn-cancel-video"
                type="button"
                className="cinema-export-btn recording"
                onClick={() => exportAbortRef.current?.abort()}
              >
                <Loader2 size={14} className="spin-icon" aria-hidden="true" />
                <span className="tabular">作成中 {exportPercent}%</span>
              </button>
            ) : (
              <button
                id="btn-export-video"
                type="button"
                className="cinema-export-btn"
                onClick={handleExportVideo}
              >
                <Download size={14} aria-hidden="true" />
                <span>動画保存</span>
              </button>
            )}
          </div>

          {embedded && isFullscreen && (
            <button
              id="btn-exit-fullscreen"
              type="button"
              className="cinema-close-circle"
              aria-label="全画面を終了"
              disabled={isExporting}
              onClick={handleExitFullscreen}
            >
              <X size={19} aria-hidden="true" />
            </button>
          )}

          {!embedded && onClose && (
            <button
              id="btn-close-cinema"
              type="button"
              className="cinema-close-circle"
              aria-label="全画面を閉じる"
              disabled={isExporting}
              onClick={onClose}
            >
              <X size={19} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Centered Semi-Transparent Play Button (manual start / resume / replay) */}
        {!isPlaying && !isFullscreen && !isExporting && !exportedVideo && !selectedPin && (
          <button
            id="cinema-center-play-btn"
            type="button"
            className="cinema-center-play-btn"
            aria-label={hudProgress >= 0.995 ? '軌跡アニメーションをもう一度再生' : '軌跡アニメーションを再生'}
            title={hudProgress >= 0.995 ? 'もう一度再生' : '再生'}
            onClick={handleTogglePlay}
          >
            <Play size={34} fill="currentColor" strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}

        {/* Video Ready Sheet — fresh-gesture Save/Share for iPhone & Android + inline preview! */}
        {exportedVideo && (
          <div id="cinema-video-ready-sheet" className="cinema-video-ready-backdrop">
            <div className="cinema-video-ready-card" role="dialog" aria-label="書き出した動画の保存">
              <div className="cinema-video-ready-head">
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                  <CheckCircle2 size={17} style={{ color: '#2dd4bf' }} aria-hidden="true" />
                  <strong>動画が完成しました</strong>
                </div>
                <button
                  type="button"
                  className="cinema-toast-close"
                  aria-label="保存パネルを閉じる"
                  onClick={handleDismissExportedVideo}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>

              <video
                src={exportedVideo.blobUrl}
                className="cinema-video-preview"
                controls
                playsInline
                muted
                autoPlay
                loop
              />

              <div className="cinema-video-meta tabular">
                {exportedVideo.isMp4 ? 'MP4' : 'WebM'} ·{' '}
                {(exportedVideo.sizeBytes / (1024 * 1024)).toFixed(1)} MB ·{' '}
                {VIDEO_ASPECT_PRESETS[videoAspect].shortLabel}
              </div>

              <div className="cinema-video-ready-actions">
                {exportedVideo.canNativeShare && (
                  <button
                    id="btn-native-share-video"
                    type="button"
                    className="cinema-save-primary-btn"
                    onClick={handleNativeShare}
                  >
                    <Share2 size={16} aria-hidden="true" />
                    <span>スマホに保存・Instagramへ共有</span>
                  </button>
                )}

                <a
                  id="btn-direct-download-video"
                  href={exportedVideo.blobUrl}
                  download={exportedVideo.filename}
                  className={
                    exportedVideo.canNativeShare
                      ? 'cinema-save-secondary-btn'
                      : 'cinema-save-primary-btn'
                  }
                >
                  <Download size={16} aria-hidden="true" />
                  <span>端末にダウンロード（.{exportedVideo.extension}）</span>
                </a>
              </div>

              <p className="cinema-video-tip">
                {exportedVideo.canNativeShare
                  ? 'iPhoneは「スマホに保存・共有」→「ビデオを保存」で写真アプリに保存されます。'
                  : 'ボタンを押すと端末のダウンロードフォルダに保存されます。'}
              </p>
            </div>
          </div>
        )}

        {/* Export error/status toast */}
        {exportMessage && (
          <div
            className={`cinema-toast ${exportMessage.kind}`}
            role="status"
            aria-live="polite"
          >
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>{exportMessage.text}</span>
            <button
              type="button"
              className="cinema-toast-close"
              aria-label="通知を閉じる"
              onClick={() => setExportMessage(null)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Recording indicator overlay */}
        {isExporting && (
          <div className="cinema-recording-badge" aria-live="polite">
            <span className="rec-dot" aria-hidden="true" />
            <span className="tabular">
              Instagram用動画（{VIDEO_ASPECT_PRESETS[videoAspect].shortLabel}）を生成中… {exportPercent}%
            </span>
          </div>
        )}

        {/* BOTTOM GLASSMORPHIC PLAYBACK DOCK */}
        <div className="cinema-playback-dock" role="region" aria-label="軌跡アニメーション操作">
          <button
            id="cinema-play-pause"
            type="button"
            className="playback-icon-btn primary"
            aria-label={isPlaying ? '一時停止' : '再生'}
            disabled={isExporting}
            onClick={handleTogglePlay}
          >
            {isPlaying ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
          </button>

          <button
            id="cinema-replay"
            type="button"
            className="playback-icon-btn"
            title="最初から再生"
            aria-label="最初から再生"
            disabled={isExporting}
            onClick={handleReplay}
          >
            <RotateCcw size={15} aria-hidden="true" />
          </button>

          <input
            ref={sliderElRef}
            id="cinema-progress-slider"
            type="range"
            className="playback-slider"
            aria-label="再生位置"
            min={0}
            max={1000}
            disabled={isExporting}
            defaultValue={Math.round(hudProgress * 1000)}
            onChange={(e) => handleScrub(Number(e.target.value))}
          />

          <button
            id="cinema-auto-camera"
            type="button"
            className={`playback-speed-btn ${autoCamera ? 'active' : ''}`}
            title={autoCamera ? 'カメラ自動追従 ON（クリックで全体固定）' : 'カメラ全体固定（クリックで自動追従 ON）'}
            aria-pressed={autoCamera}
            disabled={isExporting}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '0 9px',
              width: 'auto',
              whiteSpace: 'nowrap',
              borderColor: autoCamera ? 'rgba(45, 212, 191, 0.7)' : undefined,
              color: autoCamera ? '#5eead4' : undefined,
            }}
            onClick={handleToggleAutoCamera}
          >
            <Video size={13} aria-hidden="true" />
            <span style={{ fontSize: '0.72rem' }}>{autoCamera ? '追従' : '全体'}</span>
          </button>

          <button
            id="cinema-rotation"
            type="button"
            className={`playback-speed-btn ${rotationMode !== 'off' ? 'active' : ''}`}
            title={`${CAMERA_ROTATION_PRESETS[rotationMode].title}（クリックで切替: 回転:弱 → 回転:中 → 回転:強 → 回転OFF）`}
            aria-label={`カメラ回転設定: ${CAMERA_ROTATION_PRESETS[rotationMode].label}`}
            disabled={isExporting}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '0 9px',
              width: 'auto',
              whiteSpace: 'nowrap',
              borderColor:
                rotationMode === 'extreme'
                  ? 'rgba(251, 146, 60, 0.88)'
                  : rotationMode === 'dynamic'
                    ? 'rgba(56, 189, 248, 0.82)'
                    : rotationMode === 'subtle'
                      ? 'rgba(45, 212, 191, 0.65)'
                      : undefined,
              color:
                rotationMode === 'extreme'
                  ? '#fdba74'
                  : rotationMode === 'dynamic'
                    ? '#7dd3fc'
                    : rotationMode === 'subtle'
                      ? '#5eead4'
                      : undefined,
            }}
            onClick={cycleRotationMode}
          >
            <Orbit size={13} aria-hidden="true" />
            <span style={{ fontSize: '0.72rem' }}>
              {CAMERA_ROTATION_PRESETS[rotationMode].label}
            </span>
          </button>

          <button
            id="cinema-speed"
            type="button"
            className="playback-speed-btn tabular"
            title="再生速度切替（0.5x / 0.75x / 1x / 2x）"
            style={{ minWidth: 44, padding: '0 8px', whiteSpace: 'nowrap' }}
            disabled={isExporting}
            onClick={cycleSpeed}
          >
            {speed}x
          </button>
        </div>
      </div>
    </div>
  );
}
