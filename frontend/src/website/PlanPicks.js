// A list of places to add to one plan. Up to four go to the start form together, and the group votes
// between them (NewYearsEve.js, NewYearsEveDrops.js, ThingsToDo.js).
import React, { useEffect, useMemo, useState } from 'react';
import { holdConsentBar } from '../lib/consentBarHold';
import { sameSpot } from './tonightList';
import './Tonight.css';
import './PlanPicks.css';

/** The start form's own limit (StartPlan.js). */
export const PICKS_MAX = 4;
const NONE = [];
const itsName = (place) => place.n;

// Kept on the page's own entry in the browser's history, so Back from the start form finds them.
const keptPicks = (places, keyOf) => {
  const kept = window.history.state && window.history.state.picks;
  return Array.isArray(kept) ? places.filter((p) => kept.includes(keyOf(p))).slice(0, PICKS_MAX) : NONE;
};

function Row({ place, name, lead, words, href, added, full, onToggle }) {
  const off = full && !added;
  // A link to the start form with this one place until the scripts are here, then a button.
  const toggle = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    if (!off) onToggle(place);
  };
  return (
    <li className="tn-row" data-until={place.e}>
      {lead && <span className="tn-hour">{lead}</span>}
      <span className="tn-words">
        <a className="tn-place" href={place.u}>{name}</a>
        <span className="tn-what">{words}</span>
      </span>
      <a
        className={added ? 'tn-go pk-add pk-added' : 'tn-go pk-add'}
        role="button"
        href={href}
        aria-label={`${added ? 'Added' : 'Add to vote'}: ${name === place.n ? name : `${name}, ${place.n}`}`}
        aria-disabled={off || undefined}
        onClick={toggle}
        onKeyDown={(e) => { if (e.key === ' ') toggle(e); }}
      >
        {added ? 'Added' : 'Add to vote'}
      </a>
    </li>
  );
}

/** `groups` is [{ id, title, chip, places }]. The functions say how a place reads and where places lead. */
export default function PlanPicks({ kinds, groups, keyOf, nameOf = itsName, leadOf, wordsOf, hrefOf }) {
  const places = useMemo(() => groups.flatMap((group) => group.places), [groups]);
  const [picked, setPicks] = useState(() => keptPicks(places, keyOf));
  const picks = useMemo(() => picked.filter((place) => places.includes(place)), [picked, places]);
  const picking = picks.length > 0;

  useEffect(() => {
    const keep = () => {
      const kept = picks.map(keyOf);
      const state = window.history.state || {};
      if (kept.join() !== (state.picks || NONE).join()) window.history.replaceState({ ...state, picks: kept }, '');
    };
    keep();
    // A link to one of the groups makes an entry of its own.
    window.addEventListener('hashchange', keep);
    return () => window.removeEventListener('hashchange', keep);
  }, [picks, keyOf]);
  // The page-view question waits while the plan is at the foot of the screen.
  useEffect(() => {
    holdConsentBar(picking);
    return () => holdConsentBar(false);
  }, [picking]);

  // A plan names places, so another thing on at a place already picked goes in instead of the first.
  const has = (place) => picks.some(sameSpot(place));
  const toggle = (place) => setPicks(picks.includes(place) ? picks.filter((p) => p !== place)
    : [...picks.filter((p) => !sameSpot(place)(p)), place].slice(0, PICKS_MAX));

  return (
    <>
      {groups.length > 1 && (
        <nav className={many ? 'tn-kinds pk-many' : 'tn-kinds'} aria-label={kinds}>
          {groups.map(({ id, title, chip }) => <a key={id} className="tn-kind" href={`#${id}`}>{chip || title}</a>)}
        </nav>
      )}
      {groups.map(({ id, title, places: here }) => (
        <section key={id} className="tn-day" id={id} aria-labelledby={`pk-${id}`}>
          <h2 id={`pk-${id}`}>{title}</h2>
          <ul>
            {here.map((place) => (
              <Row
                key={keyOf(place)}
                place={place}
                name={nameOf(place)}
                lead={leadOf && leadOf(place)}
                words={wordsOf(place)}
                href={hrefOf([place])}
                added={picks.includes(place)}
                full={picks.length >= PICKS_MAX && !has(place)}
                onToggle={toggle}
              />
            ))}
          </ul>
        </section>
      ))}
      {picking && (
        <div className="pk-bar" role="region" aria-label="Your plan">
          <p className="pk-bar-line" role="status">
            <span className="pk-bar-names">{picks.map((p) => p.n).join(', ')}</span>
            <span className="pk-bar-count">{`${picks.length} of ${PICKS_MAX}`}</span>
          </p>
          <a className="pk-bar-go" href={hrefOf(picks)}>{picks.length > 1 ? `Put ${picks.length} places to a vote` : 'Start a plan here'}</a>
        </div>
      )}
    </>
  );
}
