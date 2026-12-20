/**
 * The FTC AI disclosure on the landing page, and the tab title the logged-in app never
 * wrote.
 */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

jest.mock('../website/LiveDemo', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../components/ui/BirdieBird', () => ({
  __esModule: true,
  default: () => null,
  WARM_BIRD: { body: '', head: '', flap: null, neck: '0 0' },
  BIRDIE: { body: '', head: '', flap: null, neck: '0 0' },
}));

const LandingPage = require('../website/LandingPage').default;
const api = require('../../api/marketing-page.js');

const APP = fs
  .readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8')
  .replace(/\r\n/g, '\n');

// The disclosure, and the paragraph it ends.
const DISCLOSURE = 'Birdie is AI, and it runs on Google Gemini.';
const FRIEND_PARAGRAPH =
  'Nick asks Birdie for somewhere cheaper, the way you’d ask a friend who knows the city, and drops its pick in the chat. ' + DISCLOSURE;

// Extraction, matching aiCrawlerSurface.test.js's rules for the home page.
const EXCLUDE_HOME = [
  '.lp-skip', 'header.lp-nav', '#lp-menu', '.lp-chat', '.lp-split',
  '.lp-sos-mail',
  'figure', 'footer.lp-footer',
];

function extractBlocks(markup, excludeSelectors) {
  const host = document.createElement('div');
  host.innerHTML = markup;
  for (const sel of excludeSelectors) {
    host.querySelectorAll(sel).forEach((n) => n.remove());
  }
  host.querySelectorAll('[aria-hidden="true"], .pp-num, .pp-toc-num').forEach((n) => n.remove());
  host.querySelectorAll('br').forEach((n) => n.replaceWith(document.createTextNode(' ')));
  const blocks = [];
  host.querySelectorAll('h1,h2,h3,p,li,a.pp-contact-mail').forEach((el) => {
    const text = el.textContent.replace(/\s+/g, ' ').trim();
    const tag = el.tagName === 'A' ? 'p' : el.tagName.toLowerCase();
    if (text) blocks.push([tag, text]);
  });
  return blocks;
}

const renderedHome = extractBlocks(
  renderToStaticMarkup(React.createElement(LandingPage)),
  EXCLUDE_HOME
);
const mirroredHome = api.PAGE_BLOCKS.home;

const texts = (blocks) => blocks.map(([, text]) => text);

describe('the landing page says Birdie is AI', () => {
  test('the rendered page carries the disclosure in a paragraph of body copy', () => {
    expect(renderedHome).toContainEqual(['p', FRIEND_PARAGRAPH]);
  });

  test('it names the model, so the "friend who knows the city" line cannot stand alone', () => {
    // Belt and braces on the two facts the sentence is carrying, in case a
    // future edit keeps the sentence and drops half of it.
    const all = texts(renderedHome).join('\n');
    expect(all).toMatch(/\bBirdie is AI\b/);
    expect(all).toMatch(/Google Gemini/);
  });

  test('the disclosure sits with the anthropomorphic line, not somewhere else on the page', () => {
    // Adjacency is the whole point.
    const all = texts(renderedHome);
    const friend = all.findIndex((t) => /ask a friend who knows the city/.test(t));
    expect(friend).toBeGreaterThanOrEqual(0);
    expect(all[friend].endsWith(` ${DISCLOSURE}`)).toBe(true);
  });

  test('no em dash in the disclosure', () => {
    // house rule 1. An en dash is allowed in numeric ranges elsewhere on
    // the page; neither belongs in this sentence.
    expect(DISCLOSURE).not.toMatch(/[—–]/);
    const paragraph = texts(renderedHome).find((t) => t.includes(DISCLOSURE));
    expect(paragraph).toBeDefined();
    expect(paragraph).not.toMatch(/[—–]/);
  });
});

describe('the AI-crawler mirror carries the same disclosure', () => {
  test('api/marketing-page.js serves it verbatim', () => {
    expect(mirroredHome).toContainEqual(['p', FRIEND_PARAGRAPH]);
  });

  test('at the same index as the rendered page, so the mirror stays block for block', () => {
    expect(mirroredHome.indexOf(mirroredHome.find(([, t]) => t === FRIEND_PARAGRAPH)))
      .toBe(renderedHome.indexOf(renderedHome.find(([, t]) => t === FRIEND_PARAGRAPH)));
    // And the whole page, which is what aiCrawlerSurface.test.js guards.
    expect(mirroredHome).toEqual(renderedHome);
  });
});

describe('the logged-in app has a title of its own', () => {
  test('App.js writes document.title', () => {
    expect(APP).toMatch(/document\.title\s*=/);
  });

  test('it is the brand, not the landing page\'s marketing headline', () => {
    const writes = APP.match(/document\.title\s*=\s*'[^']*'/g) || [];
    expect(writes.length).toBeGreaterThan(0);
    expect(writes).toContain("document.title = 'Flock'");
    for (const write of writes) {
      expect(write).not.toMatch(/Nurturing friendship, one flock at a time/i);
    }
  });

  test('it runs once on mount, not on every render', () => {
    expect(APP).toMatch(/useEffect\(\(\) => \{\s*document\.title = 'Flock';\s*\}, \[\]\);/);
  });
});
