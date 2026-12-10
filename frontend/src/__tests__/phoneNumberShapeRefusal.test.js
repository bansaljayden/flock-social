/**
 * "Let friends find me by my phone number" with a number on file that the
 * server cannot match.
 *
 * Edit Profile accepts a number with no area code, or another country's
 * national form, and the switch then refuses it (PUT /api/users/phone-discovery
 * answers 400). Two things went wrong after that refusal:
 *
 *   - Settings said "There is no phone number on your account yet", which was
 *     untrue: there was one, in a shape that cannot be matched.
 *   - Add Friends' card showed the toast and nothing else, so the only thing
 *     left to do was tap the switch again and be refused again.
 *
 * The Add Friends half is rendered in addFriendsScreen.test.js ('Fix your
 * number'); the Settings half and the wiring between them are pinned here.
 */
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

describe('a phone number the discovery switch refused', () => {
  test('Settings says what is wrong with a number on file, and keeps the old sentence for none', () => {
    const src = read('screens/ProfileSettings.js');
    const start = src.indexOf("profileScreen === 'phonediscovery'");
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, src.indexOf("profileScreen === 'invites'", start));
    expect(block).toContain('{profilePhone');
    expect(block).toContain("'The number on your account needs its area code, or a + and country code, before it can be matched.'");
    expect(block).toContain('There is no phone number on your account yet.');
    expect(block.indexOf('needs its area code')).toBeLessThan(block.indexOf('There is no phone number'));
  });

  test('App hands the refusal to Add Friends', () => {
    const app = read('App.js');
    expect(app).toMatch(/phoneDiscoverable,\r?\n\s+phoneDiscoveryNeedsNumber,\r?\n\s+phoneLookupError,/);
    expect(app).toContain('setPhoneDiscoveryNeedsNumber(err?.status === 400);');
  });

  test('a new number on file clears the refusal, so the fix button does not outlive the fix', () => {
    const app = read('App.js');
    const decl = app.indexOf('const [phoneDiscoveryNeedsNumber, setPhoneDiscoveryNeedsNumber] = useState(false);');
    const clear = app.indexOf('useEffect(() => { setPhoneDiscoveryNeedsNumber(false); }, [profilePhone]);');
    expect(decl).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(decl);
  });
});
