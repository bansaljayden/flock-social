/**
 * The flock chat keeps a sentence somebody backed out of, so it is waiting in the box
 * when they open the same plan again.
 */

const drafts = new Map();

// A draft filed by a screen that opened before the clear is refused, or the sweep would
// be undone the moment it ran.
let generation = 0;

const keyFor = (accountId, flockId) => `${accountId}:${flockId}`;

/** Which clear the store is on, for a screen to hold from when it opened. */
export function flockDraftGeneration() {
  return generation;
}

/** What this account last left in this plan's box, or ''. */
export function readFlockDraft(accountId, flockId) {
  if (accountId == null || flockId == null) return '';
  return drafts.get(keyFor(accountId, flockId)) || '';
}

/** File a draft under its account and plan. */
export function keepFlockDraft(accountId, flockId, text, since = generation) {
  if (accountId == null || flockId == null || since !== generation) return;
  if (text) drafts.set(keyFor(accountId, flockId), text);
  else drafts.delete(keyFor(accountId, flockId));
}

/** Every draft on the device, gone. Called by api.js clearLocalSession. */
export function clearFlockDrafts() {
  drafts.clear();
  generation += 1;
}
