import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { getAllJapanMunicipalitiesGeoJson } from './municipalityLookup';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

export type MapTheme = 'dark' | 'light' | 'detail';

export const DARK_MAP_PALETTE = {
  oceanBg: '#050c18',
  landFill: '#2d415c',
  landBorder: '#5d7ea6',
  visitedFill: '#14b8a6',
  visitedOutline: '#5eead4',
} as const;

const OPENFREEMAP_STYLE_URLS: Record<MapTheme, string> = {
  dark: 'https://tiles.openfreemap.org/styles/dark',
  light: 'https://tiles.openfreemap.org/styles/positron',
  detail: 'https://tiles.openfreemap.org/styles/liberty',
};

const styleCache = new Map<MapTheme, maplibregl.StyleSpecification>();

function isLocalizedNameExpression(expr: unknown): boolean {
  if (typeof expr === 'string') {
    return expr.includes('name');
  }
  if (!Array.isArray(expr)) return false;
  const serialized = JSON.stringify(expr);
  return (
    serialized.includes('"name:nonlatin"') ||
    serialized.includes('"name:latin"') ||
    serialized.includes('"name_en"') ||
    serialized.includes('"name"')
  );
}

/**
 * Localizes an OpenFreeMap vector style JSON to prefer Japanese place labels (`name:ja`)
 * and refines dark-mode sea/land contrast so glowing trajectory beams stand out clearly.
 */
export function customizeOpenFreeMapStyle(
  raw: maplibregl.StyleSpecification,
  theme: MapTheme
): maplibregl.StyleSpecification {
  const cloned = JSON.parse(JSON.stringify(raw)) as maplibregl.StyleSpecification;

  if (Array.isArray(cloned.layers)) {
    for (const layer of cloned.layers) {
      if (layer.type === 'symbol' && layer.layout && 'text-field' in layer.layout) {
        const tf = layer.layout['text-field'];
        const id = layer.id.toLowerCase();
        // Keep highway route shields (`ref`), localize place/road/water labels to Japanese
        if (!id.includes('motorway') && !id.includes('shield') && isLocalizedNameExpression(tf)) {
          layer.layout['text-field'] = [
            'coalesce',
            ['get', 'name:ja'],
            ['get', 'name:nonlatin'],
            ['get', 'name'],
          ];
        }
      }

      if (theme === 'dark') {
        const paint = (layer.paint ?? {}) as Record<string, unknown>;
        if (layer.id === 'background' && layer.type === 'background') {
          paint['background-color'] = '#162338';
          layer.paint = paint;
        } else if (layer.id === 'water' && layer.type === 'fill') {
          paint['fill-color'] = DARK_MAP_PALETTE.oceanBg;
          layer.paint = paint;
        } else if (layer.id === 'waterway' && layer.type === 'line') {
          paint['line-color'] = '#0a1424';
          layer.paint = paint;
        } else if (layer.id === 'building' && layer.type === 'fill') {
          paint['fill-color'] = '#1e2f47';
          paint['fill-outline-color'] = '#2a405f';
          layer.paint = paint;
        } else if (
          (layer.id === 'landcover_wood' || layer.id === 'landuse_park') &&
          layer.type === 'fill'
        ) {
          paint['fill-color'] = '#18283c';
          delete paint['fill-pattern'];
          layer.paint = paint;
        } else if (layer.id === 'landuse_residential' && layer.type === 'fill') {
          paint['fill-color'] = '#1a2940';
          paint['fill-opacity'] = 0.5;
          layer.paint = paint;
        }
      }
    }
  }

  return cloned;
}

/**
 * Fallback MapLibre GL style specification using Geospatial Information Authority of Japan
 * (国土地理院) tiles + bundled Japan TopoJSON. Used automatically when OpenFreeMap cannot
 * be reached, keeping the app resilient with zero OSM standard tile dependency.
 */
export function buildMapBaseStyle(
  theme: MapTheme,
  variant: 'overview' | 'cinema' = 'overview'
): maplibregl.StyleSpecification {
  const isDark = theme === 'dark';
  const isLight = theme === 'light';
  const isCinema = variant === 'cinema';
  const tileUrl =
    theme === 'detail'
      ? 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png'
      : 'https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png';

  const layers: maplibregl.LayerSpecification[] = [
    {
      id: 'bg-ocean',
      type: 'background',
      paint: {
        'background-color': isDark ? DARK_MAP_PALETTE.oceanBg : '#e8eef3',
      },
    },
    {
      id: 'gsi-tiles',
      type: 'raster',
      source: 'gsi-raster',
      paint: isDark
        ? {
            'raster-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              4,
              isCinema ? 0.08 : 0.1,
              9,
              0.16,
              12,
              0.26,
            ],
            'raster-saturation': -0.94,
            'raster-brightness-min': 0.0,
            'raster-brightness-max': 0.24,
            'raster-contrast': 0.34,
          }
        : isLight
          ? {
              'raster-opacity': 0.88,
              'raster-saturation': -0.5,
              'raster-contrast': -0.05,
            }
          : {
              'raster-opacity': 0.96,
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
          'fill-color': DARK_MAP_PALETTE.landFill,
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0.96, 10, 0.72, 13, 0.38],
        },
      },
      {
        id: 'japan-land-dark-border',
        type: 'line',
        source: 'japan-land',
        paint: {
          'line-color': DARK_MAP_PALETTE.landBorder,
          'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.75, 9, 1.0, 12, 1.15],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 4, 0.78, 10, 0.68, 13, 0.45],
        },
      }
    );
  }

  return {
    version: 8,
    sources: {
      'gsi-raster': {
        type: 'raster',
        tiles: [tileUrl],
        tileSize: 256,
        maxzoom: isCinema && isDark ? 9 : 18,
        attribution:
          '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル（国土地理院）</a>',
      },
      'japan-land': {
        type: 'geojson',
        data: getAllJapanMunicipalitiesGeoJson(),
        maxzoom: isCinema ? 7 : 9,
        tolerance: isCinema ? 0.85 : 0.5,
        buffer: 24,
      },
    },
    layers,
  };
}

/**
 * Fetches and caches the Japanese-localized OpenFreeMap vector style, automatically falling back
 * to GSI tiles + bundled Japan TopoJSON on network error or timeout.
 */
export async function loadMapStyle(
  theme: MapTheme,
  variant: 'overview' | 'cinema' = 'overview',
  signal?: AbortSignal
): Promise<maplibregl.StyleSpecification> {
  const cached = styleCache.get(theme);
  if (cached) return cached;

  const controller = new AbortController();
  const timeoutId =
    typeof window !== 'undefined' ? window.setTimeout(() => controller.abort(), 5000) : null;
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(OPENFREEMAP_STYLE_URLS[theme], {
      mode: 'cors',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = (await res.json()) as maplibregl.StyleSpecification;
    const customized = customizeOpenFreeMapStyle(raw, theme);
    styleCache.set(theme, customized);
    return customized;
  } catch {
    return buildMapBaseStyle(theme, variant);
  } finally {
    if (timeoutId !== null) window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Finds the first symbol (text label) layer in the active MapLibre style so custom municipality
 * highlight polygons render cleanly underneath city/prefecture labels.
 */
export function findFirstSymbolLayerId(map: maplibregl.Map): string | undefined {
  const layers = map.getStyle()?.layers;
  if (!layers) return undefined;
  for (const layer of layers) {
    if (layer.type === 'symbol') {
      return layer.id;
    }
  }
  return undefined;
}
