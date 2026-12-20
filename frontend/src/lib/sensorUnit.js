/** The owner's sensor card when the unit has gone quiet. */

export function sensorUnitOf(status) {
  const devices = Array.isArray(status?.devices) ? status.devices.filter((d) => d && d.is_active !== false) : [];
  if (!devices.length) return null;
  const seen = devices
    .map((d) => (d.last_seen_at ? new Date(d.last_seen_at).getTime() : NaN))
    .filter(Number.isFinite);
  const within = Number(status.online_within_minutes);
  return {
    lastSeenAt: seen.length ? Math.max(...seen) : null,
    onlineWithinMin: Number.isFinite(within) && within > 0 ? within : null,
  };
}

/** "just now", "12 min ago", "3 hours ago", "2 days ago". */
export function sinceWords(minutes) {
  const min = Math.max(0, Math.round(Number(minutes) || 0));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) {
    const h = Math.round(min / 60);
    return `${h} hour${h === 1 ? '' : 's'} ago`;
  }
  return `${Math.round(min / (24 * 60))} days ago`;
}
