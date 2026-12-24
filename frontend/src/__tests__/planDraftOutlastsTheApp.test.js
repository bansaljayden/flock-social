/** A plan being typed comes back after the app is closed, for the same account, for half a day. */
import { readPlanDraft, writePlanDraft } from '../lib/planDraft';

const fs = require('fs');
const path = require('path');

const AT = new Date(2026, 11, 21, 18, 0, 0).getTime();
const HOUR = 60 * 60 * 1000;
const KOME = { name: 'Kome', place_id: 'p-kome', formatted_address: '17 W Broad St' };
const SAM = { id: 7, name: 'Sam', email: 'sam@example.com', profile_image_url: 'https://img.example/sam.jpg' };
const form = (extra = {}) => ({ name: 'Friday dinner', date: 'Tomorrow', time: '8 PM', venue: KOME, friends: [SAM], ...extra });

beforeEach(() => window.localStorage.clear());

test('the same account gets its plan back the same day, friends without their email', () => {
  writePlanDraft(42, form(), AT);
  expect(readPlanDraft(42, AT + HOUR)).toEqual({
    name: 'Friday dinner',
    date: 'Tomorrow',
    time: '8 PM',
    venue: KOME,
    friends: [{ id: 7, name: 'Sam', profile_image_url: 'https://img.example/sam.jpg' }],
  });
  expect(window.localStorage.getItem('flock_plan_draft')).not.toMatch(/sam@example\.com/);
});

test('another account, no account, or a draft past half a day gives nothing back', () => {
  writePlanDraft(42, form(), AT);
  expect(readPlanDraft(43, AT + HOUR)).toEqual({});
  expect(readPlanDraft(null, AT + HOUR)).toEqual({});
  expect(readPlanDraft(42, AT + 12 * HOUR)).toEqual({});
});

test('the next day the name, place and friends come back but not the day and hour', () => {
  writePlanDraft(42, form(), AT);
  const back = readPlanDraft(42, AT + 7 * HOUR);
  expect(back.name).toBe('Friday dinner');
  expect(back.venue).toEqual(KOME);
  expect(back.friends).toHaveLength(1);
  expect(back.date).toBeUndefined();
  expect(back.time).toBeUndefined();
});

test('a form back at its start keeps nothing', () => {
  writePlanDraft(42, form(), AT);
  writePlanDraft(42, { name: '', date: 'Tonight', time: '9 PM', venue: null, friends: [] }, AT + HOUR);
  expect(window.localStorage.getItem('flock_plan_draft')).toBeNull();
});

test('writing the same form again keeps its first time, so it still ends after half a day', () => {
  writePlanDraft(42, form(), AT);
  writePlanDraft(42, form(), AT + 11 * HOUR);
  expect(readPlanDraft(42, AT + 12 * HOUR)).toEqual({});
  writePlanDraft(42, form({ name: 'Saturday dinner' }), AT + 11 * HOUR);
  expect(readPlanDraft(42, AT + 12 * HOUR).name).toBe('Saturday dinner');
});

test('a broken or odd saved draft gives back only what is sound', () => {
  window.localStorage.setItem('flock_plan_draft', '{not json');
  expect(readPlanDraft(42, AT)).toEqual({});
  window.localStorage.setItem('flock_plan_draft', JSON.stringify({ userId: 42, at: AT, name: 'Dinner', date: 'Someday', time: '25 PM', venue: 'Kome', friends: [{ name: 'No id' }] }));
  expect(readPlanDraft(42, AT + HOUR)).toEqual({ name: 'Dinner' });
});

test('signing out removes it with every other flock_ key', () => {
  const api = fs.readFileSync(path.join(__dirname, '..', 'services', 'api.js'), 'utf8');
  const keep = api.slice(api.indexOf('const KEEP_ON_SIGN_OUT = new Set(['), api.indexOf(']);', api.indexOf('const KEEP_ON_SIGN_OUT')));
  expect(keep).not.toMatch(/flock_plan_draft/);
  expect(api).toMatch(/key\.startsWith\('flock'\) && !KEEP_ON_SIGN_OUT\.has\(key\)/);
});

test('the create form starts from the draft and writes to it as it changes', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
  expect(app).toMatch(/const \[planDraft\] = useState\(\(\) => readPlanDraft\(authUser && authUser\.id\)\);\n\s+const \[selectedVenueForCreate, setSelectedVenueForCreate\] = useState\(planDraft\.venue \|\| null\);/);
  expect(app).toContain("const [flockName, setFlockName] = useState(planDraft.name || '');");
  expect(app).toContain("const [flockDate, setFlockDate] = useState(planDraft.date || 'Tonight');");
  expect(app).toContain("const [flockTime, setFlockTime] = useState(planDraft.time || '9 PM');");
  expect(app).toContain('const [flockFriends, setFlockFriends] = useState(planDraft.friends || []);');
  // A form at its start keeps nothing, and its start is the one App.js and the create screen use.
  const draft = fs.readFileSync(path.join(__dirname, '..', 'lib', 'planDraft.js'), 'utf8');
  expect(draft).toMatch(/fields\.date === 'Tonight' && fields\.time === '9 PM'/);
  // A day and hour the form moved to by itself are not typed, so they are kept as its start.
  expect(app).toMatch(/const picked = !\(auto && auto\.date === flockDate && auto\.time === flockTime\);\n\s+writePlanDraft\(authUser && authUser\.id, \{ name: flockName, date: picked \? flockDate : 'Tonight', time: picked \? flockTime : '9 PM', venue: selectedVenueForCreate, friends: flockFriends \}\);\n\s+\}, \[authUser, flockName, flockDate, flockTime, selectedVenueForCreate, flockFriends\]\);/);
});

test('a long name comes back whole, up to what the form and the server take', () => {
  const long = 'Long dinner '.repeat(22).slice(0, 255);
  expect(long.length).toBe(255);
  writePlanDraft(42, form({ name: long }), AT);
  expect(readPlanDraft(42, AT + HOUR).name).toBe(long);
});

test('the form written back just as it was given back keeps the first time, so last night\'s draft still ends', () => {
  const night = new Date(2026, 11, 21, 23, 0, 0).getTime();
  writePlanDraft(42, form(), night);
  const morning = night + 11 * HOUR;
  const back = readPlanDraft(42, morning);
  expect(back.date).toBeUndefined();
  // App.js writes the form on mount, starting from what it was given back.
  writePlanDraft(42, { name: back.name || '', date: back.date || 'Tonight', time: back.time || '9 PM', venue: back.venue || null, friends: back.friends || [] }, morning);
  expect(readPlanDraft(42, night + 12 * HOUR)).toEqual({});
  writePlanDraft(42, { name: 'Brunch instead', date: 'Tonight', time: '9 PM', venue: null, friends: [] }, morning);
  expect(readPlanDraft(42, night + 12 * HOUR).name).toBe('Brunch instead');
});

test("the form as it was given back stays last night's, even when written again after its half day", () => {
  const night = new Date(2026, 11, 22, 23, 0, 0).getTime();
  writePlanDraft(42, form(), night);
  const morning = night + 11 * HOUR;
  const back = readPlanDraft(42, morning);
  const asGiven = { name: back.name || '', date: back.date || 'Tonight', time: back.time || '9 PM', venue: back.venue || null, friends: back.friends || [] };
  writePlanDraft(42, asGiven, morning);
  // Something else on the page changes and the form, untouched, is written again.
  writePlanDraft(42, asGiven, night + 12.5 * HOUR);
  expect(readPlanDraft(42, night + 12.5 * HOUR)).toEqual({});
});

test('an edit made in the morning to a form left open overnight is timed from the edit', () => {
  const night = new Date(2026, 11, 22, 23, 0, 0).getTime();
  const typed = { name: 'Friday dinner', date: 'Tomorrow', time: '9 PM', venue: null, friends: [] };
  writePlanDraft(7, typed, night);
  // Tonight at 9 PM is also what a restore this morning would have made of it, but nothing was restored.
  writePlanDraft(7, { ...typed, date: 'Tonight' }, night + 10 * HOUR);
  expect(readPlanDraft(7, night + 13 * HOUR)).toEqual({ name: 'Friday dinner', date: 'Tonight', time: '9 PM' });
});

test('a place picked with nothing typed beside it is neither kept nor given back', () => {
  window.localStorage.clear();
  writePlanDraft(42, { name: '', date: 'Tonight', time: '9 PM', venue: KOME, friends: [] }, AT);
  expect(window.localStorage.getItem('flock_plan_draft')).toBeNull();
  // A copy kept before this rule is not given back either.
  window.localStorage.setItem('flock_plan_draft', JSON.stringify({ userId: 42, at: AT, name: '', date: 'Tonight', time: '9 PM', venue: KOME, friends: [] }));
  expect(readPlanDraft(42, AT + HOUR)).toEqual({});
  // Beside a typed name, or a day of its own, the place comes back with it.
  writePlanDraft(42, { name: 'Late one', date: 'Tonight', time: '9 PM', venue: KOME, friends: [] }, AT);
  expect(readPlanDraft(42, AT + HOUR).venue).toEqual(KOME);
  window.localStorage.clear();
  writePlanDraft(42, { name: '', date: 'Tonight', time: '10 PM', venue: KOME, friends: [] }, AT);
  expect(readPlanDraft(42, AT + HOUR)).toEqual({ venue: KOME, date: 'Tonight', time: '10 PM' });
});
