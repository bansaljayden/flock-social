import React, { Suspense, useEffect, useRef, useState } from 'react';
import './LandingPage.css';
import SiteFooter from './SiteFooter';
import AnnotatedShot from './AnnotatedShot';
import HeroReel from './HeroReel';
import { REEL } from './reelShots';
import { ANNOTATIONS } from './landingAnnotations';
import displayFontUrl from '../fonts/Fraunces-var.woff2';
import { NAV_LINKS, MENU_LINKS } from './SiteNav';
import AppStoreBadge from './AppStoreBadge';
import AppStoreListing from './AppStoreListing';

/* The live demo is code-split, and this is load-bearing rather than tidiness.
   LiveDemo pulls in maplibre-gl, which webpack emits as a 1.06 MB chunk. As a
   static import it landed in this page's chunk GROUP, and React.lazy does not
   resolve until every chunk in the group has arrived, so the marketing page
   rendered nothing at all until a map engine nobody had scrolled to yet had
   finished downloading. Split out and mounted on approach, the hero's critical
   path stays small and the map does not touch the network until you are within
   a screen of it. */
const LiveDemo = React.lazy(() => import('./LiveDemo'));

const API = process.env.REACT_APP_API_URL || 'https://api.flockcorp.com';

/* Fraunces sets the h1, this page's largest contentful element. It is the
   same file src/index.css declares for the app, so webpack emits it once and
   this preload is a hit for that @font-face. The Pages build already sends it
   as a preload with the HTML (build-cloudflare.js routePreloads); this covers
   every other host and a local build. `crossorigin` is not optional: fonts
   are fetched in CORS mode even same-origin, and a preload without it is a
   second, wasted download rather than a hit. */
if (typeof document !== 'undefined' && !document.querySelector('link[data-lp-font]')) {
  const l = document.createElement('link');
  l.rel = 'preload';
  l.as = 'font';
  l.type = 'font/woff2';
  l.href = displayFontUrl;
  l.crossOrigin = 'anonymous';
  l.setAttribute('data-lp-font', '');
  document.head.appendChild(l);
}

// Inbound mail: Cloudflare Email Routing forwards this to the maintainer's
// inbox (set up 2026-08-12). Outbound stays on Resend.
const CONTACT_EMAIL = 'social@flockcorp.com';

// Flock's code is public; the hero's code link opens it.
const GITHUB_URL = 'https://github.com/bansaljayden/flock-social';


/* The Flock mark: the actual logo, served from a 64px derivative. The nav mark
   renders at 32 CSS px and the footer one at 24, so 64 covers both at 2x;
   /logo192.png stays for index.html's icon link and the manifest. */
const Mark = ({ size = 32, lazy = false }) => (
  <img
    src="/marks/logo-64.png?v=2"
    width={size} height={size}
    alt=""
    aria-hidden="true"
    {...(lazy ? { loading: 'lazy', fetchPriority: 'low' } : {})}
    style={{ borderRadius: '50%', display: 'block' }}
  />
);

/* FLOCK IS ON THE APP STORE. Apple released 1.0 for iPhone on 2026-11-04, and
   the page carries Apple's own badge twice, never on the same screen: in the
   hero beside the dated line, and as the first thing in #get. AppStoreBadge.js
   holds the artwork, the link and Apple's rules. The homemade "Coming soon to
   the App Store" badge that came before it (a standalone Apple logo and a
   modifier Apple does not provide) left the page on 2026-10-21 and stays gone. */
const APP_STORE_RELEASED = '2026-11-04';

/* No scroll-reveal animation on this page, deliberately. Sections sliding in
   as you scroll is the most recognizable AI-built-site tell (DESIGN-STANDARD.md
   A10), and the content is better off just being there. */

/* Holds a below-the-fold thing's space and only mounts it once you are within
   a screen of it. This is NOT a reveal: nothing fades, nothing moves, and the
   box is the same size before and after, so the page does not shift. It exists
   because the live demo's map engine is expensive at load and useless at the
   top of the page. No IntersectionObserver (old Safari, any prerender) means
   render now. A first Tab press mounts everything, so the keyboard order never
   steps over an unmounted control. */
/* `settle` keeps it unmounted through the page's first seconds even when it
   starts inside the margin: until the visitor scrolls, or the browser has had
   an idle moment well after load. On a slow phone the map engine's start-up
   was the longest freeze of the first load (about 0.3 s, measured at 4x CPU,
   2026-10-21), landing while the hero film and the app script also started. */
function WhenNear({ margin = '700px', settle = false, className, hold, id, children }) {
  const ref = useRef(null);
  const [near, setNear] = useState(typeof IntersectionObserver !== 'function');

  useEffect(() => {
    if (near) return undefined;
    const el = ref.current;
    if (!el) return undefined;

    let inRange = false;
    let calm = !settle;
    const go = () => { if (inRange && calm) setNear(true); };
    const io = new IntersectionObserver((entries) => {
      inRange = entries.some((e) => e.isIntersecting);
      go();
    }, { rootMargin: margin });
    io.observe(el);

    const onKey = (e) => { if (e.key === 'Tab') setNear(true); };
    window.addEventListener('keydown', onKey);

    let timer = 0;
    let idle = 0;
    const settled = () => { calm = true; go(); };
    const afterLoad = () => {
      timer = window.setTimeout(() => {
        idle = typeof window.requestIdleCallback === 'function'
          ? window.requestIdleCallback(settled, { timeout: 3000 })
          : window.setTimeout(settled, 500);
      }, 2000);
    };
    if (settle) {
      window.addEventListener('scroll', settled, { passive: true, once: true });
      if (document.readyState === 'complete') afterLoad();
      else window.addEventListener('load', afterLoad, { once: true });
    }

    return () => {
      io.disconnect();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', settled);
      window.removeEventListener('load', afterLoad);
      window.clearTimeout(timer);
      if (idle && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idle);
      window.clearTimeout(idle);
    };
  }, [near, margin, settle]);

  return (
    <div ref={ref} id={id} className={className} style={hold}>
      {near ? children : null}
    </div>
  );
}

/* THE FLOCK PRO LINE EXISTS ONLY WHILE PRO IS ON SALE. It asks the public
   /api/pro-offer endpoint, which answers available only when web checkout is
   switched on and every part of it is configured, and carries the prices
   Stripe will charge. Until then nothing renders, so the homepage never
   advertises something nobody can buy and never prints a price the checkout
   would not charge. A failed request is the same as "not on sale". The limits
   are the ones the backend enforces with the paywall on:
   services/birdieUsage.js (10 a day free, 150 with Pro) and
   services/forecastUsage.js (30 a month free). */
function useProOffer() {
  const [offer, setOffer] = useState(null);
  useEffect(() => {
    let live = true;
    fetch(`${API}/api/pro-offer`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live && d && d.available && Array.isArray(d.plans) && d.plans.length) setOffer(d); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return offer;
}

function ProOfferCard({ offer }) {
  const monthly = offer.plans.find((p) => p.id === 'monthly');
  const yearly = offer.plans.find((p) => p.id === 'yearly');
  const lead = monthly || yearly;
  const tax = offer.taxAdded ? ' plus tax' : '';
  return (
    <div className="lp-plan">
      <h3>Flock Pro</h3>
      <div className="lp-plan-price">
        {lead.label}
        <small>
          {lead.id === 'monthly' ? 'a month' : 'a year'}
          {monthly && yearly ? `, or ${yearly.label} a year` : ''}
          {tax}
        </small>
      </div>
      <p className="lp-plan-note">For whoever plans the most. Cancel online any time.</p>
      <ul className="lp-list">
        <li>Everything in Free</li>
        <li>150 Birdie messages a day instead of 10</li>
        <li>Crowd levels and forecasts for every venue (Free covers 30 a month)</li>
        <li>A heads-up push before your spot gets packed</li>
      </ul>
      <a className="lp-btn lp-btn-navy" href="/pro">Get Flock Pro</a>
    </div>
  );
}

// The hero's background film (public/bg-city.mp4, 388 KB): a city at night.
export const HERO_VIDEO = '/bg-city.mp4';
// Its first frame as a still (public/hero-city-still.webp, 27 KB): the video's
// poster, so the city is in the hero from the first paint.
export const HERO_STILL = '/hero-city-still.webp';

// No waitlist form since 2026-11-05. It collected emails "to hear the moment
// the iPhone app is out", and the app is out, so #get offers the App Store and
// the web sign-up instead. backend/routes/waitlist.js stays: the addresses it
// holds, their unsubscribe links, and any copy of the old page still open in a
// browser all depend on it.

/* One Friday plan, the way it actually runs in the app. It replaced a
   numbered 01-04 grid and three feature spreads that each restated the
   product; the order is the order a group meets the features in. Every claim
   is checked against the code that does it:
     guests answer, vote and add a budget from a link   routes/guest.js, migration 071
     one rounded-down ceiling, published once           routes/budget.js bandCeiling + settledCeiling
     "Still in?" with a deadline                        ChatDetail.js, migration 072
     events show only on a verified venue's card        GET /public-events (venueDashboard.js)
     Venmo and Cash App links, Zelle instructions       the bill split sheet
   The plates beside the beats are real captures in <figure>s, which the
   crawler copy excludes (aiCrawlerSurface.test.js); the dead chat above them
   is the only mock, and it is a mock of a group chat, not of Flock. */

export default function LandingPage() {
  const proOffer = useProOffer();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const menuBtnRef = useRef(null);
  const wasMenuOpen = useRef(false);
  const heroVideoRef = useRef(null);

  // The city behind the hero (2026-10-21: "make the background of this the
  // animated video of the city"). The markup carries no source, so the film
  // never competes with the first paint: the file is attached only once the
  // page has loaded and the browser is idle, and not at all with "reduce
  // motion" on or a data saver. Until it plays, and in those cases instead,
  // the hero shows the film's first frame as a still (its poster). Without
  // the still, that frame, painted seconds after load, was the page's largest
  // paint: LCP 5.4 s on a throttled phone (Lighthouse, 2026-10-29).
  useEffect(() => {
    const video = heroVideoRef.current;
    if (!video) return undefined;
    const reduce = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const conn = navigator.connection;
    const saver = Boolean(conn && (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || '')));
    if (reduce || saver) return undefined;
    let cancelled = false;
    let idleId = null;
    const start = () => {
      if (cancelled) return;
      video.muted = true;
      video.src = HERO_VIDEO;
      const played = video.play();
      if (played && typeof played.catch === 'function') played.catch(() => {});
    };
    const whenIdle = () => {
      idleId = typeof window.requestIdleCallback === 'function'
        ? window.requestIdleCallback(start, { timeout: 2500 })
        : window.setTimeout(start, 400);
    };
    if (document.readyState === 'complete') whenIdle();
    else window.addEventListener('load', whenIdle, { once: true });
    return () => {
      cancelled = true;
      window.removeEventListener('load', whenIdle);
      if (idleId !== null) {
        if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
        window.clearTimeout(idleId);
      }
    };
  }, []);

  // While the panel is open: page scroll is locked on the ROOT element (a lock
  // on <body> makes <body> the scroll container and the sticky bar sticks to
  // the document instead of the screen), Escape closes, and Tab cycles inside
  // the panel and the menu button.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const panel = menuRef.current;
    const btn = menuBtnRef.current;
    if (!panel) return undefined;

    const root = document.documentElement;
    const bar = window.innerWidth - root.clientWidth;
    const prevOverflow = root.style.overflow;
    const prevPad = document.body.style.paddingRight;
    root.style.overflow = 'hidden';
    if (bar > 0) {
      document.body.style.paddingRight = `${bar}px`;
      document.body.style.setProperty('--lp-scrollbar', `${bar}px`);
    }

    const first = panel.querySelector('a[href]');
    if (first) first.focus();

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const items = [btn, ...panel.querySelectorAll('a[href]')].filter(Boolean);
      if (!items.length) return;
      const i = items.indexOf(document.activeElement);
      const next = e.shiftKey
        ? items[(i <= 0 ? items.length : i) - 1]
        : items[i === -1 || i === items.length - 1 ? 0 : i + 1];
      e.preventDefault();
      next.focus();
    };

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      root.style.overflow = prevOverflow;
      document.body.style.paddingRight = prevPad;
      document.body.style.removeProperty('--lp-scrollbar');
    };
  }, [menuOpen]);

  // Closing hands focus back to the button that opened it.
  useEffect(() => {
    if (wasMenuOpen.current && !menuOpen && menuBtnRef.current) {
      menuBtnRef.current.focus();
    }
    wasMenuOpen.current = menuOpen;
  }, [menuOpen]);

  useEffect(() => {
    document.title = 'Flock | Nurturing friendship, one flock at a time';
    const d = document.querySelector('meta[name="description"]');
    if (d) d.setAttribute('content', 'Flock is how a group decides where to go out. Your friends vote on the place, and everyone’s budget stays private.');
  }, []);

  /* While the panel is open the rest of the document is inert, so a screen
     reader's virtual cursor cannot walk into the page behind it. Not
     aria-modal: the close control is the menu button in the header, outside
     the panel. `inert: true`, a real boolean (React 19 treats '' as false). */
  const pageInert = menuOpen ? { inert: true } : {};

  return (
    // lp-home: rules only the home page takes from the stylesheet it shares
    // with About, How it works, AI, Flux and Research (the lead's 18px floor).
    <div className="lp lp-home">
      <a className="lp-skip" href="#lp-main">Skip to the main content</a>

      {/* ---------------- nav ---------------- */}
      <header className={`lp-nav${menuOpen ? ' is-menu-open' : ''}`}>
        <div className="lp-wrap lp-nav-in">
          <a className="lp-brand" href="/"><Mark /> Flock</a>
          <nav className="lp-nav-links" aria-label="Sections">
            {NAV_LINKS.map((l) => (
              <a key={l.href} href={l.href}>{l.label}</a>
            ))}
          </nav>
          <a className="lp-btn lp-btn-cream lp-nav-open" href="/app">Open Flock</a>
          <button
            type="button"
            ref={menuBtnRef}
            className={`lp-menu-btn${menuOpen ? ' is-open' : ''}`}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="lp-menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span className="lp-menu-bars" aria-hidden="true">
              <span className="lp-menu-bar" />
              <span className="lp-menu-bar" />
            </span>
          </button>
        </div>
      </header>
      {/* The bar is position: fixed (see .lp-nav); this holds its place. */}
      <div className="lp-nav-space" aria-hidden="true" />

      {/* ---------------- menu panel ---------------- */}
      <div
        id="lp-menu"
        ref={menuRef}
        className={`lp-menu${menuOpen ? ' is-open' : ''}`}
      >
        <nav className="lp-menu-in" aria-label="Site menu">
          {MENU_LINKS.map((l) => (
            <a
              key={l.href}
              className="lp-menu-link"
              href={l.href}
              aria-current={l.href === '/' ? 'page' : undefined}
              onClick={() => setMenuOpen(false)}
            >
              {l.label}
            </a>
          ))}
          <a
            className="lp-btn lp-btn-cream lp-btn-lg lp-menu-cta"
            href="/app"
            onClick={() => setMenuOpen(false)}
          >
            Open Flock
          </a>
        </nav>
      </div>

      <main id="lp-main" tabIndex={-1} {...pageInert}>

      {/* ---------------- hero ----------------
          The tagline, then what Flock is for in plain words, and one row of
          actions: start a plan, or Apple's badge with the day Flock went on
          the App Store (2026-11-04). The code on GitHub is a plain link under
          the row (2026-11-06), so the two real ways in lead. The old status line there (browser
          today, iPhone app in review, the DECA award) came out on 2026-10-21,
          and the award is on /about. Flat navy: the soft glow at the top of a
          dark hero is the stock generated-site hero, and nothing in a printed
          field guide glows. The phone is a plate in the margin with a caption,
          the field guide's own device and the honest way to say the screen is
          real. */}
      <section className="lp-hero lp-on-navy" aria-labelledby="lp-h-hero">
        {/* Decoration: muted, looping, out of the tab order and hidden from
            screen readers. Its source is attached after load (the effect
            above); functions/_lib/range.js answers Safari's byte ranges. */}
        <video
          ref={heroVideoRef}
          className="lp-hero-video"
          muted
          loop
          playsInline
          preload="none"
          poster={HERO_STILL}
          aria-hidden="true"
          tabIndex={-1}
        />
        <div className="lp-wrap lp-hero-in">
          <div className="lp-hero-copy">
            <h1 id="lp-h-hero">Nurturing friendship, <span className="lp-keep">one flock at a time.</span></h1>
            <p className="lp-lead">
              Flock is an app that helps a group of friends finalize plans by
              integrating artificial intelligence <span className="lp-keep">&amp; industry-leading</span> features
              while providing venues with insights into consumer demand.
            </p>
          </div>

          {/* One row of actions: start a plan on the web, or get the iPhone
              app (Apple's badge, and the day Flock went on the App Store).
              A sibling of .lp-hero-copy, not a child, on purpose: everything
              in there rises on arrival, and Apple's badge never moves, so
              this row stays still too. The period is for a screen reader and
              the crawler copy; on screen the line break does its job. Now on
              the App Store is a blush pill, the second accent, under navy
              words. */}
          <div className="lp-hero-actions">
            <a className="lp-btn lp-btn-cream lp-btn-lg" href="/signup">Start a plan</a>
            <div className="lp-hero-store">
              <AppStoreBadge className="lp-appstore" />
              <p className="lp-hero-store-note">
                <strong>Now on the App Store</strong>
                <span className="lp-sr">. </span>
                <span className="lp-hero-store-date">
                  Released <time dateTime={APP_STORE_RELEASED}>November 4, 2026</time>
                </span>
              </p>
            </div>
          </div>
          {/* The code, on GitHub in a new tab so the page stays open: a plain
              link under the row, quieter than the two ways in above it. */}
          <p className="lp-hero-code">
            <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">Want to know the code?</a>
          </p>
        </div>
        {/* The screens, full width under the words (his ask, 2026-10-21):
            a strip that drifts, stops under the pointer and lifts the screen
            it is on. HeroReel.js has the reasoning; the shots are REEL. */}
        <HeroReel shots={REEL} />
      </section>

      {/* ---------------- crowd levels and the demo ----------------
          The one thing on the page a generator cannot fake, so it comes second,
          straight after the hero. #crowds stays on the section and #try on the
          demo, so the footer link and the menu link each land somewhere. */}
      <section className="lp-sec lp-sec-paper lp-live" id="crowds" aria-labelledby="lp-h-crowds">
        <div className="lp-wrap">
          <div className="lp-live-top">
          <div className="lp-live-head">
            <h2 id="lp-h-crowds">See how busy it will be before anyone leaves.</h2>
            {/* What the number is since 2026-11-01 (CROWD_SERVE_MODE=model;
                research paper 5.1 and 5.2): where a venue has a weekly curve,
                that curve plus Starling's forecast of how far the hour departs
                from it (2.8.0-starling since the ship of 2026-11-26,
                v2.6.0-starling before it; a delta model whose inputs include
                the weather and the venues around it, model_metadata.json
                feature_names). A venue with no curve gets the category table
                or the rule engine, what is typical for its kind of place
                (lib/crowd.js), never the model.
                No live reading has come in since 2026-11-25 15:59 UTC (the
                provider's subscription was cancelled at 11:08 EST, 16:08 UTC,
                that day), so the copy names none. The trailing offset is one
                of 2.8.0's inputs (recent_offset; v2.6.0 added it after the
                model at weight 0.5), and it is empty too: every reading in its
                28-day window (mlPredictor.js OFFSET_WINDOW_HOURS) is one the
                provider generated, and the label quarantine
                (backend/services/labelQuarantine.json, 2026-11-28) keeps those
                out of serving. "Will be": every number is
                a forecast. The quieter pick is the venue card's own suggestion. */}
            <p className="lp-lead">
              Search any place below. Where Flock knows a place’s usual week,
              its crowd model, Starling, forecasts how far each hour will run
              above or below that week, based on things like the weather and the
              venues nearby. Everywhere else, Flock goes by what’s typical for
              that kind of place. Packed? It suggests a quieter spot nearby.
            </p>
            {/* crowdEngine.js needs MIN_CALIBRATION_REPORTERS (3) distinct
                verified reporters for the same hour of the week, give or take
                an hour (routes/crowd.js feedbackWindow), filed in the last 28
                days, before reports move anything; below that the model's
                answer stands. Only verified reports count (routes/crowd.js
                reads venue_feedback.verified = true), so the line says
                "Verified". That flag does not prove anyone was in the
                building (crowdEngine.js says why), so the line says when the
                reports are from and never that people there made the number.
                Check-ins do not feed the number at all. */}
            <p className="lp-live-note">
              Once three different people file verified reports for the same
              time of week, a venue’s score for that hour moves. Only reports
              from the last four weeks count.
            </p>
            {/* The two pages behind this number, as one line: /ai for the
                models (it says plainly what the card serves today), /flux for
                the counter being built. Teasers only; the 3D lives on /flux. */}
            <p className="lp-live-note lp-live-more">
              We’re building <a href="/flux">Flux</a>, a box that counts the people
              in a venue and never sends Flock a picture. The four models in Flock are
              on <a href="/ai">How the AI works</a>.
            </p>
          </div>
          <img
            className="lp-art lp-live-art"
            src="/art/crowd-busy-480.webp"
            srcSet="/art/crowd-busy-480.webp 480w, /art/crowd-busy-960.webp 960w"
            sizes="(min-width: 960px) 420px, min(360px, 90vw)"
            width="480" height="154"
            loading="lazy" decoding="async"
            alt=""
          />
          </div>
          {/* 800px of lead: the demo is loading and drawing before it reaches
              the screen. The holder is the demo's own height, so nothing shifts
              when it mounts. It is #try, the menu's "Try the demo". */}
          <WhenNear id="try" className="lpd-hold" margin="300px" settle>
            <Suspense fallback={null}><LiveDemo /></Suspense>
          </WhenNear>
        </div>
      </section>

      {/* ---------------- one Friday plan ----------------
          The Friday is the one in the captures: the Friday Night Crew flock,
          The Copper Finch, Asad's bill. Each plate is a real screen of the
          web app (scripts/capture-screenshots.mjs, seeded demo data, venue
          pictures drawn rather than photographed), so the story and the
          pictures are the same night. The dead chat that opens it sits on
          navy (the maintainer, 2026-10-21), so its bird is a beige sparrow: the
          navy wrens vanish on a navy band. */}
      <section className="lp-sec lp-sec-navy lp-on-navy" id="how" aria-labelledby="lp-h-how">
        <div className="lp-wrap">
          <h2 id="lp-h-how" className="lp-friday-title">Everyone said yes. Then the chat went quiet.</h2>
          <p className="lp-lead lp-friday-lead">
            The same Friday in Flock takes five steps, and nobody has to carry it.
          </p>

          {/* The dead plan as it goes today: a group chat on an iPad (the maintainer,
              2026-10-21: "make a ipad screen mock up ... showing the plan
              dead"). Everyone is in, nobody picks, and two days later it starts
              over. Drawn in HTML, not a capture, so it is sharp at every size
              and costs no image; a generic messages look, no product name or
              logo. Landscape with the conversation list where there is room,
              the conversation alone on a phone. `lp-chat` keeps it out of the
              crawler copy, like the chat it replaced. The sparrow still takes
              off beside it. */}
          <div className="lp-friday-open">
          <figure className="lp-chat lp-tablet">
            <div className="lp-tablet-screen">
              <div className="lp-tablet-list" aria-hidden="true">
                <p className="lp-tablet-title">Messages</p>
                <p className="lp-tablet-row is-on"><b>Friday Night Crew</b><time>Thu</time><span>I’m good with anything</span></p>
                <p className="lp-tablet-row"><b>Mom</b><time>Thu</time><span>are you home for dinner</span></p>
                <p className="lp-tablet-row"><b>Asad Ali</b><time>Wed</time><span>lmk when you’re free</span></p>
                <p className="lp-tablet-row"><b>Kaitlyn Brennan</b><time>Tue</time><span>lmaooo</span></p>
              </div>
              <div className="lp-tablet-chat">
                <div className="lp-tablet-head">
                  <span className="lp-tablet-faces" aria-hidden="true"><i>N</i><i>K</i><i>T</i></span>
                  <b>Friday Night Crew</b>
                  <span>5 people</span>
                </div>
                <div className="lp-tablet-msgs">
                  <p className="lp-tablet-when"><b>Thursday</b> 4:02 PM</p>
                  <p className="lp-tablet-from">Nick</p>
                  <p className="lp-bub">we should all hang out this weekend</p>
                  <p className="lp-bub is-me">yesss I’m down</p>
                  <p className="lp-tablet-from">Kaitlyn</p>
                  <p className="lp-bub">same, where tho</p>
                  <p className="lp-bub is-me">idk what do you guys want</p>
                  <p className="lp-tablet-from">Tommy</p>
                  <p className="lp-bub">I’m good with anything</p>
                  <p className="lp-tablet-when"><b>Sunday</b> 1:37 PM</p>
                  <p className="lp-tablet-from">Asad</p>
                  <p className="lp-bub">ok fr next weekend</p>
                </div>
                <p className="lp-tablet-input" aria-hidden="true">Message</p>
              </div>
            </div>
            <figcaption className="lp-fig-cap">Seen by five. Nobody went.</figcaption>
          </figure>
          <img
            className="lp-art lp-friday-art"
            src="/art/spot-flap-240.webp"
            srcSet="/art/spot-flap-240.webp 240w, /art/spot-flap-480.webp 480w"
            sizes="(min-width: 900px) 290px, 180px"
            width="240" height="308"
            loading="lazy" decoding="async"
            alt=""
          />
          </div>

        </div>
      </section>

      {/* ---------------- the five beats ----------------
          Each beat is its own full-width band, paper and navy in turn, so each
          step of the night reads as its own (the maintainer, 2026-10-21: "cream, then
          dark blue, then cream"). Each beat is its time, headline and line
          beside the capture of that moment with its parts named
          (AnnotatedShot), or, where the beat has no screen, a painted scene.
          From 960px the words sit to the SIDE, the sides alternating down the
          page, and every note is on the phone's far side from the words
          (his third look: "text to the side not on top ... both text boxes on
          the other side"); on a phone the words come first, at the content
          edge, over the picture. Flat grounds, no gradients and no shadows. Every capture on
          the site is the dark theme, the hero's own. #birdie and #money stay
          on the beats they always named, for old links. The notes, and the
          measured box of each thing they name, are in landingAnnotations.js. */}
      <section className="lp-sec lp-sec-paper lp-beat-band" aria-labelledby="lp-h-beat-1">
        <div className="lp-wrap lp-beat-row">
          {/* The invitation: a wren holding the folded note while a sparrow
              and a robin lean in. Over its words on a phone, left of them
              from 960px. */}
          <img
            className="lp-art lp-beat-scene is-invite"
            src="/art/step-start-480.webp"
            srcSet="/art/step-start-480.webp 480w, /art/step-start-960.webp 960w"
            sizes="min(400px, 84vw)"
            width="480" height="243"
            loading="lazy" decoding="async"
            alt=""
          />
          <div className="lp-beat">
            <p className="lp-beat-when">Thursday, 4:10 PM</p>
            <h3 id="lp-h-beat-1">the maintainer starts a flock.</h3>
            <p>
              Friday Night Crew, 8 o’clock, four friends invited. Anyone without
              the app joins from a link <span className="lp-keep">(budget too)</span>, no account needed.
            </p>
          </div>
        </div>
      </section>
      <section className="lp-sec lp-sec-navy lp-on-navy lp-beat-band" id="birdie" aria-labelledby="lp-h-beat-2">
        <div className="lp-wrap lp-beat-row">
          <div className="lp-beat">
            <p className="lp-beat-when">Thursday, 6:30 PM</p>
            <h3 id="lp-h-beat-2">Three places go to a vote.</h3>
            <p>
              Nick asks Birdie for somewhere cheaper, the way you’d ask a friend
              who knows the city, and drops its pick in the chat.
            </p>
            {/* FTC AI disclosure, in the page's own voice where Birdie is
                marketed. MIRRORED in api/marketing-page.js PAGE_BLOCKS.home;
                aiCrawlerSurface.test.js requires the two to match. */}
            <p className="lp-beat-note">
              Birdie is AI. It runs on Google Gemini, and the crowd numbers it
              quotes are the app’s own.
            </p>
          </div>
          <AnnotatedShot id="vote" {...ANNOTATIONS.vote} />
        </div>
      </section>
      <section className="lp-sec lp-sec-paper lp-beat-band" id="money" aria-labelledby="lp-h-beat-3">
        <div className="lp-wrap lp-beat-row is-flip">
          <div className="lp-beat">
            <p className="lp-beat-when">Friday, noon</p>
            <h3 id="lp-h-beat-3">The budgets come in privately.</h3>
            {/* budget.js publishes nothing until the budget settles (everyone
                going has answered with at least three members' amounts in, or
                the creator locks it once three have), and then a figure
                rounded down to a band so it is nobody's own number (bandCeiling). The
                vote and Discover then drop places priced over it
                (getMaxPriceLevel in ChatDetail.js and ExploreScreen.js). */}
            <p>
              Everyone types what they can spend. The group only ever sees one
              number, rounded down, and the places Flock suggests stay under it.
            </p>
            <p className="lp-beat-note">
              It appears when everyone going has answered or the creator locks
              it, and only once at least three members have shared an amount.
            </p>
          </div>
          <AnnotatedShot id="budget" {...ANNOTATIONS.budget} />
        </div>
      </section>
      <section className="lp-sec lp-sec-navy lp-on-navy lp-beat-band" aria-labelledby="lp-h-beat-4">
        <div className="lp-wrap lp-beat-row">
          <div className="lp-beat">
            <p className="lp-beat-when">Friday, 7:15 PM</p>
            <h3 id="lp-h-beat-4">“Still in?”</h3>
            {/* The plan coming together, so its yes wears Flock's second
                accent, blush, as the app's Locked in does: a fill under navy
                words (LandingPage.css .lp-blush-mark). */}
            <p>
              Before the deadline, the chat asks who’s still in. All five say{' '}
              <span className="lp-blush-mark">yes</span>, and one last crowd check shows The Copper Finch filling up.
            </p>
          </div>
          {/* All five said yes, so the flock heads out together, flying off
              to the right: under the words on a phone, beside them from
              960px. Three beige sparrows, two robins
              and two wrens: on navy the wrens hold by their white breasts and
              the pale edges of their wings, the robins by their orange ones. */}
          <img
            className="lp-art lp-beat-scene is-flight"
            src="/art/step-go-480.webp"
            srcSet="/art/step-go-480.webp 480w, /art/step-go-960.webp 960w"
            sizes="min(520px, 90vw)"
            width="480" height="243"
            loading="lazy" decoding="async"
            alt=""
          />
        </div>
      </section>
      <section className="lp-sec lp-sec-paper lp-beat-band" aria-labelledby="lp-h-beat-5">
        <div className="lp-wrap">
          <div className="lp-beat-row is-flip">
            <div className="lp-beat">
              <p className="lp-beat-when">Saturday morning</p>
              <h3 id="lp-h-beat-5">Asad paid, so Flock splits it.</h3>
              <p>$142.60 with the tip comes to $28.52 each.</p>
            </div>
            <AnnotatedShot id="bill" {...ANNOTATIONS.bill} />
          </div>
          <p className="lp-friday-more">
            Every step, and a three-minute video of the app, is on{' '}
            <a href="/how-it-works">How it works</a>.
          </p>
        </div>
      </section>

      {/* ---------------- safety ----------------
          What SOS does, in the order a person needs it, beside the two real
          things: the sheet the app shows and the email it sends. Every line
          below is checked against the code that does it:
            two taps, armed then sent                 EmergencySheet.js (4 s arm)
            email to the trusted contacts             routes/safety.js POST /alert
            in-app alert to a confirmed plan's people  SOS_FLOCK_WINDOW_HOURS = 12
            an update when a fix comes in later       updateKind 'location' | 'moved'
            "Tell them I'm OK", the all clear          POST /alert/cancel, safety_alert_cancelled
            Flock does not call 911                   the sheet's own line
          On the light stone band, where the watcher-bird painting reads. The
          email is set as a document, exactly the lines the backend sends
          (landingPageClaims.test.js checks each one), with no decoration. */}
      <section className="lp-sec lp-sec-sand" id="safety" aria-labelledby="lp-h-safety">
        <div className="lp-wrap lp-safety">
          <div className="lp-safety-head">
            <img
              className="lp-art lp-safety-art"
              src="/art/safety-360.webp"
              srcSet="/art/safety-360.webp 360w, /art/safety-720.webp 720w"
              sizes="(min-width: 900px) 260px, 220px"
              width="360" height="289"
              loading="lazy" decoding="async"
              alt=""
            />
            <h2 id="lp-h-safety">If something goes wrong, two taps tell your people where you are.</h2>
            <p className="lp-lead">
              Sharing your live location with the flock is optional, and off until
              you turn it on. SOS is a separate button.
            </p>
          </div>
          <div className="lp-safety-body">
            <div className="lp-safety-facts">
              <div>
                <h3>Who hears</h3>
                <p>
                  Your trusted contacts, by email. Anyone on a confirmed plan with
                  you that starts within twelve hours either side gets an alert in
                  the app.
                </p>
              </div>
              <div>
                <h3>What they get</h3>
                <p>
                  Your name, the time, a map link if your phone has a fix, and how
                  accurate that fix is. A fix that comes in late follows as an update.
                </p>
              </div>
              <div>
                <h3>When you’re OK</h3>
                <p>
                  Tap “Tell them I’m OK” and everyone it reached gets the all clear.
                </p>
              </div>
              <div>
                <h3>What it won’t do</h3>
                <p>
                  Call 911 for you. That’s why it’s the first button on the sheet.
                </p>
              </div>
            </div>
            <ul className="lp-list lp-safety-rules">
              <li>No background tracking, ever</li>
              <li>Report and block on any message or profile</li>
            </ul>
          </div>
          {/* The sheet with its three buttons named, and beside it the email
              the second button sends. Share Location emails the same
              contacts your location alone (POST /api/safety/share-location). */}
          <div className="lp-safety-exhibits">
            <AnnotatedShot id="sos" {...ANNOTATIONS.sos} />
            {/* The real SOS email as one of the contacts opens it: a mail
                app's header, then the body the backend sends, laid out and
                coloured as the template in routes/safety.js lays it out (the
                pink alert box, the red map button, Arial). Every line is the
                template's, and landingPageClaims.test.js checks each one. The
                coordinates are a spot in Old City, where the Friday plan is. */}
            <div className="lp-sos-mail">
              <div className="lp-mail-head">
                <p className="lp-mail-subject">🚨 Emergency Alert from the maintainer</p>
                <div className="lp-mail-from">
                  <img className="lp-mail-avatar" src="/marks/logo-64.png?v=2" width="36" height="36" alt="" loading="lazy" />
                  <div className="lp-mail-who">
                    <p className="lp-mail-sender"><span className="lp-mail-label">From</span> <span className="lp-mail-name">Flock</span> <span className="lp-mail-addr">alerts@flockcorp.com</span></p>
                    <p className="lp-mail-to"><span>to me</span><span>Sep 26, 11:42 PM</span></p>
                  </div>
                </div>
              </div>
              <div className="lp-mail-body">
                <div className="lp-mail-alert">
                  <p className="lp-mail-h1">Emergency Alert</p>
                  <p className="lp-mail-needs"><strong>the maintainer</strong> needs help</p>
                </div>
                <p className="lp-mail-p">the maintainer has triggered an emergency alert on the <strong>Flock</strong> app and may need your assistance.</p>
                <p className="lp-mail-cta"><span className="lp-mail-button">View Location on Map</span></p>
                <p className="lp-mail-gray">Coordinates: 39.949614, -75.144012</p>
                <p className="lp-mail-gray">Accurate to about 15 m.</p>
                <p className="lp-mail-gray">You are one of 2 people the maintainer asked us to alert.</p>
                <p className="lp-mail-time-line">Alert sent at 9/26/2026, 11:42:04 PM EDT</p>
                <p className="lp-mail-small">This is an automated safety alert from the Flock app. If this is an emergency, call your local emergency number. Replying to this message does not reach the maintainer.</p>
              </div>
              <p className="lp-sos-cap">The actual email, word for word.</p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- venues ----------------
          EVERY LINE WAS CHECKED AGAINST THE BACKEND. A free venue account:
          GET /incoming-flocks (flocks with the venue in their vote, seven days
          ahead), POST /promotions + GET /public-promotions/:placeId (deals on the
          card), events through GET /public-events/:placeId (verified venues
          only), and replies over public reviews. Roost, the venue plan, carries
          GET /intelligence and the advisor (requirePro); nothing is charged
          while VENUE_BILLING_ENABLED is off. There is no promoted placement and
          no slow-night push: do not add either until a route does it.
          Deals, like events, are served only for a verified venue
          (GET /public-promotions joins vp.verified = true).
          On navy since 2026-10-21 (the maintainer), one paragraph and one button; the
          rest of the venue offer is the venue column under Pricing. */}
      <section className="lp-sec lp-sec-navy lp-on-navy lp-venues" id="venues" aria-labelledby="lp-h-venues">
        <div className="lp-wrap lp-venues-in">
          <div className="lp-venues-copy">
            <h2 id="lp-h-venues">Run a bar or a restaurant?</h2>
            <p className="lp-lead">
              Once your venue is verified, a free account shows which flocks have
              you in their vote this week, and you can put a deal on your venue’s
              card while they decide.
            </p>
            <p className="lp-venues-note">
              We’re building <a href="/flux">Flux</a>, a box over the door that
              shows which tables are free, seated, waiting on a server or ready
              to clear.
            </p>
            <div className="lp-venues-actions">
              <a className="lp-btn lp-btn-cream" href={`mailto:${CONTACT_EMAIL}?subject=Flock%20for%20venues`}>
                Email us about your venue
              </a>
            </div>
          </div>
          {/* The dashboard with four of its parts named: Create Event, the
              Flocks With You in Their Vote panel, each flock's status chip,
              and an event's edit and remove buttons. Events show on the card
              only for a verified venue, and the first note says so. */}
          <AnnotatedShot id="venue" {...ANNOTATIONS.venue} />
        </div>
      </section>

      {/* ---------------- pricing ----------------
          A rate sheet, not a SaaS table: free for the people planning, Pro only
          while it is really on sale (useProOffer), and the venue plan named
          for what it is. The words shown before the offer answers, or when
          it cannot, are also what crawlers get (api/marketing-page.js never
          asks), so they hold whether Pro is on sale or not: planning is free,
          and the free crowd line names no allowance. They said "you and your
          friends don’t pay" until 2026-11-13, false once Pro went on sale. */}
      <section className="lp-sec lp-sec-sand" id="pricing" aria-labelledby="lp-h-pricing">
        <div className="lp-wrap">
          <div className="lp-pricing-head">
          <div>
          <h2 id="lp-h-pricing">Free for your friend group.</h2>
          <p className="lp-lead lp-pricing-lead">
            {proOffer
              ? 'Planning with your friends is free, with no ads. Flock Pro is optional, for whoever plans the most. Venues are where Flock will make its money.'
              : 'Planning with your friends is free, with no ads. Venues are where Flock will make its money.'}
          </p>
          </div>
          <img
            className="lp-art lp-pricing-art"
            src="/art/spot-seed-240.webp"
            srcSet="/art/spot-seed-240.webp 240w, /art/spot-seed-480.webp 480w"
            sizes="160px"
            width="240" height="232"
            loading="lazy" decoding="async"
            alt=""
          />
          </div>

          <div className={proOffer ? 'lp-plans lp-plans-3' : 'lp-plans'}>
            <div className="lp-plan">
              <h3>Free</h3>
              <div className="lp-plan-price">$0</div>
              <p className="lp-plan-note">No card needed.</p>
              <ul className="lp-list">
                <li>Unlimited flocks and friends</li>
                <li>Venue voting and group chat</li>
                {/* With Pro on sale the free tier is 30 venues a month
                    (services/forecastUsage.js); before that it is every venue.
                    The line without an offer says neither, since it is also
                    what shows while the offer loads (see the pricing note).
                    "Before that" is the global switch, PAYWALL_ENABLED, and this
                    page speaks to the public, for whom it is the only switch.
                    The review list (PAYWALL_PREVIEW_USER_IDS) meters a few named
                    accounts, App Review's demo account among them, while the
                    switch is off; /api/pro-offer is asked without an account and answers for
                    the public, so this line changes only when the switch flips. */}
                <li>{proOffer ? 'Crowd levels for 30 venues a month' : 'Crowd levels'}</li>
                <li>Budget matching and bill splitting</li>
                <li>SOS and trusted contacts</li>
              </ul>
              <a className="lp-btn lp-btn-navy" href="/signup">Create your account</a>
            </div>

            {proOffer && <ProOfferCard offer={proOffer} />}

            <div className="lp-plan">
              <h3>For venues</h3>
              {/* Roost has been on sale in the venue dashboard since venue
                  billing went on (2026-11-10); this said "not on sale yet"
                  until 2026-11-13. No price here: every screen reads the one
                  constant (venuePricingDecision.test.js), and Stripe's is
                  what the dashboard shows. */}
              <div className="lp-plan-price">Free account<small>Roost, the paid plan, is sold in the venue dashboard</small></div>
              <p className="lp-plan-note">Roost adds your own hour-by-hour forecast. Every verified venue gets these free:</p>
              <ul className="lp-list">
                <li>See the flocks with you in their vote</li>
                <li>Put deals on your card</li>
                <li>List your events there too</li>
                <li>Reply to reviews from people who went</li>
              </ul>
              <a className="lp-btn lp-btn-navy" href={`mailto:${CONTACT_EMAIL}?subject=Flock%20for%20venues`}>
                Email us
              </a>
              <p className="lp-venue-signin">
                Already have a venue account? <a href="/app?venue=true">Sign in</a>
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------- get the app ----------------
          The waitlist's band until 2026-11-05, the day after Flock went on the
          App Store. Apple's badge comes first; the line under it is for anyone
          without an iPhone, and /signup takes them on the web today. Then the
          listing itself, a picture of Apple's page linked to it
          (AppStoreListing.js): beside the words from 1100px, under them on
          anything narrower. #get stays the id, for old links. */}
      <section className="lp-cta lp-on-navy" id="get" aria-labelledby="lp-h-get">
        <div className="lp-wrap lp-cta-in lp-get-in">
          <div>
            <h2 id="lp-h-get">Give the next plan a fighting chance.</h2>
            <p className="lp-lead lp-get-lead">
              Flock is on the App Store, free for iPhone.
            </p>
            <div className="lp-get-store">
              <AppStoreBadge className="lp-appstore lp-appstore-lg" />
            </div>
            <p className="lp-get-web">
              No iPhone? Flock runs in your browser too.{' '}
              <span className="lp-get-web-go"><a href="/signup">Create your account</a>.</span>
            </p>
          </div>
          <AppStoreListing />
        </div>
      </section>
      </main>

      {/* ---------------- footer ----------------
          The shared SiteFooter, landing variant. The class stays lp-footer: the
          crawler-surface extraction excludes `footer.lp-footer` by that exact
          selector. pageInert is spread through so the footer goes inert behind
          the open menu. */}
      <SiteFooter
        variant="landing"
        className="lp-footer"
        brand={<a className="lp-brand" href="/"><Mark size={24} lazy /> Flock</a>}
        {...pageInert}
      />
    </div>
  );
}
