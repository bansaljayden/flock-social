// When a free limit comes back, in the reader's own clock.

// "at 8:00 PM" when that is still today here, else "tomorrow at 8:00 PM".
// resetsAt, when the server sent one (the 429 that closed Birdie's box), wins.
export function birdieBackText(resetsAt, now = new Date()) {
  const at = resetsAt ? new Date(resetsAt)
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  if (!Number.isFinite(at.getTime())) return 'tomorrow';
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === now.toDateString() ? `at ${time}` : `tomorrow at ${time}`;
}

// "on Sep 30 at 8:00 PM": the start of the next UTC month, in local time.
export function forecastBackText(now = new Date()) {
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const date = at.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const time = at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `on ${date} at ${time}`;
}
