/* MapLibre reports a data source, a tile or the icon sheet that did not arrive, and never asks for
   it again by itself: a map opened on a dropped connection stayed empty until the app restarted. */

const WAITS_MS = [2000, 5000, 15000, 30000];

// Dropped, or the server's own trouble. A refusal or a missing file answers the same way twice.
const worthAskingAgain = (status) => !status || status === 408 || status === 429 || status >= 500;

export function createMapRecovery(map) {
  const sources = new Set();
  const tiles = new Map(); // source id -> Map('z/x/y' -> { z, x, y })
  let iconSheet = false;
  let timer = 0;
  let tries = 0;

  const nothingMissing = () => !iconSheet && sources.size === 0 && tiles.size === 0;

  const forget = () => {
    clearTimeout(timer);
    timer = 0;
    sources.clear();
    tiles.clear();
    iconSheet = false;
  };

  const askAgain = () => {
    const wantedSources = new Set(sources);
    const wantedTiles = [...tiles].map(([id, byPlace]) => [id, [...byPlace.values()]]);
    const wantedIcons = iconSheet;
    forget();
    // Any of these can throw while a new style is on its way in, which fetches everything itself.
    for (const [id, list] of wantedTiles) {
      const source = map.getSource(id);
      if (!source || wantedSources.has(id)) continue;
      // A description that came back without its tile addresses has to be asked for whole.
      if (!source.tiles || !source.tiles.length) wantedSources.add(id);
      else try { map.refreshTiles(id, list); } catch { /* see above */ }
    }
    for (const id of wantedSources) {
      const source = map.getSource(id);
      if (!source || !source.url || typeof source.setUrl !== 'function') continue;
      try { source.setUrl(source.url); } catch { /* see above */ }
    }
    if (wantedIcons) {
      try {
        const [sheet] = map.getSprite();
        if (sheet) map.setSprite(sheet.url);
      } catch { /* see above */ }
    }
  };

  return {
    // The map's own error event.
    missed(event) {
      const error = (event && event.error) || {};
      if (!worthAskingAgain(Number(error.status))) return;
      const id = event.sourceId;
      const place = event.tile && event.tile.tileID && event.tile.tileID.canonical;
      if (id && place) {
        if (!tiles.has(id)) tiles.set(id, new Map());
        tiles.get(id).set(`${place.z}/${place.x}/${place.y}`, { z: place.z, x: place.x, y: place.y });
      } else if (id) sources.add(id);
      else if (/\/sprites?\//.test(String(error.url || ''))) iconSheet = true;
      else return;
      if (timer) return;
      timer = setTimeout(askAgain, WAITS_MS[Math.min(tries, WAITS_MS.length - 1)]);
      tries += 1;
    },
    // The connection or the screen came back: no reason to wait out the timer.
    askNow() {
      if (nothingMissing()) return;
      tries = 0;
      askAgain();
    },
    // The map's idle event. All of it arrived, so the next drop starts from the short wait.
    settled() { if (nothingMissing()) tries = 0; },
    stop: forget,
  };
}
