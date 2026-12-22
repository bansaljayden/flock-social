/** A venue's link, https://flockcorp.com/plan/<place id>, on the website and in the app. */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

jest.mock('../components/ui/BirdieBird', () => ({
  __esModule: true,
  default: () => null,
  BirdieStill: () => null,
  BirdNote: () => null,
  WARM_BIRD: {},
  BIRDIE: {},
}));

const fs = require('fs');
const path = require('path');

import PlanLink from '../website/PlanLink';
import { keptPlanPlace, KEPT_PLAN_KEY } from '../lib/planLink';

const PLACE = 'ChIJN1t_tDeuEmsRUsoyG83frY4';
const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');
const realLocation = window.location;

function at(pathname) {
  const assign = jest.fn();
  const replace = jest.fn();
  delete window.location;
  window.location = {
    href: `https://flockcorp.com${pathname}`,
    origin: 'https://flockcorp.com',
    pathname,
    search: '',
    hash: '',
    assign,
    replace,
  };
  return { assign, replace };
}

afterEach(() => {
  window.location = realLocation;
  localStorage.clear();
  sessionStorage.clear();
  document.head.querySelectorAll('meta[name="robots"]').forEach((m) => m.remove());
});

describe("the website's page for a venue's link", () => {
  test('signed out: a plain heading, Start a plan here, and a way in for an account', () => {
    at(`/plan/${PLACE}`);
    render(React.createElement(PlanLink));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Plan a night here with your friends');
    expect(screen.getByRole('button', { name: 'Start a plan here' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'I already have an account' })).toBeTruthy();
    expect(document.title).toBe('Plan a night | Flock');
    expect(document.head.querySelector('meta[name="robots"]').getAttribute('content')).toBe('noindex');
    // Nothing is kept until a button asks.
    expect(keptPlanPlace()).toBeNull();
  });

  test('both ways in keep the place for this tab first, then go to sign-up or sign-in', () => {
    const { assign } = at(`/plan/${PLACE}`);
    render(React.createElement(PlanLink));
    fireEvent.click(screen.getByRole('button', { name: 'Start a plan here' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenLastCalledWith('/signup');
    sessionStorage.removeItem(KEPT_PLAN_KEY);
    fireEvent.click(screen.getByRole('button', { name: 'I already have an account' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenLastCalledWith('/app');
    // This tab alone: nothing in the browser's shared storage.
    expect(localStorage.length).toBe(0);
  });

  test('a browser already signed in keeps the place and goes straight to the app', () => {
    localStorage.setItem('flockToken', 'a.b.c');
    const { replace } = at(`/plan/${PLACE}`);
    render(React.createElement(PlanLink));
    expect(replace).toHaveBeenCalledWith('/app');
    expect(keptPlanPlace()).toBe(PLACE);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Opening Flock.');
  });

  test('a bad id says it could not find the place, offers the app, and keeps nothing', () => {
    for (const bad of ['/plan/abc', '/plan/not%20a%20place', '/plan/a/b']) {
      localStorage.setItem('flockToken', 'a.b.c');
      const { assign, replace } = at(bad);
      const { unmount } = render(React.createElement(PlanLink));
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe("We couldn't find that place");
      expect(screen.getByRole('link', { name: 'Open Flock' }).getAttribute('href')).toBe('/app');
      expect(document.title).toBe('Place not found | Flock');
      expect(keptPlanPlace()).toBeNull();
      expect(assign).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
      unmount();
    }
  });

  test('the place id is read as it was written, since place ids are case sensitive', () => {
    const { assign } = at(`/plan/${PLACE}/`);
    render(React.createElement(PlanLink));
    fireEvent.click(screen.getByRole('button', { name: 'Start a plan here' }));
    expect(keptPlanPlace()).toBe(PLACE);
    expect(assign).toHaveBeenCalledWith('/signup');
  });

  test('the page looks nothing up and sends nothing', () => {
    const src = read('website', 'PlanLink.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).not.toMatch(/fetch\(|services\/api|XMLHttpRequest|maps\.googleapis/);
  });

  test('no dashes and no exclamation marks in what either state says', () => {
    for (const where of [`/plan/${PLACE}`, '/plan/abc']) {
      at(where);
      const { container, unmount } = render(React.createElement(PlanLink));
      expect([where, /[\u2013\u2014!]/.test(container.textContent)]).toEqual([where, false]);
      unmount();
    }
  });

  test('src/index.js serves it for /plan/<place id> on the web, never in the native shell', () => {
    expect(read('index.js')).toMatch(/id: 'plan-link',\n\s*test: \(p\) => p\.startsWith\('\/plan\/'\) && !isNativeShell,\n\s*load: \(\) => import\('\.\/website\/PlanLink'\),/);
  });

  test('the host serves the shell there, not indexed', () => {
    const redirects = read('..', 'cloudflare', '_redirects');
    expect(redirects.split('\n')).toContain('/plan/* / 200');
    const headers = read('..', 'cloudflare', '_headers');
    expect(headers).toMatch(/\n\/plan\/\*\n {2}X-Robots-Tag: noindex\n {2}Cache-Control: public, max-age=0, must-revalidate\n/);
  });

  test('not claimed in the association file yet: an installed app that cannot read it would open it', () => {
    expect(read('..', 'api', 'apple-app-site-association.js')).not.toMatch(/\/plan/);
  });
});
