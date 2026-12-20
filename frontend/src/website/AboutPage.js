import React, { useEffect } from 'react';
import './LandingPage.css';
import './AboutPage.css';
import SiteFooter from './SiteFooter';
import SiteNav, { useSiteMenu } from './SiteNav';
import AppStoreBadge from './AppStoreBadge';
import { LISTING_ID } from './AppStoreListing';
import { shareThisPage } from './shareCard';
import { COMPETITIONS, HONORS } from './competitions';
import { FLOCK_DESCRIPTION } from './flockDescription';

const CONTACT_EMAIL = 'social@flockcorp.com';
const YOUTUBE_URL = 'https://www.youtube.com/@flock-social2026';

//   on the App Store since November 4, 2026                               Apple released 1.0; apps.apple.com/app/id6781442127
//   Roost sold in the venue dashboard since November 10, 2026 (VENUE_BILLING_ENABLED=true);
//     Flock Pro on sale on the web since November 13, 2026 (PAYWALL_ENABLED=true)
//   Starling makes the number on a venue's card wherever Flock knows      CROWD_SERVE_MODE=model since 2026-11-01; a venue with no usual week
//     the venue's usual week                                              gets its kind's pattern or the rule engine (crowdEngine.js)
//   with live readings, the forecast was within 10 points of the real     backend/services/servedAccuracy.json previous_weights (55.2, 119,939
//     reading 55% of the time on 119,939 readings, against 31% for the    rows); the chart's 30.9 is ResearchPage.js FORECAST, the paper's
//     popular-times chart                                                 September study (Section 6)
//   without them Starling runs about level with the chart, with a         Miami's 9,912 real readings, never trained on, none with a reading
//     smaller average miss                                                from the hour before: 27.0 / 38.3 within 10 / 15 and a 25.2-point
//                                                                         miss against the chart's 28.4 / 38.5 and 28.4 (the paper's 7.2)
// The November retrain's test (2.8.0-starling on the readings of November 12
// to 25) is not quoted here: those readings were generated from the
// provider's own weekly forecast, and the result was withdrawn on 2026-11-27
// (the paper's 7.2; /research says so).
const DESCRIPTION = 'Flock brings friends together and venues to life. It is made by Jayden Bansal (Solo Technical Founder & CEO) and Asad Ali (Growth & Competitions Lead).';

// A person with no photo shows their initials in the same circle.
const PEOPLE = [
  {
    name: 'Jayden Bansal',
    initials: 'JB',
    linkedin: 'https://www.linkedin.com/in/jayden-bansal-9b968a3bb',
    role: 'Solo Technical Founder & CEO',
    line: 'An 11th grader in Pennsylvania who started Flock and builds all of it, from the app to the Flux sensor.',
    more: 'That covers the iPhone app and the website, Birdie, Starling, and Owl, the model inside Flux that counts people from heat. He also published Flock’s research on forecasting crowds and counting people, in two papers.',
    photo: { src: '/people/jayden-bansal-280.webp', srcSet: '/people/jayden-bansal-280.webp 280w, /people/jayden-bansal-520.webp 520w' },
  },
  {
    name: 'Asad Ali',
    initials: 'AA',
    linkedin: 'https://www.linkedin.com/in/asad-ali-ba0a41336',
    role: 'Growth & Competitions Lead',
    line: 'On Flock since late August 2026.',
    more: 'He leads Flock’s growth and its competition entries. With Jayden he took Flock into the Conrad Challenge’s Innovation Stage and is entering DECA’s Start-Up Business Plan and the Diamond Challenge. He also tests the app the way a new user would.',
    photo: { src: '/people/asad-ali-280.webp', srcSet: '/people/asad-ali-280.webp 280w, /people/asad-ali-520.webp 520w' },
  },
];

// How it started, past its first line (same rule as PEOPLE: only what the
// record holds).
const STORY = [
  'Flock exists because the group chat kept killing perfectly good Friday nights.',
  'Someone suggests a place. A few people react, nobody commits, and by the time the group agrees, the spot is packed or the night is gone. Jayden Bansal started building Flock in December 2025 to give a group one place to make the plan instead.',
  'In Flock a group starts a flock, votes on where to go and sees how busy each place will be before anyone leaves, from Starling, Flock’s crowd forecast model. Each person can set a budget, and the group sees only one rounded-down number. Birdie, Flock’s assistant, suggests places that fit, and the bill splits in the app at the end of the night.',
  'Asad Ali joined in August 2026 to grow it and take it to competitions. The timeline below has the rest, from the first website to the App Store.',
];

//   June 2026        the iPhone app rebuilt on the web app's code (June 17),
//                    first TestFlight build June 18
//   August 2026      flockcorp.com and Starling both went live August 12
//   August 2026      Asad Ali joined, late August (PEOPLE, below)
//   September 2026   Flock Social LLC organized, Pennsylvania
//   September 2026   the first Flux prototype ran, September 25
//   October 2026     the research paper, published here October 13
//   November 2026    Apple released Flock 1.0, November 4
//   November 2026    LionCage, November 6 (HONORS in competitions.js)
//   November 2026    AwardX International named Flock one of its 10 finalists,
//                    November 25, public from AwardX's own list on November 28
//                    (HONORS in competitions.js)
//   December 2026    3rd place and $500 in seed money in the Jacobson
//                    Institute's (University of Iowa) Fall 2026 Innovator
//                    Competition, December 16 (HONORS in competitions.js)
// The four competition dots carry the competition's logo, the same file the
// Competitions ledger shows; AwardX's carries both of its row's logos, AwardX's and
// LaunchX's. The App Store dot is the one set apart (.is-milestone), and its
// words "on the App Store" link to the picture of the listing on the home
// page (AppStoreListing.js); Apple's badge is in "Where things stand" below.
const TIMELINE = [
  { stage: 'It started', when: 'December 2025', date: '2025-12', what: 'Jayden began building Flock, an app for making plans with friends.' },
  { stage: 'First win', when: 'Early 2026', what: 'Flock’s Innovation Plan took 1st place at the Pennsylvania DECA state conference.', logo: { src: '/logos/competitions/deca.png', width: 640, height: 132 } },
  { stage: 'Changed course', when: 'June 2026', date: '2026-06', what: 'The iPhone app was rebuilt on the web app’s code, so one Flock runs everywhere, and the first build reached TestFlight.' },
  { stage: 'Went live', when: 'August 2026', date: '2026-08', what: 'flockcorp.com went live, with Starling, Flock’s crowd forecast model, forecasting in the app.' },
  { stage: 'Grew', when: 'August 2026', date: '2026-08', what: 'Asad Ali joined as growth and competitions lead.' },
  { stage: 'Became a company', when: 'September 2026', date: '2026-09', what: 'Flock Social LLC formed in Pennsylvania.' },
  { stage: 'Built hardware', when: 'September 2026', date: '2026-09', what: 'The first Flux sensor ran: a box that counts the people in a room without sending a picture.' },
  { stage: 'Published', when: 'October 2026', date: '2026-10', what: 'Flock published its research paper on forecasting crowds and counting people.' },
  { stage: 'Launched', when: 'November 2026', date: '2026-11', what: 'Flock is on the App Store.', milestone: true, link: { words: 'on the App Store', href: `/#${LISTING_ID}` } },
  { stage: 'Recognized', when: 'November 2026', date: '2026-11', what: '2nd place in the Technology category and the Rising Entrepreneur Award at LionCage, Penn State Great Valley.', logo: { src: '/logos/competitions/launchbox.png', width: 640, height: 166 } },
  { stage: 'Named a finalist', when: 'November 2026', date: '2026-11', what: 'Flock was named one of 10 finalists, out of 482 applications, in AwardX International, an entrepreneurship competition run by LaunchX.', logos: [{ src: '/logos/competitions/awardx.png', width: 640, height: 114 }, { src: '/logos/competitions/launchx.png', width: 192, height: 192 }] },
  { stage: 'Won seed money', when: 'December 2026', date: '2026-12', what: 'Flock took 3rd place and $500 in seed money in the Fall 2026 Innovator Competition, run by the Jacobson Institute at the University of Iowa.', logo: { src: '/logos/competitions/university-of-iowa.png', width: 640, height: 186 } },
];

// The competitions ledger's lead: the ones Flock is entering next and the
// ones it has been entered in (competitions.js says which is which).
const COMPETITIONS_LEAD = 'Where Flock competes.';

// An entry's words with one phrase in them made a link.
function withLink(what, { words, href }) {
  const at = what.indexOf(words);
  if (at < 0) return what;
  return (
    <>
      {what.slice(0, at)}
      <a href={href}>{words}</a>
      {what.slice(at + words.length)}
    </>
  );
}

export default function AboutPage() {
  const menu = useSiteMenu();
  const pageInert = menu.menuOpen ? { inert: true } : {};

  useEffect(() => {
    document.title = 'About Flock: Jayden Bansal and Asad Ali | Flock';
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);
    return shareThisPage('/about');
  }, []);

  return (
    <div className="lp ab">
      <a className="lp-skip" href="#ab-main">Skip to the main content</a>

      <SiteNav menu={menu} current="/about" />

      <main id="ab-main" tabIndex={-1} {...pageInert}>
        <section className="lp-sec lp-sec-navy lp-on-navy ab-hero" aria-labelledby="ab-h1">
          <div className="lp-wrap">
            <h1 id="ab-h1">About Flock</h1>
            <p className="lp-lead ab-lead">{FLOCK_DESCRIPTION}</p>
            <p className="ab-lead">
              Jayden Bansal and Asad Ali make it, as Flock Social LLC, a
              Pennsylvania company.
            </p>
          </div>
        </section>

        <section className="lp-sec lp-sec-paper" aria-labelledby="ab-h-story">
          <div className="lp-wrap ab-story">
            <div>
              <h2 id="ab-h-story">How it started</h2>
              {STORY.map((s) => <p key={s}>{s}</p>)}
            </div>
            <img
              className="lp-art ab-story-art"
              src="/art/spot-wren-perch-240.webp"
              srcSet="/art/spot-wren-perch-240.webp 240w, /art/spot-wren-perch-480.webp 480w"
              sizes="200px"
              width="240" height="267"
              decoding="async" fetchPriority="high"
              alt=""
            />
          </div>
        </section>

        <section className="lp-sec lp-sec-sand" aria-labelledby="ab-h-people">
          <div className="lp-wrap">
            <h2 id="ab-h-people">Who makes it</h2>
            {/* Each person's portrait above their name, round. */}
            <div className="ab-people">
              {PEOPLE.map((p) => (
                <div key={p.name} className="ab-person">
                  {p.photo ? (
                    <img
                      className="ab-portrait"
                      src={p.photo.src}
                      srcSet={p.photo.srcSet}
                      sizes="140px"
                      width="280" height="280"
                      loading="lazy" decoding="async"
                      alt=""
                    />
                  ) : (
                    <span className="ab-portrait ab-portrait-initials" aria-hidden="true">{p.initials}</span>
                  )}
                  <h3>{p.name}</h3>
                  {p.linkedin && (
                    <p className="ab-link">
                      {/* Two people, two links that both read "LinkedIn": the
                          name tells a screen reader whose each one is. */}
                      <a href={p.linkedin} aria-label={`${p.name} on LinkedIn`} target="_blank" rel="noopener noreferrer">LinkedIn</a>
                    </p>
                  )}
                  <p className="ab-role">{p.role}</p>
                  {p.line && <p>{p.line}</p>}
                  {p.more && <p>{p.more}</p>}
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-sec lp-sec-paper" aria-labelledby="ab-h-timeline">
          <div className="lp-wrap">
            <img
              className="lp-art ab-milestones-art"
              src="/art/spot-hop-240.webp"
              srcSet="/art/spot-hop-240.webp 240w, /art/spot-hop-480.webp 480w"
              sizes="180px"
              width="240" height="230"
              loading="lazy" decoding="async"
              alt=""
            />
            <h2 id="ab-h-timeline">Timeline</h2>
            {/*
                Spans, not paragraphs, inside each item, with a space between
                them, so the item reads as one line ("Went live August 2026
                flockcorp.com went live ...") to a screen reader and in the
                copy AI crawlers are served. The logo's alt is empty: the words
                name the competition. */}
            <ol className="ab-timeline">
              {TIMELINE.map((t) => (
                <li key={t.what} className={t.milestone ? 'is-milestone' : undefined}>
                  <span className="ab-tl-dot" aria-hidden="true" />
                  <span className="ab-tl-body">
                    <span className="ab-tl-head">
                      <span className="ab-tl-stage">{t.stage}</span>{' '}
                      {t.date
                        ? <time className="ab-when" dateTime={t.date}>{t.when}</time>
                        : <span className="ab-when">{t.when}</span>}
                    </span>{' '}
                    <span className="ab-what">{t.link ? withLink(t.what, t.link) : t.what}</span>
                  </span>
                  {(t.logos || t.logo) && (
                    <span className="ab-tl-logos">
                      {(t.logos || [t.logo]).map((l) => (
                        <span key={l.src} className="ab-tl-logo">
                          <img src={l.src} width={l.width} height={l.height} alt="" loading="lazy" decoding="async" />
                        </span>
                      ))}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Honors, from competitions.js, on the stone band between the milestones' paper
            and the competitions' navy. */}
        {HONORS.length > 0 && (
          <section className="lp-sec lp-sec-sand" aria-labelledby="ab-h-honors">
            <div className="lp-wrap">
              <h2 id="ab-h-honors">Honors</h2>
              {/* Drawn at 66 x 96, with a 2x file. */}
              <div className="ab-honors-row">
                <img
                  className="ab-honors-badge"
                  src="/art/honors-rosette-96.webp"
                  srcSet="/art/honors-rosette-96.webp 1x, /art/honors-rosette-192.webp 2x"
                  width={66}
                  height={96}
                  alt=""
                  aria-hidden="true"
                  decoding="async"
                  loading="lazy"
                />
                <ol className="ab-honors">
                  {HONORS.map((h) => (
                    <li key={h.what}>
                      {h.date
                        ? <time className="ab-when" dateTime={h.date}>{h.when}</time>
                        : <span className="ab-when">{h.when}</span>}{' '}
                      <span className="ab-what">{h.what}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </div>
          </section>
        )}

        {/* Competitions: a ledger on the navy, one entry to a row, from competitions.js. */}
        <section className="lp-sec lp-sec-navy lp-on-navy" aria-labelledby="ab-h-comps">
          <div className="lp-wrap">
            <h2 id="ab-h-comps">Competitions</h2>
            <p className="lp-lead">{COMPETITIONS_LEAD}</p>
            <div className="ab-comps">
              {COMPETITIONS.map((c) => (
                <div key={c.name} className="ab-comp">
                  <div className="ab-comp-logos">
                    {(c.logos || [c.logo]).map((l) => (
                      <div key={l.src} className="ab-comp-logo">
                        <img
                          src={l.src}
                          width={l.width}
                          height={l.height}
                          alt=""
                          loading="lazy"
                          decoding="async"
                        />
                      </div>
                    ))}
                  </div>
                  <div>
                    <h3>{c.name}</h3>
                    <p className="ab-comp-by">{c.organizer}</p>
                    <p className="ab-comp-team">{c.team}</p>
                  </div>
                  <p className="ab-comp-status">
                    {c.date ? <time dateTime={c.date}>{c.status}</time> : c.status}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-sec lp-sec-sand" aria-labelledby="ab-h-now">
          <div className="lp-wrap ab-now">
            <img
              className="lp-art ab-now-art"
              src="/art/venues-360.webp"
              srcSet="/art/venues-360.webp 360w, /art/venues-720.webp 720w"
              sizes="min(300px, 70vw)"
              width="360" height="274"
              loading="lazy" decoding="async"
              alt=""
            />
            <h2 id="ab-h-now">Where things stand</h2>
            <p>
              Flock is on the App Store for iPhone, and the web app is live at
              flockcorp.com.
            </p>
            <div className="ab-store">
              <AppStoreBadge className="lp-appstore" />
            </div>
            <p>
              Venues can make a free account, and
              Roost, the paid plan for venues, is sold in the venue dashboard. There’s
              a paid plan for people too, Flock Pro, with more Birdie, more crowd
              forecasts and crowd alerts, on sale <a href="/pro">on this site</a>{' '}
              since November 13, 2026. Buying it here unlocks it in the iPhone
              app too.
            </p>
            <p>
              Flux, a sensor that counts the people in a room, was tested on research footage. Testing in real venues
              comes next. Starling, Flock’s crowd model, makes the number on a
              venue’s card wherever Flock knows the venue’s usual week. With live
              readings, Flock’s forecast landed within 10 points of the real
              reading 55% of the time on 119,939 readings, against 31% for the
              popular-times chart. Without them Starling runs about level with
              the chart, with a smaller average miss.
            </p>
          </div>
        </section>

        <section className="lp-cta lp-on-navy" aria-labelledby="ab-h-contact">
          <div className="lp-wrap lp-cta-in">
            <div>
              <h2 id="ab-h-contact">Get in touch</h2>
              <p className="lp-lead ab-contact-lead">
                Email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> about
                anything, venues included. The pitch and anything new go up on{' '}
                <a href={YOUTUBE_URL} target="_blank" rel="noopener noreferrer">our YouTube channel</a>.
              </p>
              <p className="ab-fine">
                Flock Social LLC is not affiliated with Flock Safety or its license
                plate cameras.
              </p>
              <p className="ab-fine">
                The cartoon avatars Flock can make for you are drawn with the
                open-source <a href="https://www.dicebear.com">DiceBear</a> library,
                from artwork by Lisa Wischofsky (Adventurer) and Draftbit (Personas),
                both under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>,
                Pablo Stanley (Avataaars and Bottts), and DiceBear (Pixel Art, CC0).
              </p>
            </div>
          </div>
        </section>
      </main>

      <div {...pageInert}>
        <SiteFooter
          variant="landing"
          className="lp-footer"
          brand={(
            <a className="lp-brand" href="/">
              <img src="/marks/logo-64.png?v=2" width="24" height="24" alt="" aria-hidden="true" loading="lazy" style={{ borderRadius: '50%', display: 'block' }} />
              Flock
            </a>
          )}
        />
      </div>
    </div>
  );
}
