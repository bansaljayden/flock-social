import fs from 'fs';
import path from 'path';

// The confirms stayed behind, in FlockAppInner, because they are reachable from more than
// the card.
const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'birdie', 'BirdiePanel.js'), 'utf8');

describe('the staged actions ride the assistant message', () => {
  test('both response fields land on the message object', () => {
    expect(APP).toContain('flockDraft: response.flock_draft || null');
    expect(APP).toContain('voteStage: response.vote_stage || null');
  });
});

describe('the draft card creates only on tap, through the normal create call', () => {
  const start = APP.indexOf('const confirmBirdieDraft');
  const fn = APP.slice(start, APP.indexOf('const confirmBirdieVoteStage', start));

  test('the confirm calls apiCreateFlock with the staged fields and no invitees', () => {
    expect(fn).toContain('await apiCreateFlock({');
    expect(fn).toContain('invited_user_ids: [],');
  });

  const STARTED_PLAN = APP.slice(APP.indexOf('const startedPlan = '), APP.indexOf('\n});', APP.indexOf('const startedPlan = ')) + 4);
  const lift = (over = {}) => {
    const noop = () => {};
    const apiCreateFlock = jest.fn(async () => ({ flock: { id: 5, name: 'Tacos' } }));
    const scope = {
      useCallback: (f) => f, apiCreateFlock, birdieBusyRef: { current: false }, newlyCreatedFlockRef: {}, authUser: { name: 'Ava' },
      formatEventTime: String, resolveVenuePhoto: (u) => u || null, hapticSuccess: noop, needsEmailVerification: () => false,
      userMessage: String, showToast: noop, setBirdieActionBusy: noop, setFlocks: noop, setAiMessages: noop,
      setSelectedFlockId: noop, setCurrentScreen: noop, setAiChatMode: noop, hereRef: { current: 'nest' }, ...over,
    };
    const confirm = new Function(...Object.keys(scope), `${STARTED_PLAN}\n${fn}\nreturn confirmBirdieDraft;`)(...Object.values(scope));
    return { confirm, apiCreateFlock };
  };

  test('the plan it starts keeps where the place is, its rating and its photo', async () => {
    const { confirm, apiCreateFlock } = lift();
    const photo = '/api/venues/photo?ref=places%2Fp1&maxwidth=400';
    await confirm({ name: 'Tacos', venue: { name: 'Oakwood', place_id: 'p1', address: '1 Main St', lat: 39.74, lng: -104.98, rating: 4.4, photo_url: photo } });
    expect(apiCreateFlock.mock.calls[0][0]).toMatchObject({
      venue_name: 'Oakwood', venue_id: 'p1', venue_address: '1 Main St', venue_latitude: 39.74, venue_longitude: -104.98, venue_rating: 4.4, venue_photo_url: photo,
    });
    // A draft with no place sends none of it.
    await confirm({ name: 'Open plan', venue: null });
    expect(Object.entries(apiCreateFlock.mock.calls[1][0]).filter(([k, v]) => k.startsWith('venue_') && v !== undefined)).toEqual([]);
  });

  test.each([['nest', true], ['dm:7', false]])('success lands in the new chat and closes Birdie, unless they have moved on (now: %s)', async (now, opens) => {
    const hereRef = { current: 'nest' };
    const calls = [];
    const note = (name) => (v) => calls.push([name, v]);
    const { confirm } = lift({
      hereRef,
      apiCreateFlock: async () => { hereRef.current = now; return { flock: { id: 5, name: 'Tacos' } }; },
      setSelectedFlockId: note('plan'), setCurrentScreen: note('screen'), setAiChatMode: note('birdie'), showToast: note('toast'),
    });
    await confirm({ name: 'Tacos', venue: null });
    const toast = ['toast', 'Tacos is on. Drop the invite link in your group chat.'];
    expect(calls).toEqual(opens ? [['plan', 5], ['screen', 'chatDetail'], ['birdie', 'bubble'], toast] : [toast]);
  });

  test('the double-tap guard wraps the create, and reads a ref the second tap can see', () => {
    expect(fn).toContain('if (birdieBusyRef.current || !draft?.name || draft.startedFlockId) return;');
    expect(fn).toContain('birdieBusyRef.current = true;');
    expect(fn).toContain('setBirdieActionBusy(true);');
    expect(fn).toMatch(/finally \{\s*birdieBusyRef\.current = false;\s*setBirdieActionBusy\(false\);/);
  });

  test('a card that started its plan remembers it and opens it instead of starting another', () => {
    expect(fn).toContain('setAiMessages(prev => prev.map(m => (m.flockDraft === draft ? { ...m, flockDraft: { ...draft, startedFlockId: f.id } } : m)));');
    const card = APP.slice(APP.indexOf('{msg.flockDraft && ('), APP.indexOf('{msg.voteStage && ('));
    expect(card).toContain('{msg.flockDraft.startedFlockId ? (');
    expect(card).toContain("setSelectedFlockId(msg.flockDraft.startedFlockId); setCurrentScreen('chatDetail'); closeAiChat();");
    expect(card).toContain('Started. Open it');
  });
});

describe('the vote card votes only on tap, through the normal vote call', () => {
  const start = APP.indexOf('const confirmBirdieVoteStage');
  const fn = APP.slice(start, APP.indexOf('}, [loadFlockVotes, showToast]);', start));

  test('the confirm calls voteForVenue with the staged venue', () => {
    expect(fn).toContain('await voteForVenue(stage.flock_id, stage.venue.name, stage.venue.place_id || null);');
  });

  test.each([['nest', true], ['dm:7', false]])('it opens the plan it voted on, unless they have moved on (now: %s)', async (now, opens) => {
    const hereRef = { current: 'nest' };
    const opened = [];
    const scope = {
      useCallback: (f) => f, birdieBusyRef: { current: false }, setBirdieActionBusy: () => {}, hereRef,
      voteForVenue: async () => { hereRef.current = now; }, loadFlockVotes: () => {}, userMessage: String, showToast: jest.fn(),
      setSelectedFlockId: (id) => opened.push(id), setCurrentScreen: () => {}, setAiChatMode: () => {},
    };
    const confirm = new Function(...Object.keys(scope), `${fn}}, []);\nreturn confirmBirdieVoteStage;`)(...Object.values(scope));
    await confirm({ flock_id: 12, venue: { name: 'Oakwood' } });
    expect(opened).toEqual(opens ? [12] : []);
    expect(scope.showToast).toHaveBeenCalledWith('Your vote for Oakwood is in.');
  });

  test('the vote list refreshes so the panel tells the truth immediately', () => {
    expect(fn).toContain('loadFlockVotes(stage.flock_id);');
  });

  test.each([[403, true], [404, true], [409, false], [500, false]])('a refusal with status %s puts that plan\'s offers away: %s', async (status, away) => {
    let messages = [
      { role: 'assistant', voteStage: { flock_id: 12, venue: { name: 'Oakwood' } } },
      { role: 'assistant', voteStage: { flock_id: '12', venue: { name: 'Elm' } } },
      { role: 'assistant', voteStage: { flock_id: 13, venue: { name: 'Birch' } } },
      { role: 'user', text: 'hi' },
    ];
    const scope = {
      useCallback: (f) => f, birdieBusyRef: { current: false }, setBirdieActionBusy: () => {}, hereRef: { current: 'nest' },
      voteForVenue: async () => { throw Object.assign(new Error('Not a member of this flock'), { status }); },
      loadFlockVotes: () => {}, userMessage: (e) => e.message, showToast: jest.fn(),
      setSelectedFlockId: () => {}, setCurrentScreen: () => {}, setAiChatMode: () => {},
      setAiMessages: (f) => { messages = f(messages); },
    };
    const confirm = new Function(...Object.keys(scope), `${fn}}, []);\nreturn confirmBirdieVoteStage;`)(...Object.values(scope));
    await confirm({ flock_id: 12, venue: { name: 'Oakwood' } });
    expect(messages.map((m) => Boolean(m.voteStage && m.voteStage.closed))).toEqual([away, away, false, false]);
    expect(scope.showToast).toHaveBeenCalledWith('Not a member of this flock', 'error');
    expect(scope.birdieBusyRef.current).toBe(false);
  });

  test('the same ref guards the vote', () => {
    expect(fn).toContain('if (birdieBusyRef.current || !stage?.flock_id || !stage?.venue?.name) return;');
    expect(fn).toMatch(/finally \{\s*birdieBusyRef\.current = false;/);
  });
});

describe('the cards say what is true', () => {
  test('a draft with no time says the time is still open, not a fake time', () => {
    expect(APP).toContain("'Time still open'");
  });

  test('the vote card names the flock it stages onto', () => {
    expect(APP).toContain('Your vote in {msg.voteStage.flock_name} goes to this spot.');
  });

  test('both buttons disable while one confirm is in flight', () => {
    const cards = APP.slice(APP.indexOf('{msg.flockDraft && ('), APP.indexOf('{msg.venues && msg.venues.length > 0 && ('));
    expect((cards.match(/disabled=\{birdieActionBusy\}/g) || []).length).toBe(2);
  });
});
