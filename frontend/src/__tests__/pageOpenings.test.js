/** The files for /start, an invite link and a venue's link carry what the page itself draws first. */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import StartPlan from '../website/StartPlan';
import GuestInvite from '../website/GuestInvite';
import PlanLink from '../website/PlanLink';

const { OPENINGS } = require('../../scripts/build-cloudflare.js');

const main = (html) => { const el = document.createElement('div'); el.innerHTML = html; return el.querySelector('main'); };
const drawn = (url, Page) => {
  window.history.replaceState(null, '', url);
  return main(renderToStaticMarkup(<Page />));
};
const LINK = 'a'.repeat(24);
const PLACE = `ChIJ${'p'.repeat(23)}`;

afterEach(() => { localStorage.clear(); window.history.replaceState(null, '', '/'); });

test('/start: its heading, and the form is left to the script', () => {
  const page = drawn('/start', StartPlan);
  const later = page.querySelectorAll('form, footer');
  expect(later).toHaveLength(2);
  later.forEach((el) => el.remove());
  expect(main(OPENINGS['/start'].html).outerHTML).toBe(page.outerHTML);
});

test.each(['/i', '/w'])('%s/<token>: the loading view, whole', (route) => {
  const page = drawn(`${route}/${LINK}`, GuestInvite);
  expect(page.querySelector('[role="status"]').textContent).toBe('Loading the plan.');
  expect(main(OPENINGS[route].html).outerHTML).toBe(page.outerHTML);
});

test("/plan/<place id>: Flock's name, signed in or not, and never a button that cannot work yet", () => {
  const opening = main(OPENINGS['/plan'].html);
  const visitor = drawn(`/plan/${PLACE}`, PlanLink);
  expect(visitor.querySelectorAll('button')).toHaveLength(2);
  localStorage.setItem('flockToken', 'a.b.c');
  for (const page of [visitor, drawn(`/plan/${PLACE}`, PlanLink)]) {
    const wrap = page.querySelector('.pl-wrap');
    while (wrap.children.length > 1) wrap.lastElementChild.remove();
    expect(opening.outerHTML).toBe(page.outerHTML);
  }
});

test('no opening holds anything that waits for a script', () => {
  for (const [route, { html }] of Object.entries(OPENINGS)) {
    expect([route, main(html).querySelectorAll('button, input, select, textarea, form, script').length]).toEqual([route, 0]);
  }
});
