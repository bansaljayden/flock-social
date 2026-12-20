export const SEARCH_WAIT_MIN_MS = 300;
export const SEARCH_WAIT_MAX_MS = 800;
const RHYTHM_GAPS = 6;
const NOT_RHYTHM_MS = 1500;
const RHYTHM_FACTOR = 3;

// The gaps to keep after a key at `now`, given the previous key's time.
export const nextKeyGaps = (gaps, lastKeyAt, now) => {
  const kept = Array.isArray(gaps) ? gaps.slice() : [];
  if (typeof lastKeyAt === 'number' && typeof now === 'number') {
    const gap = now - lastKeyAt;
    if (gap >= 0 && gap < NOT_RHYTHM_MS) kept.push(gap);
  }
  return kept.slice(-RHYTHM_GAPS);
};

export const searchWaitMs = (gaps) => {
  const recent = (Array.isArray(gaps) ? gaps : []).filter((g) => typeof g === 'number' && g >= 0 && g < NOT_RHYTHM_MS).slice(-RHYTHM_GAPS);
  if (recent.length === 0) return SEARCH_WAIT_MIN_MS;
  const sorted = recent.slice().sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  return Math.round(Math.max(SEARCH_WAIT_MIN_MS, Math.min(SEARCH_WAIT_MAX_MS, RHYTHM_FACTOR * median)));
};
