/* cloudflare/paint-first.js, the one script a prerendered marketing page loads at parse
   time (scripts/build-cloudflare.js servableSnapshot). */
const fs = require('fs');
const path = require('path');

const SOURCE = fs.readFileSync(path.join(__dirname, '..', '..', 'cloudflare', 'paint-first.js'), 'utf8');

let observers;
let currentScript;

function run({ supported = ['paint', 'largest-contentful-paint'] } = {}) {
  currentScript = document.createElement('script');
  currentScript.setAttribute('data-main', '/static/js/main.1a2b.js');
  currentScript.setAttribute('data-chunks', '/static/js/landing.5e6f.chunk.js /static/js/4242.1b1b.chunk.js');
  Object.defineProperty(document, 'currentScript', { configurable: true, get: () => currentScript });
  observers = [];
  window.PerformanceObserver = class {
    constructor(cb) { this.cb = cb; this.disconnected = false; observers.push(this); }
    observe(opts) { this.opts = opts; }
    disconnect() { this.disconnected = true; }
  };
  window.PerformanceObserver.supportedEntryTypes = supported;
  new Function(SOURCE)();
}

function paint(names) {
  const list = { getEntriesByName: (n) => (names.includes(n) ? [{ name: n }] : []) };
  for (const o of observers) o.cb(list, o);
}

const scripts = () => Array.from(document.head.querySelectorAll('script[src]')).map((s) => s.getAttribute('src'));
const preloads = () => Array.from(document.head.querySelectorAll('link[rel="preload"][as="script"]')).map((l) => l.getAttribute('href'));

beforeEach(() => {
  document.head.innerHTML = '';
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  delete window.PerformanceObserver;
  delete document.currentScript;
});

test('nothing is fetched until the first contentful paint is reported, then everything once', () => {
  run();
  expect(observers).toHaveLength(1);
  expect(observers[0].opts).toEqual({ type: 'paint', buffered: true });
  expect(scripts()).toEqual([]);

  paint(['first-paint']);
  expect(scripts()).toEqual([]);

  paint(['first-paint', 'first-contentful-paint']);
  expect(preloads()).toEqual(['/static/js/landing.5e6f.chunk.js', '/static/js/4242.1b1b.chunk.js']);
  expect(scripts()).toEqual(['/static/js/main.1a2b.js']);
  expect(observers[0].disconnected).toBe(true);

  // The load fallback firing later changes nothing.
  window.dispatchEvent(new Event('load'));
  jest.advanceTimersByTime(5000);
  expect(scripts()).toEqual(['/static/js/main.1a2b.js']);
  expect(preloads()).toHaveLength(2);
});

test('a browser without paint timing loads the app at once', () => {
  run({ supported: ['resource', 'navigation'] });
  expect(observers).toHaveLength(0);
  expect(scripts()).toEqual(['/static/js/main.1a2b.js']);
});

test('a paint that is never reported still gets the app, a second after load', () => {
  run();
  window.dispatchEvent(new Event('load'));
  jest.advanceTimersByTime(999);
  expect(scripts()).toEqual([]);
  jest.advanceTimersByTime(1);
  expect(scripts()).toEqual(['/static/js/main.1a2b.js']);
});

test('a main.js that does not arrive is asked for three more times', () => {
  run({ supported: ['resource', 'navigation'] });
  const tags = () => Array.from(document.head.querySelectorAll('script[src]'));
  for (const wait of [1000, 3000, 6000]) {
    const before = tags().length;
    tags()[before - 1].onerror();
    jest.advanceTimersByTime(wait - 1);
    expect(tags()).toHaveLength(before);
    jest.advanceTimersByTime(1);
    expect(tags()).toHaveLength(before + 1);
  }
  tags()[3].onerror();
  jest.advanceTimersByTime(60000);
  expect(scripts()).toEqual(Array(4).fill('/static/js/main.1a2b.js'));
  expect(preloads()).toHaveLength(2);
});

test('the loader is plain ES5 that any browser parses', () => {
  // It runs before everything else on the page, outside webpack and Babel.
  expect(SOURCE).not.toMatch(/=>|\bconst\b|\blet\b|`|\?\.|\?\?/);
});

// Until main.js has run, the snapshot is plain HTML: a control that needs JavaScript does
// nothing.
jest.mock('../website/LiveDemo', () => ({ __esModule: true, default: () => null }));

describe('before the app has loaded, every way into it is a plain link', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const PAGES = {
    '/': () => require('../website/LandingPage').default,
    '/how-it-works': () => require('../website/HowItWorksPage').default,
    '/about': () => require('../website/AboutPage').default,
    '/research': () => require('../website/ResearchPage').default,
    '/flux': () => require('../website/FluxPage').default,
    '/ai': () => require('../website/AiPage').default,
    '/venues': () => require('../website/VenuesPage').default,
  };
  const ENTRY = /^(open flock|start a plan|create your account|sign in)$/i;

  test.each(Object.keys(PAGES))('%s', (route) => {
    jest.useRealTimers();
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(React.createElement(PAGES[route]()));
    const named = Array.from(host.querySelectorAll('a, button'))
      .filter((el) => ENTRY.test(el.textContent.trim()));
    // Every page has at least the header's "Open Flock".
    expect(named.length).toBeGreaterThan(0);
    for (const el of named) {
      const href = el.getAttribute('href') || '';
      expect(`${el.tagName} ${el.textContent.trim()} -> ${href}`).toMatch(/^A .+ -> \/(app|signup|start)\b/);
    }
  });
});
