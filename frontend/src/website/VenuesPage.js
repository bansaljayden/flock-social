import React, { useEffect, useState } from 'react';
import './LandingPage.css';
import './VenuesPage.css';
import AnnotatedShot from './AnnotatedShot';
import { ANNOTATIONS } from './landingAnnotations';
import PhoneDevice from './PhoneDevice';
import SiteFooter from './SiteFooter';
import SiteNav, { useSiteMenu } from './SiteNav';
import { shareThisPage } from './shareCard';

// What a free venue account does is what LandingPage.js says under #venues and #pricing. A claim
// verifies itself when the owner's confirmed address is on the listing's own website
// (backend/services/venueClaimDecision.js).

const CONTACT_EMAIL = 'social@flockcorp.com';
const SETUP = '/app?venue=true&setup=1';
const DESCRIPTION = 'List your restaurant, bar or venue on Flock for free. See which groups of friends have you in their vote this week, and post a deal while they decide.';

const SAMPLE = 'The Copper Finch';
const RIVAL = 'Juniper Bowl';
const PARTY = 5;

// The same vote from both sides: the group's card, and the row a venue has for it.
function BothSides() {
  const [typed, setTyped] = useState('');
  const [pick, setPick] = useState(null);
  const [locked, setLocked] = useState(false);
  const name = typed.trim() || SAMPLE;
  const votes = { you: 2 + (pick === 'you' ? 1 : 0), rival: 2 + (pick === 'rival' ? 1 : 0) };
  const lost = locked && pick === 'rival';
  const startOver = () => { setPick(null); setLocked(false); };

  const option = (id, label) => (
    <button
      type="button"
      className={`vn-option${pick === id ? ' is-picked' : ''}`}
      aria-pressed={pick === id}
      disabled={locked}
      onClick={() => setPick(id)}
    >
      <span className="vn-option-fill" style={{ width: `${(votes[id] / PARTY) * 100}%` }} aria-hidden="true" />
      <span className="vn-option-name">{label}</span>
      <span className="vn-option-count">{votes[id]} of {PARTY}</span>
    </button>
  );

  return (
    <div className="vn-sides">
      <div className="vn-sign-side">
        <h2 id="vn-h-sides">Watch a group pick you</h2>
        <label className="vn-name">
          <span>What’s your place called?</span>
          <input
            type="text" value={typed} maxLength={32} placeholder={SAMPLE}
            autoComplete="off" onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <div className="vn-sign" aria-hidden="true">
          <img
            src="/art/venues-360.webp" srcSet="/art/venues-360.webp 360w, /art/venues-720.webp 720w"
            sizes="(max-width: 860px) 74vw, 360px" width="720" height="549" loading="lazy" decoding="async" alt=""
          />
          <span className="vn-sign-board"><span className={name.length > 18 ? 'is-long' : undefined}>{name}</span></span>
        </div>
      </div>

      <div className="vn-card">
        <h3>The group’s vote</h3>
        <p className="vn-card-sub">Friday at 8 PM. You have the last vote.</p>
        {option('you', name)}
        {option('rival', RIVAL)}
        {locked
          ? <button type="button" className="lp-btn vn-go" onClick={startOver}>Start over</button>
          : <button type="button" className="lp-btn lp-btn-cream vn-go" disabled={!pick} onClick={() => setLocked(true)}>Lock it in</button>}
      </div>

      <div className="vn-card">
        <h3>Your dashboard</h3>
        <p className="vn-card-sub">Flocks with you in their vote</p>
        <div className="vn-feed" aria-live="polite">
          {lost ? (
            <p className="vn-feed-gone">This group locked in {RIVAL}, so it left your list.</p>
          ) : (
            <div className="vn-row">
              <span><strong>Party of {PARTY}</strong><span>Fri 8:00 PM</span></span>
              <span className="vn-badge">{locked ? <><Check />Confirmed</> : 'Considering you'}</span>
            </div>
          )}
        </div>
        <p className="vn-card-sub">You see how many are coming and when, never who they are.</p>
      </div>
    </div>
  );
}

const Check = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 12.5 9.5 18 20 7.5" />
  </svg>
);

const Bird = ({ name, width, height, className = '' }) => (
  <img className={`vn-bird ${className}`} src={`/art/${name}-240.webp`} srcSet={`/art/${name}-240.webp 240w, /art/${name}-480.webp 480w`} sizes="120px" width={width} height={height} loading="lazy" decoding="async" alt="" />
);

const STEPS = [
  { bird: ['spot-wren-step', 480, 496], title: 'Make a venue account', text: 'It’s free. Confirm your email when we send the link.' },
  { bird: ['spot-seed', 480, 465], title: 'Pick your business', text: 'Find it in the list by name or address.' },
  { bird: ['spot-flap', 480, 616], title: 'Get verified', text: 'If your email address is on your venue’s own website, it happens on the spot. If it isn’t, we check by hand, so nobody else can post as you.' },
];

export default function VenuesPage() {
  const menu = useSiteMenu();
  const pageInert = menu.menuOpen ? { inert: true } : {};

  useEffect(() => {
    document.title = 'For restaurants, bars and venues: list yours free | Flock';
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);
    return shareThisPage('/venues');
  }, []);

  return (
    <div className="lp vn">
      <a className="lp-skip" href="#venues-main">Skip to the main content</a>

      <SiteNav menu={menu} current="/venues" />

      <main id="venues-main" tabIndex={-1} {...pageInert}>
        <section className="lp-sec lp-sec-navy lp-on-navy lp-venues" aria-labelledby="vn-h1">
          <div className="lp-wrap lp-venues-in">
            <div className="lp-venues-copy">
              <h1 id="vn-h1">Be the place the group picks</h1>
              <p className="lp-lead">
                On Flock, friends vote on where to go before they leave the
                house. A free venue account shows you the groups with your place
                in their vote this week, and you can post a deal while they
                decide.
              </p>
              <div className="lp-venues-actions">
                <a className="lp-btn lp-btn-cream" href={SETUP}>Set up your venue</a>
                <a className="lp-btn lp-btn-ghost" href={`mailto:${CONTACT_EMAIL}?subject=Flock%20for%20venues`}>
                  Email {CONTACT_EMAIL}
                </a>
              </div>
            </div>
            <AnnotatedShot id="venue" {...ANNOTATIONS.venue} />
          </div>
        </section>

        <section className="lp-sec lp-sec-navy lp-on-navy vn-try" aria-labelledby="vn-h-sides">
          <div className="lp-wrap"><BothSides /></div>
        </section>

        <section className="lp-sec lp-sec-paper" aria-labelledby="vn-h-free">
          <div className="lp-wrap">
            <h2 id="vn-h-free">What a verified venue gets for free</h2>
            <div className="vn-free">
              <figure className="vn-tile vn-tile-phone">
                <figcaption>
                  <h3>Your events on your card</h3>
                  <p>Friends see them while they’re choosing where to go.</p>
                </figcaption>
                <div className="lp-phone">
                  <PhoneDevice>
                    <img
                      className="lp-shot"
                      src="/screenshots/venue-card-events-dark-v4@2x.webp"
                      srcSet="/screenshots/venue-card-events-dark-v4-480w.webp 480w, /screenshots/venue-card-events-dark-v4@2x.webp 780w"
                      sizes="min(242px, 65vw)"
                      width="390" height="844"
                      loading="lazy" decoding="async"
                      alt="A verified venue’s card in Flock with three upcoming events under Happening here."
                    />
                  </PhoneDevice>
                </div>
              </figure>
              <div className="vn-tile">
                <h3>A week’s notice</h3>
                <p>See the flocks with you in their vote, up to seven days ahead.</p>
                <img className="vn-tile-art" src="/art/crowd-busy-480.webp" srcSet="/art/crowd-busy-480.webp 480w, /art/crowd-busy-960.webp 960w" sizes="(max-width: 860px) 80vw, 340px" width="960" height="308" loading="lazy" decoding="async" alt="" />
              </div>
              <div className="vn-tile">
                <h3>Deals in the vote</h3>
                <p>Post one and it shows on your card and beside your name.</p>
                <p className="vn-deal"><strong>Half-price wings</strong><span>Friday, 5 to 7 PM</span></p>
              </div>
              <div className="vn-tile">
                <h3>Reviews you can answer</h3>
                <p>They come from people who went.</p>
                <div className="vn-talk">
                  <p>Great patio, slow bar.</p>
                  <p>Thanks. We’ve added a second bartender on Fridays.</p>
                </div>
              </div>
              <div className="vn-tile vn-tile-qr">
                <div>
                  <h3>A QR code to print</h3>
                  <p>Someone scans it at the table and starts a plan with you.</p>
                </div>
                <img src="/art/venue-qr.svg" width="132" height="132" loading="lazy" decoding="async" alt="A QR code that opens Flock’s page for starting a plan." />
              </div>
            </div>
          </div>
        </section>

        <section className="lp-sec lp-sec-sand" aria-labelledby="vn-h-setup">
          <div className="lp-wrap">
            <h2 id="vn-h-setup">How to get verified</h2>
            <ol className="vn-steps">
              {STEPS.map(({ bird: [art, w, h], title, text }) => (
                <li key={title}>
                  <Bird name={art} width={w} height={h} />
                  <h3>{title}</h3>
                  <p>{text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="lp-sec lp-sec-paper" aria-labelledby="vn-h-nights">
          <div className="lp-wrap vn-nights">
            <div>
              <h2 id="vn-h-nights">Your trivia night may already be listed</h2>
              <p className="lp-lead">
                Flock keeps public lists of <a href="/tonight">weekly trivia, bingo, karaoke and live music</a>{' '}
                by area, and anyone can start a plan from one. If yours is missing
                or out of date, <a href={`mailto:${CONTACT_EMAIL}?subject=Our%20weekly%20night`}>email us</a> and
                we’ll fix it.
              </p>
            </div>
            <img src="/art/events-480.webp" srcSet="/art/events-480.webp 480w, /art/events-960.webp 960w" sizes="(max-width: 860px) 88vw, 520px" width="960" height="468" loading="lazy" decoding="async" alt="" />
          </div>
        </section>

        <section className="lp-cta lp-on-navy" aria-labelledby="vn-h-start">
          <div className="lp-wrap lp-cta-in">
            <div>
              <h2 id="vn-h-start">Set up your venue</h2>
              <p className="lp-lead">
                The account is free. Roost, the paid plan, adds your own
                hour-by-hour forecast and an advisor, and it is sold in the venue
                dashboard.
              </p>
              <div className="lp-cta-row">
                <a className="lp-btn lp-btn-cream lp-btn-lg" href={SETUP}>Set up your venue</a>
                <a className="lp-btn lp-btn-ghost lp-btn-lg" href="/ai#roost">See how Roost works</a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <div {...pageInert}>
        <SiteFooter variant="landing" className="lp-footer" />
      </div>
    </div>
  );
}
