/* public/start-again.js: a page whose main.js never arrived asks for it again. */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const SOURCE = read('public', 'start-again.js');
const MAIN = '/static/js/main.1a2b3c4d.js';

const asked = () => Array.from(document.head.querySelectorAll('script:not([defer])'));
const run = (tag = `<script defer="defer" src="${MAIN}"></script>`, root = '<div id="root"></div>') => {
  document.head.innerHTML = tag;
  document.body.innerHTML = root;
  new Function(SOURCE)();
};
const fail = () => { const all = asked(); all[all.length - 1].onerror(); };

beforeEach(() => { jest.useFakeTimers(); delete window.flockStarted; });
afterEach(() => { jest.useRealTimers(); delete window.flockStarted; });

test('a page that started is left alone', () => {
  window.flockStarted = true;
  run();
  jest.advanceTimersByTime(60000);
  expect(asked()).toHaveLength(0);
  expect(document.getElementById('root').innerHTML).toBe('');
});

test('a main.js that never arrived is asked for again, and once it runs nothing more is', () => {
  run();
  expect(asked()).toHaveLength(0);
  jest.advanceTimersByTime(1000);
  expect(asked().map((s) => s.getAttribute('src'))).toEqual([`http://localhost${MAIN}`]);
  fail();
  jest.advanceTimersByTime(3000);
  expect(asked()).toHaveLength(2);
  window.flockStarted = true;
  asked()[1].onload();
  jest.advanceTimersByTime(60000);
  expect(asked()).toHaveLength(2);
  expect(document.getElementById('root').innerHTML).toBe('');
});

test('after the third miss the page says so and offers a reload', () => {
  run();
  for (const wait of [1000, 3000, 6000]) { jest.advanceTimersByTime(wait); fail(); }
  jest.advanceTimersByTime(60000);
  expect(asked()).toHaveLength(3);
  const alert = document.querySelector('#root [role="alert"]');
  expect(alert.querySelector('h1').textContent).toBe("This page didn't finish loading");
  expect(alert.querySelector('button').textContent).toBe('Reload the page');
});

test('a main.js that arrives and cannot run says so at once', () => {
  run();
  jest.advanceTimersByTime(1000);
  asked()[0].onload();
  expect(document.querySelector('#root button').textContent).toBe('Reload the page');
});

test('a page whose heading came with its file gets the reload in place of it, and only once nothing will run', () => {
  const words = '<main><h1>Start a plan</h1></main>';
  const root = () => document.getElementById('root');
  run(undefined, `<div id="root" data-prerendered="">${words}</div>`);
  for (const wait of [1000, 3000]) { jest.advanceTimersByTime(wait); fail(); }
  expect(root().innerHTML).toBe(words);
  jest.advanceTimersByTime(6000);
  fail();
  expect([...root().querySelectorAll('h1')].map((h) => h.textContent)).toEqual(["This page didn't finish loading"]);
  expect(root().querySelector('button').textContent).toBe('Reload the page');

  // Anything else already on the page is left there.
  run(undefined, `<div id="root">${words}</div>`);
  for (const wait of [1000, 3000, 6000]) { jest.advanceTimersByTime(wait); fail(); }
  expect(root().innerHTML).toBe(words);
});

test('a prerendered page, whose loader adds main.js itself, is not touched', () => {
  run(`<script defer="defer" src="/static/js/paint-first.0a0b0c0d.js" data-main="${MAIN}"></script><script src="${MAIN}"></script>`);
  jest.advanceTimersByTime(60000);
  expect(asked()).toHaveLength(1);
  expect(document.getElementById('root').innerHTML).toBe('');
});

test('it runs after main.js, main.js says when it has started, and any browser parses it', () => {
  const html = read('public', 'index.html');
  // Deferred and in the body, so it follows the main.js tag the build puts in the head.
  expect(html.indexOf('<script defer src="%PUBLIC_URL%/start-again.js"></script>')).toBeGreaterThan(html.indexOf('<div id="root"></div>'));
  expect(read('src', 'index.js')).toContain('window.flockStarted = true;');
  expect(SOURCE).not.toMatch(/=>|\bconst\b|\blet\b|`|\?\.|\?\?/);
});
