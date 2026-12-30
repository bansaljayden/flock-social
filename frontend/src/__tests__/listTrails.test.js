// The way down to a list page that search engines can show above its link (website/NightsPage.js).
import React from 'react';
import { render } from '@testing-library/react';
import NewYearsDay from '../website/NewYearsDay';
import NewYearsEve from '../website/NewYearsEve';
import NewYearsEveDrop from '../website/NewYearsEveDrop';
import NewYearsEveDrops from '../website/NewYearsEveDrops';
import NewYearsEveKids from '../website/NewYearsEveKids';
import ThingsToDo from '../website/ThingsToDo';
import ThisWeekend from '../website/ThisWeekend';
import Tonight from '../website/Tonight';
import Winter from '../website/Winter';
import WinterEvent from '../website/WinterEvent';

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-26T17:00:00Z'));
  global.fetch = jest.fn(() => new Promise(() => {}));
});
afterEach(() => { jest.useRealTimers(); delete global.fetch; window.history.replaceState(null, '', '/'); });

test.each([
  [Tonight, '/tonight', ['Weekly nights']],
  [Tonight, '/tonight/pittsburgh', ['Weekly nights', 'Pittsburgh']],
  [Tonight, '/tonight/philadelphia/trivia', ['Weekly nights', 'Philadelphia', 'Trivia']],
  [ThisWeekend, '/this-weekend/philadelphia', ['This weekend', 'Philadelphia']],
  [ThingsToDo, '/things-to-do/philadelphia', ['Things to do', 'Philadelphia']],
  [NewYearsEve, '/new-years-eve/philadelphia', ["New Year's Eve", 'Philadelphia']],
  [NewYearsEveDrops, '/new-years-eve/drops', ["New Year's Eve", 'Drops']],
  [NewYearsEveDrops, '/new-years-eve/fireworks', ["New Year's Eve", 'Fireworks']],
  [NewYearsEveKids, '/new-years-eve/kids', ["New Year's Eve", 'For kids']],
  [NewYearsEveDrop, '/new-years-eve/drops/hershey-kiss-raise', ["New Year's Eve", 'Drops', 'Hershey Kiss Raise']],
  [NewYearsDay, '/new-years-day/polar-plunges', ["New Year's Day", 'Polar bear plunges']],
  [Winter, '/winter/ice-festivals', ['Winter', 'Ice festivals']],
  [WinterEvent, '/winter/ice-festivals/lititz-fire-and-ice-festival', ['Winter', 'Ice festivals', 'Lititz Fire & Ice Festival']],
])('%p at %s names each step down to it', (Page, address, names) => {
  window.history.replaceState(null, '', address);
  const { container } = render(<Page />);
  const trails = [...container.querySelectorAll('script[type="application/ld+json"]')].map((tag) => JSON.parse(tag.textContent)).filter((d) => d['@type'] === 'BreadcrumbList');
  expect(trails).toHaveLength(1);
  const steps = trails[0].itemListElement;
  expect(steps.map((s) => [s.position, s.name])).toEqual(['Flock', ...names].map((name, i) => [i + 1, name]));
  const parts = address.split('/').slice(1);
  expect(steps.map((s) => s.item)).toEqual(['', ...parts].map((_, i) => `https://www.flockcorp.com/${parts.slice(0, i).join('/')}`));
});
