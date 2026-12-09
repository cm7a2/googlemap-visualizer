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

/**
 * Builds a consistent MapLibre GL style specification shared between the overview map
 * and the trajectory animation view.
 *
 * Dark mode uses a high-contrast deep oceanic navy (#060e1c) paired with elevated
 * cool-slate landmass (#24344c) and crisp coastline/municipality strokes (#4d688a)
 * so sea vs. land boundaries stay unmistakably legible at every zoom level.
 */
export function buildMapBaseStyle(
  theme: MapTheme,
  variant: 'overview' | 'cinema' = 'overview'
): maplibregl.StyleSpecification {
  const isDark = theme === 'dark';
  const isLight = theme === 'light';
  const isCinema = variant === 'cinema';

  const layers: maplibregl.LayerSpecification[] = [
    {
      id: 'bg-ocean',
      type: 'background',
      paint: {
        'background-color': isDark ? DARK_MAP_PALETTE.oceanBg : '#e8eef3',
      },
    },
    {
      id: 'osm-tiles',
      type: 'raster',
      source: 'osm-raster',
      paint: isDark
        ? {
            // Keep oceanic areas deep navy while still revealing road/overseas context on zoom
            'raster-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              4,
              isCinema ? 0.08 : 0.09,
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
              'raster-opacity': 0.78,
              'raster-saturation': -0.78,
              'raster-brightness-min': 0.18,
              'raster-contrast': -0.14,
            }
          : {
              'raster-opacity': 0.96,
              'raster-saturation': -0.08,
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
      'osm-raster': {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        maxzoom: isCinema && isDark ? 9 : 14,
        attribution: '&copy; OpenStreetMap contributors',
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
