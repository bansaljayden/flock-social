import React, { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { glyphSvgGroup, glyphCategoryFor } from '../../lib/categoryGlyph';
import { filterWord, venueMatchesCategory } from '../../lib/venueCategory';
import { clusterPoints, framePoints, COMMITTED_FIT_RADIUS_KM } from '../../lib/fitResults';
import { useTheme } from '../../context/ThemeContext';
import Icons, { starSvgString } from '../ui/Icons';
import { lsGet, lsSet } from '../../lib/storage';
import { queueSync } from '../../services/userSettings';
import { geolocationAvailable, getCurrentPosition, watchPosition, clearWatch } from '../../services/geolocation';
import { crowdLabelFor } from '../../lib/crowd';
import { TABLE_PARTY_DEFAULT } from '../../lib/tableSummaries';
import { tableCompactText } from '../venue/TableAvailability';
import { loadMapEngine } from './mapEngine';
import { createMapRecovery } from './mapRecovery';
import { keylessBasemapStyle, KEYLESS_BASEMAP_ALLOWED } from './keylessBasemap';
import { scrubUrlTokens } from '../../lib/scrubUrlTokens';
import { buildFlockStyle, satelliteStyleUrl } from './flockStyle';
import { poiUnderTap, POI_TAP_MIN_ZOOM, TAPPABLE_POI_LAYER_IDS } from './poiTap';
import { resolveMapPlace, userMessage } from '../../services/api';
import { GoogleMapsMark } from '../ui/GoogleCredit';
import { initialOf } from '../../lib/initialOf';

// Escapes user-derived text before it reaches a raw HTML sink such as innerHTML.
const escapeHtml = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// Reduced motion, on the one animation CSS cannot reach.
const mapEase = (map, opts) => {
  const still = typeof window !== 'undefined' && window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (still) map.jumpTo({ center: opts.center, zoom: opts.zoom });
  else map.flyTo(opts);
};

const MAPTILER_KEY = process.env.REACT_APP_MAPTILER_KEY;
// Flock's own basemap on the MapTiler key, or CARTO's keyless one where that is allowed.
const BASEMAP_AVAILABLE = !!MAPTILER_KEY || KEYLESS_BASEMAP_ALLOWED;
const flockStyleCache = {};
const flockStyleFor = (dark) => {
  if (!MAPTILER_KEY) return null;
  const k = dark ? 'dark' : 'light';
  if (!flockStyleCache[k]) flockStyleCache[k] = buildFlockStyle({ dark, key: MAPTILER_KEY });
  return flockStyleCache[k];
};
const isAppDark = () => document.documentElement.getAttribute('data-theme') === 'dark';
// Omit `dark` to read the live <html data-theme>, as the map's construction does.
const ROADMAP_STYLE = (dark) => {
  const isDark = dark === undefined ? isAppDark() : dark;
  const style = flockStyleFor(isDark);
  if (style) return JSON.parse(JSON.stringify(style));
  return keylessBasemapStyle(isDark);
};
// MapTiler hybrid-v4 and only that: the one satellite imagery Flock is licensed to draw.
const SATELLITE_STYLE = (dark) => satelliteStyleUrl({ dark: dark === undefined ? isAppDark() : dark, key: MAPTILER_KEY });
const SATELLITE_AVAILABLE = !!MAPTILER_KEY;

// A place Flock pins already has its pin and its name label.
const hideBasemapTwins = (map, venueList, dark) => {
  const style = flockStyleFor(dark);
  if (!style || !map || typeof map.getLayer !== 'function') return;
  const names = [...new Set((venueList || [])
    .map((v) => String((v && v.name) || '').trim().toLowerCase())
    .filter(Boolean))];
  for (const layer of style.layers) {
    if (!layer.id.startsWith('flock-poi-') || !map.getLayer(layer.id)) continue;
    const filter = names.length
      ? ['all', layer.filter, ['!', ['in', ['downcase', ['to-string', ['get', 'name']]], ['literal', names]]]]
      : layer.filter;
    try { map.setFilter(layer.id, filter); } catch { /* a style mid-swap; the next pass sets it */ }
  }
};

// The crowd heat.
const VENUE_HEAT_PAINT = {
  'heatmap-weight': ['coalesce', ['get', 'weight'], 0.5],
  /* Radius and intensity follow zoom so the heat reads as one field, not isolated blobs. */
  'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 8, 3.2, 12, 2.9, 14, 2.8, 18, 2.8],
  /* The radius is in SCREEN pixels, and a pixel covers half as much ground per zoom level. */
  'heatmap-radius': ['interpolate', ['exponential', 1.75], ['zoom'], 10, 34, 13, 76, 16, 215],
  'heatmap-opacity': ['interpolate', ['linear'], ['zoom'], 13.5, 0.95, 15.5, 0.6, 17, 0],
  'heatmap-color': [
    'interpolate', ['linear'], ['heatmap-density'],
    0,    'rgba(0, 0, 0, 0)',
    /* One warm family, amber to red for packed. */
    0.015, 'rgba(251, 191, 36, 0.1)',
    0.06,  'rgba(251, 191, 36, 0.24)',
    0.2,   'rgba(251, 180, 36, 0.4)',
    0.35,  'rgba(249, 146, 22, 0.54)',
    0.55,  'rgba(249, 115, 22, 0.68)',
    0.78,  'rgba(239, 68, 68, 0.8)',
    0.95,  'rgba(220, 38, 38, 0.88)',
    1,     'rgba(185, 28, 28, 0.92)',
  ],
};

const EXTRUSION_PAINT = {
  light: { color: '#d9cfb8', opacity: 0.85 },
  dark: { color: '#1b2942', opacity: 0.9 },
};

// The land colour of each basemap, shown before its first frame.
const MAP_GROUND = { light: 'var(--bg-primary)', dark: '#0b1220' };

function addOverlayLayers(map, dark = false) {
  const layers = map.getStyle().layers || [];
  const firstSymbolId = layers.find(l => l.type === 'symbol')?.id;

  if (!map.getSource('user-accuracy')) {
    map.addSource('user-accuracy', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'user-accuracy-fill', type: 'fill', source: 'user-accuracy', paint: { 'fill-color': '#3b82f6', 'fill-opacity': 0.1 } }, firstSymbolId);
    map.addLayer({ id: 'user-accuracy-line', type: 'line', source: 'user-accuracy', paint: { 'line-color': '#3b82f6', 'line-opacity': 0.3, 'line-width': 1 } }, firstSymbolId);
  }
  if (!map.getSource('venue-heat')) {
    map.addSource('venue-heat', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'venue-heat', type: 'heatmap', source: 'venue-heat', paint: VENUE_HEAT_PAINT }, firstSymbolId);
  }

  // CARTO and OMT call the layer 'building'.
  if (!map.getLayer('flock-3d-buildings')) {
    const buildingLayer = layers.find(l => l['source-layer'] === 'building' && (l.type === 'fill' || l.type === 'fill-extrusion'));
    if (buildingLayer) {
      const tone = dark ? EXTRUSION_PAINT.dark : EXTRUSION_PAINT.light;
      try {
        map.addLayer({
          id: 'flock-3d-buildings',
          source: buildingLayer.source,
          'source-layer': 'building',
          type: 'fill-extrusion',
          minzoom: 14,
          paint: {
            'fill-extrusion-color': tone.color,
            'fill-extrusion-height': [
              'interpolate', ['linear'], ['zoom'],
              14, 0,
              16, ['coalesce', ['get', 'render_height'], ['get', 'height'], 8],
            ],
            // Planet v4 names the base height_min (v3: render_min_height).
            'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], ['get', 'min_height'], ['get', 'height_min'], 0],
            'fill-extrusion-opacity': tone.opacity,
          },
        }, firstSymbolId);
      } catch {}
    }
  }
}

function metersCirclePolygon(lat, lng, radiusMeters, points = 64) {
  const coords = [];
  const earthR = 6378137;
  const latRad = (lat * Math.PI) / 180;
  for (let i = 0; i <= points; i++) {
    const angle = (i / points) * Math.PI * 2;
    const dLat = (radiusMeters * Math.cos(angle)) / earthR;
    const dLng = (radiusMeters * Math.sin(angle)) / (earthR * Math.cos(latRad));
    coords.push([lng + (dLng * 180) / Math.PI, lat + (dLat * 180) / Math.PI]);
  }
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [coords] }, properties: {} };
}

const PIN_PX = 48;
const PIN_ACTIVE_PX = 58;
const PIN_OVERLAP_PX = PIN_PX + 2; // closer than this and they stack
const PIN_OVERLAP_MIN_INTERVAL_MS = 90;

const PIN_SCALE_MIN = 0.74;
const PIN_SCALE_FROM = 12;
const PIN_SCALE_TO = 14.5;
const pinScaleForZoom = (z) => Math.max(PIN_SCALE_MIN, Math.min(1,
  PIN_SCALE_MIN + (z - PIN_SCALE_FROM) * ((1 - PIN_SCALE_MIN) / (PIN_SCALE_TO - PIN_SCALE_FROM))));

const applyCategoryFilter = (map, markers, filterCategory, setFilterHidesAll) => {
  let visible = 0;
  const heatFeatures = [];
  markers.forEach(({ el, venue: v }) => {
    const show = venueMatchesCategory(v, filterCategory);
    el.style.display = show ? '' : 'none';
    if (!show) return;
    visible += 1;
    const loc = v.location;
    if (loc?.latitude && loc?.longitude && typeof v.crowd === 'number') {
      heatFeatures.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [loc.longitude, loc.latitude] }, properties: { weight: v.crowd / 100 } });
    }
  });
  const heatSrc = map && map.getSource ? map.getSource('venue-heat') : null;
  if (heatSrc) heatSrc.setData({ type: 'FeatureCollection', features: heatFeatures });
  setFilterHidesAll(markers.length > 0 && visible === 0);
};

function pinPriority(a, b, activeId, ownerPlaceId) {
  const av = a.venue;
  const bv = b.venue;
  const act = (v) => (activeId != null && v.id === activeId ? 1 : 0);
  const own = (v) => (ownerPlaceId && v.place_id === ownerPlaceId ? 1 : 0);
  const crowd = (v) => (Number.isFinite(v.crowd) ? v.crowd : -1);
  const stars = (v) => Number(v.rating || v.stars) || 0;
  return (act(bv) - act(av))
    || (own(bv) - own(av))
    || (crowd(bv) - crowd(av))
    || (stars(bv) - stars(av))
    || String(av.name || '').localeCompare(String(bv.name || ''));
}

function resolvePinOverlaps(map, markerEntries, { activeId = null, ownerPlaceId = null, scale = 1 } = {}) {
  const entries = markerEntries.filter(({ el, venue }) => (
    el.style.display !== 'none' && venue.location?.latitude && venue.location?.longitude
  ));
  if (entries.length === 0) return;
  let pts;
  try {
    pts = entries.map(({ venue }) => map.project([venue.location.longitude, venue.location.latitude]));
  } catch { return; } // container not measured yet; the next move re-runs
  const limit = PIN_OVERLAP_PX * scale;
  const order = entries.map((_, i) => i)
    .sort((i, j) => pinPriority(entries[i], entries[j], activeId, ownerPlaceId));
  const kept = [];
  const behind = new Map(); // kept index -> pins it stands for
  for (const i of order) {
    let coveredBy = -1;
    for (const k of kept) {
      const dx = pts[k].x - pts[i].x;
      const dy = pts[k].y - pts[i].y;
      if (dx * dx + dy * dy < limit * limit) { coveredBy = k; break; }
    }
    if (coveredBy === -1) {
      kept.push(i);
    } else {
      behind.set(coveredBy, (behind.get(coveredBy) || 0) + 1);
      setPinHidden(entries[i], true);
    }
  }
  for (const k of kept) setPinHidden(entries[k], false, behind.get(k) || 0);
}

function setPinHidden(entry, hidden, behind = 0) {
  const { el, marker } = entry;
  const was = el.dataset.covered === '1';
  if (hidden) {
    if (!was) {
      el.dataset.covered = '1';
      el.setAttribute('aria-hidden', 'true');
      el.style.pointerEvents = 'none';
      marker.setOpacity('0');
    }
    return;
  }
  if (was) {
    delete el.dataset.covered;
    el.removeAttribute('aria-hidden');
    el.style.pointerEvents = '';
    marker.setOpacity('1');
  }
  let badge = el.querySelector('.mlb-cluster-badge');
  if (behind > 0) {
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'mlb-cluster-badge';
      badge.setAttribute('aria-hidden', 'true');
      el.appendChild(badge);
    }
    const text = `+${behind}`;
    if (badge.textContent !== text) badge.textContent = text;
  } else if (badge) {
    badge.remove();
  }
}

/* From street zoom, the building a scored venue stands in takes the colour of its crowd band. */
const CROWD_BUILDINGS = Object.freeze({
  layer: 'flock-3d-buildings',
  source: 'maptiler_buildings',
  sourceLayer: 'building',
  stateKey: 'crowdBand',
  // Pins carry labels from 15 too.
  minZoom: 15,
});
// One pass after the map settles, not one per frame of a gesture.
const CROWD_BUILDINGS_DEBOUNCE_MS = 120;

/* No number, or one the viewer cannot see (crowdLocked), is no band. */
export const crowdBuildingBand = (venue) => {
  if (!venue || venue.crowdLocked || !Number.isFinite(venue.crowd)) return null;
  const word = crowdLabelFor(venue.crowd);
  if (!word) return null;
  if (word === 'Packed') return 'red';
  if (word === 'Steady' || word === 'Busy') return 'amber';
  return 'green';
};

function ringContains(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polygonContains(rings, x, y) {
  if (!rings || !rings.length || !ringContains(rings[0], x, y)) return false;
  for (let h = 1; h < rings.length; h++) if (ringContains(rings[h], x, y)) return false;
  return true;
}

function footprintContains(geometry, [x, y]) {
  if (!geometry || !geometry.coordinates) return false;
  if (geometry.type === 'Polygon') return polygonContains(geometry.coordinates, x, y);
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.some((p) => polygonContains(p, x, y));
  return false;
}

/* Writes only what differs: every write repaints, a repaint ends in 'idle', and 'idle'
   schedules this pass. */
function paintCrowdBuildings(map, venues, filterCategory, tinted) {
  const { layer, source, sourceLayer, stateKey, minZoom } = CROWD_BUILDINGS;
  if (!map.getLayer(layer) || !map.getSource(source)) {
    // A style without the layer has no state to clear: setStyle took it.
    tinted.clear();
    return;
  }
  if (map.getZoom() < minZoom) return;
  const next = new Map(); // building id -> { band, score }
  for (const v of venues || []) {
    const band = crowdBuildingBand(v);
    if (!band || !venueMatchesCategory(v, filterCategory)) continue;
    const loc = v.location;
    if (!loc?.latitude || !loc?.longitude) continue;
    let hits;
    try {
      const p = map.project([loc.longitude, loc.latitude]);
      hits = map.queryRenderedFeatures([p.x, p.y], { layers: [layer] });
    } catch { continue; }
    const home = (hits || []).find((f) => f && f.id != null && footprintContains(f.geometry, [loc.longitude, loc.latitude]));
    if (!home) continue;
    // Two scored venues in one building: the busier one decides its colour.
    const held = next.get(home.id);
    if (!held || v.crowd > held.score) next.set(home.id, { band, score: v.crowd });
  }
  for (const id of [...tinted.keys()]) {
    if (next.has(id)) continue;
    try { map.removeFeatureState({ source, sourceLayer, id }, stateKey); } catch { /* source went with a style swap */ }
    tinted.delete(id);
  }
  for (const [id, { band }] of next) {
    const target = { source, sourceLayer, id };
    try {
      const now = map.getFeatureState(target);
      if (!now || now[stateKey] !== band) map.setFeatureState(target, { [stateKey]: band });
      tinted.set(id, band);
    } catch { /* the next pass tries again */ }
  }
}

// How long a map with no location waits for the connection's city.
const IP_VIEW_WAIT_MS = 1500;

export const googleMarkBottom = (noticeHeight, bottomLeftClear) => Math.max(
  40,
  noticeHeight ? 24 + noticeHeight + 8 : 0,
  bottomLeftClear ? bottomLeftClear + 8 : 0,
);

const roundButton = {
  style: {
    position: 'absolute', right: '12px',
    width: '44px', height: '44px', borderRadius: 'var(--r-pill)',
    border: 'none', background: 'var(--bg-card-solid)', cursor: 'pointer',
    boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    zIndex: 5, transition: 'transform 0.2s ease',
  },
  onMouseEnter: (e) => { e.currentTarget.style.transform = 'scale(1.1)'; },
  onMouseLeave: (e) => { e.currentTarget.style.transform = 'scale(1)'; },
};

const MapLibreMapView = React.memo(({ venues, filterCategory, filterLoading = false, userLocation, activeVenue, setActiveVenue, openVenueDetail, flockMemberLocations, calcDistance, resolveVenuePhoto, NO_LOCATION_VIEW, ownerPlaceId = null, initialCenter = null, followUser = true, locationAllowed = true, mapVisible = true, ipStartView = false, onIpStartView = null, tableSummaries = null, tableParty = TABLE_PARTY_DEFAULT, bottomLeftClear = 0, onRebuild = null, fitRequest = null }) => {
  const mapRef = useRef(null);
  const creditRef = useRef(null);    // the view's last node, where the map credit is moved
  const mapInstanceRef = useRef(null);
  const markersRef = useRef([]);
  // Read by handlers that live outside React's render.
  const overlapPassRef = useRef(null);
  const pinScaleRef = useRef(1);
  const activeVenueIdRef = useRef(null);
  const ownerPlaceIdRef = useRef(null);
  activeVenueIdRef.current = activeVenue?.id ?? null;
  ownerPlaceIdRef.current = ownerPlaceId; // [{ marker, el, venue }]
  const userMarkerRef = useRef(null);
  const userElRef = useRef(null);
  const memberMarkersRef = useRef({}); // userId -> { marker, popup }
  const photoCacheRef = useRef({}); // photoKey -> dataURL
  const prevActiveRef = useRef(null);
  const watchIdRef = useRef(null);
  const mapLibreRef = useRef(null); // Marker, Popup, LngLatBounds from the map engine, once it has loaded
  const crowdTintRef = useRef(new Map()); // building id -> crowd band this map has set (see CROWD_BUILDINGS)
  const crowdPassRef = useRef(null);      // schedules one tint pass; set once the map exists
  const venuesRef = useRef([]);     // latest venues for non-React consumers (toggleMapType, etc.)
  const fittedKeyRef = useRef(null); // result set the viewport was last framed to
  const [mapReady, setMapReady] = useState(false);
  const [mapFailed, setMapFailed] = useState(false);
  const [keyRefused, setKeyRefused] = useState(false);
  const keyRefusedRef = useRef(false);
  const keyProbeAtRef = useRef(0);
  const recoveryRef = useRef(null);
  // A recovery reload stands down when a newer swap has started.
  const styleSwapRef = useRef(0);
  const [surfaceHeight, setSurfaceHeight] = useState(null);
  /* A control is drawn only when its own height fits. None is drawn before the map opens: the
     surface is under a cover until then, and unmeasured until the map is built. */
  const roomFor = (px) => mapReady && (surfaceHeight === null || surfaceHeight >= px);
  // bottom offset + the control's own height + a margin off the top edge.
  const FITS_MY_LOCATION = 80 + 44 + 8;
  const FITS_SATELLITE = 132 + 44 + 8;
  const FITS_ZOOM = 184 + 81 + 8;
  const mapLoadedRef = useRef(false);
  /* The click handler is registered once, inside init, so it reads the current opener through a
     ref. */
  const [poiNotice, setPoiNotice] = useState(null);
  const poiNoticeRef = useRef(null);
  const [poiNoticeHeight, setPoiNoticeHeight] = useState(0);
  useLayoutEffect(() => {
    const el = poiNotice ? poiNoticeRef.current : null;
    if (!el) { setPoiNoticeHeight(0); return undefined; }
    const measure = () => setPoiNoticeHeight(el.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'function') {
      const watch = new ResizeObserver(measure);
      watch.observe(el);
      return () => watch.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [poiNotice]);
  const poiBusyRef = useRef(false);
  const poiNoticeTimerRef = useRef(0);
  const openPoiRef = useRef(null);
  // The category filter hid every pin: said, because an empty map reads as broken.
  const [filterHidesAll, setFilterHidesAll] = useState(false);
  const filterCategoryRef = useRef(filterCategory);
  // A stored 'hybrid' counts only while there is a satellite style.
  const [mapType, setMapType] = useState(() => (
    SATELLITE_AVAILABLE && lsGet('flock_map_type') === 'hybrid' ? 'hybrid' : 'roadmap'
  ));
  const { isDark: mapIsDark } = useTheme();
  const appliedDarkRef = useRef(null);
  // For the map's own event handlers. Never read during render.
  const mapIsDarkRef = useRef(mapIsDark);
  mapIsDarkRef.current = mapIsDark;

  const DEFAULT_ZOOM = 12;

  const getUserLocation = () => new Promise((resolve) => {
    if (geolocationAvailable()) {
      getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
      );
    } else {
      resolve(null);
    }
  });

  const buildPinSvg = useCallback((isActive, category) => {
    const body = mapIsDark
      ? (isActive ? '#6d9ac3' : '#f1ede0')
      : (isActive ? '#2d5a87' : '#1e293b');
    const edge = mapIsDark ? '#0b1220' : '#f1ede0';
    const disc = mapIsDark ? '#0f172a' : '#ffffff';
    return `<svg aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 42">` +
      `<defs><filter id="s" x="-20%" y="-10%" width="140%" height="140%"><feDropShadow dx="0" dy="2" stdDeviation="2" flood-opacity="0.35"/></filter></defs>` +
      `<path d="M16 0C7.16 0 0 7.16 0 16c0 12 16 26 16 26s16-14 16-26C32 7.16 24.84 0 16 0z" fill="${body}" stroke="${edge}" stroke-width="2" filter="url(#s)"/>` +
      `<circle cx="16" cy="14.5" r="9" fill="${disc}"/>` +
      glyphSvgGroup(category, { cx: 16, cy: 14.5, size: 11, color: body, strokeWidth: 2.6 }) +
      `</svg>`;
  }, [mapIsDark]);

  const buildDiscSvg = useCallback((isActive, category) => {
    const body = mapIsDark
      ? (isActive ? '#6d9ac3' : '#f1ede0')
      : (isActive ? '#2d5a87' : '#1e293b');
    const edge = mapIsDark ? '#0b1220' : '#f1ede0';
    return `<svg aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44">` +
      `<defs><filter id="d" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="2" stdDeviation="2" flood-opacity="0.35"/></filter></defs>` +
      `<circle cx="22" cy="22" r="20" fill="${body}" stroke="${edge}" stroke-width="2.5" filter="url(#d)"/>` +
      glyphSvgGroup(category, { cx: 22, cy: 22, size: 20, color: edge, strokeWidth: 2.2 }) +
      `</svg>`;
  }, [mapIsDark]);

  const buildPhotoPin = useCallback((photoUrl, isActive) => {
    const size = isActive ? PIN_ACTIVE_PX : PIN_PX;
    const border = isActive ? 3.5 : 2.5;
    const borderColor = isActive ? (mapIsDark ? '#6d9ac3' : '#2d5a87') : '#f1ede0';
    return new Promise((resolve) => {
      const canvas = document.createElement('canvas');
      // The device's own density, up to 3.
      const dpr = Math.min(3, Math.max(2, Math.ceil(window.devicePixelRatio || 2)));
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      const r = size / 2;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        ctx.beginPath();
        ctx.arc(r, r, r - 0.5, 0, Math.PI * 2);
        ctx.fillStyle = borderColor;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(r, r, r - border, 0, Math.PI * 2);
        ctx.clip();
        const aspect = img.width / img.height;
        let sx = 0, sy = 0, sw = img.width, sh = img.height;
        if (aspect > 1) { sx = (img.width - img.height) / 2; sw = img.height; }
        else { sy = (img.height - img.width) / 2; sh = img.width; }
        ctx.drawImage(img, sx, sy, sw, sh, border, border, size - border * 2, size - border * 2);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = () => resolve(null);
      img.src = photoUrl;
    });
  }, [mapIsDark]);

  const photoKey = useCallback((venue, isActive) => (
    `${venue.place_id || venue.id}${isActive ? `|${mapIsDark ? 'dark' : 'light'}` : ''}`
  ), [mapIsDark]);
  const paintPhoto = useCallback((inner, venue, isActive) => {
    const put = (dataUrl) => {
      inner.innerHTML = '';
      inner.style.backgroundImage = `url("${dataUrl}")`;
      inner.style.backgroundSize = 'cover';
      inner.style.backgroundPosition = 'center';
      inner.style.borderRadius = '50%';
      inner.style.boxShadow = `0 0 0 1px ${mapIsDark ? 'rgba(11,18,32,0.9)' : 'rgba(30,41,59,0.28)'}, 0 4px 14px rgba(0,0,0,0.35)`;
    };
    const held = photoCacheRef.current[photoKey(venue, isActive)]
      || (!venue.photo_url && photoCacheRef.current[photoKey(venue, false)]);
    if (held) { put(held); return; }
    if (!venue.photo_url) return;
    /* resolveVenuePhoto: `photo_url` is a relative path and the API is on another origin. */
    buildPhotoPin(resolveVenuePhoto(venue.photo_url), isActive).then((dataUrl) => {
      if (!dataUrl) return;
      photoCacheRef.current[photoKey(venue, isActive)] = dataUrl;
      const open = activeVenueIdRef.current === venue.id;
      if (open === isActive) put(dataUrl);
      else paintPhoto(inner, venue, open);
    });
  }, [buildPhotoPin, mapIsDark, photoKey, resolveVenuePhoto]);

  const buildMarkerEl = useCallback((venue, isActive) => {
    const el = document.createElement('div');
    el.className = 'mlb-venue-marker';
    el.style.cursor = 'pointer';
    // A NAME, so the pin exists to anything that is not a pointer.
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', Number.isFinite(venue.crowd)
      ? `${venue.name}, crowd ${Math.round(venue.crowd)}`
      : `${venue.name}`);
    el.style.display = 'flex';
    el.style.flexDirection = 'column';
    el.style.alignItems = 'center';
    // No transition / transform on the outer el — MapLibre owns it.

    const inner = document.createElement('div');
    inner.className = 'mlb-marker-inner';
    inner.style.transition = 'width 0.2s ease, height 0.2s ease, box-shadow 0.2s ease';
    inner.style.willChange = 'auto';
    const size = isActive ? PIN_ACTIVE_PX : PIN_PX;
    inner.style.width = size + 'px';
    inner.style.height = size + 'px';
    inner.style.display = 'block';
    // Scaling about any other point would walk the pin off its venue as the zoom changed.
    const roundPin = !!(photoCacheRef.current[photoKey(venue, false)] || venue.photo_url);
    inner.style.transformOrigin = roundPin ? 'center center' : 'bottom center';
    inner.dataset.round = roundPin ? '1' : '';

    if (roundPin) {
      // The glyph's own kind of place, not the filter's category, whose fallback is Food.
      const svg = buildDiscSvg(isActive, glyphCategoryFor(venue.types));
      inner.innerHTML = svg;
      const svgEl = inner.querySelector('svg');
      if (svgEl) { svgEl.setAttribute('width', size); svgEl.setAttribute('height', size); }
      paintPhoto(inner, venue, isActive);
    } else {
      const svg = buildPinSvg(isActive, glyphCategoryFor(venue.types));
      inner.innerHTML = svg;
      const svgEl = inner.querySelector('svg');
      if (svgEl) { svgEl.setAttribute('width', size); svgEl.setAttribute('height', Math.round(size * 1.32)); }
    }
    el.appendChild(inner);

    const label = document.createElement('div');
    label.className = 'mlb-marker-label';
    // The outer element already says the name.
    label.setAttribute('aria-hidden', 'true');
    // The label is innerHTML, so the icon set's star arrives as a string.
    const ratingValue = Number(venue.rating || venue.stars);
    const ratingHtml = Number.isFinite(ratingValue) && ratingValue > 0
      ? `<span class="mlb-label-rating">${starSvgString(12)} ${escapeHtml(ratingValue.toFixed(1))}</span>`
      : '';
    // One row for name and rating; paintTableLine adds the table line under it.
    label.innerHTML = `<span class="mlb-label-main"><span class="mlb-label-name">${escapeHtml(venue.name || '')}</span>${ratingHtml}</span>`;
    // Absolutely positioned, so the box is the pin alone and its anchor stays on the coordinate.
    const under = document.createElement('div');
    under.className = 'mlb-marker-under';
    under.appendChild(label);
    el.appendChild(under);

    return el;
  }, [buildPinSvg, buildDiscSvg, paintPhoto, photoKey]);

  // place_id -> the compact table line on its pin, for the venues whose sensor answered.
  const tableLinesRef = useRef(new Map());
  const paintTableLine = useCallback((el, venue) => {
    const label = el.querySelector('.mlb-marker-label');
    if (!label) return;
    const text = tableLinesRef.current.get(venue.place_id) || null;
    let line = label.querySelector('.mlb-label-tables');
    if (!text) {
      if (line) line.remove();
    } else {
      if (!line) {
        line = document.createElement('span');
        line.className = 'mlb-label-tables';
        label.appendChild(line);
      }
      line.textContent = text;
    }
    // The table line joins the pin's accessible name.
    const base = Number.isFinite(venue.crowd) ? `${venue.name}, crowd ${Math.round(venue.crowd)}` : `${venue.name}`;
    el.setAttribute('aria-label', text ? `${base}, ${text}` : base);
  }, []);

  useEffect(() => {
    if (!mapRef.current || mapInstanceRef.current) return;
    let cancelled = false;
    let resizeObs = null;
    // Held outside init so the cleanup can stop them: none may touch a removed map.
    let failTimer = 0;
    let overlapTimer = 0;
    let crowdTimer = 0;
    let permStatus = null;
    let onPermChange = null;
    const init = async () => {
      // No basemap this build may draw: the could-not-load panel at once, before a tile is fetched.
      if (!BASEMAP_AVAILABLE) {
        console.warn('[Map] No MapTiler key in this build, and CARTO\'s keyless basemaps are for development builds only.');
        if (!cancelled) setMapFailed(true);
        return;
      }
      // mapEngine.js says which engine and why. The stylesheet is maplibre-gl's either way.
      const styleSheetReady = import('maplibre-gl/dist/maplibre-gl.css').catch(() => {});
      let engine;
      try {
        engine = await loadMapEngine({ key: MAPTILER_KEY });
      } catch (err) {
        console.warn('[Map] Map engine failed to load:', err?.message || err);
        if (!cancelled) setMapFailed(true);
        return;
      }
      await styleSheetReady;
      const maplibregl = engine.lib;
      mapLibreRef.current = maplibregl;
      if (cancelled) return;
      // A caller that passes a centre skips the geolocation prompt.
      const known = (!initialCenter && locationAllowed && userLocation
        && Number.isFinite(userLocation.lat) && Number.isFinite(userLocation.lng))
        ? { lat: userLocation.lat, lng: userLocation.lng }
        : null;
      const located = (initialCenter || !locationAllowed)
        ? (initialCenter ? { lat: initialCenter.lat, lng: initialCenter.lng } : null)
        : (known || await getUserLocation());
      if (cancelled) return;
      // With no location, the connection's city, when the caller asks for it (ipStartView).
      let ipView = null;
      if (!located && ipStartView && engine.locateByIp) {
        ipView = await Promise.race([
          engine.locateByIp(),
          new Promise((resolve) => { setTimeout(() => resolve(null), IP_VIEW_WAIT_MS); }),
        ]);
        if (cancelled) return;
      }
      const UNKNOWN_LOCATION_VIEW = ipView
        ? { lat: ipView.lat, lng: ipView.lng, zoom: NO_LOCATION_VIEW.zoom + 1 }
        : NO_LOCATION_VIEW;
      const userLoc = located || UNKNOWN_LOCATION_VIEW;
      // localStorage outlives the env var.
      const savedMapType = SATELLITE_AVAILABLE && localStorage.getItem('flock_map_type') === 'hybrid'
        ? 'hybrid' : 'roadmap';

      // A remote basemap style that fails must NOT take the whole app down.
      let map;
      try {
        map = new engine.Map({
          ...engine.options,
          container: mapRef.current,
          style: savedMapType === 'roadmap' ? ROADMAP_STYLE() : SATELLITE_STYLE(),
          center: [userLoc.lng, userLoc.lat],
          zoom: located ? DEFAULT_ZOOM : UNKNOWN_LOCATION_VIEW.zoom,
          minZoom: 3,
          maxZoom: 18,
          attributionControl: false,
          fadeDuration: 200,
          antialias: true,
          // Discover stays mounted for hours.
          refreshExpiredTiles: false,
        });
      } catch (err) {
        console.warn('[Map] Failed to initialize basemap:', err?.message || err);
        // No WebGL, or a style the engine refused outright.
        if (!cancelled) setMapFailed(true);
        return;
      }
      if (ipView && typeof onIpStartView === 'function') onIpStartView(ipView);
      const recovery = createMapRecovery(map);
      recoveryRef.current = recovery;
      // Without a listener, MapLibre throws style and tile load errors to the console.
      map.on('error', (e) => {
        // The message carries the request's URL, key included, and the console is recorded, so it
        // is scrubbed first.
        const raw = e?.error?.message || e?.error || e;
        console.warn('[Map]', typeof raw === 'string' ? scrubUrlTokens(raw) : scrubUrlTokens(String(raw && raw.message ? raw.message : raw)));
        const status = Number(e?.error?.status);
        const refuse = () => {
          if (cancelled) return;
          keyRefusedRef.current = true;
          recovery.stop();
          setKeyRefused(true);
          setMapFailed(true);
        };
        if (status === 401 || status === 403) refuse();
        else if (!status && MAPTILER_KEY && !keyRefusedRef.current && Date.now() - keyProbeAtRef.current > 60000) {
          // With the SDK's device cache on, a refused tile arrives with no status.
          keyProbeAtRef.current = Date.now();
          fetch(`https://api.maptiler.com/tiles/v4/tiles.json?key=${encodeURIComponent(MAPTILER_KEY)}`, { cache: 'no-store' })
            .then((r) => { if (r.status === 401 || r.status === 403) refuse(); })
            .catch(() => {});
        }
        if (!keyRefusedRef.current) recovery.missed(e);
      });
      map.on('idle', recovery.settled);
      failTimer = setTimeout(() => { if (!mapLoadedRef.current) setMapFailed(true); }, 12000);
      map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

      // The compact credit toggle drops out of the tab sequence but stays clickable.
      try {
        const attrib = mapRef.current && mapRef.current.querySelector('.maplibregl-ctrl-bottom-left');
        if (attrib && creditRef.current) {
          creditRef.current.appendChild(attrib);
          const toggle = attrib.querySelector('.maplibregl-ctrl-attrib-button');
          if (toggle) toggle.setAttribute('tabindex', '-1');
        }
      } catch { /* attribution stays where MapLibre put it */ }
      mapInstanceRef.current = map;
      if (typeof window !== 'undefined' && window.__FLOCK_MAP_DEBUG__) {
        window.__flockMapDebug = {
          getZoom: () => map.getZoom(),
          zoomTo: (z, duration) => map.zoomTo(z, { duration, essential: true }),
          project: (lng, lat) => { const p = map.project([lng, lat]); return { x: p.x, y: p.y }; },
          // For the place-tap check (poiTap.js).
          jumpTo: (lng, lat, zoom) => map.jumpTo({ center: [lng, lat], zoom }),
          renderedPois: (layers) => map.queryRenderedFeatures({ layers: layers.filter((id) => map.getLayer(id)) })
            .map((f) => ({ layer: f.layer.id, name: f.properties.name, cls: f.properties.class, sub: f.properties.subclass, coords: f.geometry.coordinates })),
          container: () => mapRef.current,
          markers: () => markersRef.current.map(({ venue, el }) => ({
            id: venue.place_id || venue.id,
            lng: venue.location.longitude,
            lat: venue.location.latitude,
            el,
          })),
        };
      }

      if (map.scrollZoom) {
        map.scrollZoom.setZoomRate(1 / 100);   // 3× faster per pixel
        map.scrollZoom.setWheelZoomRate(1 / 80); // 5× faster per wheel notch
      }

      if (typeof ResizeObserver !== 'undefined') {
        resizeObs = new ResizeObserver((entries) => {
          try { map.resize(); } catch {}
          const box = entries && entries[0] && entries[0].contentRect;
          if (box) setSurfaceHeight(box.height);
        });
        resizeObs.observe(mapRef.current);
      } else {
        setTimeout(() => { try { map.resize(); } catch {} }, 0);
      }

      // Tiers the container by zoom so CSS can label markers without re-rendering React.
      const applyZoomTier = () => {
        const z = map.getZoom();
        const container = mapRef.current;
        if (!container) return;
        const tier = z >= 15 ? 'hi' : z >= 13 ? 'mid' : 'lo';
        if (container.dataset.zoomTier !== tier) container.dataset.zoomTier = tier;
        const scale = pinScaleForZoom(z);
        if (Math.abs(scale - pinScaleRef.current) > 0.002) {
          pinScaleRef.current = scale;
          container.style.setProperty('--pin-scale', scale.toFixed(3));
        }
      };

      map.on('load', () => {
        addOverlayLayers(map, mapIsDarkRef.current);
        applyZoomTier();
        hideBasemapTwins(map, venuesRef.current, mapIsDarkRef.current);
        mapLoadedRef.current = true;
        setMapReady(true);
        setMapFailed(false);
      });

      // The fresh fix behind a map that opened at a known place (see `known`).
      if (known) {
        let personMoved = false;
        map.on('movestart', (e) => { if (e && e.originalEvent) personMoved = true; });
        getUserLocation().then((fix) => {
          if (cancelled || !fix || personMoved || mapInstanceRef.current !== map) return;
          if (Math.abs(fix.lat - known.lat) + Math.abs(fix.lng - known.lng) < 0.0003) return;
          mapEase(map, { center: [fix.lng, fix.lat] });
        });
      }

      // Re-apply both on style swap (roadmap ↔ satellite)
      map.on('styledata', () => {
        applyZoomTier();
      });

      map.on('zoom', applyZoomTier);

      // Which pins are visible where two share a spot, once per frame and per
      // PIN_OVERLAP_MIN_INTERVAL_MS. Pins are never moved by this.
      let lastOverlapAt = 0;
      const overlapPass = () => {
        overlapTimer = 0;
        lastOverlapAt = performance.now();
        resolvePinOverlaps(map, markersRef.current, {
          activeId: activeVenueIdRef.current,
          ownerPlaceId: ownerPlaceIdRef.current,
          scale: pinScaleRef.current,
        });
      };
      const scheduleOverlapPass = () => {
        if (overlapTimer) return;
        const wait = Math.max(0, PIN_OVERLAP_MIN_INTERVAL_MS - (performance.now() - lastOverlapAt));
        overlapTimer = window.setTimeout(() => window.requestAnimationFrame(overlapPass), wait);
      };
      overlapPassRef.current = overlapPass;
      map.on('move', scheduleOverlapPass);
      map.on('moveend', overlapPass);

      const crowdPass = () => {
        crowdTimer = 0;
        paintCrowdBuildings(map, venuesRef.current, filterCategoryRef.current, crowdTintRef.current);
      };
      const scheduleCrowdPass = () => {
        if (crowdTimer) clearTimeout(crowdTimer);
        crowdTimer = window.setTimeout(crowdPass, CROWD_BUILDINGS_DEBOUNCE_MS);
      };
      crowdPassRef.current = scheduleCrowdPass;
      map.on('idle', scheduleCrowdPass);

      // A tap on a basemap place opens it; a tap on empty map clears the active venue.
      map.on('click', (e) => {
        if (e.originalEvent?.target?.closest?.('.mlb-venue-marker')) return;
        let poi = null;
        try { poi = poiUnderTap(map, e.point); } catch { poi = null; }
        if (poi && openPoiRef.current) {
          openPoiRef.current(poi);
          return;
        }
        setActiveVenue(null);
      });
      // Mouse only. Same zoom rule as the tap.
      const poiCursorOn = () => { if (map.getZoom() >= POI_TAP_MIN_ZOOM) map.getCanvas().style.cursor = 'pointer'; };
      const poiCursorOff = () => { map.getCanvas().style.cursor = ''; };
      TAPPABLE_POI_LAYER_IDS.forEach((id) => {
        try {
          map.on('mouseenter', id, poiCursorOn);
          map.on('mouseleave', id, poiCursorOff);
        } catch { /* a style without the layer: nothing to point at */ }
      });

      if (followUser && navigator.permissions) {
        navigator.permissions.query({ name: 'geolocation' }).then((perm) => {
          if (cancelled) return;
          permStatus = perm;
          onPermChange = () => {
            if (perm.state !== 'granted' || mapInstanceRef.current !== map) return;
            getCurrentPosition(
              (pos) => { if (mapInstanceRef.current === map) mapEase(map, { center: [pos.coords.longitude, pos.coords.latitude], zoom: DEFAULT_ZOOM }); },
              () => {},
              { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 },
            );
          };
          perm.addEventListener('change', onPermChange);
        }).catch(() => {});
      }
    };
    init();
    /* The venue dashboard mounts this view each time its Map tab opens. */
    return () => {
      cancelled = true;
      if (resizeObs) resizeObs.disconnect();
      clearTimeout(failTimer);
      clearTimeout(overlapTimer);
      clearTimeout(crowdTimer);
      if (permStatus && onPermChange) permStatus.removeEventListener('change', onPermChange);
      if (recoveryRef.current) recoveryRef.current.stop();
      recoveryRef.current = null;
      const map = mapInstanceRef.current;
      if (!map) return;
      markersRef.current.forEach(({ marker }) => marker.remove());
      markersRef.current = [];
      Object.values(memberMarkersRef.current).forEach(({ marker }) => marker.remove());
      memberMarkersRef.current = {};
      if (userMarkerRef.current) {
        userMarkerRef.current.remove();
        userMarkerRef.current = null;
        userElRef.current = null;
      }
      overlapPassRef.current = null;
      crowdPassRef.current = null;
      crowdTintRef.current = new Map();
      mapInstanceRef.current = null;
      mapLoadedRef.current = false;
      try { map.remove(); } catch { /* already gone */ }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const neverOpened = BASEMAP_AVAILABLE && mapFailed && !mapReady && !keyRefused;
  const wasVisibleRef = useRef(mapVisible);
  useEffect(() => {
    const again = () => {
      if (document.hidden || !mapVisible) return;
      if (neverOpened) { if (onRebuild) onRebuild(); }
      else if (recoveryRef.current) recoveryRef.current.askNow();
    };
    const cameBack = mapVisible && !wasVisibleRef.current;
    wasVisibleRef.current = mapVisible;
    if (cameBack) again();
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [mapVisible, neverOpened, onRebuild]);

  /* setStyle throws away every source and layer the app added, so they go back on afterwards. */
  const rehydrateAfterStyleSwap = useCallback((map) => {
    if (keyRefusedRef.current && MAPTILER_KEY) {
      const swap = styleSwapRef.current;
      // A newer swap will run its own check; reloading now would cancel it.
      const recover = () => {
        if (mapInstanceRef.current !== map || swap !== styleSwapRef.current || !keyRefusedRef.current) return;
        const current = map.getStyle && map.getStyle();
        if (!current || (typeof map.isStyleLoaded === 'function' && !map.isStyleLoaded())) {
          map.once('idle', recover);
          return;
        }
        // Failed sources stay failed through a diff, so the style is reloaded whole.
        keyRefusedRef.current = false;
        if (typeof map.reloadStyle !== 'function') { setKeyRefused(false); setMapFailed(false); return; }
        map.once('styledata', () => rehydrateAfterStyleSwap(map));
        map.once('idle', () => {
          if (!keyRefusedRef.current && mapInstanceRef.current === map) { setKeyRefused(false); setMapFailed(false); }
        });
        map.reloadStyle(current);
      };
      fetch(`https://api.maptiler.com/tiles/v4/tiles.json?key=${encodeURIComponent(MAPTILER_KEY)}`, { cache: 'no-store' })
        .then((r) => {
          if (r.ok && mapInstanceRef.current === map) recover();
        })
        .catch(() => {});
    }
    addOverlayLayers(map, mapIsDarkRef.current);
    hideBasemapTwins(map, venuesRef.current, mapIsDarkRef.current);
    if (userLocation) {
      const src = map.getSource('user-accuracy');
      if (src) src.setData({ type: 'FeatureCollection', features: [metersCirclePolygon(userLocation.lat, userLocation.lng, userLocation.accuracy || 50)] });
    }
    /* Through the category filter, like the other two places that feed the heat. */
    const heatSrc = map.getSource('venue-heat');
    if (heatSrc) {
      const features = (venuesRef.current || [])
        .filter(v => venueMatchesCategory(v, filterCategoryRef.current))
        .filter(v => typeof v.crowd === 'number' && v.location?.latitude && v.location?.longitude)
        .map(v => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [v.location.longitude, v.location.latitude] }, properties: { weight: v.crowd / 100 } }));
      heatSrc.setData({ type: 'FeatureCollection', features });
    }
    if (crowdPassRef.current) crowdPassRef.current();
  }, [userLocation]);

  const toggleMapType = useCallback(async () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    if (!SATELLITE_AVAILABLE) return;
    const newType = mapType === 'roadmap' ? 'hybrid' : 'roadmap';
    setMapType(newType);
    // lsSet: at quota a bare write throws before queueSync and the style swap.
    lsSet('flock_map_type', newType);
    queueSync({ mapType: newType });
    styleSwapRef.current += 1;
    map.setStyle(newType === 'roadmap' ? ROADMAP_STYLE(mapIsDark) : SATELLITE_STYLE(mapIsDark));
    map.once('styledata', () => rehydrateAfterStyleSwap(map));
  }, [mapType, mapIsDark, rehydrateAfterStyleSwap]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!mapReady || !map) return;
    // The first pass records the constructed theme; only a real change after it costs a style
    // fetch.
    if (appliedDarkRef.current === null) { appliedDarkRef.current = mapIsDark; return; }
    if (appliedDarkRef.current === mapIsDark) return;
    appliedDarkRef.current = mapIsDark;
    styleSwapRef.current += 1;
    map.setStyle(mapType === 'roadmap' ? ROADMAP_STYLE(mapIsDark) : SATELLITE_STYLE(mapIsDark));
    map.once('styledata', () => rehydrateAfterStyleSwap(map));
  }, [mapIsDark, mapReady, mapType, rehydrateAfterStyleSwap]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!mapReady || !map) return;
    hideBasemapTwins(map, venues, mapIsDark);
  }, [venues, mapReady, mapIsDark]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!mapReady || !map) return;
    if (!userLocation) {
      // Location switched off: the dot and its ring go too.
      if (userMarkerRef.current) {
        userMarkerRef.current.remove();
        userMarkerRef.current = null;
        userElRef.current = null;
      }
      const ring = map.getSource('user-accuracy');
      if (ring) ring.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    const lng = userLocation.lng, lat = userLocation.lat;
    const acc = userLocation.accuracy || 50;

    if (!userMarkerRef.current) {
      const el = document.createElement('div');
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', 'Your location');
      el.style.width = '20px';
      el.style.height = '20px';
      const inner = document.createElement('div');
      inner.className = 'mlb-user-dot-inner';
      inner.style.width = '20px';
      inner.style.height = '20px';
      inner.style.borderRadius = '50%';
      inner.style.background = '#3b82f6';
      inner.style.border = '3px solid #fff';
      inner.style.boxShadow = '0 0 0 3px rgba(59,130,246,0.25)';
      inner.style.transition = 'box-shadow 0.4s ease';
      el.appendChild(inner);
      userElRef.current = inner; // pulse helper writes to the inner div
      const ml = mapLibreRef.current;
      if (!ml) return;
      userMarkerRef.current = new ml.Marker({ element: el, anchor: 'center', subpixelPositioning: true }).setLngLat([lng, lat]).addTo(map);
    } else {
      userMarkerRef.current.setLngLat([lng, lat]);
    }

    const src = map.getSource('user-accuracy');
    if (src) {
      src.setData({ type: 'FeatureCollection', features: [metersCirclePolygon(lat, lng, acc)] });
    }
  }, [userLocation, mapReady]);

  useEffect(() => {
    if (!mapVisible || !mapReady || !followUser || !locationAllowed || !geolocationAvailable()) return;
    if (watchIdRef.current !== null) clearWatch(watchIdRef.current);
    watchIdRef.current = watchPosition(
      (pos) => {
        const map = mapInstanceRef.current;
        if (!map) return;
        const lat = pos.coords.latitude, lng = pos.coords.longitude;
        if (userMarkerRef.current) userMarkerRef.current.setLngLat([lng, lat]);
        const src = map.getSource('user-accuracy');
        if (src) src.setData({ type: 'FeatureCollection', features: [metersCirclePolygon(lat, lng, pos.coords.accuracy || 50)] });
      },
      () => {},
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
    );
    return () => { if (watchIdRef.current !== null) clearWatch(watchIdRef.current); };
  }, [mapVisible, mapReady, followUser, locationAllowed]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!mapReady || !map) return;

    const ml = mapLibreRef.current;
    if (!ml) return;
    venuesRef.current = venues;

    markersRef.current.forEach(({ marker }) => marker.remove());
    markersRef.current = [];

    const heatFeatures = [];
    venues.forEach(v => {
      const loc = v.location;
      if (!loc?.latitude || !loc?.longitude) return;
      const shown = venueMatchesCategory(v, filterCategoryRef.current);

      if (shown && typeof v.crowd === 'number') {
        heatFeatures.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [loc.longitude, loc.latitude] },
          properties: { weight: v.crowd / 100 },
        });
      }

      const isActive = activeVenue?.id === v.id;
      const el = buildMarkerEl(v, isActive);
      paintTableLine(el, v);
      if (ownerPlaceId && v.place_id === ownerPlaceId) {
        // The owner's own pin wears a permanent chip.
        el.style.zIndex = '2';
        const chip = document.createElement('div');
        chip.className = 'mlb-owner-chip';
        chip.textContent = 'Your venue';
        chip.style.background = mapIsDark ? '#f1ede0' : '#1e293b';
        chip.style.color = mapIsDark ? '#1e293b' : '#f1ede0';
        (el.querySelector('.mlb-marker-under') || el).appendChild(chip);
      }
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        setActiveVenue(v);
        mapEase(map, { center: [loc.longitude, loc.latitude], zoom: Math.max(map.getZoom(), 15), duration: 600 });
      });
      const anchor = (photoCacheRef.current[photoKey(v, false)] || v.photo_url) ? 'center' : 'bottom';
      if (!shown) el.style.display = 'none';
      const marker = new ml.Marker({ element: el, anchor, subpixelPositioning: true }).setLngLat([loc.longitude, loc.latitude]).addTo(map);
      markersRef.current.push({ marker, el, venue: v });
    });
    setFilterHidesAll(venues.length > 0 && markersRef.current.every(({ el }) => el.style.display === 'none'));

    const heatSrc = map.getSource('venue-heat');
    if (heatSrc) heatSrc.setData({ type: 'FeatureCollection', features: heatFeatures });

    if (overlapPassRef.current) overlapPassRef.current();
    if (crowdPassRef.current) crowdPassRef.current();

    /* Only when the RESULT SET changes, or a pan would snap back under the user's finger. */
    const key = venues.map(v => v.place_id || v.id).sort().join(',');
    if (key === fittedKeyRef.current) return;
    fittedKeyRef.current = key;

    const points = venues
      .filter(v => v.location?.latitude && v.location?.longitude)
      .map(v => [v.location.longitude, v.location.latitude]);
    if (points.length === 0) return;

    /* Not the raw extent: one far result would zoom out to the whole continent. */
    const core = clusterPoints(points);

    const bounds = core.reduce(
      (b, p) => b.extend(p),
      new ml.LngLatBounds(core[0], core[0]),
    );
    try {
      map.fitBounds(bounds, {
        padding: { top: 90, bottom: 190, left: 40, right: 40 }, // search bar above, venue cards below
        maxZoom: 15,
        duration: 600,
      });
    } catch { /* container not measured yet — the next result set re-fits */ }
  }, [venues, mapReady, buildMarkerEl, ownerPlaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Return in the search box, See all, or the count chip (App.js mapFitRequest). */
  const lastFitSeqRef = useRef(null);
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!fitRequest || !map || !mapReady || fitRequest.seq === lastFitSeqRef.current) return;
    lastFitSeqRef.current = fitRequest.seq;
    // A row tapped in the list goes to that place instead (the focus effect below).
    if (fitRequest.focus) return;
    const points = (venues || [])
      .filter(v => v.location?.latitude && v.location?.longitude)
      .map(v => [v.location.longitude, v.location.latitude]);
    if (points.length === 0) return;
    const at = fitRequest.center && Number.isFinite(fitRequest.center.lat) && Number.isFinite(fitRequest.center.lng)
      ? [fitRequest.center.lng, fitRequest.center.lat]
      : (() => { const c = map.getCenter(); return [c.lng, c.lat]; })();
    const framed = framePoints(points, { center: at, radiusKm: fitRequest.radiusKm || COMMITTED_FIT_RADIUS_KM });
    if (framed.length === 0) return;
    const ml = mapLibreRef.current;
    if (!ml) return;
    const bounds = framed.reduce((b, p) => b.extend(p), new ml.LngLatBounds(framed[0], framed[0]));
    try {
      map.fitBounds(bounds, { padding: { top: 90, bottom: 190, left: 40, right: 40 }, maxZoom: 15, duration: 600 });
    } catch { /* container not measured yet */ }
  }, [fitRequest, venues, mapReady]);

  useEffect(() => {
    const lines = new Map();
    if (tableSummaries && typeof tableSummaries === 'object') {
      Object.keys(tableSummaries).forEach((placeId) => {
        const text = tableCompactText(tableSummaries[placeId], tableParty);
        if (text) lines.set(placeId, text);
      });
    }
    tableLinesRef.current = lines;
    markersRef.current.forEach(({ el, venue }) => paintTableLine(el, venue));
  }, [tableSummaries, tableParty, paintTableLine]);

  useEffect(() => {
    const prevId = prevActiveRef.current;
    const newId = activeVenue?.id;
    if (prevId === newId) return;
    prevActiveRef.current = newId;
    markersRef.current.forEach(({ el, venue }) => {
      if (venue.id !== prevId && venue.id !== newId) return;
      const isActive = venue.id === newId;
      const size = isActive ? PIN_ACTIVE_PX : PIN_PX;
      const inner = el.querySelector('.mlb-marker-inner') || el;
      inner.style.width = size + 'px';
      inner.style.height = size + 'px';
      // A tiny z-index range: the venue card must always sit above markers.
      el.style.zIndex = isActive ? '3' : (venue.topRated ? '2' : '1');
      const svgEl = inner.querySelector('svg');
      if (svgEl) {
        svgEl.setAttribute('width', size);
        svgEl.setAttribute('height', inner.dataset.round ? size : Math.round(size * 1.32));
      } else {
        paintPhoto(inner, venue, isActive);
      }
    });
  }, [activeVenue, paintPhoto]);

  useEffect(() => {
    filterCategoryRef.current = filterCategory;
    applyCategoryFilter(mapInstanceRef.current, markersRef.current, filterCategory, setFilterHidesAll);
    if (overlapPassRef.current) overlapPassRef.current();
    if (crowdPassRef.current) crowdPassRef.current();
  }, [filterCategory]);

  useEffect(() => {
    // The coordinates let the card's Get Directions pin the place before Place Details answers.
    window.__flockOpenVenue = (placeId) => {
      const v = venues.find(venue => venue.place_id === placeId);
      if (v) openVenueDetail(placeId, { name: v.name, formatted_address: v.addr, place_id: placeId, rating: v.stars, photo_attribution: v.photo_attribution || null, photo_url: v.photo_url, lat: v.location?.latitude, lng: v.location?.longitude });
    };

    window.__flockPanToVenue = (target) => {
      const map = mapInstanceRef.current;
      if (!map) return;
      const placeId = typeof target === 'string' ? target : target?.place_id;
      const fLat = typeof target === 'object' ? parseFloat(target?.lat) : NaN;
      const fLng = typeof target === 'object' ? parseFloat(target?.lng) : NaN;

      const entry = placeId ? markersRef.current.find(e => e.venue.place_id === placeId) : null;
      if (entry) {
        const loc = entry.venue.location;
        mapEase(map, { center: [loc.longitude, loc.latitude], zoom: 17, duration: 700 });
        setActiveVenue(entry.venue);
        const inner = entry.el.querySelector('.mlb-marker-inner');
        if (inner) {
          inner.style.transition = 'top 0.4s cubic-bezier(0.34, 1.56, 0.64, 1)';
          inner.style.position = 'relative';
          inner.style.top = '-12px';
          setTimeout(() => { inner.style.top = '0px'; }, 250);
          setTimeout(() => { inner.style.transition = 'width 0.2s ease, height 0.2s ease, box-shadow 0.2s ease'; inner.style.position = ''; inner.style.top = ''; }, 700);
        }
      } else if (!isNaN(fLat) && !isNaN(fLng)) {
        mapEase(map, { center: [fLng, fLat], zoom: 17, duration: 700 });
        const nearby = markersRef.current.find(e => {
          const loc = e.venue.location;
          if (!loc) return false;
          const d = Math.sqrt(Math.pow(loc.latitude - fLat, 2) + Math.pow(loc.longitude - fLng, 2)) * 111000;
          return d < 100;
        });
        if (nearby) {
          setActiveVenue(nearby.venue);
        } else {
          const venueName = target?.name || 'Venue';
          const venueAddr = target?.address || '';
          // No default rating: beside a star it would read as measured.
          const venueRating = target?.rating ? parseFloat(target.rating) : null;
          const venuePhoto = target?.photo_url || null;
          const tempVenue = {
            id: 'temp_nav_' + Date.now(),
            place_id: placeId || null,
            name: venueName,
            addr: venueAddr,
            type: target?.types?.[0] ? target.types[0].replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Place',
            category: (() => { const tt = (target?.types || []).join(' ').toLowerCase(); if (tt.includes('bar') || tt.includes('night_club')) return 'Nightlife'; if (tt.includes('restaurant') || tt.includes('cafe') || tt.includes('food') || tt.includes('diner') || tt.includes('juice')) return 'Food'; return 'Food'; })(),
            price: null,
            stars: venueRating,
            crowd: null,
            topRated: false,
            photo_url: venuePhoto,
            photo_attribution: target?.photo_attribution || null,
            location: { latitude: fLat, longitude: fLng },
            types: [],
          };
          const ml = mapLibreRef.current;
          if (ml) {
            const el = buildMarkerEl(tempVenue, true);
            el.addEventListener('click', (e) => { e.stopPropagation(); setActiveVenue(tempVenue); mapEase(map, { center: [fLng, fLat], zoom: 17 }); });
            const anchor = venuePhoto ? 'center' : 'bottom';
            const marker = new ml.Marker({ element: el, anchor, subpixelPositioning: true }).setLngLat([fLng, fLat]).addTo(map);
            markersRef.current.push({ marker, el, venue: tempVenue });
          }
          setActiveVenue(tempVenue);
          if (placeId && !target?.sheetOpen) openVenueDetail(placeId, { name: venueName, formatted_address: venueAddr, place_id: placeId, rating: venueRating, photo_attribution: target?.photo_attribution || null, photo_url: venuePhoto, lat: fLat, lng: fLng });
        }
      }
    };

    window.__flockGoToMyLocation = () => {
      // Read the ref at click time, not the `map` this effect closed over.
      const liveMap = mapInstanceRef.current;
      if (!liveMap) return;
      if (userMarkerRef.current) {
        const ll = userMarkerRef.current.getLngLat();
        mapEase(liveMap, { center: [ll.lng, ll.lat], zoom: 15, duration: 600 });
        if (userElRef.current) {
          userElRef.current.style.boxShadow = '0 0 0 12px rgba(59,130,246,0.35)';
          setTimeout(() => {
            if (userElRef.current) userElRef.current.style.boxShadow = '0 0 0 3px rgba(59,130,246,0.25)';
          }, 500);
        }
        return;
      }
      const center = liveMap.getCenter();
      if (center) mapEase(liveMap, { center: [center.lng, center.lat], zoom: 15 });
    };

    return () => { delete window.__flockOpenVenue; delete window.__flockPanToVenue; delete window.__flockGoToMyLocation; };
  }, [venues, openVenueDetail, setActiveVenue, buildMarkerEl]);

  /* Runs after the marker effect, so the new pins exist. */
  const lastFocusSeqRef = useRef(null);
  useEffect(() => {
    if (!fitRequest || !fitRequest.focus || !mapReady || fitRequest.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = fitRequest.seq;
    if (typeof window.__flockPanToVenue === 'function') window.__flockPanToVenue(fitRequest.focus);
  }, [fitRequest, venues, mapReady]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!mapVisible || !mapReady || !map || !flockMemberLocations) return;
    const ml = mapLibreRef.current;
    if (!ml) return;
    const run = (mlMod) => {
      const currentIds = new Set(Object.keys(flockMemberLocations));
      Object.keys(memberMarkersRef.current).forEach(uid => {
        if (!currentIds.has(uid)) {
          memberMarkersRef.current[uid].marker.remove();
          delete memberMarkersRef.current[uid];
        }
      });
      Object.entries(flockMemberLocations).forEach(([uid, loc]) => {
        const lng = loc.lng, lat = loc.lat;
        const initial = escapeHtml(initialOf(loc.name));
        const dist = userLocation ? calcDistance(userLocation.lat, userLocation.lng, loc.lat, loc.lng) : '';
        const age = Math.round((Date.now() - loc.timestamp) / 1000);
        const ageStr = age < 10 ? 'just now' : age < 60 ? `${age}s ago` : `${Math.round(age / 60)}m ago`;
        const popupHtml = `<div style="font-family:'Hanken Grotesk',-apple-system,system-ui,sans-serif;display:flex;align-items:center;gap:10px;padding:6px 4px;min-width:160px">
          <div style="width:36px;height:36px;border-radius:18px;background:#1e293b;display:flex;align-items:center;justify-content:center;flex-shrink:0">
            <span style="color:white;font-size:15px;font-weight:700">${initial}</span>
          </div>
          <div style="flex:1;min-width:0">
            <div style="font-size:13px;font-weight:700;color:var(--text-primary);margin:0 0 2px">${escapeHtml(loc.name)}</div>
            <div style="font-size: 12px;color:var(--text-secondary);font-weight:500">${dist ? dist + ' away · ' + ageStr : 'Updated ' + ageStr}</div>
          </div>
        </div>`;

        if (memberMarkersRef.current[uid]) {
          memberMarkersRef.current[uid].marker.setLngLat([lng, lat]);
          if (memberMarkersRef.current[uid].popup) memberMarkersRef.current[uid].popup.setHTML(popupHtml);
        } else {
          const el = document.createElement('div');
          el.style.width = '40px';
          el.style.height = '40px';
          el.style.cursor = 'pointer';
          el.innerHTML = `<svg aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">
            <circle cx="20" cy="20" r="18" fill="#1e293b" stroke="white" stroke-width="3"/>
            <circle cx="20" cy="20" r="18" fill="none" stroke="#22c55e" stroke-width="2" stroke-dasharray="4 4" opacity="0.6"/>
            <text x="20" y="26" text-anchor="middle" fill="white" font-size="16" font-weight="bold" font-family="Hanken Grotesk,sans-serif">${initial}</text>
          </svg>`;
          const popup = new mlMod.Popup({ offset: 25, closeButton: false }).setHTML(popupHtml);
          const marker = new mlMod.Marker({ element: el, anchor: 'center', subpixelPositioning: true }).setLngLat([lng, lat]).setPopup(popup).addTo(map);
          memberMarkersRef.current[uid] = { marker, popup };
        }
      });
    };
    run(ml);
  }, [mapVisible, mapReady, flockMemberLocations, userLocation, calcDistance]);

  openPoiRef.current = (poi) => {
    if (poiBusyRef.current) return;
    poiBusyRef.current = true;
    clearTimeout(poiNoticeTimerRef.current);
    setPoiNotice(`Opening ${poi.name}`);
    resolveMapPlace(poi)
      .then((data) => {
        const placeId = data && data.place_id;
        if (!placeId) throw new Error("That place didn't open. Try tapping it again.");
        setPoiNotice(null);
        setActiveVenue(null);
        openVenueDetail(placeId, { name: poi.name, formatted_address: '', place_id: placeId, rating: null, photo_url: null, lat: poi.lat, lng: poi.lng });
      })
      .catch((err) => {
        setPoiNotice(userMessage(err, "That place didn't open. Try tapping it again."));
        poiNoticeTimerRef.current = window.setTimeout(() => setPoiNotice(null), 4000);
      })
      .finally(() => { poiBusyRef.current = false; });
  };
  useEffect(() => () => clearTimeout(poiNoticeTimerRef.current), []);

  // ---------- render ----------
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      {poiNotice && (
        // Kept 64px clear of each side, off the my-location button and the map credit.
        <p role="status" aria-live="polite" ref={poiNoticeRef} style={{ position: 'absolute', bottom: '24px', left: '50%', transform: 'translateX(-50%)', zIndex: 20, margin: 0, padding: '8px 12px', borderRadius: 'var(--r-sm)', width: 'max-content', maxWidth: 'calc(100% - 128px)', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', border: '1px solid var(--border-default)', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', textAlign: 'center' }}>{poiNotice}</p>
      )}
      {mapReady && filterHidesAll && !filterLoading && filterCategory && filterCategory !== 'All' && (
        <p role="status" style={{ position: 'absolute', top: '10px', left: '50%', transform: 'translateX(-50%)', zIndex: 20, margin: 0, padding: '8px 12px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--bg-card-solid)', border: '1px solid var(--border-default)', color: 'var(--text-secondary)', fontSize: 'var(--t-meta)', whiteSpace: 'nowrap' }}>No {filterWord(filterCategory)} spots on this map. Pick another filter.</p>
      )}
      {/* On the land colour of the theme's basemap, so no dark box flashes in light mode. */}
      {((!mapReady && mapFailed) || keyRefused) && (
        <div style={{ position: 'absolute', inset: 0, zIndex: 10, backgroundColor: mapIsDark ? MAP_GROUND.dark : MAP_GROUND.light, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '24px', textAlign: 'center' }}>
          <p style={{ color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '500', margin: 0 }}>{ownerPlaceId ? 'The map could not load.' : 'The map could not load. Search still works.'}</p>
          {BASEMAP_AVAILABLE && onRebuild && (
            <button type="button" className="hit44" onClick={onRebuild} style={{ marginTop: '12px', minHeight: '44px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Reload the map</button>
          )}
        </div>
      )}
      {!mapReady && !mapFailed && (
        <div role="status" style={{ position: 'absolute', inset: 0, zIndex: 10, backgroundColor: mapIsDark ? MAP_GROUND.dark : MAP_GROUND.light }}>
          <span className="sr-only">Loading map</span>
        </div>
      )}
      <style>{`
        /* Full opacity, so the required map credit stays readable. */
        .maplibregl-ctrl-attrib { font-size: 12px !important; opacity: 1; }
        .maplibregl-ctrl-attrib a { color: #33475e; }
        .maplibregl-ctrl-logo { display: none !important; }
        /* The member popup on the theme's card, not MapLibre's fixed white. */
        .maplibregl-popup-content { background: var(--bg-card-solid); color: var(--text-primary); }
        .maplibregl-popup-anchor-top .maplibregl-popup-tip,
        .maplibregl-popup-anchor-top-left .maplibregl-popup-tip,
        .maplibregl-popup-anchor-top-right .maplibregl-popup-tip { border-bottom-color: var(--bg-card-solid); }
        .maplibregl-popup-anchor-bottom .maplibregl-popup-tip,
        .maplibregl-popup-anchor-bottom-left .maplibregl-popup-tip,
        .maplibregl-popup-anchor-bottom-right .maplibregl-popup-tip { border-top-color: var(--bg-card-solid); }
        .maplibregl-popup-anchor-left .maplibregl-popup-tip { border-right-color: var(--bg-card-solid); }
        .maplibregl-popup-anchor-right .maplibregl-popup-tip { border-left-color: var(--bg-card-solid); }
        .mlb-venue-marker { user-select: none; -webkit-user-select: none; transition: opacity 0.16s ease; }
        /* No transition: the pin has to move with the map under the finger. */
        .mlb-marker-inner { transform: scale(var(--pin-scale, 1)); }
        /* Outside the box MapLibre measures, so the anchor is the pin and nothing else. */
        .mlb-marker-under {
          position: absolute;
          top: 100%;
          left: 50%;
          transform: translateX(-50%);
          /* Sized to its content: with the pin as containing block every name wrapped to two
             letters. */
          width: max-content;
          display: flex;
          flex-direction: column;
          align-items: center;
          pointer-events: none;
        }
        .mlb-cluster-badge {
          position: absolute;
          top: -4px;
          right: -8px;
          min-width: 18px;
          height: 18px;
          padding: 0 5px;
          border-radius: 9px;
          background: #f1ede0;
          color: #1e293b;
          font-family: 'Hanken Grotesk', system-ui, -apple-system, sans-serif;
          font-size: 11px;
          font-weight: 800;
          line-height: 18px;
          text-align: center;
          box-shadow: 0 1px 4px rgba(0,0,0,0.35);
          pointer-events: none;
        }
        .maplibregl-marker { z-index: 1; }
        .maplibregl-canvas-container { z-index: 0; }

        /* No backdrop-filter: one per pin would be recomputed on every frame of a pan. */
        .mlb-marker-label {
          margin-top: 4px;
          padding: 3px 7px;
          border-radius: 8px;
          background: rgba(15,23,42,0.92);
          color: #f1f5f9;
          font-family: 'Hanken Grotesk', system-ui, -apple-system, sans-serif;
          font-size: 12px;
          font-weight: 700;
          letter-spacing: -0.1px;
          line-height: 1.15;
          box-shadow: 0 2px 8px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.06);
          opacity: 0;
          transform: translateY(-4px) scale(0.85);
          transition: opacity 0.18s ease, transform 0.18s ease;
          pointer-events: none;
          max-width: 180px;
          /* Name and rating, then the table line. 180px at most. */
          display: flex;
          flex-direction: column;
          align-items: flex-start;
          row-gap: 2px;
        }
        /* Never wraps: a long name clamps to two lines and the rating stays beside it. */
        .mlb-label-main {
          display: flex;
          align-items: center;
          gap: 5px;
          max-width: 100%;
        }
        .mlb-label-name {
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
          text-overflow: ellipsis;
          word-break: break-word;
        }
        .mlb-label-rating {
          color: #fbbf24;
          font-weight: 800;
          font-size: 12px;
          letter-spacing: 0;
          display: inline-flex;
          align-items: center;
          gap: 3px;
        }
        /* One truncating row, no wider than the plate. */
        .mlb-label-tables {
          min-width: 0;
          max-width: 100%;
          font-size: 11px;
          font-weight: 600;
          color: #cbd5e1;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        /* Never zoom-gated. Colours are set inline. */
        .mlb-owner-chip {
          margin-top: 3px;
          padding: 2px 8px;
          border-radius: 8px;
          font-family: 'Hanken Grotesk', system-ui, -apple-system, sans-serif;
          font-size: 11px;
          font-weight: 700;
          letter-spacing: -0.1px;
          white-space: nowrap;
          box-shadow: 0 2px 8px rgba(0,0,0,0.35);
          pointer-events: none;
        }

        /* Show labels only when zoomed in enough to read them. */
        [data-zoom-tier="hi"] .mlb-marker-label {
          opacity: 1;
          transform: translateY(0) scale(1);
        }

        /* Pin size follows --pin-scale; the tiers only decide whether labels show. */
      `}</style>
      <div ref={mapRef} style={{ width: '100%', height: '100%' }} />

      {/* The pins draw Places data on a map that is not Google's, so while they show, Google's
          mark sits just above the basemap's own credit. */}
      {mapReady && !mapFailed && !keyRefused && Array.isArray(venues) && venues.some((v) => v && v.place_id) && (
        <div style={{ position: 'absolute', left: '10px', bottom: `${googleMarkBottom(poiNoticeHeight, bottomLeftClear)}px`, zIndex: 2, pointerEvents: 'none', padding: '1px 6px', borderRadius: '4px', backgroundColor: 'rgba(255,255,255,0.88)', lineHeight: 0 }}>
          <GoogleMapsMark dark={false} />
        </div>
      )}

      {/* My Location button. Hidden when the map is not following the viewer. */}
      {followUser && roomFor(FITS_MY_LOCATION) && (
      <button aria-label="My Location" className="hit44"
        onClick={() => window.__flockGoToMyLocation && window.__flockGoToMyLocation()}
        {...roundButton}
        style={{ ...roundButton.style, bottom: '80px' }}
        title="My Location"
      >
        {Icons.locate('var(--text-primary)', 22)}
      </button>
      )}

      {/* Zoom controls */}
      {roomFor(FITS_ZOOM) && (
      <div style={{
        position: 'absolute', bottom: '184px', right: '12px',
        display: 'flex', flexDirection: 'column',
        borderRadius: 'var(--r-xl)', overflow: 'hidden',
        boxShadow: '0 2px 8px rgba(0,0,0,0.25)', zIndex: 5,
      }}>
        <button aria-label="Zoom in" className="hit44"
          onClick={() => mapInstanceRef.current && mapInstanceRef.current.zoomIn({ duration: 150 })}
          style={{ width: '44px', height: '40px', border: 'none', background: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          title="Zoom in"
        >
          {Icons.plus('var(--text-primary)', 18)}
        </button>
        <div style={{ height: '1px', background: 'var(--border-default)' }} />
        <button aria-label="Zoom out" className="hit44"
          onClick={() => mapInstanceRef.current && mapInstanceRef.current.zoomOut({ duration: 150 })}
          style={{ width: '44px', height: '40px', border: 'none', background: 'var(--bg-card-solid)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          title="Zoom out"
        >
          {Icons.minus('var(--text-primary)', 18)}
        </button>
      </div>
      )}

      {/* Map / Satellite toggle. Hidden outright when there is no MapTiler key,
          because MapTiler hybrid is now the only satellite imagery Flock is
          licensed to draw — a button that swaps to nothing is worse than no
          button. Every shipping build sets the key, so this renders in all of
          them. */}
      {SATELLITE_AVAILABLE && roomFor(FITS_SATELLITE) && (
      <button className="hit44"
        aria-label={mapType === 'roadmap' ? 'Switch to satellite view' : 'Switch to map view'}
        onClick={toggleMapType}
        {...roundButton}
        style={{ ...roundButton.style, bottom: '132px' }}
        title={mapType === 'roadmap' ? 'Switch to Satellite' : 'Switch to Map'}
      >
        {(mapType === 'roadmap' ? Icons.globe : Icons.map)('var(--text-primary)', 22)}
      </button>
      )}

      {/* Last, so the credit's links stay the last tab stops however late a control is drawn. */}
      <div ref={creditRef} />
    </div>
  );
});

// A new map in a new box, so nothing of the one that failed is left behind.
const MapLibreMapViewWithRetry = (props) => {
  const [attempt, setAttempt] = useState(0);
  const rebuild = useCallback(() => setAttempt((n) => n + 1), []);
  return <MapLibreMapView key={attempt} {...props} onRebuild={rebuild} />;
};

export default MapLibreMapViewWithRetry;
