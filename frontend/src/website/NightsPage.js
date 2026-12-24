// What the pages of nights out share: the brand line, the heading, the lists of areas and the links
// at the foot (Tonight.js, NewYearsEve.js).
import React, { useEffect } from 'react';
import START from './startPlanHead.json';
import { shareThisPage } from './shareCard';
import './Tonight.css';

const EMAIL = 'social@flockcorp.com';
const DOT = String.fromCharCode(0xb7);

const PARTS = [
  ['pa', 'Pennsylvania', ['PA']],
  ['ny', 'New York and Connecticut', ['NY', 'CT']],
  ['nj', 'New Jersey and Delaware', ['NJ', 'DE']],
  ['md', 'Maryland', ['MD']],
];

/** Links to the pages under `base`, one an area, and with `all` the list of them. */
export const AreaLinks = ({ id, title, base, areas, all }) => (
  <section className="tn-more" aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    <ul className="tn-areas">
      {areas.map((a) => (
        <li key={a.id}>
          <a className="tn-area" href={`${base}/${a.id}`}>
            <span className="tn-area-name">{a.name}</span>
            <span className="tn-what">{a.towns}</span>
          </a>
        </li>
      ))}
      {all && <li><a className="tn-area" href={base}><span className="tn-area-name">All areas</span></a></li>}
    </ul>
  </section>
);

export const AreasByState = ({ base, areas }) => PARTS
  .map(([id, title, states]) => ({ id, title, here: areas.filter((a) => states.includes(a.state)) }))
  .filter(({ here }) => here.length > 0)
  .map(({ id, title, here }) => <AreaLinks key={id} id={`tn-${id}`} title={title} base={base} areas={here} />);

export default function NightsPage({ head: { title, description, heading }, path, card, fix, className = '', children }) {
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
        <p className="tn-brand">
          <a className="tn-mark hit44" href="/">
            <img src="/marks/logo-64.png?v=2" width="24" height="24" alt="" aria-hidden="true" />
            Flock
          </a>
          <span className="tn-brand-line">{START.line}</span>
        </p>
        <h1>{heading}</h1>
        {children}
        <div className="tn-foot">
          <a className="tn-btn" href={`mailto:${EMAIL}?subject=${encodeURIComponent(fix.subject)}`}>{fix.label}</a>
          <a className="tn-btn" href="/app?venue=true">Own one of these places?</a>
        </div>
        <footer className="tn-footer">
          Flock {DOT} <a href="/">flockcorp.com</a> {DOT} <a href="/privacy">Privacy</a> {DOT} <a href="/terms">Terms</a>
        </footer>
      </div>
    </main>
  );
}
