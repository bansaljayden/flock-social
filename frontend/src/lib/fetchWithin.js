/** fetch() that gives up after `ms`: a stalled connection can otherwise hold a button for minutes. */
export async function fetchWithin(url, ms, options = {}) {
  const controller = typeof AbortController === 'undefined' ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), ms) : null;
  try {
    return await fetch(url, controller ? { ...options, signal: controller.signal } : options);
  } finally {
    clearTimeout(timer);
  }
}
