import React, { useEffect, useState } from 'react';
import './LandingPage.css';
import './SurveyPage.css';
import SiteFooter from './SiteFooter';
import SiteNav, { useSiteMenu } from './SiteNav';
import { shareThisPage } from './shareCard';
import ANSWERS from './surveyAnswers.json';

// /survey: the 2026 survey's answers, how many people gave each percent. Every figure on the page
// is worked out from surveyAnswers.json.
const STEPS = Array.from({ length: 21 }, (_, i) => ({ percent: i * 5, count: ANSWERS[i * 5] || 0 }));
const GIVEN = STEPS.filter((s) => s.count);
const atLeast = (percent) => STEPS.reduce((n, s) => n + (s.percent >= percent ? s.count : 0), 0);
const TOTAL = atLeast(0);
const MORE = atLeast(5);
const HALF = atLeast(50);
const AVERAGE = Math.round(STEPS.reduce((sum, s) => sum + s.percent * s.count, 0) / TOTAL);
const MEDIAN = STEPS.find((s) => TOTAL - atLeast(s.percent + 5) >= TOTAL / 2).percent;
const TOP = Math.max(...STEPS.map((s) => s.count));
const share = (n) => `${((100 * n) / TOTAL).toFixed(1)}%`;

const DESCRIPTION = `In the 2026 Flock survey, ${MORE} of ${TOTAL} answers (${share(MORE)}) said more plans happen since getting Flock. See every answer and the question asked.`;

function Chart() {
  const [on, setOn] = useState(null);
  const shown = on === null ? null : STEPS[on];
  return (
    <figure className="sv-chart" aria-labelledby="sv-h-chart">
      <div className="sv-plot" aria-hidden="true" onPointerLeave={() => setOn(null)}>
        {STEPS.map((s, i) => (
          <div
            key={s.percent}
            className={`sv-col${s.percent === 0 ? ' is-zero' : ''}${on === i ? ' is-on' : ''}`}
            onPointerEnter={() => setOn(i)}
            onPointerDown={() => setOn(i)}
          >
            {s.percent === 0 || s.percent === 100 ? <b>{s.count}</b> : null}
            <i style={{ height: `${(84 * s.count) / TOP}%` }} />
          </div>
        ))}
        {shown ? (
          <p className="sv-tip" style={{ left: `${Math.min(84, Math.max(16, ((on + 0.5) * 100) / STEPS.length))}%` }}>
            <b>{shown.count}</b> said {shown.percent}%
          </p>
        ) : null}
      </div>
      <div className="sv-axis" aria-hidden="true">
        {['0%', '25%', '50%', '75%', '100%'].map((label) => <span key={label}>{label}</span>)}
      </div>
      <details className="sv-all">
        <summary>Every answer as a table</summary>
        <table>
          <thead><tr><th scope="col">More plans</th><th scope="col">Answers</th></tr></thead>
          <tbody>
            {GIVEN.map((s) => <tr key={s.percent}><th scope="row">{s.percent}%</th><td>{s.count}</td></tr>)}
          </tbody>
          <tfoot><tr><th scope="row">Total</th><td>{TOTAL}</td></tr></tfoot>
        </table>
      </details>
    </figure>
  );
}

export default function SurveyPage() {
  const menu = useSiteMenu();
  const pageInert = menu.menuOpen ? { inert: true } : {};

  useEffect(() => {
    document.title = 'Survey: do more plans happen with Flock? | Flock';
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);
    return shareThisPage('/survey');
  }, []);

  return (
    <div className="lp sv">
      <a className="lp-skip" href="#sv-main">Skip to the main content</a>
      <SiteNav menu={menu} current="/survey" />

      <main id="sv-main" tabIndex={-1} {...pageInert}>
        <section className="lp-sec lp-sec-navy lp-on-navy sv-hero" aria-labelledby="sv-h1">
          <div className="lp-wrap sv-hero-in">
            <div>
              <h1 id="sv-h1">Do more plans happen with Flock?</h1>
              <p className="lp-lead">We asked people who use it, and {TOTAL} answers came back in 2026.</p>
            </div>
            <div className="sv-answer">
              <p className="sv-big">{share(MORE)}</p>
              <p className="sv-big-line">said more of their plans happen since they got Flock.</p>
              <div className="sv-split" aria-hidden="true"><i style={{ flexGrow: MORE }} /><i style={{ flexGrow: TOTAL - MORE }} /></div>
              <p className="sv-split-key"><span><b>{MORE}</b> said more</span><span><b>{TOTAL - MORE}</b> said no change</span></p>
            </div>
          </div>
        </section>

        <section className="lp-sec lp-sec-paper" aria-labelledby="sv-h-chart">
          <div className="lp-wrap">
            <div className="sv-head">
              <div>
                <h2 id="sv-h-chart">How many more plans happen</h2>
                <p className="lp-lead">{HALF} of the {TOTAL} answers, {share(HALF)}, were 50% or higher.</p>
              </div>
              <dl className="sv-stats">
                <div><dt>Middle answer</dt><dd>{MEDIAN}%</dd></div>
                <div><dt>Average</dt><dd>{AVERAGE}%</dd></div>
              </dl>
            </div>
            <Chart />
          </div>
        </section>

        <section className="lp-sec lp-sec-sand" aria-labelledby="sv-h-asked">
          <div className="lp-wrap sv-asked">
            <h2 id="sv-h-asked">What we asked</h2>
            <blockquote>“Since you got Flock, about what percent more of your plans actually happen? Zero is a fine answer.”</blockquote>
          </div>
        </section>

        <section className="lp-cta lp-on-navy" aria-labelledby="sv-h-try">
          <div className="lp-wrap lp-cta-in">
            <div>
              <h2 id="sv-h-try">Try it on your next plan</h2>
              <p className="lp-lead">Pick a few places, send one link to the group chat, and friends vote without an account.</p>
            </div>
            <div className="lp-cta-row"><a className="lp-btn lp-btn-cream lp-btn-lg" href="/start">Start a plan</a></div>
          </div>
        </section>
      </main>

      <div {...pageInert}>
        <SiteFooter variant="landing" className="lp-footer" />
      </div>
    </div>
  );
}
