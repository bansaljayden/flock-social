import { outvotedPlace } from '../lib/venuePick';

const total = (v) => v.voters.length + (v.guestCount || 0);
const row = (venue, voters, guestCount = 0, place_id = null) => ({ venue, voters, guestCount, place_id });

describe("the plan page's lock names the plan's place when another place has more votes", () => {
  test('three guests on another place: the lock keeps and names the plan\'s place', () => {
    const rows = [row('Morning Ridge Coffee House', [], 3), row('Hearthstone Slice Co.', ['You'])];
    expect(outvotedPlace(rows, 'Hearthstone Slice Co.', null, total)).toBe('Hearthstone Slice Co.');
  });

  test("the plan's place ahead or level: nothing to name", () => {
    expect(outvotedPlace([row('A', ['You', 'Sam']), row('B', [], 1)], 'A', null, total)).toBeNull();
    expect(outvotedPlace([row('A', ['You']), row('B', [], 1)], 'A', null, total)).toBeNull();
    expect(outvotedPlace([], 'A', null, total)).toBeNull();
  });

  test("a row for the plan's place under its place id counts as the plan's place", () => {
    const rows = [row('The A', ['You', 'Sam'], 0, 'pid-a'), row('B', ['Ana'])];
    expect(outvotedPlace(rows, 'A Bar', 'pid-a', total)).toBeNull();
  });

  test('a place nobody votes for never outvotes the plan\'s place', () => {
    expect(outvotedPlace([row('B', []), row('C', [])], 'A', null, total)).toBeNull();
    expect(outvotedPlace([row('A', []), row('B', [])], 'A', null, total)).toBeNull();
    expect(outvotedPlace([row('A', ['You']), row('B', [])], 'A', null, total)).toBeNull();
  });

  test('a plan with no place yet, or a place nobody voted for while another has votes', () => {
    expect(outvotedPlace([row('B', ['Ana'])], 'TBD', null, total)).toBeNull();
    expect(outvotedPlace([row('B', ['Ana'])], '', null, total)).toBeNull();
    expect(outvotedPlace([row('B', ['Ana'])], 'A', null, total)).toBe('A');
  });
});
