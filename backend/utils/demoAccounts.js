// Unset, the list is empty and nothing changes.

const INT4_MAX = 2147483647;

function demoUserIds() {
  const raw = process.env.DEMO_USER_IDS;
  if (!raw) return [];
  const ids = [];
  for (const token of raw.split(',')) {
    const t = token.trim();
    if (!/^\d{1,10}$/.test(t)) continue;
    const n = Number(t);
    if (n >= 1 && n <= INT4_MAX && !ids.includes(n)) ids.push(n);
  }
  return ids;
}

// A SQL fragment for a query over venue_reviews aliased `vr`: empty when there are no
// demo accounts or the viewer is one; otherwise it removes their rows.
function hideDemoReviews(viewerId) {
  const ids = demoUserIds();
  if (ids.length === 0) return '';
  if (viewerId != null && ids.includes(Number(viewerId))) return '';
  return `AND vr.user_id <> ALL(ARRAY[${ids.join(',')}]::int[])`;
}

module.exports = { demoUserIds, hideDemoReviews, INT4_MAX };
