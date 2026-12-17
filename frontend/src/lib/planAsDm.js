/**
 * A PLAN FOR ONE PERSON IS A DIRECT MESSAGE, AND THE PLAN GOES WITH IT.
 *
 * Start a flock with exactly one person picked opens the direct message with
 * that person instead of making a flock (screens/CreateScreen.js says why: two
 * people is a conversation, not a plan with a roster). What it used to open was
 * an empty thread. The name typed, the day and hour chosen and the venue picked
 * all stayed behind on the form, so the person arrived in a blank chat and had
 * to type the plan a second time.
 *
 * This file is the plan's side of that hand-off, kept out of App.js and the
 * screen so it can be tested as plain functions:
 *
 *   planDmSends      what the plan says in the thread, as the messages the DM
 *                    send path already knows how to send: one line with the
 *                    name and the time, then the venue as the same card every
 *                    other "share a place" door posts.
 *   venueCardFor     the picked venue in the shape a venue card carries.
 *   planSignature    which plan this is and who it is for, so the same plan
 *                    tapped a second time is recognised as the same plan.
 *   planHandOffStep  where one hand-off stands, read off the thread's rows:
 *                    stored, on its way, refused, or ready for its next
 *                    message.
 *   tapPlanHandOff   the tap: what to send, retry or clear, given the plans
 *                    already handed off.
 *   advancePlanHandOffs
 *                    the rest, each time the threads change: the next message
 *                    of every plan still going, and whether the form is done.
 *   planFormReopened the person is back on the form, so it is theirs.
 *   forgetRetractedPlans
 *                    a plan one of whose messages was taken back is no longer
 *                    in the thread, so it is forgotten and can be said again.
 *   formUntouched    whether the create form is still exactly as it was when
 *                    the plan was sent, so a stored plan clears that form and
 *                    nothing somebody did to it afterwards.
 *
 * THREE LIMITS, KNOWN AND LEFT. The venue card goes the moment the line before
 * it is stored, and the plan still going is held in memory: the page reloaded
 * in that moment leaves the line in the thread without its card, and the
 * thread's own "share a place" adds it. Two different plans sent to the same
 * person a second apart can land line, line, card, card. And a stored plan's
 * message taken back where this device could not hear it (unsent on another
 * device, or taken down, while this one was offline) is not known to be gone:
 * the form that plan left, tapped again unchanged in the same session, still
 * counts as said. Hearing of it would mean plan bookkeeping inside the history
 * read every thread shares, and a tap made before that read would still miss.
 */

/* The venue as a card. Field for field what Start a flock posts into a new
   flock's chat for the same venue, so the card a friend sees in a DM is the
   card they would have seen in the flock. A venue with no name is no card. */
export function venueCardFor(venue) {
  if (!venue || !venue.name) return null;
  const rating = venue.rating || venue.stars || null;
  const priceLevel = venue.price_level || null;
  const firstType = Array.isArray(venue.types) && venue.types[0]
    ? String(venue.types[0]).replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    : 'Place';
  return {
    name: venue.name,
    addr: venue.addr || venue.formatted_address || null,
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

/* What the plan says in the thread.
 *
 * NOTHING CHOSEN, NOTHING SENT. A person picked with no name typed, no venue
 * chosen and the day and hour left where the form starts them is somebody
 * opening a chat, and no message is made up for them. A name, a venue or a
 * day and hour they picked (`whenChosen`) is the person saying what the plan
 * is, and the time they could see on the form goes with it.
 *
 * The line comes first because it names the plan; the card is the place. */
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

/* Which plan, and for whom. Two taps on the same form are one plan: the
   second finishes or retries the first instead of saying it all again. The
   whole of each message is in it, the card's address included, because two
   places can share a name and a venue from an event has no place id. */
export function planSignature(userId, sends) {
  return JSON.stringify([String(userId), Array.isArray(sends) ? sends : []]);
}

/* Has this send been stored? Only a row that says so itself counts: it carries
   the send's client id, the server has given it an id, and it is neither still
   sending nor failed. A bubble that has merely left the screen proves nothing
   (it may have been removed, or the thread emptied by a block), which is why
   this never reads "gone" as "stored". The DM echo, the REST answer and a
   history read all leave the client id on the sender's own row. */
const storedRow = (rows, clientId) => rows.find((m) => m
  && m.clientId === clientId
  && typeof m.id === 'number'
  && !m.pending
  && !m.failed) || null;
const storedAs = (rows, clientId) => storedRow(rows, clientId) !== null;

/* Where one hand-off stands.
 *
 * The plan's messages go ONE AT A TIME, each after the one before it is
 * stored. Two sends started together finish on the server in either order, and
 * the venue card would then sit above the line that names the plan, for both
 * people, for good.
 *
 * `started` is how many of them have been handed to the send path so far.
 * `confirmed` is how many, from the first, were already seen stored: a stored
 * message stays stored, so it is not looked for again. The thread shows only
 * its newest page after enough has been said in it, and a line that had
 * scrolled out of that page read as "not stored yet" for good.
 *
 *   'sent'     every message is stored.
 *   'send'     everything before `index` is stored and `index` has not been
 *              started: it is next.
 *   'waiting'  `index` was started and is not stored yet. `bubble` is its row
 *              in the thread, or null when the thread no longer has one.
 *   'failed'   `index` was refused: `bubble` is the row saying so.
 *
 * `index` is always how many are stored from the first, so it is what the
 * caller keeps as `confirmed`.
 */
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

/* THE PLANS HANDED OFF, as one list the caller keeps (a ref in App.js), oldest
 * first. Each entry is one plan for one person:
 *
 *   { userId, sig, sends, ids, rows, started, confirmed, done, tappedAt, form, returned }
 *
 * `ids` are the client ids the plan gave its messages; `rows` are the server's
 * ids of the rows that stored them, kept as each is seen stored.
 *
 * THE LAST ENTRY IS THE FORM'S: the plan the create form held at the latest
 * tap. Only that one may clear the form. The ones before it are plans still
 * going whose form has since become another plan; they stay until their last
 * message is stored, because a second plan sent while the first was between
 * its line and its card used to take the first one's card with it.
 *
 * A plan that is `done` (all of it stored) and whose form was kept stays in
 * the list as the form's, so the same form tapped again is known to be a plan
 * the thread already has. It used to be forgotten there, and the tap said the
 * whole plan a second time.
 */

/* Keep the server's id of each message the read has just found stored: steps
   `from` up to `to`, which is what planHandOffStep counted on these rows. */
const keepRowIds = (held, messages, from, to) => {
  const rows = Array.isArray(messages) ? messages : [];
  for (let i = from; i < to; i += 1) {
    const row = storedRow(rows, held.ids[i]);
    if (row) held.rows[i] = row.id;
  }
};

/* A PLAN ONE OF WHOSE MESSAGES WAS TAKEN BACK IS FORGOTTEN.
 *
 * "Stored" is counted once and never looked at again (`confirmed`, above), so
 * a stored plan stayed "in the thread" after its sender unsent it. The form it
 * left was still on the screen, and tapping Message on it sent nothing and
 * cleared the form: the plan was then in neither place. A plan whose line was
 * unsent while its card had failed retried the card alone.
 *
 * `retractions` is the app's own record of messages removed this session
 * (App.js retractionsRef: { kind: 'dm', messageId } for an unsend this device
 * made or heard live, and for a takedown it heard live). A plan with a row in
 * it is dropped whole, so the next tap on that form is a new plan under new
 * ids. The old ids are no use: a send under an id whose row was unsent is
 * stored as a new row with no id on it, and a row with no id is one this file
 * can never find stored. That record keeps its last two hundred entries, and
 * both doors below read it, the second on the very change that removes the
 * row from the thread.
 */
export function forgetRetractedPlans(list, retractions) {
  if (!Array.isArray(retractions) || retractions.length === 0) return;
  const gone = (id) => id != null
    && retractions.some((e) => e && e.kind === 'dm' && String(e.messageId) === String(id));
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].rows.some(gone)) list.splice(i, 1);
  }
}

/* THE TAP. Mutates `list`; answers what the caller has to do:
 *   send       a message for the DM send path, or null
 *   retry      a failed bubble to hand to the thread's own retry, or null
 *   clearForm  the plan is already in the thread, all of it
 */
export function tapPlanHandOff(list, { userId, sends, form = null, messages = [], now = 0, newId, retractions = null } = {}) {
  const out = { send: null, retry: null, clearForm: false };
  if (!userId || !Array.isArray(sends) || sends.length === 0) return out;
  forgetRetractedPlans(list, retractions);
  const sig = planSignature(userId, sends);
  let held = list.find((h) => h.sig === sig) || null;
  // Two taps inside a second are one tap: the first one's bubble has not been
  // drawn yet, and "no bubble" below would send it a second time. It is still
  // a tap, though: somebody who went back to the form and tapped again inside
  // that second has handed the form off again, and dropping that left the plan
  // sitting in the form after it was delivered. One that is all stored has
  // nothing left to send twice, so it goes on to clear the form.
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

/* THE REST, each time the threads change. Mutates `list`; answers:
 *   sends      [{ userId, payload }] the next message of each plan whose
 *              message before it has just been stored
 *   clearForm  the form's own plan is stored, the person has not been back to
 *              the form, and nothing on it has changed since the tap
 *
 * A plan that was refused stays in the list untouched, so a Retry that lands
 * later still finishes it. A plan whose thread is not in the list right now is
 * left as it is. Nothing here asks whether the thread is blocked: the server
 * answers that for each message, and a block this device still believed in
 * after it was lifted used to end a plan that could have been delivered.
 */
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
    if (step.state !== 'sent') continue;
    held.done = true;
    const formsOwn = list[list.length - 1] === held;
    if (formsOwn && !held.returned && formUntouched(held.form, formNow)) out.clearForm = true;
    else if (formsOwn) continue;
    list.splice(list.indexOf(held), 1);
  }
  return out;
}

/* The person is looking at the create form again. From here it is theirs:
   whatever becomes of the plan, it is not cleared from under them. Comparing
   the fields alone was not enough, because a field being typed in reaches the
   form a moment after the key, and a day changed and changed back compares
   equal. A later tap of the same plan starts the count again. */
export function planFormReopened(list) {
  if (list.length > 0) list[list.length - 1].returned = true;
}

/* Everything the create form holds. A stored plan clears the form only while
   every one of these is what it was when the plan was sent: a day changed, a
   search begun for a second person or a budget switched on since then is new
   work, and it stays. Compared by identity, so a list or a venue that was set
   again counts as touched even when it looks the same. This is the second of
   two guards (planFormReopened is the first): it covers a field set from
   another screen while the form itself is not showing. */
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
