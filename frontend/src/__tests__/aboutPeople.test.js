/**
 * /about's people and story.
 *
 * Pinned: each person has a round portrait spot above the name, and each
 * one's is the photo he sent (a file that exists, small; the maintainer's went up on
 * 2026-12-18, in place of his initials); the story and the bios carry no "coming soon"
 * placeholder any more; the story keeps its first line and says Flock started
 * in December 2025 (the month, his answer 2026-11-15); no school is named.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test aboutPeople --watchAll=false
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render } = require('@testing-library/react');

jest.mock('../website/LiveDemo', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/ui/BirdieBird', () => ({
  __esModule: true,
  default: () => null,
  WARM_BIRD: { body: '', head: '', flap: null, neck: '0 0' },
  BIRDIE: { body: '', head: '', flap: null, neck: '0 0' },
}));

const AboutPage = require('../website/AboutPage').default;
const PUBLIC = path.join(__dirname, '..', '..', 'public');
const flat = (s) => s.replace(/\s+/g, ' ').trim();

function page() {
  return render(React.createElement(AboutPage)).container;
}

test('each person has a portrait spot above the name', () => {
  const people = Array.from(page().querySelectorAll('.ab-person'));
  expect(people.map((p) => flat(p.querySelector('h3').textContent))).toEqual(['Jayden Bansal', 'Asad Ali']);
  for (const p of people) {
    const first = p.firstElementChild;
    expect(first.classList.contains('ab-portrait')).toBe(true);
    expect(first.nextElementSibling.tagName).toBe('H3');
  }
});

test('Asad\'s portrait is his photo, a real small file, with an empty alt beside his name', () => {
  const asad = Array.from(page().querySelectorAll('.ab-person')).find((p) => /Asad Ali/.test(p.textContent));
  const img = asad.querySelector('img.ab-portrait');
  expect(img).not.toBeNull();
  expect(img.getAttribute('alt')).toBe('');
  const files = [img.getAttribute('src'), ...img.getAttribute('srcset').split(',').map((s) => s.trim().split(' ')[0])];
  for (const src of new Set(files)) {
    expect(src).toMatch(/^\/people\/asad-ali-\d+\.webp$/);
    const file = path.join(PUBLIC, src);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.statSync(file).size).toBeLessThan(40 * 1024);
  }
});

test('Jayden\'s portrait is his photo too, a real small file, and no initials are left on the page', () => {
  const c = page();
  const jayden = Array.from(c.querySelectorAll('.ab-person')).find((p) => /Jayden Bansal/.test(p.textContent));
  const img = jayden.querySelector('img.ab-portrait');
  expect(img).not.toBeNull();
  expect(img.getAttribute('alt')).toBe('');
  const files = [img.getAttribute('src'), ...img.getAttribute('srcset').split(',').map((s) => s.trim().split(' ')[0])];
  expect(new Set(files).size).toBe(2);
  for (const src of new Set(files)) {
    expect(src).toMatch(/^\/people\/jayden-bansal-\d+\.webp$/);
    const file = path.join(PUBLIC, src);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.statSync(file).size).toBeLessThan(40 * 1024);
  }
  expect(c.querySelector('.ab-portrait-initials')).toBeNull();
});

test('the story and the bios are filled out: no "coming soon", first line kept, started in December 2025', () => {
  const c = page();
  const story = c.querySelector('section[aria-labelledby="ab-h-story"]');
  const people = c.querySelector('section[aria-labelledby="ab-h-people"]');
  expect(flat(story.textContent)).not.toMatch(/coming soon/i);
  expect(flat(people.textContent)).not.toMatch(/coming soon/i);
  const paras = Array.from(story.querySelectorAll('p')).map((p) => flat(p.textContent));
  expect(paras[0]).toBe('Flock exists because the group chat kept killing perfectly good Friday nights.');
  expect(paras.length).toBeGreaterThanOrEqual(3);
  expect(paras.join(' ')).toMatch(/started building Flock in December 2025/);
  for (const person of people.querySelectorAll('.ab-person')) {
    expect(person.querySelectorAll('p').length).toBeGreaterThanOrEqual(3);
  }
  // No school named for either of them (two competitions' own names say
  // "High School", so this reads only the story and the people).
  expect(`${story.textContent} ${people.textContent}`).not.toMatch(/Moravian|High School|Academy/i);
});

test('each person has a LinkedIn link of their own, under the name, with no tracking on it', () => {
  const people = Array.from(page().querySelectorAll('.ab-person'));
  const links = people.map((p) => p.querySelector('.ab-link a'));
  expect(links.map((a) => a.getAttribute('href'))).toEqual([
    'https://www.linkedin.com/in/jayden-bansal-9b968a3bb',
    'https://www.linkedin.com/in/asad-ali-ba0a41336',
  ]);
  for (const [i, a] of links.entries()) {
    // A profile address copied from the LinkedIn app ends in ?utm_source=...
    expect(a.getAttribute('href')).not.toMatch(/[?#]/);
    expect(a.textContent).toBe('LinkedIn');
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.closest('.ab-link').previousElementSibling.tagName).toBe('H3');
    // Both read "LinkedIn", so the name is what tells them apart out loud.
    expect(a.getAttribute('aria-label')).toBe(`${['Jayden Bansal', 'Asad Ali'][i]} on LinkedIn`);
  }
});
