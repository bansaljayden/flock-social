import React, { useEffect } from 'react';
import './LandingPage.css';
import './AiPage.css';
import SiteFooter from './SiteFooter';
import SiteNav, { useSiteMenu } from './SiteNav';
import StarlingGraphic from './StarlingGraphic';
import OwlGraphic from './OwlGraphic';
import { shareThisPage } from './shareCard';

// /ai, "How the AI works": the four models in Flock, one band each, built on
// the landing page's stylesheet like /how-it-works.
//
// The figures are stills of the Stevens pitch video's own composition, cut
// for the web (public/ai-figures/), and StarlingGraphic.js, an isometric
// drawing of Starling (2026-11-28, his ask). No figure carries a caption (his
// call, 2026-11-28: "get rid of all that fine print"); the alt text says what
// each one shows. Birdie has no figure: its page of the video shows a venue
// photo, which may not be republished.
//
// What the copy rests on (competitions/_shared/claims.md):
//   Starling is gradient-boosted decision trees, not a neural network:
//     3.0.0-starling, XGBoost, 2,000 trees up to 10 deep (model_metadata.json
//     best_params). It learns how far each hour moves from the venue's usual
//     week (label_type delta) from the hour, the weather, events and the kind
//     of venue; 31 training cities (training_cities); Miami, Barcelona and
//     Tokyo held out                                  C-040, C-042, C-159
//   the scores are the provider's 0 to 100 estimates, not head counts  C-058
//   where Flock knows the venue's usual week, the card's number starts there
//     (CROWD_SERVE_MODE=model since 2026-11-01)                       C-157
//   a venue can set its live number; groups see it credited to the place
//     (utils/venueLabel.js picks the noun); it lasts 90 minutes        C-131
//   Owl: a neural network of 718,550 weights on the Raspberry Pi inside
//     Flux; generated frames and 28 public datasets (models/NOTICE.md); it
//     has not run in a venue                                          C-112
//   Roost's advisor: numbers about the venue are filled in from its measured
//     facts, and a number it states that the facts do not back loses its
//     sentence (backend/services/advisorAnswer.js)            C-080, C-105
// No accuracy figure is quoted here: /research has them with their limits.

const DESCRIPTION = 'The four AI models in Flock: the crowd forecast, the Owl people counter, Roost’s advisor and Birdie, what each one reads and how it was checked.';

// Every figure, at the two widths each file was written at. fluxPages.test.js
// checks each file exists at the width it claims.
export const FIGURES = {
  // -v2 since 2026-10-28, when Roost's box stopped saying "zero digits", and
  // -v3 since 2026-11-26, when Starling's box stopped leading with the tree
  // count: a file kept at the same name is served from Cloudflare's edge cache.
  four: { base: '/ai-figures/four-models-v3', one: 1100, two: 2200, height: 483 },
  // Starling's figures, current since 2026-11-28 (his ask: "If they're still
  // the previous version then make them new"). trees-v2 is the pitch still with
  // its counter redrawn for today's 2,000 trees; settings and serve are cards
  // of real lines, in file order with "…" for lines left out, from
  // model_metadata.json (3.0.0-starling) and mlPredictor.js reconstructScore.
  trees: { base: '/ai-figures/starling-trees-v2', one: 1100, two: 2200, height: 197 },
  // map-v2 (2026-11-29, his ask: "a bigger map and a more detailed map ...
  // where the cities are pointed out"): Natural Earth countries, every one of
  // the 31 training cities named (model_metadata.json training_cities), the
  // three held-out cities ringed, the two real live-reading cities marked, and
  // zooms for the US and Canada and for Europe. Drawn by scratchpad mapgen.
  map: { base: '/ai-figures/starling-map-v2', one: 640, two: 1280, height: 473 },
  settings: { base: '/ai-figures/starling-settings', one: 640, two: 1280, height: 459 },
  serve: { base: '/ai-figures/starling-serve', one: 1100, two: 2200, height: 214 },
  band: { base: '/ai-figures/estimate-band', one: 900, two: 1800, height: 453 },
  pipeline: { base: '/ai-figures/owl-pipeline', one: 1100, two: 2200, height: 249 },
  owlCode: { base: '/ai-figures/owl-code', one: 640, two: 1280, height: 136 },
  flow: { base: '/ai-figures/owl-flow', one: 640, two: 1280, height: 107 },
};

const WIDE = '(min-width: 1160px) 1080px, calc(100vw - 40px)';
const HALF = '(min-width: 960px) 520px, calc(100vw - 40px)';

// Each model's box on the four-models figure, as a link down to its section
// (the maintainer, 2026-10-21: "let me click starling roost owl etc box and then it
// will route me to where it is on the page"). Boxes are in percent of the
// image, measured on four-models@2x.webp (2200 x 966) from the box outlines;
// four-models-v2 and -v3 changed only words inside the boxes (Roost's, then
// Starling's chip), and v3 is cut from its render at the same box, so they hold.
export const MODEL_LINKS = [
  { href: '#starling', label: 'Starling', box: [0.95, 2.17, 35.77, 31.78] },
  { href: '#birdie', label: 'Birdie', box: [64.18, 2.17, 99.0, 31.78] },
  { href: '#owl', label: 'Owl', box: [0.95, 67.39, 35.77, 97.0] },
  { href: '#roost', label: 'Roost', box: [64.18, 67.39, 99.0, 97.0] },
];

function Figure({ img, sizes, alt, links = null, eager = false, className = '' }) {
  const set = (ext) => `${img.base}.${ext} ${img.one}w, ${img.base}@2x.${ext} ${img.two}w`;
  return (
    <figure className={`ai-figure ${className}`.trim()}>
      <div className={links ? 'ai-plate has-links' : 'ai-plate'}>
        <picture>
          <source type="image/avif" srcSet={set('avif')} sizes={sizes} />
          <source type="image/webp" srcSet={set('webp')} sizes={sizes} />
          <img
            src={`${img.base}.webp`}
            width={img.one} height={img.height}
            alt={alt}
            {...(eager ? { fetchPriority: 'high' } : { loading: 'lazy', decoding: 'async' })}
          />
        </picture>
        {links ? links.map((l) => (
          <a
            key={l.href}
            className="ai-hot"
            href={l.href}
            aria-label={`${l.label}, further down this page`}
            style={{
              left: `${l.box[0]}%`,
              top: `${l.box[1]}%`,
              width: `${(l.box[2] - l.box[0]).toFixed(2)}%`,
              height: `${(l.box[3] - l.box[1]).toFixed(2)}%`,
            }}
          />
        )) : null}
      </div>
    </figure>
  );
}

// Roost's example, drawn as text like Birdie's so the pair matches: the same
// answer the roost-answer-v2 still showed (a short answer, then its points,
// then the sources). The highlighted values are the ones the advisor fills in
// from the venue's own data.
function RoostExample() {
  return (
    <figure
      className="ai-chat"
      aria-label="An example. A venue owner asks when they peak this week. Roost answers: Friday is your busiest day, peaking near 7 PM at 92 on our index. The rush builds from 5 PM, so have your second cook on before then. At $35 a head, 20 more covers that night is $700. Sources: model estimate, your settings. Friday, 7 PM, 92, 5 PM and $35 are highlighted as coming from the venue's own data."
    >
      <div aria-hidden="true">
        <p className="ai-chat-ask">When do we peak this week?</p>
        <div className="ai-chat-reply">
          <p className="ai-chat-who">Roost</p>
          <p><mark>Friday</mark> is your busiest day, peaking near <mark>7 PM</mark> at <mark>92</mark> on our index.</p>
          <ul className="ai-chat-points">
            <li>The rush builds from <mark>5 PM</mark>, so have your second cook on before then.</li>
            <li>At <mark>$35</mark> a head, 20 more covers that night is $700.</li>
          </ul>
          <p className="ai-chat-src">Sources: model estimate, your settings.</p>
        </div>
      </div>
    </figure>
  );
}

// An example of Birdie, drawn as text rather than a still (its page of the
// pitch video shows a real venue's photo, which may not be republished). It
// shows what Birdie does (backend/routes/ai.js): search_venues and
// get_crowd_prediction for the suggestions, then add_venue_to_vote, which only
// stages a card the person confirms. Both places are made-up names.
function BirdieExample() {
  // Two of Birdie's venue cards (components/birdie/BirdiePanel.js draws them:
  // a picture, the name with whether it is open, price, rating and street, and
  // the crowd bar), then the card add_venue_to_vote stages for a tap. The
  // pictures are the site's own art, never a venue's photo.
  const spots = [
    { name: 'Copper Finch', art: '/art/venues-360.webp', w: 360, h: 274, price: '$$', rating: '4.6', street: 'Girard Ave', crowd: 28, label: 'Quiet at 8 PM', tone: 'quiet' },
    { name: 'Little Wren', art: '/art/events-480.webp', w: 480, h: 240, price: '$', rating: '4.4', street: 'Frankford Ave', crowd: 55, label: 'Half full at 8 PM', tone: 'mid' },
  ];
  return (
    <figure
      className="ai-chat"
      aria-label="An example. Someone in the group asks Birdie for somewhere quiet and cheap for four on Friday. Birdie answers with two venue cards: Copper Finch, two dollar signs, rated 4.6, quiet at 8 PM; and Little Wren, one dollar sign, rated 4.4, about half full at 8 PM. Then it offers to add Copper Finch to the Friday dinner vote, with Not now and Confirm buttons."
    >
      <div aria-hidden="true">
        <p className="ai-chat-ask">Somewhere quiet and cheap for four of us on Friday?</p>
        <div className="ai-chat-reply">
          <p className="ai-chat-who">Birdie</p>
          <p>Two near you fit:</p>
          <div className="ai-spots">
            {spots.map((v) => (
              <div className="ai-spot" key={v.name}>
                <div className="ai-spot-art">
                  <img src={v.art} width={v.w} height={v.h} alt="" loading="lazy" decoding="async" />
                </div>
                <div className="ai-spot-body">
                  <p className="ai-spot-head"><b>{v.name}</b><span className="ai-spot-open">Open</span></p>
                  <p className="ai-spot-meta">{v.price} · ★ {v.rating} · {v.street}</p>
                  {/* The label and the bar, no number: this page quotes no
                      percentage (fluxPages.test.js), so nothing on it reads as
                      an accuracy figure. */}
                  <p className={`ai-spot-crowd is-${v.tone}`}>{v.label}</p>
                  <span className="ai-spot-bar"><span className={`is-${v.tone}`} style={{ width: `${v.crowd}%` }} /></span>
                </div>
              </div>
            ))}
          </div>
          <div className="ai-chat-card">
            <p>Add <b>Copper Finch</b> to the Friday dinner vote?</p>
            <div className="ai-chat-actions">
              <span className="ai-chat-later">Not now</span>
              <span className="ai-chat-confirm">Confirm</span>
            </div>
          </div>
        </div>
      </div>
    </figure>
  );
}

// One band of the page: a heading and what follows it, on one of the three
// backgrounds (neighbouring bands never share one).
function Band({ id, tone, title, children }) {
  const tones = { paper: 'lp-sec lp-sec-paper', sand: 'lp-sec lp-sec-sand', navy: 'lp-sec lp-sec-navy lp-on-navy' };
  return (
    <section className={tones[tone]} id={id} aria-labelledby={`ai-h-${id}`}>
      <div className="lp-wrap">
        <h2 id={`ai-h-${id}`}>{title}</h2>
        {children}
      </div>
    </section>
  );
}

export default function AiPage() {
  const menu = useSiteMenu();
  const pageInert = menu.menuOpen ? { inert: true } : {};

  useEffect(() => {
    document.title = 'How the AI works | Flock';
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);
    return shareThisPage('/ai');
  }, []);

  return (
    <div className="lp ai">
      <a className="lp-skip" href="#ai-main">Skip to the main content</a>

      <SiteNav menu={menu} current="/ai" />

      <main id="ai-main" tabIndex={-1} {...pageInert}>
        <section className="lp-sec lp-sec-paper ai-hero" aria-labelledby="ai-h1">
          <div className="lp-wrap">
            <h1 id="ai-h1">How the AI works</h1>
            <p className="lp-lead ai-lead">
              Flock has four models, each with one job. We trained two of them
              ourselves. The other two are Google’s Gemini, with our own rules
              around it.
            </p>
            <Figure
              img={FIGURES.four}
              sizes={WIDE}
              links={MODEL_LINKS}
              eager
              alt="The four models around the Flock mark; tap one to jump to it. Starling, trained by Flock, forecasts how busy a place will be: XGBoost, correcting each venue’s usual week. Birdie, Gemini with consent, helps the group pick a place: tool calls, and it asks first. Owl counts people in a room: a neural network with 718,550 weights. Roost, Gemini plus our checks, is an advisor that helps a venue make more money: claims checked, numbers from data."
            />
          </div>
        </section>

        <Band id="starling" tone="sand" title="Starling forecasts how busy a place will be">
          <div className="ai-model">
            <div className="ai-text">
              <p>
                Starling learned what pushes a crowd above or below a venue’s
                usual week: the hour, the weather, events nearby and the kind of
                place. It learned from venues in 31 cities on six continents, and
                for each hour it gives a busyness score from 0 to 100. Where Flock
                knows a venue’s usual week, the number on its card starts there.
              </p>
              <p>
                Today’s version, Starling v3.0.0, is 2,000 small decision trees,
                each one fixing what the trees before it got wrong. We kept Miami, Barcelona and
                Tokyo out of training to test it on. The scores are our data
                provider’s estimates, not head counts.
              </p>
            </div>
            <StarlingGraphic />
          </div>
          <Figure
            img={FIGURES.trees}
            sizes={WIDE}
            className="ai-wide"
            alt="A schematic of one forecast. Inputs such as the hour, the temperature, rain and events nearby go in. On the chart, the forecast rises above the venue’s usual week toward the peak and runs through the dots that mark what happened. A counter reads 2,000 of 2,000 trees, each fixing what the ones before it got wrong. Out comes the usual week plus a correction: busyness for each hour, 0 to 100."
          />
          <div className="ai-pair">
            <Figure
              img={FIGURES.map}
              sizes={HALF}
              className="ai-bare"
              alt="A map of the 31 cities Starling learned from, each named: Mexico City, São Paulo, Buenos Aires, Cape Town, Dubai, Delhi, Mumbai, Bangkok, Singapore, Beijing, Seoul and Sydney on the world map; Seattle, Los Angeles, Denver, Dallas, Austin, Chicago, Nashville, New Orleans, Toronto, Boston and New York in a zoom of the United States and Canada, with Philadelphia and the Lehigh Valley marked as the real live readings it learned from; and London, Amsterdam, Paris, Berlin and Madrid in a zoom of Europe, with Rome. Miami, Barcelona and Tokyo are ringed: they were kept out of training to test it."
            />
            <Figure
              img={FIGURES.settings}
              sizes={HALF}
              alt="Lines from backend/scripts/ml/models/model_metadata.json for the version serving today: 103 features; 2,000 trees up to 10 deep at a learning rate of 0.01; cross-validation that holds out one city at a time, across 31 cities; model version 3.0.0-starling; label type delta, a correction to the usual week."
            />
          </div>
          <Figure
            img={FIGURES.serve}
            sizes={WIDE}
            className="ai-wide"
            alt="Code from backend/services/mlPredictor.js, reconstructScore: the trees’ correction is clamped, added to the venue’s usual week and rounded, and the score is held between 0 and 100."
          />
        </Band>

        <Band id="estimate" tone="paper" title="On the night, the venue has the last word">
          <div className="ai-model">
            <div className="ai-text">
              <p>
                When a venue knows better on the night, its owner sets the live
                number from the dashboard. Groups see it credited to the place,
                like “the cafe says”, and it lasts 90 minutes.
              </p>
            </div>
            <Figure
              img={FIGURES.band}
              sizes="(min-width: 960px) 560px, calc(100vw - 40px)"
              alt="A chart of one evening’s busyness from 6 PM to midnight, the forecast inside a shaded band marked as an estimate. At 9 the venue sets 86, 22 points above the forecast, and its number lasts 90 minutes."
            />
          </div>
        </Band>

        <Band id="owl" tone="navy" title="Owl counts people from heat">
          <div className="ai-model">
            <div className="ai-text">
              <p>
                Owl is a small neural network, 718,550 weights, that runs on
                the Raspberry Pi inside <a href="/flux">Flux</a>, the sensor we’re
                building. It reads a thermal frame and marks each person as a peak of
                warmth. The count leaves the sensor. The frame stays behind.
              </p>
              <p>
                It was trained on generated frames and 28 public thermal datasets,
                then tested on footage it never saw.
              </p>
            </div>
            <OwlGraphic />
          </div>
          <Figure
            img={FIGURES.pipeline}
            sizes={WIDE}
            className="ai-wide"
            alt="Owl's path through a generated thermal frame: a 160 by 120 frame goes in, through the network's layers, and out comes a 40 by 30 map where each person is a peak. Here it finds 3 people."
          />
          <div className="ai-pair">
            <Figure
              img={FIGURES.owlCode}
              sizes={HALF}
              alt="Code from flock-sensor/main.py: a peak is a cell at least as sure as all eight neighbours, the same rule training scored the model with."
            />
            <Figure
              img={FIGURES.flow}
              sizes={HALF}
              alt="The Flux sensor deletes the frame and sends “count: 3” to the Flock server, never the frame."
            />
          </div>
        </Band>

        <Band id="roost" tone="sand" title="Roost and Birdie run on Gemini, inside our rules">
          {/* Roost and Birdie as an even pair (his asks, 2026-11-28: Birdie
              beside Roost with an example of it, then "draw a line in between
              ... make sure they're even and they're consistent"; then "get rid
              of that space above" Birdie's example): the headings line up across
              the rule, each column's words and example stack under its heading
              with no gap, and on a phone the rule lies flat. */}
          <div className="ai-duo">
            <h3 className="ai-duo-h is-left">Roost’s advisor checks its numbers against your data</h3>
            <div className="ai-duo-b is-left">
            <div className="ai-text">
              <p>
                Roost is the plan for venues, and its advisor helps an owner make
                more money: a short answer first, then a few points, with the
                sources at the end. Numbers about the venue are filled in from its
                measured data, and a number the model states about the venue on
                its own is checked against that data. A sentence that fails the
                check is removed before the owner sees it.
              </p>
              <p>
                Its advice builds on Roost’s playbook: more than 130 tested moves
                for slow days, pricing, staffing and turning tables.
              </p>
            </div>
            <RoostExample />
            </div>
            <span className="ai-duo-rule" aria-hidden="true" />
            <h3 className="ai-duo-h is-right" id="birdie">Birdie helps the group pick a place</h3>
            <div className="ai-duo-b is-right">
            <div className="ai-text">
              <p>
                Birdie is the assistant inside the app. It suggests places that
                fit the group, with how busy each will be, and asks before it does
                anything for you: a plan or a vote changes only when you tap
                Confirm.
              </p>
            </div>
            <BirdieExample />
            </div>
          </div>
        </Band>

        <section className="lp-cta lp-on-navy" aria-labelledby="ai-h-more">
          <div className="lp-wrap lp-cta-in">
            <div>
              <h2 id="ai-h-more">See how they did</h2>
              <p className="lp-lead ai-more-lead">
                The two papers on the research page test Starling and Owl on data
                neither one trained on.
              </p>
              <div className="lp-cta-row">
                <a className="lp-btn lp-btn-cream lp-btn-lg" href="/research">Read the research</a>
                <a className="ai-textlink" href="/flux">See Flux</a>
              </div>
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
