/**
 * A UI that lies about success is worse than one that fails honestly, because the person
 * acts on it.
 */

const fs = require('fs');
const path = require('path');

const APP_SRC = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ProfileSettings.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'CreateScreen.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'components', 'overlays', 'VenueDetailSheet.js'), 'utf8')
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'CalendarScreen.js'), 'utf8')
  // And the Discover tab on the same day, for screens/ExploreScreen.js.
  + fs.readFileSync(path.join(__dirname, '..', 'screens', 'ExploreScreen.js'), 'utf8');

/** Comments dropped, so prose describing a fix cannot pass for the fix. */
function codeOnly(src) {
  return src
    .replace(/\r\n/g, '\n')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

const APP = codeOnly(APP_SRC);

function region(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf(endMarker, start + startMarker.length);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}


describe('a vote that did not save', () => {
  // The server saved the vote and could not read the tally after it (routes/venues.js
  // tallyAfterCommit answers votes: null, tallyUnavailable: true).
  const OPEN = 'const updateFlockVotes = useCallback((flockId, newVotes) => {';
  const BODY = region(APP, OPEN, '\n  }, [showToast, loadFlockVotes]);').slice(OPEN.length);
  const runVote = async (answer) => {
    const tapped = [{ venue: 'Ramen', voters: ['You'], guestCount: 0 }];
    const scope = {
      flocksRef: { current: [{ id: 7, votes: [{ venue: 'Kome', voters: ['Ava'], guestCount: 0 }] }] },
      setFlocks: jest.fn(),
      hapticTap: () => {},
      voteForVenue: jest.fn().mockResolvedValue(answer),
      clearVenueVote: jest.fn(),
      normalizeVotes: (raw, _me, previous) => (Array.isArray(raw) ? raw : previous),
      meRef: { current: { id: 1, name: 'Jay' } },
      showToast: jest.fn(),
      loadFlockVotes: jest.fn(),
      // Which plans have a tally the home screen can go by: an answer that
      // carries the tally adds the plan (ninthTraceFixes.test.js).
      votesLoadedRef: { current: new Set() },
      // Each plan's line of vote writes (voteTapsInOrder.test.js).
      voteWritesRef: { current: new Map() },
    };
    const names = Object.keys(scope);
    const run = new Function(...names, 'flockId', 'newVotes', BODY);
    run(...names.map((n) => scope[n]), 7, tapped);
    await new Promise((r) => setTimeout(r, 0));
    const onScreen = scope.setFlocks.mock.calls.reduce((flocks, [update]) => update(flocks), scope.flocksRef.current);
    return { scope, onScreen };
  };

  test('a vote saved without a tally keeps the tile as tapped, fetches the tally, and says nothing failed', async () => {
    const { scope, onScreen } = await runVote({ vote: { venue_name: 'Ramen' }, votes: null, tallyUnavailable: true });
    expect(scope.voteForVenue).toHaveBeenCalledWith(7, 'Ramen', null);
    expect(onScreen[0].votes.map((v) => v.venue)).toEqual(['Ramen']);
    expect(scope.loadFlockVotes).toHaveBeenCalledWith(7);
    expect(scope.showToast).not.toHaveBeenCalled();
  });

  test('a vote answered with its tally takes the tally and asks for nothing more', async () => {
    const { scope, onScreen } = await runVote({ vote: { venue_name: 'Ramen' }, votes: [{ venue: 'Ramen', voters: ['You', 'Ava'], guestCount: 0 }] });
    expect(onScreen[0].votes[0].voters).toEqual(['You', 'Ava']);
    expect(scope.loadFlockVotes).not.toHaveBeenCalled();
  });
});


/** The DM does not vote over REST. */
describe('a DM venue vote that never left the device', () => {
  const SOCKET = codeOnly(fs.readFileSync(path.join(__dirname, '..', 'services', 'socket.js'), 'utf8'));
  const dmVotes = () => region(APP, 'const commitDmVote = ', 'const readConnection');

  test('the emit answers whether it emitted, like every other send in socket.js', () => {
    const fn = region(SOCKET, 'export function dmVoteVenue', 'export function onDmNewVote');
    expect(fn).toMatch(/if \(!socket\?\.connected\) return false;/);
    expect(fn).toMatch(/return true;/);
  });

  test('a vote that did not go out puts the tally back', () => {
    expect(dmVotes()).toMatch(/setDmVenueVotes\(previousVotes\);/);
  });
});


describe('a calendar event that did not save', () => {
  const cal = () => region(APP, 'const addEventToCalendar = useCallback', 'const addMessageToFlock');

  test('the optimistic row is taken back off the calendar', () => {
    expect(cal()).toMatch(/setCalendarEvents\(prev => prev\.filter\(e => e\.id !== tempId\)\)/);
  });
});


describe('a calendar event that did not delete', () => {
  const del = () => region(APP, 'const deleteSavedCalendarEvent = useCallback', 'const addEventToCalendar = useCallback');
  const remove = () => region(APP, 'const removeCalendarEvent = useCallback', 'const addMessageToFlock');

  test('the row goes back on the calendar when the delete is refused', () => {
    expect(del()).toMatch(/setCalendarEvents\(prev => \(prev\.some\(e => e\.id === row\.id\) \? prev : \[\.\.\.prev, row\]\)\)/);
  });

  test('a row removed while its create was in flight is deleted once the id exists', () => {
    // The X is tappable during the create round trip, and in that window there is no
    // server id to delete.
    expect(remove()).toMatch(/removedTempCalendarIdsRef\.current\.add\(event\.id\)/);
    const cal = region(APP, 'const addEventToCalendar = useCallback', 'const removeCalendarEvent = useCallback');
    expect(cal).toMatch(/if \(removedTempCalendarIdsRef\.current\.delete\(tempId\)\) \{/);
    expect(cal).toMatch(/deleteSavedCalendarEvent\(saved\)/);
  });
});


describe('the friend request that goes with a first message', () => {
  // It went on the tap that opened the chat until 2026-12-16, and its refusal
  // was dropped. Now it carries the message (sendWithRequest.test.js runs it).
  const open = () => region(APP, 'const startNewDmWithUser = useCallback', 'const selectedDm =');
  test('opening a chat sends nobody a request', () => {
    expect(open()).not.toMatch(/sendFriendRequest\(/);
  });
});


/** One sheet, two buttons, two different ideas of the truth. */
describe('an avatar that did not save', () => {
  // The anchor is the nav that really does follow this handler.
  const avatar = () => region(APP, 'const generateAIAvatar = useCallback', 'const BottomNav = ');

  test('the picture on screen goes back to the one the server has', () => {
    const fn = avatar();
    const captured = fn.indexOf('const previousPic = profilePic;');
    const optimistic = fn.indexOf('setProfilePic(url);');
    expect(captured).toBeGreaterThan(-1);
    expect(optimistic).toBeGreaterThan(captured);
    // Only while this avatar is still what shows: a newer change made during
    // the wait is not covered by the old picture.
    expect(fn).toMatch(/setProfilePic\(\(cur\) => \(cur === url \? previousPic : cur\)\);/);
  });
});


describe('the safety screen, which is the one that matters most', () => {
  test('a failed read is recorded instead of warned about in a console nobody reads', () => {
    const load = region(APP, 'const loadTrustedContacts = useCallback', 'const handleEditContact');
    expect(load).toMatch(/setTrustedContactsLoaded\(true\)/);
    expect(load).toMatch(/setTrustedContactsError\(/);
  });

  test('the mount read reports its failure too', () => {
    const mount = region(APP, "(takeBootRead('trustedContacts') || getTrustedContacts())\n", '}, []);');
    expect(mount).toMatch(/setTrustedContactsError\(/);
    expect(mount).not.toMatch(/\.catch\(\(\) => \{\}\)/);
  });

  test('"No trusted contacts yet" waits for a read that landed', () => {
    const empty = region(APP, 'trustedContactsError && trustedContactsLoaded', 'No trusted contacts yet');
    expect(empty).toMatch(/trustedContacts\.length === 0/);
  });

  test('an emergency send is only refused on a zero that was actually measured', () => {
    const alert = region(APP, 'const handleEmergencyAlert = useCallback', 'cancelSosLocationFollowUp();');
    expect(alert).toMatch(/trustedContacts\.length === 0 && trustedContactsLoaded/);
    expect(alert).toMatch(/Add a trusted contact first\. It's under You, then SOS and safety\./);
    expect(alert).not.toMatch(/return;\s*\}\s*\}/);
  });

  test('opening the emergency sheet re-reads a list that never loaded, boundedly', () => {
    // Three tries with a widening gap, then the sheet's contactsUnknown state carries it
    // (the buttons stay live either way).
    expect(APP).toMatch(/sosContactRetryRef\.current >= 3/);
    expect(APP).toMatch(/setTimeout\(\(\) => loadTrustedContacts\(\), attempt === 0 \? 0 : 2000 \* attempt\)/);
  });
});

describe('a cropped photo that did not upload', () => {
  const crop = () => region(APP, 'const confirmCrop = useCallback', 'const avatarRefitTriedRef = useRef(false);');

  test('goes back to the picture it replaced, unless a later pick has replaced it since', () => {
    const fn = crop();
    const captured = fn.indexOf('const before = profilePicRef.current;');
    const optimistic = fn.indexOf('setProfilePic(encoded);');
    expect(captured).toBeGreaterThan(-1);
    expect(optimistic).toBeGreaterThan(captured);
    const failure = fn.slice(fn.indexOf('catch (err)'));
    expect(failure).toMatch(/setProfilePic\(\(cur\) => \(cur === encoded \? before : cur\)\);/);
    expect(failure).toMatch(/That photo didn't upload\. Try again\./);
  });
});
