const SAME_PLACE_METRES = 150;

function normalizedName(name) {
  if (typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function metresBetween(a, b) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const hasPoint = (loc) => Boolean(loc) && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude);

// `rows`: venue rows shaped as routes/venueSearch.js builds them
// ({ place_id, name, location: { latitude, longitude } }). Returns a new array.
function dedupeSearchRows(rows) {
  if (!Array.isArray(rows)) return [];
  const kept = [];
  const ids = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const id = typeof row.place_id === 'string' && row.place_id ? row.place_id : null;
    if (id && ids.has(id)) continue;
    const name = normalizedName(row.name);
    const twin = name && hasPoint(row.location) && kept.some((k) => normalizedName(k.name) === name
      && hasPoint(k.location) && metresBetween(k.location, row.location) <= SAME_PLACE_METRES);
    if (twin) continue;
    if (id) ids.add(id);
    kept.push(row);
  }
  return kept;
}

module.exports = { dedupeSearchRows, normalizedName, metresBetween, SAME_PLACE_METRES };
