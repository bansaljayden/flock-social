// When each deleted private chat last had a message, so a newer one brings it back even if it was
// read somewhere else first.
const KEY = 'flock_deleted_dm_times';

const read = () => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
};

export const noteDmHidden = (thread) => {
  // Only the server's own times: a bubble still being sent carries this device's clock.
  const times = (thread.messages || [])
    .filter((m) => /^\d+$/.test(String(m.id)))
    .map((m) => m.sentAt)
    .concat(thread.lastMessageTime)
    .map((t) => (t ? new Date(t).getTime() : NaN))
    .filter(Number.isFinite);
  const kept = read();
  delete kept[thread.userId];
  if (times.length) kept[thread.userId] = Math.max(...times);
  try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch {}
};

export const wroteSinceHidden = (conversation) => {
  const at = read()[conversation.userId];
  return Number.isFinite(at) && new Date(conversation.lastMessageTime).getTime() > at;
};
