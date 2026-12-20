// The colours of "Flock Paper" (light) and "Flock Night" (dark), as data, so the style
// builder and its tests read the same numbers.

// Ground, roads and labels. Keys are the roles the style builder asks for.
export const LIGHT = {
  land: '#f1ede0',
  residential: '#ebe5d4',
  commercial: '#e6e0d2', // commercial, retail and industrial ground
  pedestrian: '#f7f4ea', // plazas and walking streets, where nights happen
  park: '#e0e2cc', // grass, parks, pitches, stadium grounds
  wood: '#d9dcc3',
  scrub: '#e4e4cf', // meadow, scrub, wetland
  farmland: '#ece7d2',
  sand: '#eee5c9',
  ice: '#f7f5ee',
  cemetery: '#e2e0d3',
  hospital: '#efe3dc',
  school: '#e6e6dc',
  airport: '#e7e3d6',
  water: '#b4c6d3',
  waterIntermittent: '#c7d3db',
  ferry: '#7d9ab3',
  building: '#e3dbc8',
  buildingOutline: '#d8cfba',
  building3d: '#d9cfb8',
  building3dOpacity: 0.85,
  lightIntensity: 0.25,
  motorway: '#ffffff',
  motorwayCasing: '#c9bea5',
  major: '#ffffff', // trunk, primary
  majorCasing: '#d3c9b2',
  mid: '#fdfbf6', // secondary, tertiary
  midCasing: '#ddd4c0',
  minor: '#fbf9f3', // minor, service
  minorCasing: '#e2dacb',
  streetLift: null, // light roads already carry the contrast at every zoom
  path: '#cfc6b0',
  rail: '#c4bba6',
  bridge: '#f7f4ea',
  bridgeCasing: '#d3c9b2',
  pier: '#f7f4ea',
  border: '#b9b2a0',
  // Labels
  halo: '#f1ede0',
  haloWidth: 1.5,
  city: '#16283d',
  town: '#33475e',
  neighbourhood: '#586473',
  road: '#586473',
  roadHalo: '#fbf9f3', // the minor-road fill, so a name reads on and off the road
  roadHaloWidth: 1.2,
  waterLabel: '#1f4870',
  shield: '#ffffff',
  shieldText: '#33475e',
  shieldEdge: '#c9bea5',
};

export const DARK = {
  land: '#0b1220',
  residential: '#0e1627',
  commercial: '#101a2c',
  pedestrian: '#141f33',
  park: '#111f1e', // dark slate-teal, never green
  wood: '#10201d',
  scrub: '#121f20',
  farmland: '#121a24',
  sand: '#18202a',
  ice: '#1a2433',
  cemetery: '#131a24',
  hospital: '#181a26',
  school: '#121c2c',
  airport: '#121a2a',
  water: '#0f2740',
  waterIntermittent: '#12263b',
  ferry: '#2d5a87',
  building: '#152035',
  buildingOutline: '#1b2942',
  // One step under the minor-road fill (1.17:1 on land against the road's 1.22:1).
  building3d: '#16213a',
  building3dOpacity: 0.9,
  lightIntensity: 0.1,
  motorway: '#33475e',
  motorwayCasing: '#0b1220',
  major: '#2a3c58',
  majorCasing: '#0b1220',
  mid: '#22314a',
  midCasing: '#0b1220',
  minor: '#1a2538',
  minorCasing: '#0b1220',
  // From street zoom the road fills climb one step of the navy ramp.
  streetLift: { motorway: '#3a5069', major: '#33475e', mid: '#2a3c58', minor: '#22314a' },
  path: '#253249',
  rail: '#26324a',
  bridge: '#141f33',
  bridgeCasing: '#0b1220',
  pier: '#141f33',
  border: '#3a4658',
  halo: '#0b1220',
  haloWidth: 1.4,
  city: '#f1ede0',
  town: '#c8c3b2',
  neighbourhood: '#a9a594',
  road: '#98937f',
  // 3.61:1 bare on a primary road, 6.08:1 on land, so the halo stays at 1.2 or
  // more and always in the land colour.
  roadHalo: '#0b1220',
  roadHaloWidth: 1.3,
  waterLabel: '#6d9ac3',
  shield: '#22314a',
  shieldText: '#f1ede0',
  shieldEdge: '#33475e',
};

// Icon colour = text colour per category.
export const POI = {
  food: { light: '#8a4b2e', dark: '#e3ae90' },
  // Nightclubs and casinos print in the food colour: they are the same evening.
  nightlife: { light: '#8a4b2e', dark: '#e3ae90' },
  shopping: { light: '#6b5a48', dark: '#cdbba5' },
  culture: { light: '#3e5f80', dark: '#a9c7e4' },
  tourism: { light: '#3e5f80', dark: '#a9c7e4' },
  park: { light: '#4f5e3a', dark: '#9fb38f' },
  sport: { light: '#4f5e3a', dark: '#9fb38f' },
  education: { light: '#4c6669', dark: '#a3bfc1' },
  healthcare: { light: '#8c3f3f', dark: '#e3a7a7' },
  transport: { light: '#2d5a87', dark: '#8fb4d6' },
  station: { light: '#2d5a87', dark: '#8fb4d6' },
  public: { light: '#5f5d50', dark: '#b8b5a5' },
};

// Building tints for the crowd bands (feature state `crowdBand`).
export const CROWD_TINT = {
  light: { green: '#87ca90', amber: '#e6b96a', red: '#e39084' },
  dark: { green: '#307a5e', amber: '#806c34', red: '#7e4957' },
};

export const paletteFor = (dark) => (dark ? DARK : LIGHT);
export const poiColor = (category, dark) => POI[category][dark ? 'dark' : 'light'];
