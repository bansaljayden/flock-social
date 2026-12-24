/** A screen from a chunk is drawn when the chunk lands, not some time after its loading screen. */
import React from 'react';
import { createRoot } from 'react-dom/client';
import WhenLoaded from '../lib/whenLoaded';

const fs = require('fs');
const path = require('path');

const read = (...parts) => fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8').replace(/\r\n/g, '\n');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (seen, ms = 3000) => {
  const start = Date.now();
  while (!seen() && Date.now() - start < ms) await wait(10);
  return Date.now() - start;
};

const Screen = ({ name }) => <p>the {name} screen</p>;

let host;
let root;

// Outside act(), so React commits on its own clock, as it does in a browser.
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  root.unmount();
  host.remove();
  await wait(0);
});

function pending() {
  let land;
  let fail;
  const load = jest.fn(() => new Promise((resolve, reject) => { land = resolve; fail = reject; }));
  return { load, land: (m) => land(m), fail: (e) => fail(e) };
}

test('React.lazy holds a chunk that lands just after its fallback painted', async () => {
  // The wait this module exists to avoid. If it ever stops being true here, WhenLoaded has
  // nothing left to do. React's note that this runs outside act() is the point of the test.
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
  const chunk = pending();
  const Lazy = React.lazy(chunk.load);
  root.render(<React.Suspense fallback={<p>loading</p>}><Lazy name="venue" /></React.Suspense>);
  await until(() => host.textContent === 'loading');
  chunk.land({ default: Screen });
  const took = await until(() => host.textContent === 'the venue screen');
  expect(host.textContent).toBe('the venue screen');
  expect(took).toBeGreaterThan(150);
  quiet.mockRestore();
});

test('WhenLoaded paints the fallback, then the screen as soon as its chunk lands', async () => {
  const chunk = pending();
  root.render(
    <React.Suspense fallback={<p>suspended</p>}>
      <WhenLoaded load={chunk.load} fallback={<p>loading</p>}>{(Loaded) => <Loaded name="venue" />}</WhenLoaded>
    </React.Suspense>
  );
  await until(() => host.textContent === 'loading');
  expect(chunk.load).toHaveBeenCalledTimes(1);
  chunk.land({ default: Screen });
  const took = await until(() => host.textContent === 'the venue screen');
  expect(host.textContent).toBe('the venue screen');
  expect(took).toBeLessThan(150);
  expect(chunk.load).toHaveBeenCalledTimes(1);
});

test('a chunk that will not load reaches the error boundary above, after one more try', async () => {
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
  class Boundary extends React.Component {
    state = { error: null };

    static getDerivedStateFromError(error) { return { error }; }

    render() { return this.state.error ? <p>failed: {this.state.error.message}</p> : this.props.children; }
  }
  const load = jest.fn(() => Promise.reject(new Error('Loading chunk 7 failed.')));
  root.render(
    <Boundary>
      <React.Suspense fallback={<p>suspended</p>}>
        <WhenLoaded load={load} fallback={<p>loading</p>}>{(Loaded) => <Loaded />}</WhenLoaded>
      </React.Suspense>
    </Boundary>
  );
  await until(() => host.textContent.startsWith('failed'));
  expect(host.textContent).toBe('failed: Loading chunk 7 failed.');
  expect(load).toHaveBeenCalledTimes(2);
  quiet.mockRestore();
});

test('a screen opened again asks for its chunk again', async () => {
  const load = jest.fn(() => Promise.resolve({ default: Screen }));
  const tree = (open) => (open ? <WhenLoaded load={load}>{(Loaded) => <Loaded name="venue" />}</WhenLoaded> : <p>closed</p>);
  root.render(tree(true));
  await until(() => host.textContent === 'the venue screen');
  root.render(tree(false));
  await until(() => host.textContent === 'closed');
  root.render(tree(true));
  await until(() => host.textContent === 'the venue screen');
  expect(host.textContent).toBe('the venue screen');
  expect(load).toHaveBeenCalledTimes(2);
});

describe('where it is used', () => {
  const index = read('index.js');
  const app = read('App.js');

  test('a page that is not prerendered, with the hash scroll still after the page', () => {
    expect(index).toContain('renderPage(<WhenLoaded load={page.load} fallback={<Loading />}>{pageThenHash}</WhenLoaded>);');
    expect(index).toMatch(/const pageThenHash = \(Page\) => \(\n {2}<>\n {4}<Page \/>\n {4}<HashLanding \/>\n {2}<\/>\n\);/);
  });

  test('the app itself, under the same loading screen as before', () => {
    expect(index).toMatch(/<React\.Suspense fallback=\{<AppLoading \/>\}>\n\s+<WhenLoaded load=\{loadAppRoot\} fallback=\{<AppLoading \/>\}>\{\(AppRoot\) => <AppRoot \/>\}<\/WhenLoaded>\n\s+<\/React\.Suspense>/);
    // What is left to React.lazy in index.js: a prerendered page whose chunk failed, and the
    // two pages a mailed link opens.
    expect(index.match(/React\.lazy\(/g)).toHaveLength(3);
  });

  test('the venue sign-in, which asks again by itself after a failed download', () => {
    expect(app).toMatch(/<React\.Suspense fallback=\{(<AuthOpening screen=\{venueSetupAsked \? 'setup' : 'venue'\} \/>)\}>\n\s+<WhenLoaded load=\{loadVenueLoginScreen\} fallback=\{\1\}>\n\s+\{\(VenueLoginScreen\) => \(\n\s+<VenueLoginScreen\n/);
    expect(app).not.toContain('React.lazy(loadVenueLoginScreen)');
    expect(app).toContain('  const back = () => { onSwitchToUserLogin?.(); };');
  });

  test('the sign-in screens it opens count as painted in their first frame', () => {
    // Nothing redraws the title after its font is in, so a fade from exactly 0 leaves the page
    // with no largest paint at all.
    const rise = /@keyframes authRise \{ from \{ opacity: ([\d.]+);/.exec(read('components', 'auth', 'AuthShell.js'));
    expect(rise).not.toBeNull();
    expect(Number(rise[1])).toBeGreaterThan(0);
    expect(Number(rise[1])).toBeLessThanOrEqual(0.05);
  });
});
