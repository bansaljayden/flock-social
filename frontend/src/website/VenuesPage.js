import React, { useEffect } from 'react';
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

        <section className="lp-sec lp-sec-paper" aria-labelledby="vn-h-free">
          <div className="lp-wrap vn-free">
            <div>
              <h2 id="vn-h-free">What a verified venue gets for free</h2>
              <ul className="lp-list">
                <li>See the flocks with you in their vote, up to a week ahead</li>
                <li>Put deals on your card and in the vote</li>
                <li>List your events there too</li>
                <li>Reply to reviews from people who went</li>
                <li>Print a QR code that starts a plan with you</li>
              </ul>
            </div>
            <figure className="lp-plate">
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
          </div>
        </section>

        <section className="lp-sec lp-sec-sand" aria-labelledby="vn-h-setup">
          <div className="lp-wrap">
            <h2 id="vn-h-setup">How to get verified</h2>
            <p className="lp-lead">
              Make a venue account, confirm its email and pick your business from
              the list. If that email address is on your venue’s own website, you
              are verified on the spot. If it isn’t, we check by hand that the
              venue is yours, so nobody else can post as you.
            </p>
          </div>
        </section>

        <section className="lp-sec lp-sec-paper" aria-labelledby="vn-h-nights">
          <div className="lp-wrap">
            <h2 id="vn-h-nights">Your trivia night may already be listed</h2>
            <p className="lp-lead">
              Flock keeps public lists of <a href="/tonight">weekly trivia, bingo, karaoke and live music</a>{' '}
              by area, and anyone can start a plan from one. If yours is missing
              or out of date, <a href={`mailto:${CONTACT_EMAIL}?subject=Our%20weekly%20night`}>email us</a> and
              we’ll fix it.
            </p>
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
