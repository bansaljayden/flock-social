/** Two venue picks on one plan: the server ends on the last one, and so does the screen. */
const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const OPEN = 'const updateFlockVenue = useCallback((flockId, venue) => {';
const from = APP.indexOf(OPEN) + OPEN.length;
const BODY = APP.slice(from, APP.indexOf('\n  }, [showToast, saidToOthers]);', from));

const flush = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const row = (name, more) => ({ flock: { venue_name: name, venue_id: `id-${name}`, venue_address: `${name} St`, status: 'planning', ...more } });

function rig(start = { venue: 'Old', venueId: 'id-Old', venueAddress: 'Old St', status: 'voting' }) {
  const sent = [];
  const said = [];
  const buzzed = [];
  const flocksRef = { current: [{ id: 7, ...start }] };
  const scope = {
    flocksRef,
    setFlocks: (update) => { flocksRef.current = update(flocksRef.current); },
    venueWritesRef: { current: new Map() },
    saveFlockVenue: (_id, venue) => new Promise((resolve, reject) => { sent.push({ name: venue.name, resolve, reject }); }),
    resolveVenuePhoto: (url) => url || null,
    hapticLocked: () => buzzed.push('locked'),
    hapticRefused: (_err, took) => buzzed.push(['refused', took]),
    showToast: (text) => said.push(text),
    saidToOthers: (lead) => lead,
    userMessage: (_err, fallback) => fallback,
  };
  // eslint-disable-next-line no-new-func
  const run = new Function(...Object.keys(scope), 'flockId', 'venue', BODY);
  const pick = (name, more) => run(...Object.values(scope), 7, { name, place_id: `id-${name}`, ...more });
  return { sent, said, buzzed, pick, plan: () => flocksRef.current[0] };
}

test('the second pick waits for the first, and an answer about the first does not replace it', async () => {
  const { sent, pick, plan } = rig();
  const first = pick('Kome');
  const second = pick('Ramen');
  await flush();
  expect(sent.map((s) => s.name)).toEqual(['Kome']);
  sent[0].resolve(row('Kome'));
  await flush();
  expect(sent.map((s) => s.name)).toEqual(['Kome', 'Ramen']);
  expect(plan()).toMatchObject({ venue: 'Ramen', venueId: 'id-Ramen' });
  sent[1].resolve(row('Ramen'));
  expect(await Promise.all([first, second])).toEqual([true, true]);
  expect(plan()).toMatchObject({ venue: 'Ramen', venueId: 'id-Ramen', venueAddress: 'Ramen St' });
});

test('a first pick that is refused says nothing once another is on screen', async () => {
  const { sent, said, pick, plan } = rig();
  const first = pick('Kome');
  const second = pick('Ramen');
  sent[0].reject(new Error('no'));
  await flush();
  expect(plan().venue).toBe('Ramen');
  sent[1].resolve(row('Ramen'));
  expect(await Promise.all([first, second])).toEqual([false, true]);
  expect(plan().venue).toBe('Ramen');
  expect(said).toEqual([]);
});

test('a refused pick goes back to the last one the server kept', async () => {
  const { sent, said, pick, plan } = rig();
  pick('Kome');
  const second = pick('Ramen');
  sent[0].resolve(row('Kome', { venue_rating: 4.5 }));
  await flush();
  sent[1].reject(new Error('no'));
  expect(await second).toBe(false);
  expect(plan()).toMatchObject({ venue: 'Kome', venueId: 'id-Kome', venueAddress: 'Kome St', venueRating: 4.5, status: 'voting' });
  expect(said).toEqual(["Couldn't save that venue. Try again."]);
});

test('both refused, it goes back to where the plan was, lock and all', async () => {
  const { sent, buzzed, pick, plan } = rig();
  pick('Kome', { status: 'confirmed' });
  expect(plan().status).toBe('confirmed');
  const second = pick('Ramen');
  sent[0].reject(new Error('no'));
  await flush();
  sent[1].reject(new Error('no'));
  await second;
  expect(plan()).toMatchObject({ venue: 'Old', venueId: 'id-Old', status: 'voting' });
  expect(buzzed).toEqual(['locked', ['refused', false]]);
});

test('a pick made after the answers are in starts from what is on screen then', async () => {
  const { sent, pick, plan } = rig();
  const first = pick('Kome');
  sent[0].resolve(row('Kome'));
  await first;
  await flush();
  const second = pick('Ramen');
  expect(sent.map((s) => s.name)).toEqual(['Kome', 'Ramen']);
  sent[1].reject(new Error('no'));
  await second;
  expect(plan().venue).toBe('Kome');
});

describe('"Still in?" when the place changes', () => {
  const asked = () => ({
    venue: 'Old', venueId: 'id-Old', status: 'confirmed', reconfirm: { open: true, me: true, count: 2, total: 3 },
    members: [{ id: 1, reconfirmed: true }, { id: 2, reconfirmed: false }], guests: [{ id: 'g1', reconfirmed: true }],
  });

  test('the host stops seeing answers about the old place, even when a later pick is refused', async () => {
    const { sent, pick, plan } = rig(asked());
    pick('Kome');
    const second = pick('Ramen');
    sent[0].resolve(row('Kome', { status: 'confirmed', reconfirm_opened_at: null }));
    await flush();
    sent[1].reject(new Error('no'));
    await second;
    expect(plan()).toMatchObject({
      venue: 'Kome', reconfirm: null, members: [{ id: 1, reconfirmed: false }, { id: 2, reconfirmed: false }], guests: [{ id: 'g1', reconfirmed: false }],
    });
  });

  test('a window the server kept open stays, with its answers', async () => {
    const { sent, pick, plan } = rig(asked());
    const only = pick('Kome');
    sent[0].resolve(row('Kome', { status: 'confirmed', reconfirm_opened_at: '2026-09-16T20:00:00.000Z' }));
    await only;
    expect(plan()).toMatchObject({ reconfirm: { me: true, count: 2 }, members: [{ reconfirmed: true }, { reconfirmed: false }] });
  });
});
