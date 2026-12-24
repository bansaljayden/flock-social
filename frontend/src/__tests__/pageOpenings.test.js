/** The files for /start, an invite link, a venue's links and the sign-in pages carry what the page itself draws first. */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GoogleOAuthProvider } from '@react-oauth/google';
import StartPlan from '../website/StartPlan';
import GuestInvite from '../website/GuestInvite';
import PlanLink from '../website/PlanLink';
import AuthOpening, { firstAuthScreen } from '../components/auth/AuthOpening';
import LoginScreen from '../components/auth/LoginScreen';
import SignupScreen from '../components/auth/SignupScreen';
import VenueLoginScreen from '../components/auth/VenueLoginScreen';

const { OPENINGS, authOpeningScript } = require('../../scripts/build-cloudflare.js');

const inside = (html) => { const el = document.createElement('div'); el.innerHTML = html; return el; };
const main = (html) => inside(html).querySelector('main');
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
    expect([route, inside(html).querySelectorAll('button, input, select, textarea, form, script').length]).toEqual([route, 0]);
  }
});

test("/claim: what main.js draws while a venue's link is read, for everybody", () => {
  expect(inside(OPENINGS['/claim'].html).innerHTML).toBe(inside(renderToStaticMarkup(<AuthOpening screen="claim" />)).innerHTML);
});

describe('/app and /signup, for somebody with no session', () => {
  const openings = [...inside(OPENINGS['/app'].html + OPENINGS['/signup'].html).children];
  const inFile = (screen) => openings.find((el) => el.getAttribute('data-opening-for') === screen);
  const Screens = {
    login: <LoginScreen />,
    signup: <SignupScreen />,
    venue: <VenueLoginScreen />,
    setup: <VenueLoginScreen startOnRegister />,
  };

  test('the file holds every sign-in screen its address can open', () => {
    expect(openings.map((el) => el.getAttribute('data-opening-for'))).toEqual(['login', 'venue', 'setup', 'signup']);
  });

  test.each(Object.keys(Screens))('%s: what main.js draws while it waits, and the title of the screen itself', (screen) => {
    const opening = inFile(screen).cloneNode(true);
    opening.removeAttribute('data-opening-for');
    expect(opening.outerHTML).toBe(inside(renderToStaticMarkup(<AuthOpening screen={screen} />)).innerHTML);
    const real = inside(renderToStaticMarkup(<GoogleOAuthProvider clientId="x">{Screens[screen]}</GoogleOAuthProvider>));
    for (const part of ['.auth-h1', '.auth-sub', '.auth-mark']) {
      const text = (el) => { const found = el.querySelector(part); return found && (found.getAttribute('src') || found.textContent); };
      expect([part, text(opening)]).toEqual([part, text(real)]);
    }
  });

  describe('the script that picks one', () => {
    const { source, url } = authOpeningScript();
    const run = (address) => {
      window.history.replaceState(null, '', address);
      const tag = document.createElement('script');
      tag.setAttribute('data-venue', '/static/js/venuelogin.0a0a0a0a.chunk.js');
      const current = Object.getOwnPropertyDescriptor(Document.prototype, 'currentScript');
      Object.defineProperty(document, 'currentScript', { configurable: true, value: tag });
      // eslint-disable-next-line no-new-func
      try { new Function(source)(); } finally { delete document.currentScript; if (current) Object.defineProperty(Document.prototype, 'currentScript', current); }
      return [document.documentElement.getAttribute('data-opening'), document.head.querySelectorAll('link[rel="preload"]').length];
    };
    afterEach(() => {
      document.documentElement.removeAttribute('data-opening');
      document.head.querySelectorAll('link[rel="preload"]').forEach((el) => el.remove());
    });

    test.each([
      ['/app', 0], ['/app/', 0], ['/signup', 0], ['/signup?venue=true', 0], ['/app?venue=1', 0], ['/app?setup=1', 0],
      ['/app?venue=true', 1], ['/app?venue=true&setup=1&find=Escape%20Room', 1],
    ])('%s: the one App.js opens there, and the venue screens asked for early only where they are next', (address, hints) => {
      const [picked, asked] = run(address);
      expect(picked).toBe(firstAuthScreen(window.location.pathname, window.location.search));
      expect(asked).toBe(hints);
    });

    test('with a session on this device, none', () => {
      localStorage.setItem('flockToken', 'a.b.c');
      expect(run('/app?venue=true')).toEqual([null, 0]);
    });

    test('its name changes with its bytes, since /static/ is kept for a year', () => {
      expect(url).toMatch(/^\/static\/js\/auth-opening\.[0-9a-f]{8}\.js$/);
    });
  });
});
