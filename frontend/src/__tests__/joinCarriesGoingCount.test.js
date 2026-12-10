/**
 * SOMEBODY JOINED: THE CARD SETS ITS COUNT FROM THE SERVER'S, IT DOES NOT ADD ONE.
 *
 * A person who answered a plan's invite link as a guest and then joined with
 * their account is one person. The server retires the guest answer, announces
 * it as removed, and then announces the join. A card that had loaded the
 * plan's guests takes the guest off and one off its count, then adds one for
 * the member: right. A card that had never opened the plan holds no guest row,
 * so nothing came off, and the join's "+1" left it counting the same person
 * twice until its next read.
 *
 * The join event now carries how many are going, read after the join
 * (backend utils/guestRsvp.js goingCount), and the card uses it.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false
 */

const fs = require('fs');
const path = require('path');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

// The live handler, lifted as planAskedCount.test.js lifts it.
const start = app.indexOf('    const unsubResponse = onFlockInviteResponded((data) => {');
const end = app.indexOf('    return () => { unsubInvite(); unsubResponse(); };', start);
const src = app.slice(start, end);

const hear = (flocks, data) => {
  let state = flocks;
  let handler = null;
  const setFlocks = (next) => { state = typeof next === 'function' ? next(state) : next; };
  // eslint-disable-next-line no-new-func
  new Function('onFlockInviteResponded', 'setFlocks', `${src}\nreturn unsubResponse;`)(
    (fn) => { handler = fn; return () => {}; }, setFlocks,
  );
  handler(data);
  return state;
};

const join = (extra = {}) => ({ flockId: 41, userId: 13, userName: 'Priya Shah', action: 'accepted', ...extra });

describe('a join that carries the going count', () => {
  test('a card that never loaded the guests is not left counting the joiner twice', () => {
    // Three members and Priya's guest answer: four going. The card came from
    // the list read, which carries the count and no guest rows, so the
    // "guest removed" event before this one changed nothing on it.
    const card = { id: 41, memberCount: 4, members: [{ id: 9, status: 'accepted' }] };
    const [after] = hear([card], join({ going: 4 }));
    expect(after.memberCount).toBe(4);
    // And without the number, the old arithmetic: five.
    expect(hear([card], join())[0].memberCount).toBe(5);
  });

  test('a card that did take the guest off lands on the same number', () => {
    const card = { id: 41, memberCount: 3, members: [], guests: [] };
    expect(hear([card], join({ going: 4 }))[0].memberCount).toBe(4);
  });

  test('an ordinary join moves the count by one either way', () => {
    const card = { id: 41, memberCount: 3, members: [] };
    expect(hear([card], join({ going: 4 }))[0].memberCount).toBe(4);
    expect(hear([card], join())[0].memberCount).toBe(4);
  });

  test('the same join heard twice counts once', () => {
    const card = { id: 41, memberCount: 3, members: [] };
    const once = hear([card], join({ going: 4 }));
    const twice = hear(once, join({ going: 4 }));
    expect(twice[0].memberCount).toBe(4);
    expect(twice[0].members.filter((m) => m.id === 13)).toHaveLength(1);
  });

  test('members this viewer has hidden stay out of it', () => {
    // The server counts everybody; this card's reader has blocked one of the
    // accepted members, and every other count on the card leaves them out.
    const card = { id: 41, memberCount: 2, hiddenAccepted: 1, members: [] };
    expect(hear([card], join({ going: 4 }))[0].memberCount).toBe(3);
    expect(hear([{ ...card, hiddenAccepted: 9 }], join({ going: 4 }))[0].memberCount).toBe(0);
  });

  test('a number that is not one is ignored', () => {
    const card = { id: 41, memberCount: 3, members: [] };
    for (const going of [null, undefined, 'four', NaN, Infinity]) {
      expect(hear([card], join({ going }))[0].memberCount).toBe(4);
    }
  });

  test('other plans, and a decline, are left alone', () => {
    const cards = [{ id: 41, memberCount: 3, members: [] }, { id: 42, memberCount: 7, members: [] }];
    const after = hear(cards, join({ going: 4 }));
    expect(after[1]).toBe(cards[1]);
    expect(hear(cards, join({ action: 'declined', going: 4 }))).toBe(cards);
  });

  test('the joiner still gets their face on the card', () => {
    const card = { id: 41, memberCount: 3, members: [], memberPreviews: [] };
    const [after] = hear([card], join({ going: 4, userImage: 'p.png' }));
    expect(after.members).toEqual([{ id: 13, name: 'Priya Shah', image: 'p.png', status: 'accepted' }]);
    expect(after.memberPreviews).toEqual([{ id: 13, name: 'Priya Shah', profile_image_url: 'p.png' }]);
  });
});
