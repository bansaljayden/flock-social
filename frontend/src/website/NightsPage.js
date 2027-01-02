// What the public lists share: the brand line, the plan somebody started here, the heading, the lists
// of areas and the links at the foot (Tonight.js, NewYearsEve.js, NewYearsDay.js, Winter.js,
// ThisWeekend.js, ThingsToDo.js).
import React, { useEffect } from 'react';
import EVE_AREAS from './newYearsEveAreas.json';
import { NAV_LINKS } from './SiteNav';
import START from './startPlanHead.json';
import { dayAhead, eveAhead, winterOn } from './tonightNow';
import { shareThisPage } from './shareCard';
import YourPlans from './YourPlans';
import './Tonight.css';

const ORIGIN = 'https://www.flockcorp.com';
const EMAIL = 'social@flockcorp.com';
const DOT = String.fromCharCode(0xb7);
const FOOT = [['flockcorp.com', '/'], ['About', '/about'], [EMAIL, `mailto:${EMAIL}`], ['Privacy', '/privacy'], ['Terms', '/terms']];

const PARTS = [
  ['pa', 'Pennsylvania', ['PA']],
  ['ny', 'New York and Connecticut', ['NY', 'CT']],
  ['nj', 'New Jersey and Delaware', ['NJ', 'DE']],
  ['md', 'Maryland', ['MD']],
];

/** Links to the pages under `base`, one an area (or the page `under` each, or its own `href`), and with `all` the list of them, under its own name if it has one. */
export const AreaLinks = ({ id, title, base, under = '', areas, all }) => (
  <section className="tn-more" aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    <ul className="tn-areas">
      {areas.map((a) => (
        <li key={a.id}>
          <a className="tn-area" href={a.href || `${base}/${a.id}${under}`}>
            {a.pic && <img className="pk-pic" src={a.pic} alt="" width="56" height="56" />}
            <span className="tn-area-name">{a.name}</span>
            <span className="tn-what">{a.towns}</span>
          </a>
        </li>
      ))}
      {all && <li><a className="tn-area" href={base}><span className="tn-area-name">{all === true ? 'All areas' : all}</span></a></li>}
    </ul>
  </section>
);

export const AreasByState = ({ base, areas }) => PARTS
  .map(([id, title, states]) => ({ id, title, here: areas.filter((a) => states.includes(a.state)) }))
  .filter(({ here }) => here.length > 0)
  .map(({ id, title, here }) => <AreaLinks key={id} id={`tn-${id}`} title={title} base={base} areas={here} />);

// Every area has a page of its trivia nights (tonight.json).
const LISTS = [['/this-weekend', 'This weekend', ''], ['/tonight', 'Trivia nights', '/trivia'], ['/things-to-do', 'Things to do with friends', '']];
// The two dated ones lead to each other. functions/_lib/tonight.js takes the link out of the served
// files once its day is over.
const EVE = ['/new-years-eve', "New Year's Eve"];
const DAY = ['/new-years-day', "New Year's Day"];
const WINTER = ['/winter', 'Winter festivals and shows'];
const nameIn = (area) => `in ${area.short || area.in || area.name}`;

/** The other lists of the same area. With no area, or one that is on no other list (`alone`), the other lists themselves. */
export const OtherLists = ({ area, here }) => {
  const dated = here === DAY[0] ? eveAhead() && EVE : dayAhead() && DAY;
  return (
    <section className="tn-more" aria-labelledby="tn-lists">
      <h2 id="tn-lists">{`More ${area && !area.alone ? nameIn(area) : 'near you'}`}</h2>
      <ul className="tn-areas">
        {LISTS.filter(([base]) => base !== here).map(([base, name, under]) => (
          <li key={base}><a className="tn-area" href={area && !area.alone ? `${base}/${area.id}${under}` : base}><span className="tn-area-name">{name}</span></a></li>
        ))}
        {here !== WINTER[0] && winterOn() && <li><a className="tn-area" href={WINTER[0]}><span className="tn-area-name">{WINTER[1]}</span></a></li>}
        {dated && <li className="tn-dated"><a className="tn-area" href={dated[0]}><span className="tn-area-name">{dated[1]}</span></a></li>}
      </ul>
    </section>
  );
};

// The way to New Year's Eve's own page until the night is over. The served file has it whatever
// the day, and functions/_lib/tonight.js takes it out afterwards.
export function EveLink({ area }) {
  if (!eveAhead() || (area && !EVE_AREAS.includes(area.id))) return null;
  return (
    <p className="tn-eve">
      <a href={area ? `/new-years-eve/${area.id}` : '/new-years-eve'}>{`New Year's Eve ${area ? nameIn(area) : 'near you'}`}</a>
    </p>
  );
}

/** The way down to a page, for search results: `trail` names each part of its path. */
export const trailOf = (path, trail) => {
  const parts = path.split('/').filter(Boolean);
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: ['Flock', ...trail].map((name, i) => ({ '@type': 'ListItem', position: i + 1, name, item: `${ORIGIN}/${parts.slice(0, i).join('/')}` })),
  };
};

const PageLinks = ({ label }) => (
  <nav className="tn-pages" aria-label={label}>
    {NAV_LINKS.map(({ href, label: name }) => <a key={href} href={href}>{name}</a>)}
  </nav>
);

export default function NightsPage({ head: { title, description, heading }, path, trail, card, fix, owners = true, className = '', credit, children }) {
  useEffect(() => {
    document.title = title;
    const meta = document.querySelector('meta[name="description"]');
    const before = meta && meta.getAttribute('content');
    if (meta) meta.setAttribute('content', description);
    const putBack = shareThisPage(path, card);
    return () => {
      if (meta) meta.setAttribute('content', before);
      putBack();
    };
  }, [title, description, path, card]);

  return (
    <main className={className ? `tn ${className}` : 'tn'}>
      <div className="tn-wrap">
        <div className="tn-brand">
          <a className="tn-mark hit44" href="/">
            <img src="/marks/logo-64.png?v=2" width="24" height="24" alt="" aria-hidden="true" />
            Flock
          </a>
          <PageLinks label="Pages" />
          {/* Opens before any script has run. */}
          <details className="tn-menu">
            <summary>Menu</summary>
            <PageLinks label="Site menu" />
          </details>
          <span className="tn-brand-line">{START.line}</span>
        </div>
        <YourPlans className="tn-yours" />
        <h1>{heading}</h1>
        {children}
        <div className="tn-foot">
          <a className="tn-btn" href={`mailto:${EMAIL}?subject=${encodeURIComponent(fix.subject)}`}>{`${fix.label} by email`}</a>
          {owners && <a className="tn-btn" href="/venues">Own one of these places?</a>}
        </div>
        <footer className="tn-footer">
          {/* A dot is held to what it follows, so no line starts with one. */}
          <span className="tn-held">Flock {DOT}</span>
          {FOOT.map(([text, href], i) => (
            <React.Fragment key={href}>
              {' '}
              <span className="tn-held"><a href={href}>{text}</a>{(credit || i < FOOT.length - 1) && ` ${DOT}`}</span>
            </React.Fragment>
          ))}
          {credit && <> {credit}</>}
        </footer>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(trailOf(path, trail)).replace(/</g, '\\u003c') }} />
      </div>
    </main>
  );
}
