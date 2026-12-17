// ---------------------------------------------------------------------------
// Contact discovery: the screen has to keep the promises the rest of the system
// makes for it.
//
// Three of the invariants below cannot fail a build or a render test, because
// each one is a sentence rather than a behaviour, and a wrong sentence compiles
// exactly as well as a right one:
//
//   - iOS asks for the address book ONCE PER INSTALL. A denial stands until the
//     person walks into Settings. So the explanation has to come before the
//     system dialog, which means nothing outside the button handler may reach
//     the contacts service. A prompt moved into an effect would still pass
//     every other test in this suite and would burn the one ask.
//   - POST /api/friends/find-by-phone deliberately never says WHICH uploaded
//     number produced which person. A UI that showed the contact's own name
//     beside the Flock name would rebuild the enumeration oracle that refusal
//     exists to remove, and it would do it in the render layer where no backend
//     test is looking.
//   - Somebody who has a Flock account and has not opted in to phone discovery
//     is not "not on Flock". The server cannot tell those two apart on purpose,
//     so no copy on this screen is allowed to.
//
// The fourth pins the privacy policy and the settings control to the same
// words, because a policy that names a switch nobody can find under that name
// is not one anybody can act on.
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8');

// The Edit Profile form left App.js on 2026-08-26. It was declared inside
// FlockAppInner's render and mounted as an element, so React rebuilt its type
// on every render and threw away whatever had been typed into it. The phone
// field this suite checks for went with it, so both files are read as one.
// The profile and settings screen (the You tab) left App.js on 2026-08-27 for
// screens/ProfileSettings.js, and the phone-discovery subscreen and its
// settings row went with it, so that file is read into `app` as well.
const app = read('frontend', 'src', 'App.js')
  + read('frontend', 'src', 'components', 'EditProfileForm.js')
  + read('frontend', 'src', 'screens', 'ProfileSettings.js')
  // The card a map pin opens left App.js on 2026-09-13 for
  // components/venue/ConsumerVenueCard.js, carrying the sensor cards and the
  // noise bands this file reads, so it is read into `app` as well. Appended,
  // so every negative assertion below still covers it: a decibel figure must
  // not become sayable by moving one file across.
  + read('frontend', 'src', 'components', 'venue', 'ConsumerVenueCard.js');
// The Add Friends screen, and with it the whole Contacts tab, left App.js for
// screens/AddFriends.js. The handlers behind it did not move, so this file now
// reads two sources: each assertion points at whichever one holds the line it
// is about, and every negative assertion reads BOTH, so nothing this suite used
// to forbid became sayable by moving it one file across.
const screen = read('frontend', 'src', 'screens', 'AddFriends.js');
const both = `${app}\n${screen}`;
const api = read('frontend', 'src', 'services', 'api.js');
const contactsService = read('frontend', 'src', 'services', 'contacts.js');
const privacy = read('frontend', 'src', 'website', 'PrivacyPolicy.js');

// The Contacts tab, on its own. Several assertions below are about what this
// screen may not render, and the rest of the app has legitimate uses of the
// same words on screens that have nothing to do with the address book. It
// runs to the QR code tab, which follows it; the app's tab bar, which used to
// end it, left the screen in the rebuild of 2026-11-23.
const contactsTab = (() => {
  const start = screen.indexOf('{/* TAB: Contacts */}');
  const end = screen.indexOf('{/* TAB: QR code */}', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return screen.slice(start, end);
})();

// Since the same rebuild one row shape draws every person on the screen,
// contacts matches included, so the row and what it offers are read where they
// are declared: personRow and relationActions, up to the invite button.
const personRow = (() => {
  const start = screen.indexOf('const personRow = (');
  const end = screen.indexOf('// INVITE A FRIEND', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return screen.slice(start, end);
})();

describe('the address book is reached through one service, on every platform', () => {
  test('App.js never calls the web Contacts Picker itself', () => {
    // navigator.contacts is the WEB Contacts Picker. It does not exist in
    // WKWebView, and testing for it was exactly what made the iOS answer always
    // "no" while the app shipped a contacts purpose string for a feature with
    // no UI. Matched as calls rather than as the bare name, so the comment in
    // App.js that explains this does not fail its own rule.
    expect(both).not.toMatch(/navigator\.contacts\s*\./);
    expect(both).not.toMatch(/'contacts' in navigator/);
    expect(both).not.toMatch(/ContactsManager/);
  });

  test('the tab is gated on the service, not on a hand-rolled platform check', () => {
    expect(app).toMatch(/from '\.\/services\/contacts'/);
    expect(app).toMatch(/useState\(contactsAvailable\)/);
    // The old helper answered false on native. If it comes back, so does the
    // dead end.
    expect(both).not.toMatch(/contactSyncAvailable/);
  });
});

describe('the permission prompt fires only after the screen that explains it', () => {
  test('syncContacts is called from exactly one place in App.js', () => {
    const calls = both.match(/\bsyncContacts\(/g) || [];
    expect(calls).toHaveLength(1);
  });

  test('that one call sits inside the button handler, not an effect', () => {
    const handler = app.slice(app.indexOf('const handleSyncContacts'));
    const body = handler.slice(0, handler.indexOf('\n  const handleLookupByNumber'));
    // With where the last check stopped in a big book (the cursor), and with
    // nothing else that could reach the address book.
    // It is awaited beside a read of the account's own block list, which reads
    // no address book.
    expect(body).toMatch(/await Promise\.all\(\[syncContacts\(findFriendsByPhone, \{ cursor \}\), blocksRead\]\)/);
    // An unconfirmed address is told before the prompt, not after the book
    // was read and the server refused it.
    expect(body.indexOf("if (emailUnconfirmed) { setVerifyNote(''); setVerifyPrompt('add friends'); return; }"))
      .toBeLessThan(body.indexOf('syncContacts(findFriendsByPhone'));
    expect(body.indexOf("if (emailUnconfirmed) { setVerifyNote(''); setVerifyPrompt('add friends'); return; }"))
      .toBeLessThan(body.indexOf('getBlockedUsers()'));
    expect(body.indexOf("if (emailUnconfirmed) {")).toBeGreaterThan(-1);
    // Both of these are the shapes a prompt-on-mount would take.
    expect(both).not.toMatch(/useEffect\([^)]*handleSyncContacts/);
    expect(both).not.toMatch(/readContactPhoneNumbers/);
  });

  test('a dismissed picker produces no toast, and a denial is not a toast either', () => {
    const handler = app.slice(app.indexOf('const handleSyncContacts'));
    const body = handler.slice(0, handler.indexOf('\n  const handleLookupByNumber'));
    // 'cancelled' returns before anything is shown.
    expect(body).toMatch(/if \(err\?\.code === 'cancelled'\) return;/);
    // 'denied' sets the state the tab renders. A toast cannot tell somebody
    // where the Settings switch is, because it is gone before they look.
    expect(body).toMatch(/if \(err\?\.code === 'denied'\) \{ setContactsDenied\(true\); return; \}/);
    expect(body).toMatch(/if \(err\?\.code === 'unavailable'\)/);
  });

  test('the service still refuses to read the book at module load', () => {
    // Pinned by the executed block at the bottom of this file, which imports
    // the module and asserts the plugin was never touched by the import.
    expect(contactsService).toMatch(/export async function readContactPhoneNumbers\(/);
  });
});

describe('the four states of the Contacts tab', () => {
  test('the pre-prompt says what leaves the phone before anything does', () => {
    expect(screen).toContain('Find friends from your contacts');
    expect(screen).toContain(
      'Flock sends only phone numbers, checks them against people who chose to be findable, and keeps nothing. Names and everything else stay on your phone.'
    );
    // Its one button reads Continue and the card has no exit of its own: the
    // only way forward is the system prompt, and leaving is the screen's
    // ordinary back navigation (App Store Guideline 5.1.1(iv)).
    expect(screen).not.toContain('Check my contacts');
    const card = screen.slice(screen.indexOf('Find friends from your contacts'));
    const cardEnd = card.indexOf('STATE 3');
    const cardSrc = card.slice(0, cardEnd);
    expect(cardSrc).toMatch(/>\s*Continue\s*<\/button>/);
    expect((cardSrc.match(/<button/g) || []).length).toBe(1);
  });

  test('the denied state points at Settings and does not ask again', () => {
    expect(screen).toContain(
      'Flock does not have permission to read your contacts. You can turn it on in Settings, under Flock, or add someone by their number below.'
    );
  });

  test('a match shows the Flock name only, never the contact card it came from', () => {
    // Worded as what the server knows: numbers on profiles are not verified,
    // so a match is someone using that number, not the contact itself. Said
    // once in the band's heading since 2026-11-28, not under every row, and
    // never as "Contacts on Flock".
    expect(contactsTab).toContain('>Using numbers from your contacts</h2>');
    expect(contactsTab).not.toContain('Contacts on Flock');
    expect(contactsTab).toMatch(/matches\.map\(\(user, i\) => personRow\(user, \{/);
    // Scoped to the tab and its row, because trusted contacts (a different
    // feature, on a different screen) legitimately renders a contact_name of
    // its own.
    expect(`${contactsTab}\n${personRow}`).not.toMatch(/contact_name|contactName|matched_number|matchedNumber/);
    // The row is name and photo. Anything else about the person came from the
    // phone, not from the server.
    expect(personRow).toMatch(/\{user\.name\}/);
    expect(personRow).toMatch(/user\.profile_image_url/);
  });

  test('an empty result uses the counts and never claims to have checked everything', () => {
    // "No Flock users found" is a claim about every number on the phone, and a
    // throttled run only looked at some of them.
    expect(both).not.toContain('No Flock users found');
    // Nobody matched is said as what the server knows: only people who turned
    // on being found by their number can be found. "None of them are on Flock"
    // was a false claim about friends who have accounts and the switch off.
    expect(screen).toContain('None of these numbers belong to someone who turned on being found by their number.');
    expect(contactsTab).not.toMatch(/are on Flock yet|is not on Flock yet/);
    // The counts: how far through the book the checks have got, and numbers
    // the server could not read counted apart from numbers not reached, which
    // used to be "try the rest in an hour" for numbers that would never be
    // checked.
    expect(screen).toContain('`Checked ${count(reached)} of ${count(total)}');
    expect(screen).toContain("couldn't be read as");
    expect(screen).not.toContain('Try the rest in an hour');
  });
});

describe('the half that needs no permission', () => {
  test('one typed number is looked up through the same route', () => {
    expect(app).toMatch(/const handleLookupByNumber = useCallback/);
    expect(app).toMatch(/findFriendsByPhone\(\[value\]\)/);
  });

  test('an empty result does not call somebody who opted out "not on Flock"', () => {
    expect(screen).toContain(
      'Nobody on Flock has that number, or they have not turned on being found by it.'
    );
  });

  test('the invite control is never per contact', () => {
    // Three ways in since the rebuild of 2026-11-23, and none is per contact:
    // Invite in the header, on every tab; the button under a search that
    // found nobody (addFriendsInviteOnSearch.test.js renders it), which is the
    // only one a browser without an address book had before the header got
    // one; and the link at the foot of the Contacts tab. What this pins is the
    // thing that matters here: no invite hangs off a person row, and the
    // handler takes no contact, so nothing can tell it which number matched.
    const invites = screen.match(/Invite a friend|<InviteFriendButton /g) || [];
    expect(invites).toHaveLength(3);
    expect(personRow).not.toMatch(/Invite|handleInviteFriend/);
    expect(app).toMatch(/const handleInviteFriend = useCallback\(async \(\) => \{/);
    const calls = both.match(/handleInviteFriend\([^)]*\)/g) || [];
    expect(calls.length).toBeGreaterThan(0);
    calls.forEach((c) => expect(c).toBe('handleInviteFriend()'));
    expect(app).toMatch(/navigator\.share/);
    // Without a share sheet the invite goes to the clipboard, not an sms:
    // link, which a desktop browser has nothing to open with
    // (inviteFriendWithoutShareSheet.test.js runs the handler).
    expect(app).not.toMatch(/sms:&body=/);
  });
});

describe('the switch that makes any of it possible', () => {
  test('the settings control carries the name the privacy policy gives it', () => {
    const NAME = 'Let friends find me by my phone number';
    expect(privacy).toContain(NAME);
    expect(app).toContain(NAME);
  });

  test('the row reads its real state rather than guessing from authUser', () => {
    // GET /api/auth/me does not select phone_discoverable, so a row drawn from
    // authUser would say Off for somebody who is findable.
    expect(api).toMatch(/export async function getUserProfile\(/);
    expect(app).toMatch(/setPhoneDiscoverable\(Boolean\(data\.user\?\.phone_discoverable\)\)/);
    expect(app).toMatch(/phoneDiscoverable === null \? null :/);
  });

  test('the toggle lands where the server put it, not where the tap aimed', () => {
    expect(api).toMatch(/export async function setPhoneDiscovery\(enabled\)/);
    expect(app).toMatch(/setPhoneDiscoverable\(Boolean\(data\.phone_discoverable\)\)/);
  });

  test('the number can actually be added, so the switch is reachable', () => {
    // Signup does not accept a phone. Edit Profile is the only door, and a
    // "add your number in Edit Profile" message pointing at a screen with no
    // phone field would be a dead end.
    expect(api).toMatch(/export async function updateProfile\(\{ name, email, phone,/);
    expect(app).toMatch(/id="profile-phone-input"/);
    expect(app).toMatch(/if \(editPhone\.trim\(\)\) payload\.phone = editPhone\.trim\(\);/);
  });
});

describe('the sensor cards report a band, not a measurement', () => {
  test('no decibel figure reaches a user-facing screen', () => {
    // No microphone in this project has been calibrated against a sound meter,
    // so the reading is a relative index and a dB suffix is a unit the build
    // cannot support. The word band is what it can honestly say.
    expect(both).not.toMatch(/noiseDb\.toFixed/);
    // Any re-added figure, whatever it is formatted from. The prose above and
    // in App.js quotes the old string, so the unit is matched where it would
    // land in output: straight after an interpolation or a quote.
    expect(both).not.toMatch(/[}'"]\s*dB\b/);
    // The bands themselves stay.
    expect(app).toContain("{ text: 'Quiet'");
    expect(app).toContain("{ text: 'Loud'");
  });
});

// ---------------------------------------------------------------------------
// The service itself, executed rather than read.
//
// Everything above this line greps source text, and a grep over this boundary
// is worth less than it looks. Measured 2026-08-26 by hand-mutating
// services/contacts.js one defect at a time and running all 1,666 assertions:
// never firing the iOS prompt, dropping the denial throw, treating iOS 18
// limited access as a refusal, sending every number undeduped, removing the
// batch ceiling and turning a 429 back into a hard failure ALL stayed green.
// The file is the privacy boundary for the address book and it had no
// behavioural test of any kind. These run it against a stand-in plugin.
// ---------------------------------------------------------------------------

const mockPlugin = {
  checkPermissions: jest.fn(),
  requestPermissions: jest.fn(),
  getContacts: jest.fn(),
};
jest.mock('@capacitor-community/contacts', () => ({ Contacts: mockPlugin }));

// eslint-disable-next-line global-require
const service = require('../services/contacts');

const asNative = () => { window.Capacitor = { isNativePlatform: () => true }; };
const asPlainWeb = () => { delete window.Capacitor; };

describe('services/contacts, run against a stand-in address book', () => {
  beforeEach(() => {
    mockPlugin.checkPermissions.mockReset();
    mockPlugin.requestPermissions.mockReset();
    mockPlugin.getContacts.mockReset();
    asNative();
  });
  afterEach(asPlainWeb);

  test('importing the module touches no mockPlugin method', () => {
    // The module-load rule, proven rather than described. `service` was
    // required at the top of this block and nothing has been called since.
    expect(mockPlugin.checkPermissions).not.toHaveBeenCalled();
    expect(mockPlugin.requestPermissions).not.toHaveBeenCalled();
    expect(mockPlugin.getContacts).not.toHaveBeenCalled();
  });

  test('an unasked device is asked, exactly once, and then read', async () => {
    // requestPermissions IS the iOS dialog. A version of this file that only
    // ever checked would leave a fresh install stuck on "denied" forever with
    // the user never having seen a prompt.
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'prompt' });
    mockPlugin.requestPermissions.mockResolvedValue({ contacts: 'granted' });
    mockPlugin.getContacts.mockResolvedValue({ contacts: [{ phones: [{ type: 'mobile', number: '555-000-1111' }] }] });

    const out = await service.readContactPhoneNumbers();
    expect(mockPlugin.requestPermissions).toHaveBeenCalledTimes(1);
    expect(out.permission).toBe('granted');
    expect(out.numbers).toEqual(['555-000-1111']);
  });

  test('an already-granted device is read without a second dialog', async () => {
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'granted' });
    mockPlugin.getContacts.mockResolvedValue({ contacts: [{ phones: [{ type: 'mobile', number: '5550002222' }] }] });

    await service.readContactPhoneNumbers();
    expect(mockPlugin.requestPermissions).not.toHaveBeenCalled();
  });

  test('iOS 18 limited access is a success, not a refusal', async () => {
    // The person chose which contacts the app may see. Throwing here would
    // show them the "go to Settings" dead end after they had just said yes.
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'limited' });
    mockPlugin.getContacts.mockResolvedValue({ contacts: [{ phones: [{ type: 'mobile', number: '5550003333' }] }] });

    const out = await service.readContactPhoneNumbers();
    expect(out.permission).toBe('limited');
    expect(out.numbers).toEqual(['5550003333']);
  });

  test('a refusal throws code denied and never reaches the book', async () => {
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'denied' });
    mockPlugin.getContacts.mockResolvedValue({ contacts: [{ phones: [{ type: 'mobile', number: '5550004444' }] }] });

    await expect(service.readContactPhoneNumbers()).rejects.toMatchObject({ code: 'denied' });
    expect(mockPlugin.getContacts).not.toHaveBeenCalled();
  });

  test('a prompt the person dismisses is a denial, not an unhandled throw', async () => {
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'prompt' });
    mockPlugin.requestPermissions.mockRejectedValue(new Error('user dismissed'));

    await expect(service.readContactPhoneNumbers()).rejects.toMatchObject({ code: 'denied' });
    expect(mockPlugin.getContacts).not.toHaveBeenCalled();
  });

  test('the request asks for phone numbers and nothing else', async () => {
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'granted' });
    mockPlugin.getContacts.mockResolvedValue({ contacts: [] });

    await service.readContactPhoneNumbers();
    const [[arg]] = mockPlugin.getContacts.mock.calls;
    expect(Object.keys(arg.projection).sort()).toEqual(['phones']);
    expect(arg.projection.phones).toBe(true);
  });

  test('two numbers per contact, mobile first, and no card field rides along', async () => {
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'granted' });
    mockPlugin.getContacts.mockResolvedValue({
      contacts: [{
        name: 'Should Not Travel',
        phones: [
          { type: 'fax', number: '5551110000' },
          { type: 'work', number: '5551112222' },
          { type: 'mobile', number: '5551111111' },
          { type: 'home', number: '5551113333' },
        ],
      }],
    });

    const out = await service.readContactPhoneNumbers();
    expect(out.numbers).toEqual(['5551111111', '5551113333']);
    expect(JSON.stringify(out)).not.toMatch(/Should Not Travel/);
  });

  test("a number saved under the iPhone label ranks with mobile, and a fax or pager is never sent", async () => {
    // The plugin calls the iPhone label 'iphone', which used to rank below
    // home, work and custom, so a card with three numbers dropped the one its
    // owner signed up with.
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'granted' });
    mockPlugin.getContacts.mockResolvedValue({
      contacts: [
        { phones: [{ type: 'home', number: '5552220001' }, { type: 'work', number: '5552220002' }, { type: 'iphone', number: '5552220003' }] },
        { phones: [{ type: 'fax_work', number: '5552220004' }, { type: 'pager', number: '5552220005' }] },
      ],
    });
    const out = await service.readContactPhoneNumbers();
    expect(out.numbers).toEqual(['5552220003', '5552220001']);
  });

  test('two numbers that only share their last ten digits are two numbers', async () => {
    // Keyed on the last ten digits, a London number and an American one that
    // happened to end the same way were merged, and one was never checked.
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'granted' });
    mockPlugin.getContacts.mockResolvedValue({
      contacts: [
        { phones: [{ type: 'mobile', number: '+44 7911 123456' }] },
        { phones: [{ type: 'mobile', number: '(791) 112-3456' }] },
      ],
    });
    const out = await service.readContactPhoneNumbers();
    expect(out.numbers).toHaveLength(2);
  });

  test('a plugin that cannot be reached is unavailable, not a refusal', async () => {
    // A refusal sends somebody to a Settings switch; a broken plugin is not
    // something that switch can fix.
    mockPlugin.checkPermissions.mockRejectedValue(new Error('plugin not implemented'));
    await expect(service.readContactPhoneNumbers()).rejects.toMatchObject({ code: 'unavailable' });
    expect(mockPlugin.requestPermissions).not.toHaveBeenCalled();
  });

  test('the same number in three punctuations leaves the phone once', async () => {
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'granted' });
    mockPlugin.getContacts.mockResolvedValue({
      contacts: [
        { phones: [{ type: 'mobile', number: '(555) 111-2222' }] },
        { phones: [{ type: 'mobile', number: '555-111-2222' }] },
        { phones: [{ type: 'mobile', number: '+1 5551112222' }] },
        { phones: [{ type: 'mobile', number: '5559998888' }] },
      ],
    });

    const out = await service.readContactPhoneNumbers();
    expect(out.numbers).toHaveLength(2);
    expect(out.contactCount).toBe(4);
  });

  test('a desktop browser with no picker says so instead of throwing something else', async () => {
    asPlainWeb();
    await expect(service.readContactPhoneNumbers()).rejects.toMatchObject({ code: 'unavailable' });
  });
});

describe('syncContacts stops where the server said it would', () => {
  const book = (n) => ({
    contacts: Array.from({ length: n }, (_, i) => ({
      phones: [{ type: 'mobile', number: `555${String(1000000 + i)}` }],
    })),
  });

  beforeEach(() => {
    mockPlugin.checkPermissions.mockReset();
    mockPlugin.requestPermissions.mockReset();
    mockPlugin.getContacts.mockReset();
    asNative();
    mockPlugin.checkPermissions.mockResolvedValue({ contacts: 'granted' });
  });
  afterEach(asPlainWeb);

  test('a book bigger than the allowance is chunked and CAPPED, not sent whole', async () => {
    // Without the cap the fourth batch is a 429 the user pays for, and on a
    // large address book it is several of them.
    mockPlugin.getContacts.mockResolvedValue(book(service.CONTACT_BATCH_SIZE * 5));
    const lookup = jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE });

    const out = await service.syncContacts(lookup);
    expect(lookup).toHaveBeenCalledTimes(service.MAX_BATCHES);
    lookup.mock.calls.forEach(([batch]) => expect(batch.length).toBeLessThanOrEqual(service.CONTACT_BATCH_SIZE));
    // And it must SAY it did not look at everything, or the empty state lies:
    // the numbers not reached are counted, and the next run knows where to
    // start. A book bigger than one run is not a spent allowance, so it is
    // not called throttled (that is a 429, with a time to come back).
    expect(out.total).toBe(service.CONTACT_BATCH_SIZE * 5);
    expect(out.sent).toBe(service.CONTACT_BATCH_SIZE * service.MAX_BATCHES);
    expect(out.notReached).toBe(service.CONTACT_BATCH_SIZE * 2);
    expect(out.nextBatch).toBe(service.MAX_BATCHES);
    expect(out.throttled).toBe(false);
  });

  test('the next run carries on where the last one stopped, so a big book is checked in full', async () => {
    // Every run used to send the first 600 numbers again, so the rest of a
    // book of 1,000 was never checked however long anybody waited.
    mockPlugin.getContacts.mockResolvedValue(book(service.CONTACT_BATCH_SIZE * 5));
    const first = jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE });
    const one = await service.syncContacts(first);

    const second = jest.fn().mockResolvedValue({ users: [{ id: 9, name: 'Tobias' }], checked: service.CONTACT_BATCH_SIZE });
    const two = await service.syncContacts(second, { cursor: { nextBatch: one.nextBatch, total: one.total, book: one.book } });
    expect(two.startBatch).toBe(service.MAX_BATCHES);
    expect(second).toHaveBeenCalledTimes(2);
    // Not one number the first run sent goes out again.
    const sentFirst = new Set(first.mock.calls.flatMap(([batch]) => batch));
    second.mock.calls.flatMap(([batch]) => batch).forEach((n) => expect(sentFirst.has(n)).toBe(false));
    expect(two.notReached).toBe(0);
    expect(two.nextBatch).toBeNull();
    expect(two.users).toEqual([{ id: 9, name: 'Tobias' }]);

    // A book that changed size since is a different book, and starts over.
    mockPlugin.getContacts.mockResolvedValue(book(service.CONTACT_BATCH_SIZE * 4));
    const third = jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE });
    const three = await service.syncContacts(third, { cursor: { nextBatch: 3, total: service.CONTACT_BATCH_SIZE * 5, book: one.book } });
    expect(three.startBatch).toBe(0);
  });

  test('a book the same size but not the same book starts over, so a number put in its place is checked', async () => {
    // One number replaced by another the same run sorted before the cursor:
    // carried on by size, no run of the pass would ever have sent it, and the
    // pass ended saying nothing was left.
    const size = service.CONTACT_BATCH_SIZE * 5;
    mockPlugin.getContacts.mockResolvedValue(book(size));
    const one = await service.syncContacts(jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE }));
    expect(typeof one.book).toBe('string');
    expect(one.book).not.toMatch(/\d{7}/);

    // The same book again: carried on.
    const same = await service.syncContacts(jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE }), { cursor: { nextBatch: one.nextBatch, total: one.total, book: one.book } });
    expect(same.startBatch).toBe(service.MAX_BATCHES);
    expect(same.book).toBe(one.book);

    const changed = book(size);
    changed.contacts[size - 1] = { phones: [{ type: 'mobile', number: '5550000001' }] };
    mockPlugin.getContacts.mockResolvedValue(changed);
    const lookup = jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE });
    const again = await service.syncContacts(lookup, { cursor: { nextBatch: one.nextBatch, total: one.total, book: one.book } });
    expect(again.total).toBe(size);
    expect(again.book).not.toBe(one.book);
    expect(again.startBatch).toBe(0);
    expect(lookup.mock.calls[0][0]).toContain('5550000001');

    // A cursor with no print at all is a fresh pass too.
    const bare = await service.syncContacts(jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE }), { cursor: { nextBatch: 3, total: size } });
    expect(bare.startBatch).toBe(0);
  });

  test('a number given its + since the last run makes the book another book, so the corrected number is checked', async () => {
    // The same digits sort to the same place, and the server reads them apart:
    // without its + a foreign number is unreadable, with it a number somebody
    // can be found on.
    const size = service.CONTACT_BATCH_SIZE * 5;
    const before = book(size);
    before.contacts[0] = { phones: [{ type: 'mobile', number: '442079460018' }] };
    mockPlugin.getContacts.mockResolvedValue(before);
    const one = await service.syncContacts(jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE - 1 }));

    const after = book(size);
    after.contacts[0] = { phones: [{ type: 'mobile', number: '+442079460018' }] };
    mockPlugin.getContacts.mockResolvedValue(after);
    const lookup = jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE });
    const again = await service.syncContacts(lookup, { cursor: { nextBatch: one.nextBatch, total: one.total, book: one.book } });
    // A pass from the top, which reaches the corrected number in its turn.
    expect(again.book).not.toBe(one.book);
    expect(again.startBatch).toBe(0);
  });

  test('a number given its 1 since the last run makes the book another book: +20 is Egypt, +1 202 is Washington', async () => {
    const size = service.CONTACT_BATCH_SIZE * 5;
    const before = book(size);
    before.contacts[0] = { phones: [{ type: 'mobile', number: '+2025550101' }] };
    mockPlugin.getContacts.mockResolvedValue(before);
    const one = await service.syncContacts(jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE }));

    const after = book(size);
    after.contacts[0] = { phones: [{ type: 'mobile', number: '+12025550101' }] };
    mockPlugin.getContacts.mockResolvedValue(after);
    const lookup = jest.fn().mockResolvedValue({ users: [], checked: service.CONTACT_BATCH_SIZE });
    const again = await service.syncContacts(lookup, { cursor: { nextBatch: one.nextBatch, total: one.total, book: one.book } });
    expect(again.book).not.toBe(one.book);
    expect(again.startBatch).toBe(0);
    expect(lookup.mock.calls.flatMap(([batch]) => batch)).toContain('+12025550101');
  });

  test('one number is sent once however it was written, and two numbers the server reads apart are both sent', async () => {
    mockPlugin.getContacts.mockResolvedValue({ contacts: [
      { phones: [{ type: 'mobile', number: '(202) 555-0101' }] },
      { phones: [{ type: 'mobile', number: '+1 202 555 0101' }] },
      { phones: [{ type: 'mobile', number: '1-202-555-0101' }] },
      { phones: [{ type: 'mobile', number: '+2025550101' }] },
      { phones: [{ type: 'mobile', number: '011 44 20 7946 0958' }] },
      { phones: [{ type: 'mobile', number: '+44 20 7946 0958' }] },
    ] });
    const lookup = jest.fn().mockResolvedValue({ users: [], checked: 3 });
    const out = await service.syncContacts(lookup);
    const sent = lookup.mock.calls.flatMap(([batch]) => batch);
    expect(sent).toHaveLength(3);
    expect(sent).toEqual(expect.arrayContaining(['(202) 555-0101', '+2025550101', '011 44 20 7946 0958']));
    expect(out.sent).toBe(3);
  });

  test('numbers the server could not read are counted apart from numbers not reached', async () => {
    // A number saved without its area code, or a foreign one without + and its
    // country code, used to read as "not checked yet, try the rest in an hour"
    // for ever.
    mockPlugin.getContacts.mockResolvedValue(book(10));
    const lookup = jest.fn().mockResolvedValue({ users: [], checked: 7 });
    const out = await service.syncContacts(lookup);
    expect(out.sent).toBe(10);
    expect(out.checked).toBe(7);
    expect(out.unreadable).toBe(3);
    expect(out.notReached).toBe(0);
    expect(out.throttled).toBe(false);
  });

  test('a 429 says when the next run can go, from the server when it says', async () => {
    mockPlugin.getContacts.mockResolvedValue(book(10));
    const said = Object.assign(new Error('slow down'), { status: 429, data: { retryAfterSeconds: 600 } });
    const before = Date.now();
    const out = await service.syncContacts(jest.fn().mockRejectedValue(said));
    expect(out.throttled).toBe(true);
    expect(out.answered).toBe(0);
    const at = Date.parse(out.retryAt);
    expect(at).toBeGreaterThanOrEqual(before + 600000);
    expect(at).toBeLessThan(before + 600000 + 5000);
    // A server that does not say is read as the hour the allowance counts.
    const silent = await service.syncContacts(jest.fn().mockRejectedValue(Object.assign(new Error('x'), { status: 429 })));
    expect(Date.parse(silent.retryAt) - Date.now()).toBeGreaterThan(3500 * 1000);
  });

  test('a failure after earlier batches answered keeps what they found', async () => {
    mockPlugin.getContacts.mockResolvedValue(book(service.CONTACT_BATCH_SIZE * 2));
    const lookup = jest.fn()
      .mockResolvedValueOnce({ users: [{ id: 4, name: 'Ali' }], checked: service.CONTACT_BATCH_SIZE })
      .mockRejectedValueOnce(Object.assign(new Error('nope'), { status: 500 }));
    const out = await service.syncContacts(lookup);
    expect(out.failed).toBe(true);
    expect(out.users).toEqual([{ id: 4, name: 'Ali' }]);
    // The next run starts at the batch that failed.
    expect(out.nextBatch).toBe(1);
  });

  test('a whole book that fits reports throttled false', async () => {
    mockPlugin.getContacts.mockResolvedValue(book(10));
    const lookup = jest.fn().mockResolvedValue({ users: [], checked: 10 });

    const out = await service.syncContacts(lookup);
    expect(out.throttled).toBe(false);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  test('a 429 mid-run keeps what the earlier batches found', async () => {
    mockPlugin.getContacts.mockResolvedValue(book(service.CONTACT_BATCH_SIZE * 3));
    const rate = Object.assign(new Error('slow down'), { status: 429 });
    const lookup = jest.fn()
      .mockResolvedValueOnce({ users: [{ id: 7, name: 'Sam' }], checked: service.CONTACT_BATCH_SIZE })
      .mockRejectedValueOnce(rate);

    const out = await service.syncContacts(lookup);
    expect(out.users).toEqual([{ id: 7, name: 'Sam' }]);
    expect(out.throttled).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  test('any other lookup failure is the caller problem it is, not a silent empty list', async () => {
    mockPlugin.getContacts.mockResolvedValue(book(5));
    const lookup = jest.fn().mockRejectedValue(Object.assign(new Error('nope'), { status: 500 }));

    await expect(service.syncContacts(lookup)).rejects.toMatchObject({ status: 500 });
  });

  test('the same person found in two batches is one row', async () => {
    mockPlugin.getContacts.mockResolvedValue(book(service.CONTACT_BATCH_SIZE * 2));
    const lookup = jest.fn().mockResolvedValue({ users: [{ id: 4, name: 'Ali' }], checked: 1 });

    const out = await service.syncContacts(lookup);
    expect(out.users).toEqual([{ id: 4, name: 'Ali' }]);
  });
});

// ---------------------------------------------------------------------------
// The web Contacts Picker path, which the last pass left open on purpose.
//
// TEST-EFFECTIVENESS-FRONTEND.md: "the web Contacts Picker path
// (`navigator.contacts.select`) is untested; reading a dismissed picker as a
// denial still passes. It is the desktop-browser path, not the launch
// platform, which is why it is last."
//
// It is last, and it is also small, and the defect it hides is the one the
// native path was fixed for. The Picker API REJECTS when the person closes it
// without choosing anybody, and what it rejects with is a TypeError. Read that
// as a refusal and the screen shows the permission-denied state to a user who
// did not deny anything: on the web there is no permission to deny, because the
// browser asks fresh every time the picker opens, so the state is unreachable
// and unrecoverable in the same breath. `readContactPhoneNumbers` throws with a
// `code`, and 'cancelled' versus 'denied' is the whole distinction.
//
// This runs on a plain-web window with a stand-in picker, so it exercises the
// branch `contactsMode()` selects, not a mock of it.
// ---------------------------------------------------------------------------
describe('the browser Contacts Picker', () => {
  const asPickerWeb = (select) => {
    delete window.Capacitor;
    window.ContactsManager = function ContactsManager() {};
    Object.defineProperty(window.navigator, 'contacts', {
      value: { select },
      configurable: true,
    });
  };

  afterEach(() => {
    delete window.ContactsManager;
    if ('contacts' in window.navigator) delete window.navigator.contacts;
  });

  test('a browser with the picker is the web mode, and asks the plugin nothing', async () => {
    asPickerWeb(jest.fn());
    expect(service.contactsMode()).toBe('web');
    // The browser asks every time the picker opens, so there is no stored
    // state to read and nothing to ask the native plugin about. A mode that
    // reported anything other than 'prompt' here would render the Contacts tab
    // in a state the person cannot act on.
    await expect(service.contactsPermissionState()).resolves.toBe('prompt');
    expect(mockPlugin.checkPermissions).not.toHaveBeenCalled();
  });

  test('a dismissed picker is a cancellation, not a refusal', async () => {
    // THE defect this block exists for. The Picker API rejects with a
    // TypeError when the sheet is closed with nothing picked.
    asPickerWeb(jest.fn().mockRejectedValue(new TypeError('user cancelled')));
    await expect(service.readContactPhoneNumbers()).rejects.toMatchObject({ code: 'cancelled' });
  });

  test('picking nobody and pressing done is a cancellation too', async () => {
    // The other way to choose nothing: the picker resolves with an empty list.
    asPickerWeb(jest.fn().mockResolvedValue([]));
    await expect(service.readContactPhoneNumbers()).rejects.toMatchObject({ code: 'cancelled' });
  });

  test('a picker that fails for any other reason is NOT reported as a cancellation', async () => {
    // And the half that keeps "always cancelled" from passing the two above.
    // A SecurityError is a real refusal by the browser and the screen must be
    // allowed to say so.
    const denied = new Error('blocked by permissions policy');
    denied.name = 'SecurityError';
    asPickerWeb(jest.fn().mockRejectedValue(denied));
    await expect(service.readContactPhoneNumbers()).rejects.toMatchObject({ code: 'denied' });
  });

  test('the projection is the request: tel and nothing else', async () => {
    // Same rule the native path is held to. Asking for names or emails here
    // would collect them, and nothing in the feature needs either.
    const select = jest.fn().mockResolvedValue([{ tel: ['555-000-1111'] }]);
    asPickerWeb(select);

    const out = await service.readContactPhoneNumbers();
    expect(select).toHaveBeenCalledWith(['tel'], { multiple: true });
    expect(out.numbers).toEqual(['555-000-1111']);
    expect(out.contactCount).toBe(1);
    expect(out.permission).toBe('granted');
  });

  test('a card with six numbers on it contributes two', async () => {
    // The same ceiling the native path applies. A work address book of cards
    // carrying six numbers each is six times the payload for no extra match.
    asPickerWeb(jest.fn().mockResolvedValue([
      {
        tel: [
          '555-000-0001', '555-000-0002', '555-000-0003',
          '555-000-0004', '555-000-0005', '555-000-0006',
        ],
      },
    ]));
    const out = await service.readContactPhoneNumbers();
    expect(out.numbers).toEqual(['555-000-0001', '555-000-0002']);
  });

  test('a number too short to dial is dropped rather than sent', async () => {
    // dedupe() keys on the last ten digits and discards anything shorter, so a
    // stored extension or a short code never reaches the lookup endpoint. The
    // native path relies on the same line; this is the web path proving it.
    asPickerWeb(jest.fn().mockResolvedValue([{ tel: ['611'] }, { tel: ['555-000-4444'] }]));
    const out = await service.readContactPhoneNumbers();
    expect(out.numbers).toEqual(['555-000-4444']);
  });

  test('the same number on two cards leaves the browser once', async () => {
    // Deduping happens before anything is sent, and every number removed here
    // is one that never leaves the machine.
    asPickerWeb(jest.fn().mockResolvedValue([
      { tel: ['(555) 000-1111'] },
      { tel: ['555.000.1111'] },
      { tel: ['555-000-2222'] },
    ]));
    const out = await service.readContactPhoneNumbers();
    expect(out.numbers).toHaveLength(2);
    expect(out.contactCount).toBe(3);
  });

  test('a card with no numbers on it is skipped rather than crashing the sheet', async () => {
    asPickerWeb(jest.fn().mockResolvedValue([{}, { tel: ['555-000-3333'] }]));
    const out = await service.readContactPhoneNumbers();
    expect(out.numbers).toEqual(['555-000-3333']);
  });
});
