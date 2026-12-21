/* Field for field what Start a flock posts into a new flock's chat for the same venue, so
   the card a friend sees in a DM is the card they would have seen in the flock. Takes a map row,
   a venue's details or one of Birdie's places. */
export function venueCardFor(venue) {
  if (!venue || !venue.name) return null;
  const rating = venue.rating || venue.stars || null;
  const priceLevel = venue.price_level || null;
  const firstType = Array.isArray(venue.types) && venue.types[0]
    ? String(venue.types[0]).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    : 'Place';
  return {
    name: venue.name,
    addr: venue.addr || venue.formatted_address || venue.address || null,
    place_id: venue.place_id || null,
    photo_url: venue.photo_url || null,
    rating,
    stars: rating,
    price: priceLevel ? '$'.repeat(priceLevel) : null,
    price_level: priceLevel,
    type: venue.type || firstType,
    category: venue.category || null,
    crowd: typeof venue.crowd === 'number' ? venue.crowd : null,
    lat: venue.lat || venue.location?.latitude || null,
    lng: venue.lng || venue.location?.longitude || null,
  };
}

/* What the plan says in the thread. */
export function planDmSends({ name = '', when = '', venue = null, whenChosen = false } = {}) {
  const title = String(name || '').trim();
  const card = venueCardFor(venue);
  if (!title && !card && !whenChosen) return [];
  const sends = [];
  const line = [title, String(when || '').trim()].filter(Boolean).join(' · ');
  if (line) sends.push({ text: line, message_type: 'text', venue_data: null });
  if (card) sends.push({ text: `Check out ${card.name}!`, message_type: 'venue_card', venue_data: card });
  return sends;
}

/* Which plan, and for whom. */
export function planSignature(userId, sends) {
  return JSON.stringify([String(userId), Array.isArray(sends) ? sends : []]);
}

/* Has this send been stored? */
const storedRow = (rows, clientId) => rows.find((m) => m
  && m.clientId === clientId
  && typeof m.id === 'number'
  && !m.pending
  && !m.failed) || null;
const storedAs = (rows, clientId) => storedRow(rows, clientId) !== null;

/* The plan's messages go one at a time, each after the one before it is stored. */
export function planHandOffStep(messages, clientIds, started = 0, confirmed = 0) {
  const rows = Array.isArray(messages) ? messages : [];
  const ids = Array.isArray(clientIds) ? clientIds : [];
  let index = Math.min(Math.max(confirmed || 0, 0), ids.length);
  while (index < ids.length && storedAs(rows, ids[index])) index += 1;
  if (index >= ids.length) return { state: 'sent', index: ids.length, bubble: null };
  if (index >= started) return { state: 'send', index, bubble: null };
  const bubble = rows.find((m) => m && m.clientId === ids[index]) || null;
  return { state: bubble && bubble.failed ? 'failed' : 'waiting', index, bubble };
}

/* One of a plan's messages as the DM send path takes it, under the id the plan
   gave it once. The server stores an id once however often it is sent. */
const planDmPayload = (held, index) => ({
  ...held.sends[index],
  image_url: null,
  reply_to_id: null,
  reply_to: null,
  client_id: held.ids[index],
});

/* The plans handed off, as one list the caller keeps (a ref in App.js), oldest first. */

/* Keep the server's id of each message the read has just found stored: steps
   `from` up to `to`, which is what planHandOffStep counted on these rows. */
const keepRowIds = (held, messages, from, to) => {
  const rows = Array.isArray(messages) ? messages : [];
  for (let i = from; i < to; i += 1) {
    const row = storedRow(rows, held.ids[i]);
    if (row) held.rows[i] = row.id;
  }
};

/* "Stored" is counted once and never looked at again (`confirmed`, above), so a stored
   plan stayed "in the thread" after its sender unsent it. */
export function forgetRetractedPlans(list, retractions) {
  if (!Array.isArray(retractions) || retractions.length === 0) return;
  const gone = (id) => id != null
    && retractions.some((e) => e && e.kind === 'dm' && String(e.messageId) === String(id));
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].rows.some(gone)) list.splice(i, 1);
  }
}

export function tapPlanHandOff(list, { userId, sends, form = null, messages = [], now = 0, newId, retractions = null } = {}) {
  const out = { send: null, retry: null, clearForm: false };
  if (!userId || !Array.isArray(sends) || sends.length === 0) return out;
  forgetRetractedPlans(list, retractions);
  const sig = planSignature(userId, sends);
  let held = list.find((h) => h.sig === sig) || null;
  // Two taps inside a second are one tap: the first one's bubble has not been drawn yet,
  // and "no bubble" below would send it a second time.
  if (held && !held.done && now - held.tappedAt < 1000) {
    if (list[list.length - 1] === held) {
      held.form = form;
      held.returned = false;
    }
    return out;
  }
  // A stored plan was kept only for the form it left. The form is now this
  // plan, so the others that are done are done with.
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].done && list[i] !== held) list.splice(i, 1);
  }
  if (held) list.splice(list.indexOf(held), 1);
  else held = { userId, sig, sends, ids: sends.map(() => newId()), rows: sends.map(() => null), started: 0, confirmed: 0, done: false };
  list.push(held);
  held.tappedAt = now;
  held.form = form;
  held.returned = false;
  held.formLeft = false;
  held.cleared = false;

  const step = planHandOffStep(messages, held.ids, held.started, held.confirmed);
  keepRowIds(held, messages, held.confirmed, step.index);
  held.confirmed = step.index;
  if (step.state === 'send') {
    held.started = step.index + 1;
    out.send = planDmPayload(held, step.index);
  } else if (step.state === 'failed') {
    // The thread's retry takes the failed bubble down and sends it again
    // under the id it carries.
    out.retry = step.bubble;
  } else if (step.state === 'waiting' && !step.bubble) {
    // Its bubble was removed: it goes again, under the same id.
    out.send = planDmPayload(held, step.index);
  } else if (step.state === 'sent') {
    list.splice(list.indexOf(held), 1);
    out.clearForm = true;
  }
  return out;
}

/* The rest, each time the threads change. */
export function advancePlanHandOffs(list, threads, formNow, retractions = null) {
  const out = { sends: [], clearForm: false };
  const all = Array.isArray(threads) ? threads : [];
  forgetRetractedPlans(list, retractions);
  for (const held of [...list]) {
    // A stored plan is decided once. Only a tap moves it after that.
    if (held.done) continue;
    const thread = all.find((d) => d && d.userId === held.userId);
    if (!thread) continue;
    const step = planHandOffStep(thread.messages, held.ids, held.started, held.confirmed);
    keepRowIds(held, thread.messages, held.confirmed, step.index);
    held.confirmed = step.index;
    if (step.state === 'send') {
      held.started = step.index + 1;
      out.sends.push({ userId: held.userId, payload: planDmPayload(held, step.index) });
      continue;
    }
    if (step.state !== 'sent') {
      // Held with a friend request: the rest waits for their yes, but the plan has left the form.
      if (step.state === 'waiting' && step.bubble && step.bubble.waiting && !held.formLeft) {
        held.formLeft = true;
        if (list[list.length - 1] === held && !held.returned && formUntouched(held.form, formNow)) {
          out.clearForm = true;
          held.cleared = true;
        }
      }
      continue;
    }
    held.done = true;
    // Its form was cleared already, so the same plan typed there again is a new one.
    if (held.cleared) {
      list.splice(list.indexOf(held), 1);
      continue;
    }
    const formsOwn = list[list.length - 1] === held;
    if (formsOwn && !held.returned && formUntouched(held.form, formNow)) out.clearForm = true;
    else if (formsOwn) continue;
    list.splice(list.indexOf(held), 1);
  }
  return out;
}

/* The person is looking at the create form again. */
export function planFormReopened(list) {
  if (list.length > 0) list[list.length - 1].returned = true;
}

/* Everything the create form holds. */
export const PLAN_FORM_FIELDS = [
  'flockName',
  'flockFriends',
  'flockDate',
  'flockTime',
  'selectedVenueForCreate',
  'inviteSearch',
  'flockCashPool',
  'flockBudgetContext',
  'flockGhostMode',
];
export function formUntouched(then, now) {
  if (!then || !now) return false;
  return PLAN_FORM_FIELDS.every((field) => then[field] === now[field]);
}
