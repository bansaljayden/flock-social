// The trip back from Stripe.

const SESSION_ID = /^cs_[A-Za-z0-9_]+$/;
// A fixed list and a place-id shape: nothing else from the address bar ever reaches a
// navigation.
const RETURN_FROM = ['forecast', 'birdie', 'settings', 'pro_page'];
const PLACE_ID = /^[A-Za-z0-9_-]{6,128}$/;

// -> { kind: 'success', sessionId, from?, place? } | { kind: 'manage' } | null
export function readProReturn(win = typeof window === 'undefined' ? undefined : window) {
  if (!win || !win.location) return null;
  try {
    const params = new URLSearchParams(win.location.search || '');
    const pro = params.get('pro');
    if (!pro) return null;
    const sessionId = params.get('session_id');
    const from = params.get('from');
    const place = params.get('place');
    params.delete('pro');
    params.delete('session_id');
    params.delete('from');
    params.delete('place');
    const query = params.toString();
    if (win.history && typeof win.history.replaceState === 'function') {
      win.history.replaceState({}, '', `${win.location.pathname}${query ? `?${query}` : ''}${win.location.hash || ''}`);
    }
    if (pro === 'success' && sessionId && SESSION_ID.test(sessionId)) {
      const out = { kind: 'success', sessionId };
      if (RETURN_FROM.includes(from)) {
        out.from = from;
        if (from === 'forecast' && place && PLACE_ID.test(place)) out.place = place;
      }
      return out;
    }
    if (pro === 'manage') return { kind: 'manage' };
    return null;
  } catch {
    return null;
  }
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Confirms the session, then asks /api/pro/status every intervalMs until it reads Pro or
// timeoutMs runs out.
export async function settleProCheckout({
  sessionId,
  confirm,
  getStatus,
  isCancelled = () => false,
  intervalMs = 2000,
  timeoutMs = 30000,
  wait = sleep,
}) {
  let confirmed = null;
  try {
    confirmed = await confirm(sessionId);
  } catch {
    // Not fatal: the webhook still arrives, so keep asking /status.
  }
  if (isCancelled()) return 'cancelled';
  if (confirmed && confirmed.complete === false) return 'incomplete';
  if (confirmed && confirmed.isPremium) return 'pro';
  const tries = Math.max(1, Math.floor(timeoutMs / intervalMs));
  for (let i = 0; i < tries; i += 1) {
    await wait(intervalMs);
    if (isCancelled()) return 'cancelled';
    try {
      const status = await getStatus();
      if (status && status.isPremium) return 'pro';
    } catch {
      // A failed read is one missed tick, not the end of the wait.
    }
  }
  return confirmed && confirmed.complete ? 'pending' : 'unknown';
}
