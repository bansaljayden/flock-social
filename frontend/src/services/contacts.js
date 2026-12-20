// What leaves the phone. Phone numbers, and nothing else. Not names, not
// emails, not photos, not anything the address book calls a "note". The server
// hashes what it receives, answers with the Flock accounts that matched, and
// keeps nothing. That is why `readContactPhoneNumbers` returns numbers rather
// than contacts: a shape that cannot carry a name cannot leak one by accident
// later.
import { withinWindow } from '../lib/withinWindow';

/* Resolved WHERE it is used, not at module scope. */
const loadContactsModule = () => import('@capacitor-community/contacts');

// How long the plugin gets to say what permission it holds before the check is called
// off.
export const PERMISSION_WINDOW_MS = 5000;

// How long the plugin gets to hand over the book once it may read it.
export const READ_WINDOW_MS = 30000;

// The server's own ceiling (backend/routes/friends.js MAX_SYNC_PHONES). A
// larger request is a 400, so the client chunks rather than discovering this.
export const CONTACT_BATCH_SIZE = 200;

// The server allows three bulk syncs an hour.
export const MAX_BATCHES = 3;

// Phone labels a person is likely to be reachable on, best first.
const PREFERRED_PHONE_TYPES = ['mobile', 'iphone', 'main', 'home', 'other', 'custom', 'work'];
// Never sent at all: nobody signs up to Flock with a fax or a pager.
const SKIPPED_PHONE_TYPES = /^(fax_|pager$)/;
const NUMBERS_PER_CONTACT = 2;

function isNative() {
  return Boolean(typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.());
}

/** 'none' is a real answer and callers must render it as one. */
export function contactsMode() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'none';
  if (isNative()) return 'native';
  return 'contacts' in navigator && 'ContactsManager' in window ? 'web' : 'none';
}

export function contactsAvailable() {
  return contactsMode() !== 'none';
}

/**
 * 'limited' is iOS 18's partial access, where the person chose which contacts the app may
 * see.
 */
export async function contactsPermissionState() {
  const mode = contactsMode();
  if (mode === 'none') return 'unavailable';
  // The web picker is presented by the browser and asks every time it opens, so
  // there is no stored state to read.
  if (mode === 'web') return 'prompt';
  try {
    const { Contacts } = await loadContactsModule();
    const status = await withinWindow(Contacts.checkPermissions(), PERMISSION_WINDOW_MS);
    return status?.contacts || 'prompt';
  } catch {
    return 'unavailable';
  }
}

function phonesFromContact(contact) {
  const phones = Array.isArray(contact?.phones) ? contact.phones : [];
  const ranked = phones
    .filter((p) => typeof p?.number === 'string' && p.number.trim().length > 0)
    .filter((p) => !SKIPPED_PHONE_TYPES.test(String(p?.type || '')))
    .sort((a, b) => {
      const ai = PREFERRED_PHONE_TYPES.indexOf(a?.type);
      const bi = PREFERRED_PHONE_TYPES.indexOf(b?.type);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    });
  return ranked.slice(0, NUMBERS_PER_CONTACT).map((p) => p.number);
}

/** Reads phone numbers out of the address book. */
export async function readContactPhoneNumbers() {
  const mode = contactsMode();
  if (mode === 'none') {
    const err = new Error('Contacts are not available on this device');
    err.code = 'unavailable';
    throw err;
  }

  if (mode === 'web') {
    let picked;
    try {
      picked = await navigator.contacts.select(['tel'], { multiple: true });
    } catch (err) {
      // The Picker API rejects with a TypeError when the user dismisses it, which is a
      // cancellation rather than a failure and must not be shown as an error.
      const cancelled = new Error('No contacts chosen');
      cancelled.code = err?.name === 'TypeError' ? 'cancelled' : 'denied';
      throw cancelled;
    }
    const list = Array.isArray(picked) ? picked : [];
    if (list.length === 0) {
      const cancelled = new Error('No contacts chosen');
      cancelled.code = 'cancelled';
      throw cancelled;
    }
    const numbers = list.flatMap((c) => (Array.isArray(c.tel) ? c.tel.slice(0, NUMBERS_PER_CONTACT) : []));
    return { numbers: dedupe(numbers), contactCount: list.length, permission: 'granted' };
  }

  let state = await contactsPermissionState();
  // The plugin could not be reached at all. That is not a refusal, and the
  // screen must not send somebody to a Settings switch that is already on.
  if (state === 'unavailable') {
    const err = new Error('Contacts could not be opened');
    err.code = 'unavailable';
    throw err;
  }
  if (state === 'prompt') {
    try {
      const { Contacts } = await loadContactsModule();
      const status = await Contacts.requestPermissions();
      state = status?.contacts || 'denied';
    } catch {
      state = 'denied';
    }
  }
  if (state !== 'granted' && state !== 'limited') {
    const err = new Error('Flock does not have permission to read your contacts');
    err.code = 'denied';
    throw err;
  }

  // The projection is the request.
  const { Contacts } = await loadContactsModule();
  const result = await withinWindow(Contacts.getContacts({ projection: { phones: true } }), READ_WINDOW_MS);
  const list = Array.isArray(result?.contacts) ? result.contacts : [];
  const numbers = list.flatMap(phonesFromContact);
  return { numbers: dedupe(numbers), contactCount: list.length, permission: state };
}

// Same digits, different punctuation, is one number.
const digitsOf = (raw) => raw.replace(/\D/g, '');
const dedupeKey = (raw) => {
  const digits = digitsOf(raw);
  if (raw.trim().startsWith('+')) return `+${digits}`;
  if (digits.startsWith('011') && digits.length > 11) return `+${digits.slice(3)}`;
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  return national.length === 10 ? `+1${national}` : `?${digits}`;
};

function dedupe(numbers) {
  const seen = new Map();
  for (const raw of numbers) {
    if (typeof raw !== 'string') continue;
    if (digitsOf(raw).length < 10) continue;
    const key = dedupeKey(raw);
    if (!seen.has(key)) seen.set(key, raw.trim());
  }
  return [...seen.values()];
}

const inStableOrder = (numbers) => numbers
  .map((raw) => ({ raw, key: dedupeKey(raw) }))
  .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  .map((n) => n.raw);

// A short print of the book in that order, so a run carries on from the last one only
// over the same book.
const bookPrint = (ordered) => {
  let h = 0x811c9dc5;
  for (const raw of ordered) {
    const key = `${dedupeKey(raw)},`;
    for (let i = 0; i < key.length; i += 1) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h.toString(36);
};

export function chunkNumbers(numbers, size = CONTACT_BATCH_SIZE) {
  const out = [];
  for (let i = 0; i < numbers.length; i += size) out.push(numbers.slice(i, i + size));
  return out;
}

// When a refused run can run again.
const ONE_HOUR_S = 3600;
function retryAtFrom(err) {
  const seconds = Number(err?.data?.retryAfterSeconds);
  const wait = Number.isFinite(seconds) && seconds > 0 ? seconds : ONE_HOUR_S;
  return new Date(Date.now() + wait * 1000).toISOString();
}

/**
 * `lookup` is injected rather than imported so this file has no opinion about the API
 * layer and can be exercised without one.
 */
export async function syncContacts(lookup, { cursor } = {}) {
  const read = await readContactPhoneNumbers();
  const numbers = inStableOrder(read.numbers);
  const all = chunkNumbers(numbers);
  const book = bookPrint(numbers);
  const resumable = cursor
    && cursor.book === book
    && Number(cursor.total) === numbers.length
    && Number.isInteger(cursor.nextBatch)
    && cursor.nextBatch > 0
    && cursor.nextBatch < all.length;
  const startBatch = resumable ? cursor.nextBatch : 0;
  const batches = all.slice(startBatch, startBatch + MAX_BATCHES);
  const byId = new Map();
  let sent = 0;
  let checked = 0;
  let answered = 0;
  let throttled = false;
  let retryAt = null;
  let failed = false;

  for (const batch of batches) {
    try {
      const data = await lookup(batch);
      answered += 1;
      sent += batch.length;
      checked += typeof data?.checked === 'number' ? Math.min(data.checked, batch.length) : batch.length;
      for (const user of data?.users || []) byId.set(user.id, user);
    } catch (err) {
      if (err?.status === 429) { throttled = true; retryAt = retryAtFrom(err); break; }
      if (answered === 0) throw err;
      failed = true;
      break;
    }
  }

  const stoppedAt = startBatch + answered;
  return {
    users: [...byId.values()],
    sent,
    checked,
    unreadable: Math.max(0, sent - checked),
    total: numbers.length,
    // Everything after the last batch answered.
    notReached: Math.max(0, numbers.length - (startBatch * CONTACT_BATCH_SIZE) - sent),
    startBatch,
    nextBatch: stoppedAt < all.length ? stoppedAt : null,
    book,
    answered,
    throttled,
    retryAt,
    failed,
    contactCount: read.contactCount,
    // The browser's picker asks every time it opens, so there is no lasting
    // grant to report there.
    permission: contactsMode() === 'web' ? 'web' : read.permission,
  };
}
