/**
 * The site describes Flock in one set of words (src/website/flockDescription.js).
 * The crawler pages, the structured data, llms.txt and the README cannot import
 * that file, so each carries its own copy; these tests hold the copies to it.
 */
import fs from 'fs';
import path from 'path';
import { FLOCK_DESCRIPTION, FLOCK_DESCRIPTION_SHORT } from '../website/flockDescription';
import { DEFAULT_CARD } from '../website/shareCard';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
// llms.txt and the README are wrapped by hand and keep straight quotes.
const flat = (s) => s.replace(/^> ?/gm, '').replace(/\u2019/g, "'").replace(/\s+/g, ' ');

const doc = () => new DOMParser().parseFromString(read('public', 'index.html'), 'text/html');

describe('one description of Flock, everywhere', () => {
  test('the short one is the first sentence of the full one', () => {
    expect(FLOCK_DESCRIPTION.startsWith(`${FLOCK_DESCRIPTION_SHORT} `)).toBe(true);
    expect(FLOCK_DESCRIPTION_SHORT.length).toBeLessThanOrEqual(160);
  });

  test('no school is named while Flock is in the Diamond Challenge', () => {
    expect(FLOCK_DESCRIPTION).not.toMatch(/Moravian|Academy/i);
  });

  test('index.html: the search, share and structured-data copies', () => {
    const d = doc();
    for (const sel of ['meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]']) {
      expect(d.querySelector(sel).getAttribute('content')).toBe(FLOCK_DESCRIPTION_SHORT);
    }
    expect(DEFAULT_CARD.description).toBe(FLOCK_DESCRIPTION_SHORT);
    const graph = JSON.parse(d.querySelector('script[type="application/ld+json"]').textContent)['@graph'];
    const of = (type) => graph.find((n) => n['@type'] === type).description;
    expect(of('Organization')).toBe(FLOCK_DESCRIPTION);
    expect(of('WebApplication')).toBe(FLOCK_DESCRIPTION);
    expect(of('WebSite')).toBe(FLOCK_DESCRIPTION_SHORT);
  });

  test('the pages written for crawlers, and the document they fall back to', () => {
    const src = read('api', 'marketing-page.js');
    expect(src).toContain(`<p>${FLOCK_DESCRIPTION}</p>`);
    expect(src).toContain(`["p", "${FLOCK_DESCRIPTION}"]`);
    expect(src).toContain(`description: '${FLOCK_DESCRIPTION_SHORT}'`);
  });

  test('an invite link with nothing to show falls back to the home page words', () => {
    const src = read('api', 'invite-preview.js').replace(/'\s*\+\s*'/g, '');
    expect(src).toContain(`'${FLOCK_DESCRIPTION_SHORT}'`);
  });

  test('llms.txt opens with it, and the README carries it', () => {
    const full = flat(FLOCK_DESCRIPTION);
    expect(flat(read('public', 'llms.txt')).startsWith(`# Flock ${full}`)).toBe(true);
    expect(flat(read('..', 'README.md'))).toContain(full);
  });
});
