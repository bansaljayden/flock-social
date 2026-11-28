import React, { useEffect } from 'react';
import './LandingPage.css';
import './ResearchPage.css';
import SiteFooter from './SiteFooter';
import SiteNav, { useSiteMenu } from './SiteNav';
import { THERMAL_SETS, ROBOFLOW_SETS, COUNT_SOURCES, SOFTWARE } from './researchThanks';
import { shareThisPage } from './shareCard';
import { citePaper } from './scholarCitation';

// Two documents, read in order: a three-page summary first (the questions,
// the findings, the equations and every model input), and the full paper for
// a reader who wants every table and figure. The summary is the primary
// button and the thumbnail; its first page links to the paper. A mid-length
// cut of the paper was dropped: it repeated the full paper's abstract and
// findings without being short. They live in public/papers/, not
// public/research/: a folder named like the page makes a static server answer
// /research with the folder instead of the app. The paper keeps the URL the
// single paper always had, and the full paper's old URL redirects to it
// (vercel.json, cloudflare/_redirects), so old links still land. Since
// 2026-11-28 the research is two papers, the forecast and Owl, as each is its
// own thesis: the forecast paper keeps that URL, so an old link lands on the
// main study, and Owl's paper has its own.
const SUMMARY_URL = '/papers/flock-research-summary.pdf';
const SUMMARY_THUMB = '/papers/flock-research-summary-p1.png';
const SUMMARY_PAGES = 3;
const PAPER_URL = '/papers/flock-research-paper.pdf';
const PAPER_PAGES = 21;
const OWL_URL = '/papers/flock-owl-paper.pdf';
const OWL_PAGES = 16;
export const FORECAST_TITLE = 'Beyond Popular Times: Predicting How Busy a Venue Is Right Now from Its Own Recent Readings';
export const OWL_TITLE = 'Owl: Counting People on a 160 × 120 Thermal Camera, on the Device';

// The forecast paper as Google Scholar indexes it (scholarCitation.js), in the
// words of its first page (one citation per page, so the main study's): the title, the one author, the affiliation and
// "November 2026". Scholar takes a full date as year/month/day or a year alone,
// and the paper names no day, so the date is the year. Change these when the
// paper's first page changes.
export const PAPER_CITATION = {
  title: FORECAST_TITLE,
  authors: ['Jayden Bansal'],
  date: '2026',
  institution: 'Flock Social LLC',
  pdfUrl: `https://www.flockcorp.com${PAPER_URL}`,
};

// Why the research exists and what it found, in plain words, then the paper.
// Built on the landing page's own stylesheet (.lp: Fraunces display, Hanken
// body, navy chapters on cream stock) so it reads as the same site. Reached
// from the landing page's menu only: it is reference reading for the people
// who go looking, so nothing in the scrolling pages or the footer points here.
//
// Every number below is one the paper reports, on the data it names. The crowd
// figures are the online correction (weekly curve + 0.85 x offset + nowcast)
// that production served from 2026-09-26 until its two- and three-hour nowcast
// weights went to zero in mid-October, replayed on all 119,939 live readings of
// 2026-09-09..10-08 against the stored weekly curve (MODEL-METRICS.md, the
// month section). The readings of 09-09..25 came before it went live, so the
// note calls them replayed, never served. Its weights were fitted on
// 09-01..05, so the note says they were fixed before the first reading, and
// says it of that forecast only: the nowcast weights served from mid-October
// were chosen on these same readings (MODEL-METRICS.md, "The two- and
// three-hour nowcast weights set to zero"). Production has served Starling
// in model mode since the evening of 2026-11-01 (v2.6.0-starling until
// 2.8.0-starling replaced it with the ship of 2026-11-26;
// backend/scripts/ml/RETRAIN.md), so the charted forecast is named by its
// dates and never as the number on a card today. The counter's figures are
// owl-4.9 with its crowd model and the heat rule as deployed on all six real
// benchmark sets, which also guided Owl's development (paper Figure 14 and
// Table 18). Flux has run owl-5.1 since 2026-11-03; the paper reports it
// (Section 14.7), and this chart does not.
//
// A chart of the November retrain (2.8.0-starling against the rule before
// it, on the readings of 12 to 25 November) stood between these two until
// 2026-11-27, and it is gone with its data and its note. A peer review of
// the paper found that from 23 October every reading the provider sent as
// live repeats the venue's value of seven days earlier in 89% to 99% of
// pairs and follows the provider's own weekly forecast, so those readings
// are not measurements and the result was withdrawn (research paper 7.2).
// The lead says so once, with the reason in the same sentence as the figure.
const DESCRIPTION = 'Why Flock studies how busy places get, what the research found, and the two papers.';

// Share of readings or frames, in percent. `us` is Flock's number, `them` the
// thing it is measured against on the same data.
const FORECAST = [
  { label: 'Within one crowd level', us: 78.4, them: 64.8 },
  { label: 'Exact crowd level', us: 54.9, them: 30.2 },
  { label: 'Within 10 points', us: 55.2, them: 30.9 },
];
const COUNTER = [
  { label: "Flux's camera model", note: 'SDT (TU Wien), indoor rooms, 2,000 frames', us: 89.7, them: 77.1 },
  { label: 'Crowded classrooms', note: 'Thermal Vision (IISER Bhopal), same camera, 1,375 frames', us: 39.3, them: 33.0 },
  { label: 'Ceiling camera', note: '2,347 frames', us: 92.9, them: 9.2 },
  { label: 'Rooms with hot laptops', note: '265 frames', us: 95.5, them: 71.3 },
  { label: 'Wall-mounted meeting rooms', note: '813 frames', us: 93.0, them: 51.5 },
  { label: 'Side view', note: '2,151 frames', us: 82.1, them: 36.6 },
];

const pct = (v) => `${v.toFixed(1)}%`;

// Bars are drawn to 80% of the row so the value printed after them always
// fits. The value is the information; the bar is decoration.
function Chart({ title, usLabel, themLabel, rows, note }) {
  return (
    <figure className="rs-chart">
      <h3>{title}</h3>
      <p className="rs-key">
        <span><i className="rs-sw us" aria-hidden="true" />{usLabel}</span>
        <span><i className="rs-sw them" aria-hidden="true" />{themLabel}</span>
      </p>
      <div className="rs-rows">
        {rows.map((r) => (
          <div className="rs-row" key={r.label}>
            <div className="rs-row-label">
              {r.label}
              {r.note ? <small>{r.note}</small> : null}
            </div>
            <div className="rs-bars">
              <div className="rs-bar us">
                <span className="rs-fill us" style={{ width: `${r.us * 0.8}%` }} aria-hidden="true" />
                <span className="rs-val">{usLabel} {pct(r.us)}</span>
              </div>
              <div className="rs-bar them">
                <span className="rs-fill them" style={{ width: `${r.them * 0.8}%` }} aria-hidden="true" />
                <span className="rs-val">{themLabel} {pct(r.them)}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
      <figcaption className="rs-note">{note}</figcaption>
    </figure>
  );
}

export default function ResearchPage() {
  const menu = useSiteMenu();
  // Everything behind the open menu goes inert, as on the landing page.
  const pageInert = menu.menuOpen ? { inert: true } : {};

  useEffect(() => {
    document.title = 'Research: forecasting and counting crowds | Flock';
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);
    const uncite = citePaper(PAPER_CITATION);
    const unshare = shareThisPage('/research');
    return () => { uncite(); unshare(); };
  }, []);

  return (
    <div className="lp rs">
      <a className="lp-skip" href="#rs-main">Skip to the main content</a>

      <SiteNav menu={menu} current="/research" />

      <main id="rs-main" tabIndex={-1} {...pageInert}>
        <section className="lp-sec-navy lp-on-navy rs-hero">
          <div className="lp-wrap">
            <h1>Can AI tell how busy a place is right now?</h1>
            {/* The lead's figures are the September study's, on real live
                readings: the forecast served from 26 September to
                mid-October, a venue's weekly pattern moved by its own live
                readings, replayed one hour ahead (servedAccuracy.json
                previous_weights: 119,939 readings, the exact level 54.9%;
                the chart's 30.2% is the FORECAST row below, from
                MODEL-METRICS.md's month section; reading_one_hour_earlier:
                57,900 readings, within 10 points 80.5%). The November
                retrain, 2.8.0-starling, scored 96.2% within 10 points on the
                712,165 readings of 12 to 25 November
                (model_metadata.json ship_gate.band_gate). Those readings, like
                every one the provider sent as live from 23 October, were
                generated from the provider's own weekly forecast (research
                paper 7.2), so the result was withdrawn. The lead gives the
                figure only in the sentence that throws it out, with the
                reason, and claims no motive for the provider, which is not
                known. Flock has had no live readings since 25 November and no
                real ones since 12 October, so nothing here says it reads a
                venue live today. */}
            <p className="lp-lead rs-hero-lead">
              That's our main question. The second one: can a computer the size
              of a credit card count the people in a room from their heat alone?
            </p>
            {/* The three big numbers (his ask, 2026-11-28: "amazing graphics",
                concise). The first two are the September study above, held to
                servedAccuracy.json by marketingSiteAccessibility.test.js; the
                third is the COUNTER chart below (Owl ahead of the rule as
                deployed on all six benchmark sets). */}
            <ul className="rs-hero-stats" aria-label="Headline results">
              <li>
                <span className="rs-stat-num">54.9%</span>
                <span className="rs-stat-what">right crowd level one hour ahead, against 30.2% for the popular-times chart</span>
                <span className="rs-stat-src">119,939 real readings</span>
              </li>
              <li>
                <span className="rs-stat-num">80.5%</span>
                <span className="rs-stat-what">within 10 points when Flock had a reading from the hour before</span>
                <span className="rs-stat-src">Same study</span>
              </li>
              <li>
                <span className="rs-stat-num">6 of 6</span>
                <span className="rs-stat-what">benchmark sets where Owl counted more frames exactly than the heat rule it replaced</span>
                <span className="rs-stat-src">Research footage; venues next</span>
              </li>
            </ul>
            <p className="rs-hero-note">
              In November we retrained Starling, our crowd model. It scored 96% on
              a new test, and we threw that result out once a review of our own
              paper caught the reason: from October 23, the readings our data
              provider sent as live had been made from its own weekly forecast.
              The forecast paper says exactly what happened.
            </p>

            <div className="rs-paper">
              <a className="rs-thumb" href={SUMMARY_URL} target="_blank" rel="noopener noreferrer" aria-hidden="true" tabIndex={-1}>
                {/* The slot paints 96 to 150 CSS px, so a 520px PNG would be
                    3.5x its width at 1x. WebP candidates at 300w and 520w;
                    `sizes` mirrors .rs-thumb img in ResearchPage.css. The PNG
                    stays as the fallback for browsers without WebP. */}
                <picture>
                  <source
                    type="image/webp"
                    srcSet="/papers/flock-research-summary-p1-300.webp 300w, /papers/flock-research-summary-p1-520.webp 520w"
                    sizes="(max-width: 420px) 112px, (max-width: 600px) 96px, 150px"
                  />
                  <img src={SUMMARY_THUMB} width="520" height="673" alt="" />
                </picture>
              </a>
              <div>
                <p className="rs-paper-kicker">Research summary &middot; November 2026 &middot; {SUMMARY_PAGES} pages</p>
                <p className="rs-paper-title">Forecasting How Busy a Venue Will Be, and Counting How Many People Are There</p>
                <p className="rs-paper-by">Jayden Bansal, Flock Social LLC</p>
                <div className="rs-paper-actions">
                  <a className="lp-btn lp-btn-cream" href={SUMMARY_URL} target="_blank" rel="noopener noreferrer">Read the summary (PDF)</a>
                  <a className="lp-btn lp-btn-ghost" href={PAPER_URL} title={FORECAST_TITLE} target="_blank" rel="noopener noreferrer">Forecast paper (PDF, {PAPER_PAGES} pages)</a>
                  <a className="lp-btn lp-btn-ghost" href={OWL_URL} title={OWL_TITLE} target="_blank" rel="noopener noreferrer">Owl paper (PDF, {OWL_PAGES} pages)</a>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="lp-sec lp-sec-paper">
          <div className="lp-wrap rs-why">
            <div className="rs-measure">
            <h2>Why we did this research</h2>
            <p>
              A group picking where to go wants to know how busy it will be when
              they get there. Map apps answer with a popular-times chart: each
              venue's usual level for that day and hour. That chart can't know
              tonight is different, when it rains or there's a game two blocks
              away.
            </p>
            <p>
              Counting is the other half. A thermal camera sees heat, so a small
              computer beside it can count a room, keep the number and throw the
              picture away.
            </p>
            </div>
            <img
              className="lp-art rs-why-art"
              src="/art/sensor-320.webp"
              srcSet="/art/sensor-320.webp 320w, /art/sensor-640.webp 640w"
              sizes="(min-width: 900px) 280px, min(240px, 70vw)"
              width="320" height="337"
              loading="lazy" decoding="async"
              alt=""
            />
          </div>
        </section>

        <section className="lp-sec lp-sec-sand">
          <div className="lp-wrap rs-charts">
            <h2>The numbers side by side</h2>
            <Chart
              title="Flock against the popular-times chart"
              usLabel="Flock"
              themLabel="Chart"
              rows={FORECAST}
              note="Share of the same 119,939 live readings at 1,754 venues in Philadelphia, the Lehigh Valley and Miami, 9 September to 8 October 2026, each scored one hour ahead. Flock here is the forecast served from 26 September to mid-October, which moved each venue's weekly pattern with its own latest live readings. We replayed it on every reading, and its settings were fixed before the first one. Higher is better."
            />
            <Chart
              title="Owl against the heat rule it replaced"
              usLabel="Owl"
              themLabel="Rule"
              rows={COUNTER}
              note="Frames counted exactly by owl-4.9, the Owl that Flux ran until 3 November, on six benchmark sets that no model trained on. The Owl paper has the rest, including owl-5.1, which Flux runs now."
            />
          </div>
        </section>

        {/* The credits. Generated from the research database (researchThanks.js
            says which rows and why), so a set the paper never scored is never
            thanked as if it had been, and every count source carries the
            attribution line its licence asks for, word for word. */}
        {/* Paper, not sand: since 2026-11-13 it follows the sand charts band
            directly (the "What it covers so far" / "What's next" band between
            them was removed), and neighbouring bands never share a colour. */}
        <section className="lp-sec lp-sec-paper rs-thanks" aria-labelledby="rs-h-thanks">
          <div className="lp-wrap">
            <img
              className="lp-art rs-thanks-art"
              src="/art/spot-wren-step-240.webp"
              srcSet="/art/spot-wren-step-240.webp 240w, /art/spot-wren-step-480.webp 480w"
              sizes="150px"
              width="240" height="248"
              loading="lazy" decoding="async"
              alt=""
            />
            <h2 id="rs-h-thanks">Thank you</h2>
            <p className="rs-thanks-lead">
              Both studies were tested on data that other people collected and
              chose to share. These are the labs, cities and libraries behind
              it, each with the credit its licence asks for.
            </p>
            <div className="rs-thanks-cols">
              <div>
                <h3>Thermal images, for Owl</h3>
                <ul className="rs-thanks-list">
                  {THERMAL_SETS.map((s) => (
                    <li key={s.name}>
                      <b>{s.name}</b>, {s.who} <span className="rs-terms">({s.terms})</span>
                    </li>
                  ))}
                </ul>
                <h3>From Roboflow Universe</h3>
                <ul className="rs-thanks-list">
                  {ROBOFLOW_SETS.map((s) => (
                    <li key={s.name}><b>{s.name}</b>, {s.who}</li>
                  ))}
                </ul>
                <h3>Software</h3>
                <ul className="rs-thanks-list">
                  {SOFTWARE.map((s) => (
                    <li key={s.name}><b>{s.name}</b>, {s.who}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3>Public counts, for the forecast</h3>
                <ul className="rs-thanks-list">
                  {COUNT_SOURCES.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section className="lp-sec lp-sec-navy lp-on-navy rs-end">
          <div className="lp-wrap">
            <h2>Read the whole thing.</h2>
            <p className="lp-lead">
              Start with the {SUMMARY_PAGES}-page summary. Each study has its own paper:
              the forecast and Owl. Both are working papers, updated as the work goes on.
            </p>
            <div className="rs-paper-actions">
              <a className="lp-btn lp-btn-cream" href={SUMMARY_URL} target="_blank" rel="noopener noreferrer">
                Read the summary (PDF, {SUMMARY_PAGES} pages)
              </a>
              <a className="lp-btn lp-btn-ghost" href={PAPER_URL} title={FORECAST_TITLE} target="_blank" rel="noopener noreferrer">
                Forecast paper (PDF, {PAPER_PAGES} pages)
              </a>
              <a className="lp-btn lp-btn-ghost" href={OWL_URL} title={OWL_TITLE} target="_blank" rel="noopener noreferrer">
                Owl paper (PDF, {OWL_PAGES} pages)
              </a>
            </div>
          </div>
        </section>
      </main>

      <div {...pageInert}>
        <SiteFooter className="rs-footer" linkStyle={{ color: 'var(--cream-2)' }}>
          <p>
            Flock &middot; <a href="/" style={{ color: 'var(--cream-2)' }}>flockcorp.com</a>
          </p>
        </SiteFooter>
      </div>
    </div>
  );
}
