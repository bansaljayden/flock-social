/**
 * With a MapTiler key the Discover map and the venue dashboard's Map tab run on
 * @maptiler/sdk.
 */

// The SDK's constructor options, merged over the view's own.
export const SDK_MAP_OPTIONS = Object.freeze({
  navigationControl: false,
  geolocateControl: false,
  terrainControl: false,
  scaleControl: false,
  fullscreenControl: false,
  projectionControl: false,
  // The logo is not required on a paid plan. The text credit is, and the view
  // adds its own compact attribution control for it.
  maptilerLogo: false,
  forceNoAttributionControl: true,
  // The globe's space backdrop and halo, both off: Discover is a flat city map.
  space: false,
  halo: false,
  projection: 'mercator',
  terrain: false,
  geolocate: false,
  rtlTextPlugin: false,
  logSDKVersion: false,
});

// The SDK's own fallback is `setStyle(MapStyle.STREETS)`, a catalogue style object rather
// than a URL or a style document.
function isCatalogueStyle(sdk, style) {
  return (sdk.MapStyleVariant && style instanceof sdk.MapStyleVariant)
    || (sdk.ReferenceMapStyle && style instanceof sdk.ReferenceMapStyle);
}

function flockMapClass(sdk) {
  // MapLibre's own Map, the class the SDK's Map extends.
  const base = Object.getPrototypeOf(sdk.Map.prototype);
  return class FlockMap extends sdk.Map {
    setStyle(style, options) {
      if (isCatalogueStyle(sdk, style)) return this;
      // remove() clears the style with setStyle(null) to release sources, cancel requests
      // and free workers.
      if (style === null && base && typeof base.setStyle === 'function') return base.setStyle.call(this, null, options);
      return super.setStyle(style, options);
    }

    // A full reload, every source fetched again, for after a refused key works again.
    reloadStyle(style) {
      if (base && typeof base.setStyle === 'function') return base.setStyle.call(this, style, { diff: false });
      return this;
    }
  };
}

/* WHERE the connection says the device is, for a map that has no location. */
let ipViewPromise = null;

function locateByIp(sdk, key) {
  if (!ipViewPromise) {
    ipViewPromise = Promise.resolve()
      .then(() => sdk.geolocation.info({ apiKey: key }))
      .then((r) => (
        r && Number.isFinite(r.latitude) && Number.isFinite(r.longitude)
          ? { lat: r.latitude, lng: r.longitude }
          : null
      ))
      .catch(() => null)
      .then((view) => {
        if (!view) ipViewPromise = null;
        return view;
      });
  }
  return ipViewPromise;
}

export async function loadMapEngine({ key } = {}) {
  if (!key) {
    const lib = (await import('maplibre-gl')).default;
    return { kind: 'maplibre', lib, Map: lib.Map, options: {}, locateByIp: null };
  }
  const sdk = await import('@maptiler/sdk');
  // All of this is read when a Map is constructed, so it is set first.
  sdk.config.apiKey = key;
  sdk.config.session = true;
  sdk.config.caching = true;
  sdk.config.telemetry = false;
  sdk.config.primaryLanguage = sdk.Language.STYLE;
  return {
    kind: 'sdk',
    lib: sdk,
    Map: flockMapClass(sdk),
    options: SDK_MAP_OPTIONS,
    locateByIp: () => locateByIp(sdk, key),
  };
}
