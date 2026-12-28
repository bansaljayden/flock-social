/** A group that puts the venue in its plan after the dashboard loaded shows without a reload. */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';
import { dashboardProps, blockFrom } from './helpers/tools.cjs';

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const lift = (code, scope) => new Function(...Object.keys(scope), code)(...Object.values(scope));

// App.js's own lines: the feed's reader, and the effect that asks for it again with what it runs on.
const READER = blockFrom(APP, APP.indexOf('const loadIncomingFlocks = React.useCallback(async () => {'));
const RUNS_ON = '}, [venueTab, docVisible, currentScreen, venueDashProfileLoaded, reconnectTick, loadIncomingFlocks]);';
const AGAIN = blockFrom(APP, APP.includes(RUNS_ON) ? APP.lastIndexOf('useEffect(() => {', APP.indexOf(RUNS_ON)) : -1);
const DEPS = RUNS_ON.slice(RUNS_ON.indexOf('[') + 1, RUNS_ON.indexOf(']')).split(', ');

/* The dashboard as App.js holds it: the profile's answer marks it loaded and reads the feed, and
   the effect runs on its own dependency list. */
function Owner({ server, tab = 'promotions', currentScreen = 'venueDashboard', docVisible = true, reconnectTick = 0 }) {
  const [venueTab, setVenueTab] = React.useState(tab);
  const [realIncomingFlocks, setRealIncomingFlocks] = React.useState([]);
  const [venueListErrors, setVenueListErrors] = React.useState({});
  const [venueListLoaded, setVenueListLoaded] = React.useState({ promotions: true, events: true, incomingFlocks: false });
  const [venueDashProfileLoaded, setVenueDashProfileLoaded] = React.useState(false);
  const incomingFlocksSeqRef = React.useRef(0);
  const [loadIncomingFlocks] = React.useState(() => lift(`return async () => ${READER};`, {
    getIncomingFlocks: server.read, setRealIncomingFlocks, setVenueListLoaded, setVenueListErrors, incomingFlocksSeqRef,
  }));
  React.useEffect(() => {
    server.profile.then(() => { setVenueDashProfileLoaded(true); loadIncomingFlocks(); });
  }, [server, loadIncomingFlocks]);
  const scope = { venueTab, docVisible, currentScreen, venueDashProfileLoaded, reconnectTick, loadIncomingFlocks };
  React.useEffect(() => lift(AGAIN, scope), DEPS.map((name) => scope[name]));
  const [stubs] = React.useState(() => dashboardProps());
  if (currentScreen !== 'venueDashboard') return null;
  return <VenueDashboard {...stubs} {...{ venueTab, setVenueTab, realIncomingFlocks, venueListErrors, venueListLoaded, loadIncomingFlocks }} />;
}

const PARTY = { id: 7, title: 'Party of 1', status: 'planning', event_time: null };
const NONE_YET = 'No flock has you in its vote for the week ahead';
const NOT_READ = "We couldn't load the flocks with you in their vote.";

/** A server that answers what it holds now, and counts what it is asked. */
function venue(flocks = []) {
  const server = { flocks, down: false, profile: Promise.resolve() };
  server.read = jest.fn(async () => {
    if (server.down) throw new Error('down');
    return { flocks: server.flocks };
  });
  return server;
}
const asked = (server) => server.read.mock.calls.length;
const settle = () => act(async () => {});
const press = (name) => fireEvent.click(screen.getByRole('button', { name }));

test('deals and events are read again on the way back to the dashboard, and not before its own first read', () => {
  const effect = blockFrom(APP, APP.lastIndexOf('useEffect(() => {', APP.indexOf('loadVenuePromotions();\n    loadVenueEvents();')));
  const after = APP.slice(APP.indexOf(effect) + effect.length);
  const deps = /^, \[([^\]]*)\]\);/.exec(after)[1].split(', ');
  const loadVenuePromotions = jest.fn();
  const loadVenueEvents = jest.fn();
  const Reads = (scope) => {
    React.useEffect(() => lift(effect, { ...scope, loadVenuePromotions, loadVenueEvents }), deps.map((name) => scope[name]));
    return null;
  };
  const reads = () => [loadVenuePromotions.mock.calls.length, loadVenueEvents.mock.calls.length];
  const here = { currentScreen: 'venueDashboard', venueDashProfileLoaded: true, docVisible: true, reconnectTick: 0 };
  const view = render(<Reads {...here} venueDashProfileLoaded={false} />);
  view.rerender(<Reads {...here} />);
  expect(reads()).toEqual([0, 0]);
  view.rerender(<Reads {...here} docVisible={false} />);
  expect(reads()).toEqual([0, 0]);
  view.rerender(<Reads {...here} />);
  expect(reads()).toEqual([1, 1]);
  view.rerender(<Reads {...here} currentScreen="home" />);
  expect(reads()).toEqual([1, 1]);
  view.rerender(<Reads {...here} />);
  expect(reads()).toEqual([2, 2]);
});

test('a group that joined since the dashboard loaded is there when Events is opened', async () => {
  const server = venue();
  render(<Owner server={server} />);
  await settle();
  server.flocks = [PARTY];
  press('Events');
  await settle();
  expect(screen.getByText('Party of 1')).toBeInTheDocument();
  expect(screen.queryByText(NONE_YET)).toBeNull();
});

test('and when the app comes back to the front with Events open', async () => {
  const server = venue();
  const view = render(<Owner server={server} tab="events" />);
  await settle();
  expect(screen.getByText(NONE_YET)).toBeInTheDocument();
  server.flocks = [PARTY];
  view.rerender(<Owner server={server} docVisible={false} />);
  await settle();
  expect(screen.queryByText('Party of 1')).toBeNull();
  view.rerender(<Owner server={server} />);
  await settle();
  expect(screen.getByText('Party of 1')).toBeInTheDocument();
});

test('and when the owner comes back to the dashboard from the rest of the app', async () => {
  const server = venue();
  const view = render(<Owner server={server} tab="events" />);
  await settle();
  const before = asked(server);
  view.rerender(<Owner server={server} currentScreen="home" />);
  server.flocks = [PARTY];
  // Nothing draws the feed there, so nothing asks for it, whatever comes back.
  view.rerender(<Owner server={server} currentScreen="home" docVisible={false} />);
  view.rerender(<Owner server={server} currentScreen="home" reconnectTick={1} />);
  await settle();
  expect(asked(server)).toBe(before);
  view.rerender(<Owner server={server} reconnectTick={1} />);
  await settle();
  expect(asked(server)).toBe(before + 1);
  expect(screen.getByText('Party of 1')).toBeInTheDocument();
});

test("the Analytics tile counts the group too, and the tile's way to Events asks once more", async () => {
  const server = venue();
  const view = render(<Owner server={server} tab="analytics" />);
  await settle();
  const tile = () => screen.getByText('In their vote').parentElement.textContent;
  expect(tile()).toContain('0flocks,');
  server.flocks = [PARTY];
  view.rerender(<Owner server={server} docVisible={false} />);
  view.rerender(<Owner server={server} />);
  await settle();
  expect(tile()).toContain('1flock,');
  const before = asked(server);
  press('See which flocks have you in their vote');
  await settle();
  expect(asked(server)).toBe(before + 1);
  expect(screen.getByText('Party of 1')).toBeInTheDocument();
});

test('nothing is asked for from a tab that does not draw the feed, or while nobody is looking', async () => {
  const server = venue();
  const view = render(<Owner server={server} tab="reviews" />);
  await settle();
  const before = asked(server);
  expect(before).toBe(1);
  view.rerender(<Owner server={server} docVisible={false} />);
  view.rerender(<Owner server={server} reconnectTick={1} />);
  press('Promotions');
  press('Reviews');
  await settle();
  expect(asked(server)).toBe(before);
  // Opened with the app behind another: asked for when it is looked at, not before.
  view.rerender(<Owner server={server} docVisible={false} reconnectTick={1} />);
  press('Events');
  view.rerender(<Owner server={server} docVisible={false} reconnectTick={2} />);
  await settle();
  expect(asked(server)).toBe(before);
  view.rerender(<Owner server={server} reconnectTick={2} />);
  await settle();
  expect(asked(server)).toBe(before + 1);
});

test('until the profile is here nothing is asked for again: its own load reads the feed', async () => {
  const server = venue([PARTY]);
  let land;
  server.profile = new Promise((resolve) => { land = resolve; });
  render(<Owner server={server} tab="events" />);
  press('Reviews');
  press('Events');
  await settle();
  expect(server.read).not.toHaveBeenCalled();
  await act(async () => { land(); });
  expect(screen.getByText('Party of 1')).toBeInTheDocument();
});

test('a read again that fails says so above the rows it had, and the next one clears it', async () => {
  const server = venue([PARTY]);
  render(<Owner server={server} tab="events" />);
  await settle();
  server.down = true;
  press('Reviews');
  press('Events');
  await settle();
  const note = screen.getByText(NOT_READ);
  expect(note.compareDocumentPosition(screen.getByText('Party of 1')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  server.down = false;
  press('Reviews');
  press('Events');
  await settle();
  expect(screen.queryByText(NOT_READ)).toBeNull();
  expect(screen.getByText('Party of 1')).toBeInTheDocument();
});

test('one that failed on the way back is made again once the connection is up, with nothing pressed', async () => {
  const server = venue();
  const view = render(<Owner server={server} tab="events" />);
  await settle();
  view.rerender(<Owner server={server} docVisible={false} />);
  server.down = true;
  view.rerender(<Owner server={server} />);
  await settle();
  expect(screen.getByText(NOT_READ)).toBeInTheDocument();
  server.down = false;
  server.flocks = [PARTY];
  view.rerender(<Owner server={server} reconnectTick={1} />);
  await settle();
  expect(screen.queryByText(NOT_READ)).toBeNull();
  expect(screen.getByText('Party of 1')).toBeInTheDocument();
});

test('the Analytics tile, which has no Try again, gets its count back the same way', async () => {
  const server = venue([PARTY]);
  const view = render(<Owner server={server} tab="analytics" />);
  await settle();
  const tile = () => screen.getByText('In their vote').parentElement.textContent;
  expect(tile()).toContain('1flock,');
  view.rerender(<Owner server={server} docVisible={false} />);
  server.down = true;
  view.rerender(<Owner server={server} />);
  await settle();
  expect(tile()).toContain('\u2013flock,');
  server.down = false;
  view.rerender(<Owner server={server} reconnectTick={1} />);
  await settle();
  expect(tile()).toContain('1flock,');
});
