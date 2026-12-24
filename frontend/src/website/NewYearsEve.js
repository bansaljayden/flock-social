// New Year's Eve out: /new-years-eve lists the areas, /new-years-eve/<area> what is on in one.
// The places added here go to the start form together, and the group votes between them.
import React, { useEffect, useMemo, useState } from 'react';
import DATA from './newYearsEve.json';
import NightsPage, { AreaLinks, AreasByState } from './NightsPage';
import { hourText, inTown } from './tonightList';
import { useOwners } from './ownersNights';
import { PICKS_MAX, asOwnersSay, groupsOf, headOf, planHref } from './newYearsEveList';
import { holdConsentBar } from '../lib/consentBarHold';
import './NewYearsEve.css';

const BASE = '/new-years-eve';
const FIX = { label: 'Add or fix a place', subject: 'A place for flockcorp.com/new-years-eve' };
const NONE = [];

const areaAt = (pathname) => DATA.areas.find((a) => pathname.toLowerCase().replace(/\/+$/, '') === `${BASE}/${a.id}`) || null;
const keyOf = (place) => `${place.n}|${place.t}|${place.at}|${place.w}`;

// Kept on this page's own entry in the browser's history, so Back from the start form finds them.
const keptPicks = (area) => {
  const kept = window.history.state && window.history.state.eve;
  return Array.isArray(kept) ? area.places.filter((p) => kept.includes(keyOf(p))).slice(0, PICKS_MAX) : NONE;
};

function Row({ area, place, added, full, onToggle }) {
  const off = full && !added;
  // A link to the start form with this one place until the scripts are here, then a button.
  const toggle = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    if (!off) onToggle(place);
  };
  return (
    <li className="tn-row">
      <span className="tn-hour">
        {hourText(place.at)}
        {place.p && <span className="ny-price">{place.p}</span>}
      </span>
      <span className="tn-words">
        <a className="tn-place" href={place.u}>{place.n}</a>
        <span className="tn-what">{`${place.w}${place.t === area.name ? '' : ` ${inTown(place.t)}`}${place.o ? `, ${place.o} and over` : ''}`}</span>
      </span>
      <a
        className={added ? 'tn-go ny-add ny-added' : 'tn-go ny-add'}
        role="button"
        href={planHref(area, [place])}
        aria-label={`${added ? 'Added' : 'Add to plan'}: ${place.n}`}
        aria-disabled={off || undefined}
        onClick={toggle}
        onKeyDown={(e) => { if (e.key === ' ') toggle(e); }}
      >
        {added ? 'Added' : 'Add to plan'}
      </a>
    </li>
  );
}

function AreaPlaces({ area }) {
  const owners = useOwners();
  const now = useMemo(() => asOwnersSay(area, owners), [area, owners]);
  const groups = useMemo(() => groupsOf(now), [now]);
  const [picked, setPicks] = useState(() => keptPicks(area));
  const picks = useMemo(() => picked.filter((place) => now.places.includes(place)), [picked, now]);
  const picking = picks.length > 0;

  useEffect(() => {
    const keep = () => {
      const kept = picks.map(keyOf);
      const state = window.history.state || {};
      if (kept.join() !== (state.eve || NONE).join()) window.history.replaceState({ ...state, eve: kept }, '');
    };
    keep();
    // A link to one kind of night makes an entry of its own.
    window.addEventListener('hashchange', keep);
    return () => window.removeEventListener('hashchange', keep);
  }, [picks]);
  // The page-view question waits while the plan is at the foot of the screen.
  useEffect(() => {
    holdConsentBar(picking);
    return () => holdConsentBar(false);
  }, [picking]);

  const toggle = (place) => setPicks(picks.includes(place) ? picks.filter((p) => p !== place) : [...picks, place].slice(0, PICKS_MAX));

  return (
    <>
      {groups.length > 1 && (
        <nav className="tn-kinds" aria-label="What kind of night">
          {groups.map(({ id, title }) => <a key={id} className="tn-kind" href={`#${id}`}>{title}</a>)}
        </nav>
      )}
      {groups.map(({ id, title, places }) => (
        <section key={id} className="tn-day" id={id} aria-labelledby={`ny-${id}`}>
          <h2 id={`ny-${id}`}>{title}</h2>
          <ul>
            {places.map((place) => (
              <Row key={keyOf(place)} area={area} place={place} added={picks.includes(place)} full={picks.length >= PICKS_MAX} onToggle={toggle} />
            ))}
          </ul>
        </section>
      ))}
      {picking && (
        <div className="ny-bar" role="region" aria-label="Your plan">
          <p className="ny-bar-line" role="status">
            <span className="ny-bar-names">{picks.map((p) => p.n).join(', ')}</span>
            <span className="ny-bar-count">{`${picks.length} of ${PICKS_MAX}`}</span>
          </p>
          <a className="ny-bar-go" href={planHref(area, picks)}>{picks.length > 1 ? `Put ${picks.length} places to a vote` : 'Start a plan here'}</a>
        </div>
      )}
    </>
  );
}

export default function NewYearsEve() {
  const area = useMemo(() => areaAt(window.location.pathname), []);
  return (
    <NightsPage head={headOf(area)} path={area ? `${BASE}/${area.id}` : BASE} card={BASE} fix={FIX} className="ny">
      {area ? <AreaPlaces area={area} /> : <AreasByState base={BASE} areas={DATA.areas} />}
      {area && area.near.length > 0 && <AreaLinks id="ny-more" title="Nearby" base={BASE} areas={area.near.map((id) => DATA.areas.find((a) => a.id === id))} all />}
    </NightsPage>
  );
}
