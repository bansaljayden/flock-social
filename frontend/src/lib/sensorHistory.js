// A live reading carries one interval's door count.

const AVERAGED = ['thermal_headcount', 'occupancy', 'occupancy_low', 'occupancy_high', 'dwell_minutes', 'noise_db'];

// noise_db is a Postgres numeric, which arrives as "70.00".
const num = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

// The server buckets on date_trunc('hour').
export function sameHour(tsA, tsB) {
  const a = new Date(tsA);
  const b = new Date(tsB);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return false;
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate() && a.getHours() === b.getHours();
}

// [sum, non-null count] from the endpoint's `totals`, or null.
function totalsOf(bucket, key) {
  const t = bucket && bucket.totals && bucket.totals[key];
  if (!Array.isArray(t) || t.length !== 2) return null;
  const sum = num(t[0]) === null && t[1] === 0 ? 0 : num(t[0]);
  const count = num(t[1]);
  if (sum === null || count === null || count < 0) return null;
  return [sum, count];
}

const rounded = (key, v) => (key === 'noise_db' ? Math.round(v * 100) / 100 : Math.round(v));

// A reading as a bucket of one.
function bucketOf(payload) {
  const bucket = { recorded_at: payload.recorded_at, sample_count: 1, ir_beam_count: num(payload.ir_beam_count), totals: {} };
  for (const key of AVERAGED) {
    const x = num(payload[key]);
    bucket[key] = x;
    bucket.totals[key] = x === null ? [0, 0] : [x, 1];
  }
  return bucket;
}

// Into the current hour's bucket, or a new one, keeping at most `cap`.
export function foldSensorReading(history, payload, cap) {
  const list = Array.isArray(history) ? history : [];
  const last = list[list.length - 1];
  if (!last || !sameHour(last.recorded_at, payload.recorded_at)) {
    return [...list, bucketOf(payload)].slice(-cap);
  }
  const n = Number.isInteger(last.sample_count) && last.sample_count > 0 ? last.sample_count : 1;
  const merged = { ...last, sample_count: n + 1, totals: { ...(last.totals || {}) } };
  const count = num(payload.ir_beam_count);
  if (count !== null) merged.ir_beam_count = (num(last.ir_beam_count) || 0) + count;
  for (const key of AVERAGED) {
    const x = num(payload[key]);
    if (x === null) continue;
    const t = totalsOf(last, key);
    if (t) {
      const sum = t[0] + x;
      const seen = t[1] + 1;
      merged.totals[key] = [sum, seen];
      merged[key] = rounded(key, sum / seen);
      continue;
    }
    // No totals (an older server): the running average.
    const avg = num(last[key]);
    merged[key] = rounded(key, avg === null ? x : (avg * n + x) / (n + 1));
  }
  return [...list.slice(0, -1), merged];
}
