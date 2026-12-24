// The weekly nights out near a town: /tonight lists the areas, /tonight/<area> the nights in one.
// Every night opens the start form with the place, the day and the hour filled in.
import React, { useEffect, useMemo, useState } from 'react';
import DATA from './tonight.json';
import START from './startPlanHead.json';
import { shareThisPage } from './shareCard';
import { nightNow } from './tonightNow';
import { headOf, hourText, inTown, kindsIn, kindsOf, nightsByDay, startHref } from './tonightList';
import './Tonight.css';

const EMAIL = 'social@flockcorp.com';
const DOT = String.fromCharCode(0xb7);

const areaAt = (pathname) => DATA.areas.find((a) => pathname.toLowerCase().replace(/\/+$/, '') === `/tonight/${a.id}`) || null;

// The day comes from here and from functions/_middleware.js, which writes the same marks into the
// served file, so the page opens on tonight before any script has run.
function useNight() {
  const [night, setNight] = useState(nightNow);
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') setNight(nightNow()); };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);
  return night;
}

// A night can have a first date. It is in the file from the start and shows in the week it begins:
// functions/_lib/tonight.js takes the two marks off when that week comes.
function Night({ area, place, night, through }) {
  const [, at, what, from] = night;
  const later = from > through;
  return (
    <li className="tn-row" data-kind={kindsOf(what).join(' ')} data-from={later ? from : undefined} hidden={later}>
      <span className="tn-hour">{hourText(at)}</span>
      <span className="tn-words">
        <a className="tn-place" href={place.u}>{place.n}</a>
        <span className="tn-what">{`${what} ${inTown(place.t)}`}</span>
      </span>
      <a className="tn-go" href={startHref(area, place, night)} aria-label={`Start a plan for ${what} at ${place.n}`}>Start a plan</a>
    </li>
  );
}

function AreaNights({ area }) {
  const { day, through, notes } = useNight();
  const days = useMemo(() => nightsByDay(area), [area]);
  const kinds = useMemo(() => kindsIn(area), [area]);
  const [show, setShow] = useState(() => {
    const asked = new URLSearchParams(window.location.search).get('show');
    return kinds.some(([id]) => id === asked) ? asked : '';
  });
  const pick = (e, kind) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    window.history.replaceState(null, '', e.currentTarget.getAttribute('href'));
    setShow(kind);
  };
  const path = `/tonight/${area.id}`;
  return (
    <div className="tn-list" data-day={day} data-show={show}>
      <nav className="tn-kinds" aria-label="What kind of night">
        {[['', 'All'], ...kinds].map(([id, label]) => (
          <a key={id} className="tn-kind" data-kind={id} href={id ? `${path}?show=${id}` : path} aria-current={show === id ? 'true' : undefined} onClick={(e) => pick(e, id)}>{label}</a>
        ))}
      </nav>
      <div className="tn-week">
        {days.map(({ id, name, nights }) => (
          <section key={id} className="tn-day" id={id} data-day={id} aria-labelledby={`tn-${id}`}>
            <h2 id={`tn-${id}`}>{name} <span className="tn-now">Tonight</span></h2>
            <p className="tn-note" data-for={id}>{notes[id] || ''}</p>
            <ul>{nights.map(({ place, night }) => <Night key={`${place.n} ${place.t} ${night.join(' ')}`} area={area} place={place} night={night} through={through} />)}</ul>
          </section>
        ))}
      </div>
    </div>
  );
}

const PARTS = [
  ['pa', 'Pennsylvania', ['PA']],
  ['ny', 'New York and Connecticut', ['NY', 'CT']],
  ['nj', 'New Jersey and Delaware', ['NJ', 'DE']],
  ['md', 'Maryland', ['MD']],
];

const Areas = ({ id, title, areas, all }) => (
  <section className="tn-more" aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    <ul className="tn-areas">
      {areas.map((a) => (
        <li key={a.id}>
          <a className="tn-area" href={`/tonight/${a.id}`}>
            <span className="tn-area-name">{a.name}</span>
            <span className="tn-what">{a.towns}</span>
          </a>
        </li>
      ))}
      {all && <li><a className="tn-area" href="/tonight"><span className="tn-area-name">All areas</span></a></li>}
    </ul>
  </section>
);

export default function Tonight() {
  const area = useMemo(() => areaAt(window.location.pathname), []);
  const { title, description, heading } = headOf(area);

  useEffect(() => {
    document.title = title;
    const meta = document.querySelector('meta[name="description"]');
    const before = meta && meta.getAttribute('content');
    if (meta) meta.setAttribute('content', description);
    const putBack = shareThisPage(area ? `/tonight/${area.id}` : '/tonight', '/tonight');
    return () => {
      if (meta) meta.setAttribute('content', before);
      putBack();
    };
  }, [area, title, description]);

  return (
    <main className="tn">
      <div className="tn-wrap">
        <p className="tn-brand">
          <a className="tn-mark hit44" href="/">
            <img src="/marks/logo-64.png?v=2" width="24" height="24" alt="" aria-hidden="true" />
            Flock
          </a>
          <span className="tn-brand-line">{START.line}</span>
        </p>
        <h1>{heading}</h1>
        {area ? <AreaNights area={area} />
          : PARTS.map(([id, title, states]) => <Areas key={id} id={`tn-${id}`} title={title} areas={DATA.areas.filter((a) => states.includes(a.state))} />)}
        {area && <Areas id="tn-more" title="Nearby" areas={area.near.map((id) => DATA.areas.find((a) => a.id === id))} all />}
        <div className="tn-foot">
          <a className="tn-btn" href={`mailto:${EMAIL}?subject=${encodeURIComponent('A night for flockcorp.com/tonight')}`}>Add or fix a night</a>
          <a className="tn-btn" href="/app?venue=true">Own one of these places?</a>
        </div>
        <footer className="tn-footer">
          Flock {DOT} <a href="/">flockcorp.com</a> {DOT} <a href="/privacy">Privacy</a> {DOT} <a href="/terms">Terms</a>
        </footer>
      </div>
    </main>
  );
}
