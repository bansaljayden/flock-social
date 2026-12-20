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
  const votes = () => region(APP, 'const updateFlockVotes = useCallback', 'const updateFlockVenue = useCallback');

  test('the tallies on screen are captured before the optimistic write', () => {
    const fn = votes();
    const captured = fn.indexOf('flocksRef.current.find');
    const optimistic = fn.indexOf('setFlocks(prev => prev.map(f => f.id === flockId ? { ...f, votes: optimistic }');
    expect(captured).toBeGreaterThan(-1);
    expect(optimistic).toBeGreaterThan(captured);
  });

  test('a refusal puts them back', () => {
    // To the last tally the server answered with, which for a lone tap is the
    // one captured above (voteTapsInOrder.test.js has the quick-taps cases).
    expect(votes()).toMatch(/if \(line\.open === 0\) line\.base = previousVotes;/);
    expect(votes()).toMatch(/const back = line\.base;\s*if \(back\) setFlocks\(prev => prev\.map\(f => f\.id === flockId \? \{ \.\.\.f, votes: back \} : f\)\)/);
  });

  test('and says so, naming the action, as an error toast', () => {
    const fn = votes();
    expect(fn).toMatch(/showToast\(.*'error'\)/);
    expect(fn).toMatch(/Your vote didn't save\./);
    expect(fn).toMatch(/Clearing your vote didn't save\./);
    // A dead session has already announced itself through api.js's own toast.
    expect(fn).toMatch(/err\?\.sessionExpired/);
  });

  test('nothing in it swallows the failure any more', () => {
    expect(votes()).not.toMatch(/\.catch\(\(\) => \{\}\)/);
  });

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
    // eslint-disable-next-line no-new-func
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

  test('and says so, naming the action, as an error toast', () => {
    const fn = dmVotes();
    expect(fn).toMatch(/showToast\(.*'error'\)/);
    expect(fn).toMatch(/You're not connected right now\./);
    expect(APP).toMatch(/Your vote didn't save\./);
    expect(APP).toMatch(/Clearing your vote didn't save\./);
  });

  test('all three vote buttons go through the one reconciled path', () => {
    // A fourth added later that calls the raw emit would put the defect straight back, so
    // the raw emit has exactly one caller on this screen.
    expect(APP).toMatch(/const commitDmVote = \(venueName, venueId, previousVotes, lead\) => \{/);
    const commits = APP.match(/commitDmVote\(/g) || [];
    expect(commits.length).toBe(3);
    // And the raw emit is called from exactly one place, inside commitDmVote.
    const raw = APP.match(/dmVoteVenue\(selectedDmId,/g) || [];
    expect(raw.length).toBe(1);
  });

  test('each caller captures the tally before its optimistic write', () => {
    const captures = APP.match(/const previousVotes = dmVenueVotes;/g) || [];
    expect(captures.length).toBe(3);
  });
});


describe('a calendar event that did not save', () => {
  const cal = () => region(APP, 'const addEventToCalendar = useCallback', 'const addMessageToFlock');

  test('the optimistic row is taken back off the calendar', () => {
    expect(cal()).toMatch(/setCalendarEvents\(prev => prev\.filter\(e => e\.id !== tempId\)\)/);
  });

  test('and the user is told, in words naming the calendar', () => {
    const fn = cal();
    expect(fn).toMatch(/That didn't get added to your calendar\./);
    expect(fn).toMatch(/showToast\(.*'error'\)/);
  });

  test('the comment that stated the lie survives only as a tombstone', () => {
    const hits = APP_SRC
      .split('\n')
      .filter((line) => line.includes('keep the optimistic local copy for this session'));
    expect(hits).toHaveLength(1);
    expect(hits[0].trim().startsWith('//')).toBe(true);
    expect(cal()).not.toMatch(/\.catch\(\(\) => \{\}\)/);
  });
});


describe('a calendar event that did not delete', () => {
  const del = () => region(APP, 'const deleteSavedCalendarEvent = useCallback', 'const addEventToCalendar = useCallback');
  const remove = () => region(APP, 'const removeCalendarEvent = useCallback', 'const addMessageToFlock');

  test('the row goes back on the calendar when the delete is refused', () => {
    expect(del()).toMatch(/setCalendarEvents\(prev => \(prev\.some\(e => e\.id === row\.id\) \? prev : \[\.\.\.prev, row\]\)\)/);
  });

  test('and the user is told, in words naming the calendar', () => {
    const fn = del();
    expect(fn).toMatch(/That didn't get removed from your calendar\./);
    expect(fn).toMatch(/showToast\(.*'error'\)/);
    // A dead session has already announced itself through api.js's own toast.
    expect(fn).toMatch(/err\?\.sessionExpired/);
  });

  test('the button no longer carries its own write', () => {
    // The whole reason this one hid: the call site was a JSX attribute, so
    // every region in this file stepped over it. It is a named handler now.
    expect(APP).toMatch(/onClick=\{\(\) => removeCalendarEvent\(event\)\}/);
    expect(APP).not.toMatch(/deleteCalendarEvent\(event\.id\)\.catch\(\(\) => \{\}\)/);
  });

  test('nothing on either path swallows the failure', () => {
    expect(del()).not.toMatch(/\.catch\(\(\) => \{\}\)/);
    expect(remove()).not.toMatch(/\.catch\(\(\) => \{\}\)/);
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


describe('a calendar event whose change did not save', () => {
  const save = () => region(APP, 'const saveCalendarEvent = useCallback', 'const addMessageToFlock');
  const failed = () => { const fn = save(); return fn.slice(fn.indexOf('}).catch((err) => {')); };

  test('the user is told, and the form stays open with what they typed', () => {
    expect(failed()).toMatch(/That change didn't save\./);
    expect(failed()).toMatch(/showToast\(.*'error'\)/);
    expect(failed()).toMatch(/err\?\.sessionExpired/);
    expect(failed().match(/close\(\);/g)).toHaveLength(1);
  });

  test('an event already gone leaves the list and closes its form', () => {
    expect(failed()).toMatch(/if \(err\?\.status === 404\) \{\s+setCalendarEvents\(prev => prev\.filter\(e => e\.id !== event\.id\)\);\s+close\(\);/);
  });

  test('the form that closes is the one that was saved, not one opened since', () => {
    expect(save()).toMatch(/if \(calendarEditRef\.current\?\.id === event\.id\) closeEventForm\(\);/);
  });
});


describe('the friend request that goes with a first message', () => {
  // It went on the tap that opened the chat until 2026-12-16, and its refusal
  // was dropped. Now it carries the message (sendWithRequest.test.js runs it).
  const open = () => region(APP, 'const startNewDmWithUser = useCallback', 'const selectedDm =');
  const send = () => region(APP, 'const sendWithRequest = useCallback', 'const transmitDm = useCallback');

  test('opening a chat sends nobody a request', () => {
    expect(open()).not.toMatch(/sendFriendRequest\(/);
  });

  test('a refusal is reported, and the bubble says it did not send', () => {
    expect(send()).toMatch(/\} catch \(err\) \{\s*mark\(failed\);/);
    expect(send()).toMatch(/showToast\(userMessage\(err, "That message didn't send\. Tap it to retry\."\), 'error'\);/);
  });
});


describe('the venue card posted when a flock is created', () => {
  const card = () => region(APP, 'const venueCardTempId', 'const invitedNames');

  test('it goes out as a pending message, not a settled one', () => {
    expect(card()).toMatch(/pending: true/);
  });

  test('a stored card settles and adopts the id the server issued', () => {
    const fn = card();
    expect(fn).toMatch(/isServerId\(savedId\)/);
    expect(fn).toMatch(/pending: false/);
  });

  test('a refused card is marked failed, which is what draws tap to retry', () => {
    const fn = card();
    expect(fn).toMatch(/failed: true/);
    expect(fn).toMatch(/showToast\(.*'error'\)/);
    expect(fn).toMatch(/The flock is created, but the venue card didn't reach the chat\./);
    expect(fn).not.toMatch(/\.catch\(\(\) => \{\}\)/);
  });

  test('retryFailedMessage can actually resend a venue card', () => {
    // The affordance the failed flag turns on is only worth turning on if the
    // retry carries venue_data. It does, and this is what says so.
    const retry = region(APP, 'const retryFailedMessage = useCallback', 'const sendChatMessage');
    expect(retry).toMatch(/venue_data: failedMsg\.venue_data \|\| null/);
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

  test('and the user is told, in the same shape as the button beside it', () => {
    const fn = avatar();
    expect(fn).toMatch(/That avatar didn't save\. Try again\./);
    expect(fn).toMatch(/showToast\(.*'error'\)/);
    // A dead session has already announced itself through api.js's own toast.
    expect(fn).toMatch(/err\?\.sessionExpired/);
  });

  test('success is claimed only after the write came back', () => {
    const fn = avatar();
    // Inside the one-at-a-time picture queue (changePicture), and held to the
    // account that asked.
    const awaited = fn.indexOf('await saveProfileImageUrl(url, { account });');
    const claimed = fn.indexOf("showToast('Profile picture updated.', 'success')");
    expect(awaited).toBeGreaterThan(-1);
    expect(claimed).toBeGreaterThan(awaited);
  });

  test('the console is no longer the only place the failure lands', () => {
    // console.error stays. It is the stack trace, not the user-facing answer,
    // and the photo-upload branch keeps its own for the same reason.
    const fn = avatar();
    expect(fn).toMatch(/console\.error\('Avatar save failed:', err\);/);
    expect(fn.slice(fn.indexOf('catch (err)'))).toMatch(/showToast/);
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

  test('the failure says so, offers the retry, and is announced', () => {
    const card = region(APP, '{!safetyLoading && trustedContactsError && (', 'Try again');
    expect(card).toMatch(/role="alert"/);
    expect(card).toMatch(/\{trustedContactsError\}/);
    expect(APP).toMatch(/onClick=\{loadTrustedContacts\}/);
  });

  test('the count is only printed once the list is known', () => {
    expect(APP).toMatch(/Trusted contacts\{trustedContactsLoaded \? ` \(\$\{trustedContacts\.length\}\)` : ''\}/);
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

  test('the sheet is still handed the same count prop it was extracted with', () => {
    // sosEmergencyRebuild pins this line as well. Both suites want it verbatim.
    expect(APP).toMatch(/contactCount=\{trustedContacts\.length\}/);
  });
});

describe('venue reviews', () => {
  test('the list is null until a read lands', () => {
    expect(APP).toMatch(/const \[venueDetailReviews, setVenueDetailReviews\] = useState\(null\)/);
  });

  test('"Be the first" is only said about a venue the server answered for', () => {
    const list = region(APP, '{venueDetailReviews && venueDetailReviews.length > 0 ?', 'Get directions');
    expect(list).toMatch(/venueDetailReviewsError \?/);
    expect(list).toMatch(/role="alert"/);
    expect(list).toMatch(/No reviews yet\. Be the first!/);
    // The empty line sits behind BOTH the error branch and the not-yet-loaded
    // branch, which is the whole point of the ordering.
    expect(list.indexOf('venueDetailReviewsError ?')).toBeLessThan(list.indexOf('No reviews yet'));
    expect(list.indexOf('!venueDetailReviews ?')).toBeLessThan(list.indexOf('No reviews yet'));
  });

  test('the count is only printed once the reviews are known', () => {
    // The server total, when known, else the page length.
    expect(APP).toMatch(/Flock reviews\{venueDetailReviews \? ` \(\$\{venueDetailReviewTotal \?\? venueDetailReviews\.length\}\)` : ''\}/);
  });

  test('the retry runs the same read the screen does', () => {
    expect(APP).toMatch(/onClick=\{\(\) => loadVenueDetailReviews\(venueDetailPlaceId\)\}/);
  });
});

describe('the venue votes in a direct message', () => {
  test('a failed read is recorded and the stale conversation is cleared', () => {
    const load = region(APP, 'const loadDmVenueVotes = useCallback', '}, []);');
    expect(load).toMatch(/setDmVenueVotes\(\[\]\)/);
    expect(load).toMatch(/setDmVenueVotesError\(/);
    expect(load).not.toMatch(/\.catch\(\(\) => \{\}\)/);
  });

  test('"No votes yet" is not said about a chat nobody could read', () => {
    expect(APP).toMatch(/\{dmVenueVotesError && \(/);
    expect(APP).toMatch(/\) : !dmVenueVotesError && \(/);
    expect(APP).toMatch(/onClick=\{\(\) => loadDmVenueVotes\(selectedDmId\)\}/);
  });

  test('the tally of other people is only printed when it was measured', () => {
    expect(APP).toMatch(/\{!dmVenueVotesError && \(/);
  });

  test('a live vote arriving clears the failure it answers', () => {
    const live = region(APP, 'const unsub = onDmNewVote(', 'return unsub;');
    expect(live).toMatch(/setDmVenueVotesError\(''\)/);
  });
});

describe('the events screen', () => {
  test('every read goes through one function with three answers', () => {
    const fetcher = region(APP, 'const fetchFeaturedEvents = useCallback', '}, [userInterests]);');
    expect(fetcher).toMatch(/setFeaturedEventsLoading\(true\)/);
    expect(fetcher).toMatch(/setFeaturedEventsError\(''\)/);
    expect(fetcher).toMatch(/setFeaturedEvents\(null\)/);
    // Through userMessage: api.js's words when it wrote them for people, the
    // screen's own otherwise.
    expect(fetcher).toMatch(/setFeaturedEventsError\(userMessage\(err, "Events aren't loading right now\."\)\)/);
  });

  test('no call site fetches events around it any more', () => {
    // The imports name the functions without calling them, so they do not match.
    expect(APP.match(/getFeaturedEvents\(/g)).toHaveLength(1);
    expect(APP.match(/searchEvents\(/g)).toHaveLength(1);
  });

  test('"No events found nearby" waits for a read that landed', () => {
    expect(APP).toMatch(/\{!featuredEventsLoading && !featuredEventsError && featuredEvents && featuredEvents\.length === 0 && \(/);
    expect(APP).toMatch(/\{!featuredEventsLoading && featuredEventsError && \(/);
  });

  test('a failure keeps the retry on the screen it failed on', () => {
    expect(APP).toMatch(/fetchFeaturedEvents\(`\$\{userLocation\.lat\},\$\{userLocation\.lng\}`, eventsSearchQuery\)/);
  });
});


describe('what was left silent, and why it is safe', () => {
  test('the promotions section makes no claim when it has nothing', () => {
    expect(APP).toMatch(/\{venueDetailPromos\.length > 0 && \(/);
    expect(APP).not.toMatch(/No deals/);
    expect(APP).not.toMatch(/No promotions/);
  });

  test('the Tonight control prints no sentence about the pulse it failed to read', () => {
    const PULSE = require('fs').readFileSync(require('path').join(__dirname, '..', 'components', 'nest', 'NestPulse.js'), 'utf8');
    const pulse = region(PULSE, "{ key: 'down', label: 'Down',", 'aria-pressed={on}');
    expect(pulse).toMatch(/const on = active === opt\.key;/);
    expect(APP).toContain('active={livePulse(myPulse)?.status || null}');
    expect(PULSE).not.toMatch(/You have no status set/);
    expect(APP).not.toMatch(/You have no status set/);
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
