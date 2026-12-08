import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Layers,
  Loader2,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Share2,
  Sun,
  Video,
  X,
} from 'lucide-react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import type { HomeBaseInfo } from '../utils/analytics';
import {
  buildCinemaCameraPlan,
  evaluateTimelineProgress,
  sampleCinemaCamera,
  timelineToRouteProgress,
  type CameraPose,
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
  buildVisitedMunicipalitiesGeoJson,
  getAllJapanMunicipalitiesGeoJson,
} from '../utils/municipalityLookup';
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

maplibregl.setWorkerUrl(maplibreWorkerUrl);

export type CinemaMapTheme = 'dark' | 'light' | 'detail';
export type CinemaPlaybackSpeed = 0.5 | 0.75 | 1 | 2;

export interface CinemaOutingNav {
  currentIndex: number;
  totalCount: number;
  prevTitle: string | null;
  nextTitle: string | null;
  unitLabel?: string;
  onPrev: () => void;
  onNext: () => void;
}

type MapTheme = CinemaMapTheme;
type PlaybackSpeed = CinemaPlaybackSpeed;

interface TrajectoryCinemaModalProps {
  track: AnimatedOutingTrack;
  homeBase: HomeBaseInfo | null;
  outingNav?: CinemaOutingNav;
  initialTheme?: CinemaMapTheme;
  onThemeChange?: (theme: CinemaMapTheme) => void;
  initialSpeed?: CinemaPlaybackSpeed;
  onSpeedChange?: (speed: CinemaPlaybackSpeed) => void;
  onClose: () => void;
}

function buildCinemaBaseStyle(theme: MapTheme): maplibregl.StyleSpecification {
  const isDark = theme === 'dark';
  const isLight = theme === 'light';

  const layers: maplibregl.LayerSpecification[] = [
    {
      id: 'bg-ocean',
      type: 'background',
      paint: {
        'background-color': isDark ? '#070d18' : '#e8eef3',
      },
    },
    {
      id: 'osm-tiles',
      type: 'raster',
      source: 'osm-raster',
      paint: isDark
        ? {
            'raster-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0.13, 11, 0.25],
            'raster-saturation': -0.96,
            'raster-brightness-min': 0.0,
            'raster-brightness-max': 0.34,
            'raster-contrast': 0.26,
          }
        : isLight
          ? {
              'raster-opacity': 0.78,
              'raster-saturation': -0.8,
              'raster-brightness-min': 0.18,
              'raster-contrast': -0.14,
            }
          : {
              'raster-opacity': 0.96,
              'raster-saturation': -0.1,
            },
    },
  ];

  if (isDark) {
    layers.push(
      {
        id: 'japan-land-dark-fill',
        type: 'fill',
        source: 'japan-land',
        paint: {
          'fill-color': '#121c2c',
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0.9, 10, 0.55, 13, 0.24],
        },
      },
      {
        id: 'japan-land-dark-border',
        type: 'line',
        source: 'japan-land',
        paint: {
          'line-color': '#233349',
          'line-width': 0.6,
          'line-opacity': 0.65,
        },
      }
    );
  }

  return {
    version: 8,
    sources: {
      'osm-raster': {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '&copy; OpenStreetMap contributors',
      },
      'japan-land': {
        type: 'geojson',
        data: getAllJapanMunicipalitiesGeoJson(),
      },
    },
    layers,
  };
}

export function TrajectoryCinemaModal({
  track,
  homeBase,
  outingNav,
  initialTheme = 'dark',
  onThemeChange,
  initialSpeed = 1,
  onSpeedChange,
  onClose,
}: TrajectoryCinemaModalProps) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReadyRef = useRef(false);

  const [theme, setThemeState] = useState<MapTheme>(initialTheme);
  const setTheme = useCallback(
    (next: MapTheme) => {
      setThemeState(next);
      onThemeChange?.(next);
    },
    [onThemeChange]
  );
  const [styleLoadedTick, setStyleLoadedTick] = useState(0);

  // Playback state
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const [isPlaying, setIsPlaying] = useState(!prefersReducedMotion);
  const [autoCamera, setAutoCamera] = useState(true);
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
  const [hudProgress, setHudProgress] = useState(prefersReducedMotion ? 1 : 0);
  const [hudTimeMs, setHudTimeMs] = useState(prefersReducedMotion ? track.endMs : track.startMs);
  const [hudDistanceKm, setHudDistanceKm] = useState(
    prefersReducedMotion ? track.totalLengthKm : 0
  );
  const [hudAreaLabel, setHudAreaLabel] = useState(
    track.stops[0]?.fullLabel ?? homeBase?.areaLabel ?? ''
  );
  const [hudOutingTitle, setHudOutingTitle] = useState(track.legs[0]?.outingTitle ?? track.title);

  // Swipe state for mobile left/right navigation between outings
  const swipeStartRef = useRef<{ x: number; y: number; dx: number; locked: 'h' | 'v' | null } | null>(
    null
  );
  const recentSwipeAtRef = useRef(0);
  const [swipeDx, setSwipeDx] = useState(0);
  const [selectedPin, setSelectedPin] = useState<{ stop: TrackStop; x: number; y: number } | null>(
    null
  );

  // Direct DOM refs for zero-React-rerender 60fps HUD telemetry during active playback
  const hudDateElRef = useRef<HTMLSpanElement>(null);
  const hudTimeElRef = useRef<HTMLSpanElement>(null);
  const hudDistElRef = useRef<HTMLSpanElement>(null);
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
  const progressRef = useRef(prefersReducedMotion ? 1 : 0);
  const isPlayingRef = useRef(!prefersReducedMotion);
  const autoCameraRef = useRef(true);
  const cameraPlanRef = useRef<CinemaCameraPlan | null>(null);
  const fixedCalloutsRef = useRef<Map<string, FixedCalloutOffset> | undefined>(undefined);
  const renderedCalloutsRef = useRef<RenderedCalloutHit[]>([]);
  const lastCameraPoseRef = useRef<CameraPose | null>(null);
  const isExportingRef = useRef(false);
  const exportedVideoRef = useRef<ExportVideoResult | null>(null);
  const onCloseRef = useRef(onClose);
  const outingNavRef = useRef(outingNav);
  const speedRef = useRef<PlaybackSpeed>(initialSpeed);
  const themeRef = useRef<MapTheme>(initialTheme);
  const rafRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef(0);
  const lastHudSyncMsRef = useRef(0);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    autoCameraRef.current = autoCamera;
  }, [autoCamera]);

  useEffect(() => {
    isExportingRef.current = isExporting;
  }, [isExporting]);

  useEffect(() => {
    exportedVideoRef.current = exportedVideo;
  }, [exportedVideo]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    outingNavRef.current = outingNav;
  }, [outingNav]);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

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

  // Mount/unmount ONLY: lock background scroll, Escape & ArrowLeft/ArrowRight keys, and abort/revoke on unmount
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (isExportingRef.current) return;
      if (e.key === 'Escape') {
        onCloseRef.current();
      } else if (!exportedVideoRef.current && outingNavRef.current) {
        if (e.key === 'ArrowLeft' && outingNavRef.current.prevTitle) {
          e.preventDefault();
          outingNavRef.current.onPrev();
        } else if (e.key === 'ArrowRight' && outingNavRef.current.nextTitle) {
          e.preventDefault();
          outingNavRef.current.onNext();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      exportAbortRef.current?.abort();
      if (exportedVideoUrlRef.current) {
        URL.revokeObjectURL(exportedVideoUrlRef.current);
        exportedVideoUrlRef.current = null;
      }
    };
  }, []);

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
        isDark: themeRef.current === 'dark',
        clockMs,
        scaleFactor: 1,
        fixedCalloutOffsets: fixedCalloutsRef.current,
        overnightGlows,
        renderedCalloutsOut: calloutHits,
      });

      ctx.restore();
      renderedCalloutsRef.current = calloutHits;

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
        if (hudOutingElRef.current) hudOutingElRef.current.textContent = frame.activeOutingTitle;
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
    map.jumpTo({
      center: [pose.lng, pose.lat],
      zoom: pose.zoom,
      pitch: pose.pitch,
      bearing: pose.bearing,
    });
    return true;
  }, []);

  // Initialize fullscreen MapLibre GL map (oblique bird's-eye angle + 3-phase cinema camera + preserveDrawingBuffer)
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    styleReadyRef.current = false;
    cameraPlanRef.current = null;
    fixedCalloutsRef.current = undefined;
    lastCameraPoseRef.current = null;

    let hasFittedOnce = false;
    const OVERVIEW_PITCH = 38;
    const OVERVIEW_BEARING = -6;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: buildCinemaBaseStyle(themeRef.current),
      center: [137.8, 36.2],
      zoom: 5.2,
      pitch: OVERVIEW_PITCH,
      bearing: OVERVIEW_BEARING,
      maxPitch: 60,
      attributionControl: false,
      canvasContextAttributes: {
        preserveDrawingBuffer: true,
        antialias: true,
      },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');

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
      const cam = map.cameraForBounds(b, {
        padding,
        maxZoom: 10.8,
      });

      if (cam && cam.center) {
        const adjustedZoom = Math.max(2, (cam.zoom ?? 6) - (isNarrow ? 0.34 : 0.26));
        map.jumpTo({
          center: cam.center,
          zoom: adjustedZoom,
          pitch: OVERVIEW_PITCH,
          bearing: OVERVIEW_BEARING,
        });
      } else {
        map.fitBounds(b, {
          padding,
          maxZoom: 10.8,
          pitch: OVERVIEW_PITCH,
          bearing: OVERVIEW_BEARING,
          duration: 0,
        });
      }

      const ovCenter = map.getCenter();
      const overviewPose: CameraPose = {
        lng: ovCenter.lng,
        lat: ovCenter.lat,
        zoom: map.getZoom(),
        pitch: OVERVIEW_PITCH,
        bearing: OVERVIEW_BEARING,
      };
      const canvas = overlayCanvasRef.current;
      const cssW = canvas?.clientWidth || window.innerWidth;
      const cssH = canvas?.clientHeight || window.innerHeight;
      lastCameraPoseRef.current = overviewPose;
      cameraPlanRef.current = buildCinemaCameraPlan(track, overviewPose, {
        width: cssW,
        height: cssH,
      });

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
              pt: map.project([stop.center.lng, stop.center.lat]),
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

    map.on('style.load', () => {
      styleReadyRef.current = true;
      if (!hasFittedOnce) {
        hasFittedOnce = true;
        fitTrackCameraAndPlan();
      }
      setStyleLoadedTick((n) => n + 1);
    });

    map.on('load', () => {
      if (!hasFittedOnce) {
        hasFittedOnce = true;
        fitTrackCameraAndPlan();
      }
      renderOverlayFrame(progressRef.current, performance.now(), true);
    });

    // Yield auto-camera immediately if the user manually pans, zooms, or rotates the map
    const yieldAutoCamera = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent && autoCameraRef.current && !isExportingRef.current) {
        autoCameraRef.current = false;
        setAutoCamera(false);
      }
    };
    map.on('dragstart', yieldAutoCamera);
    map.on('wheel', yieldAutoCamera);
    map.on('rotatestart', yieldAutoCamera);
    map.on('pitchstart', yieldAutoCamera);

    // 0-frame lockstep: redraw 2D glowing overlay immediately whenever WebGL finishes painting a frame!
    const syncOnRender = () => {
      if (isExportingRef.current) return;
      renderOverlayFrame(progressRef.current, performance.now(), false);
    };
    map.on('render', syncOnRender);
    map.on('resize', () => {
      if (!isExportingRef.current && autoCameraRef.current) {
        fitTrackCameraAndPlan();
      }
      syncOnRender();
    });

    mapRef.current = map;
    return () => {
      styleReadyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track]);

  // Switch theme inside cinema modal
  const prevThemeRef = useRef<MapTheme>(theme);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || prevThemeRef.current === theme) return;
    prevThemeRef.current = theme;
    styleReadyRef.current = false;
    map.setStyle(buildCinemaBaseStyle(theme));
  }, [theme]);

  // Add visited municipality polygons onto the cinema MapLibre style
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const isDark = theme === 'dark';
    const src = map.getSource('cinema-munis') as maplibregl.GeoJSONSource | undefined;
    if (src) {
      src.setData(choroplethGeo);
    } else {
      map.addSource('cinema-munis', { type: 'geojson', data: choroplethGeo });
      map.addLayer({
        id: 'cinema-munis-fill',
        type: 'fill',
        source: 'cinema-munis',
        paint: {
          'fill-color': isDark ? '#14b8a6' : '#0d9488',
          'fill-opacity': isDark ? 0.36 : 0.28,
        },
      });
      map.addLayer({
        id: 'cinema-munis-outline',
        type: 'line',
        source: 'cinema-munis',
        paint: {
          'line-color': isDark ? '#2dd4bf' : '#0f766e',
          'line-width': 1.2,
          'line-opacity': isDark ? 0.72 : 0.55,
        },
      });
    }

    renderOverlayFrame(progressRef.current, performance.now(), false);
  }, [styleLoadedTick, theme, choroplethGeo, renderOverlayFrame]);

  // Disable single-finger dragPan while auto-camera + swipe navigation are active so left/right swipe is effortless;
  // switching to 「全体」 free-explore mode re-enables dragPan immediately!
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.dragPan) return;
    if (autoCamera && Boolean(outingNav)) {
      map.dragPan.disable();
    } else {
      map.dragPan.enable();
    }
  }, [autoCamera, outingNav, styleLoadedTick]);

  // Continuous 60fps requestAnimationFrame loop driving smooth 3-phase cinema camera & glowing trajectory
  useEffect(() => {
    // Fluid 3-phase duration (opening overview + duration-paced aerial follow + closing overview pullback)
    const baseCoreMs = track.isPeriodTrack
      ? Math.min(15500, Math.max(10200, 7200 + track.outingCount * 540))
      : Math.min(9800, Math.max(7200, 6200 + track.legs.length * 380));

    lastFrameMsRef.current = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(50, Math.max(0, now - lastFrameMsRef.current));
      lastFrameMsRef.current = now;
      const baseDurationMs = baseCoreMs + (cameraPlanRef.current?.recommendedExtraMs ?? 0);

      if (isPlayingRef.current && !isExporting) {
        const next = Math.min(1, progressRef.current + (dt * speedRef.current) / baseDurationMs);
        progressRef.current = next;
        const movedCamera = applyCameraForTimeline(next);
        // When camera moved, map.on('render') fires on the exact WebGL paint to draw in 0-frame lockstep;
        // draw directly only when camera is holding steady (opening/closing holds or manual camera) or finishing.
        if (!movedCamera || next >= 1) {
          renderOverlayFrame(next, now, next >= 1);
        }
        if (next >= 1) {
          isPlayingRef.current = false;
          setIsPlaying(false);
        }
      } else if (!isExporting) {
        // Keep the starburst orb gently breathing even while paused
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
        autoCameraRef.current = true;
        setAutoCamera(true);
        applyCameraForTimeline(0);
        renderOverlayFrame(0, performance.now(), true);
      }
      isPlayingRef.current = true;
      setIsPlaying(true);
    }
  };

  const handleReplay = () => {
    if (isExporting) return;
    progressRef.current = 0;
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
        isDark: theme === 'dark',
        aspect: videoAspect,
        speed,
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

  const handleTouchStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    if (!outingNav || isExporting || exportedVideo || e.touches.length !== 1) {
      swipeStartRef.current = null;
      return;
    }
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, input, select, a, .cinema-playback-dock, .cinema-top-actions, .maplibregl-ctrl'
      )
    ) {
      swipeStartRef.current = null;
      return;
    }
    const t = e.touches[0];
    swipeStartRef.current = { x: t.clientX, y: t.clientY, dx: 0, locked: null };
    setSwipeDx(0);
  };

  const handleTouchMove = (e: ReactTouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    if (!start || !outingNav || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (!start.locked) {
      if (Math.abs(dx) < 14 && Math.abs(dy) < 14) return;
      start.locked = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'h' : 'v';
    }
    if (start.locked !== 'h') return;

    // Gentle rubber-band resistance when there is no outing on that side
    const blocked = (dx > 0 && !outingNav.prevTitle) || (dx < 0 && !outingNav.nextTitle);
    const visualDx = blocked ? dx * 0.28 : Math.max(-140, Math.min(140, dx));
    start.dx = dx;
    setSwipeDx(visualDx);
  };

  const handleTouchEnd = () => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    setSwipeDx(0);

    if (!start || start.locked !== 'h' || !outingNav) return;
    if (Math.abs(start.dx) >= 18) {
      recentSwipeAtRef.current = performance.now();
    }
    if (start.dx <= -52 && outingNav.nextTitle) {
      setSelectedPin(null);
      outingNav.onNext();
    } else if (start.dx >= 52 && outingNav.prevTitle) {
      setSelectedPin(null);
      outingNav.onPrev();
    }
  };

  const handleTouchCancel = () => {
    swipeStartRef.current = null;
    setSwipeDx(0);
  };

  const handleStageClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (isExporting || exportedVideo) return;
    if (performance.now() - recentSwipeAtRef.current < 280) return;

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
          setSelectedPin({ stop, x: box.x + box.w / 2, y: box.y + box.h / 2 });
          return;
        }
      }
    }

    // 2. Hit-test visible destination pins (30px touch radius)
    const plan = cameraPlanRef.current;
    const timelineT = progressRef.current;
    const { routeProgress } = plan
      ? evaluateTimelineProgress(plan, timelineT)
      : { routeProgress: timelineToRouteProgress(timelineT) };
    const frame = sampleCinemaFrame(track, routeProgress, {
      timelineT,
      stopReachTimelineT: plan?.stopReachTimelineT,
    });
    const stateByCode = new Map(frame.stopStates.map((s) => [s.code, s]));

    let bestStop: TrackStop | null = null;
    let bestPt: { x: number; y: number } | null = null;
    let bestDist = 30;

    for (const stop of track.stops) {
      const st = stateByCode.get(stop.code);
      const isVisible = stop.isOvernight || (st ? st.visibilityAlpha > 0.08 : false);
      if (!isVisible) continue;

      const pt = map.project([stop.center.lng, stop.center.lat]);
      const d = Math.hypot(pt.x - tapX, pt.y - tapY);
      if (d < bestDist) {
        bestDist = d;
        bestStop = stop;
        bestPt = pt;
      }
    }

    if (bestStop && bestPt) {
      setSelectedPin({ stop: bestStop, x: bestPt.x, y: bestPt.y });
    } else {
      setSelectedPin(null);
    }
  };

  const { dateLine, timeLine } = formatCinemaDateParts(hudTimeMs);
  const distText = formatCinemaDistanceKm(hudDistanceKm);

  const navUnit = outingNav?.unitLabel ?? 'おでかけ';
  const swipeFeedbackText =
    Math.abs(swipeDx) >= 22 && outingNav
      ? swipeDx < 0
        ? outingNav.nextTitle
          ? `最近へ: ${outingNav.nextTitle}`
          : `最新の${navUnit}です`
        : outingNav.prevTitle
          ? `昔へ: ${outingNav.prevTitle}`
          : `最古の${navUnit}です`
      : null;

  return (
    <div
      id="trajectory-cinema-modal"
      className="cinema-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${track.title} の移動軌跡アニメーション`}
    >
      {/* Fullscreen MapLibre GL Canvas + Synchronized 60fps Glowing Light-Beam Overlay */}
      <div
        className="cinema-stage"
        onClick={handleStageClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
      >
        <div ref={mapContainerRef} id="cinema-map-canvas" className="cinema-map-layer" />
        <canvas ref={overlayCanvasRef} id="cinema-glow-canvas" className="cinema-overlay-canvas" />

        {/* Pin & Callout Detail Popup (tap any visible pin or place-name bubble for 地名 + 滞在日時) */}
        {selectedPin && !isExporting && !exportedVideo && (() => {
          const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
          const vh = typeof window !== 'undefined' ? window.innerHeight : 780;
          const popupW = Math.min(290, vw - 24);
          const left = Math.max(12, Math.min(vw - popupW - 12, selectedPin.x - popupW / 2));
          const minTop = left < 310 ? 186 : 64;
          const preferAbove = selectedPin.y - 156 >= minTop;
          const top = preferAbove
            ? Math.max(minTop, selectedPin.y - 152)
            : Math.min(vh - 210, Math.max(minTop, selectedPin.y + 18));
          const stays = selectedPin.stop.stays;
          const preferredStays = selectedPin.stop.isOvernight
            ? stays.filter((s) => s.isOvernight)
            : stays;
          const displayStays = (preferredStays.length > 0 ? preferredStays : stays).slice(0, 5);

          return (
            <div
              id="cinema-pin-popup"
              className="cinema-pin-popup"
              role="dialog"
              aria-label={`${selectedPin.stop.fullLabel} の滞在日時`}
              style={{ left, top }}
            >
              <div className="cinema-pin-popup-head">
                <div className="cinema-pin-popup-title">
                  <span>{selectedPin.stop.fullLabel}</span>
                  <span
                    className={`cinema-pin-popup-badge ${selectedPin.stop.isOvernight ? 'overnight' : 'day'}`}
                  >
                    {selectedPin.stop.isOvernight ? '宿泊' : '滞在'}
                  </span>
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

        {/* Left (昔) / Right (最近) Navigation Arrows (complements mobile swipe & Arrow keys) */}
        {outingNav && !isExporting && !exportedVideo && (
          <>
            <button
              id="cinema-nav-prev"
              type="button"
              className="cinema-nav-arrow prev"
              aria-label={outingNav.prevTitle ? `前の${navUnit}（昔）: ${outingNav.prevTitle}` : `これより前の${navUnit}はありません`}
              title={outingNav.prevTitle ? `昔へ: ${outingNav.prevTitle}` : undefined}
              disabled={!outingNav.prevTitle}
              onClick={outingNav.onPrev}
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
              onClick={outingNav.onNext}
            >
              <ChevronRight size={22} aria-hidden="true" />
            </button>
          </>
        )}

        {/* Live Swipe Preview Pill */}
        {swipeFeedbackText && (
          <div
            className="cinema-swipe-pill"
            style={{
              transform: `translate(calc(-50% + ${Math.round(swipeDx * 0.25)}px), -50%)`,
            }}
          >
            {swipeDx > 0 && <ChevronLeft size={16} aria-hidden="true" />}
            <span>{swipeFeedbackText}</span>
            {swipeDx < 0 && <ChevronRight size={16} aria-hidden="true" />}
          </div>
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

          <div className="cinema-hud-location">
            <span ref={hudAreaElRef} id="cinema-hud-area">
              {hudAreaLabel}
            </span>
            {track.isPeriodTrack && hudOutingTitle && (
              <span ref={hudOutingElRef} className="cinema-hud-outing-chip">
                {hudOutingTitle}
              </span>
            )}
          </div>

          {track.stops.some((s) => s.isOvernight) && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                marginTop: 6,
                fontSize: '0.68rem',
                color: '#cbd5e1',
              }}
            >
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
                宿泊（ピン・地名タップで日時表示）
              </span>
            </div>
          )}
        </div>

        {/* TOP-RIGHT CONTROLS: Theme, Instagram Video Download, Close */}
        <div className="cinema-top-actions">
          <div className="cinema-glass-group" role="tablist" aria-label="地図スタイル">
            <button
              id="cinema-theme-dark"
              type="button"
              role="tab"
              aria-selected={theme === 'dark'}
              className={`cinema-pill-btn ${theme === 'dark' ? 'active' : ''}`}
              disabled={isExporting}
              onClick={() => setTheme('dark')}
            >
              <Moon size={13} aria-hidden="true" />
              <span>ナイト</span>
            </button>
            <button
              id="cinema-theme-light"
              type="button"
              role="tab"
              aria-selected={theme === 'light'}
              className={`cinema-pill-btn ${theme === 'light' ? 'active' : ''}`}
              disabled={isExporting}
              onClick={() => setTheme('light')}
            >
              <Sun size={13} aria-hidden="true" />
              <span>ライト</span>
            </button>
            <button
              id="cinema-theme-detail"
              type="button"
              role="tab"
              aria-selected={theme === 'detail'}
              className={`cinema-pill-btn ${theme === 'detail' ? 'active' : ''}`}
              disabled={isExporting}
              onClick={() => setTheme('detail')}
            >
              <Layers size={13} aria-hidden="true" />
              <span>詳細</span>
            </button>
          </div>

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
        </div>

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
              borderColor: autoCamera ? 'rgba(45, 212, 191, 0.7)' : undefined,
              color: autoCamera ? '#5eead4' : undefined,
            }}
            onClick={handleToggleAutoCamera}
          >
            <Video size={13} aria-hidden="true" />
            <span style={{ fontSize: '0.72rem' }}>{autoCamera ? '追従' : '全体'}</span>
          </button>

          <button
            id="cinema-speed"
            type="button"
            className="playback-speed-btn tabular"
            title="再生速度切替（0.5x / 0.75x / 1x / 2x）"
            style={{ minWidth: 48, padding: '0 8px', whiteSpace: 'nowrap' }}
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
