// A list of places to add to one plan. Up to four go to the start form together, and the group votes
// between them (NewYearsEve.js, NewYearsEveDrops.js, NewYearsEveKids.js, ThingsToDo.js, ThisWeekend.js).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { holdConsentBar } from '../lib/consentBarHold';
import useRestoredPage from '../hooks/useRestoredPage';
import { PICKS_MAX, keepPicks, keptPicks } from './keptPicks';
import { isFull } from './newYearsEveList';
import { sameSpot, townOf } from './tonightList';
import './Tonight.css';
import './PlanPicks.css';

const itsName = (place) => place.n;
// The same thing on two lists has one name, town and hour, whatever each says of it.
const idOf = (pick) => `${pick.n}|${pick.t}|${pick.at || ''}`;

/** What it costs, or the way to whoever knows. A drop in the street is nobody's to sell, so it asks nothing. */
export function Price({ place }) {
  if (place.p) return <span className="pk-price">{place.p}</span>;
  return place.k === 'drop' ? null : <a className="pk-price" href={place.u} tabIndex={-1} aria-label={`Price of ${place.n}`}>Price?</a>;
}

function Row({ place, name, lead, words, href, added, full, onToggle }) {
  const off = full && !added;
  // A link to the start form with this one place until the scripts are here, then a button.
  const toggle = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    if (!off) onToggle();
  };
  return (
    <li className="tn-row" data-from={place.from} data-until={place.e}>
      {lead && <span className="tn-hour">{lead}</span>}
      <span className="tn-words">
        {/* A drop or a festival can have a page here (NewYearsEveDrop.js, WinterEvent.js), which leads on to its own. */}
        <a className="tn-place" href={place.page || (place.s ? `/new-years-eve/${place.s}` : place.u)}>{name}</a>
        <span className="tn-what">{words}</span>
      </span>
      {!isFull(place) && (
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
      )}
    </li>
  );
}

/**
 * `groups` is [{ id, title, chip, places }], and `shelf` the lists a pick is shared between
 * (keptPicks.js). `many` is for a list with more parts than a phone's first screen has room to name.
 * `atFirst` is how many of a part to show before the rest of it is asked for.
 * The functions say how a place reads and where places lead.
 */
export default function PlanPicks({ kinds, many = false, atFirst = Infinity, shelf, area = null, groups, keyOf, nameOf = itsName, leadOf, wordsOf, hrefOf }) {
  const rows = useMemo(() => new Map(groups.flatMap((group) => group.places).map((place) => [place, { ...place, t: townOf(area, place) }])), [groups, area]);
  const [picked, setPicks] = useState(() => keptPicks(shelf));
  // One whose row has gone, as when its owner takes the party off, goes out of the plan too.
  const seen = useRef(new Set());
  const picks = useMemo(() => {
    const here = new Set([...rows.values()].map(idOf));
    here.forEach((id) => seen.current.add(id));
    return picked.filter((pick) => here.has(idOf(pick)) || !seen.current.has(idOf(pick)));
  }, [picked, rows]);
  const picking = picks.length > 0;

  useEffect(() => keepPicks(shelf, picks), [shelf, picks]);
  useRestoredPage(() => setPicks(keptPicks(shelf)));
  // The page-view question waits while the plan is at the foot of the screen.
  useEffect(() => {
    holdConsentBar(picking);
    return () => holdConsentBar(false);
  }, [picking]);

  // A plan names places, so another thing on at a place already picked goes in instead of the first.
  const has = (pick) => picks.some(sameSpot(pick));
  const isIn = (pick) => picks.some((p) => idOf(p) === idOf(pick));
  const toggle = (pick) => setPicks(isIn(pick) ? picks.filter((p) => idOf(p) !== idOf(pick))
    : [...picks.filter((p) => !sameSpot(pick)(p)), pick].slice(0, PICKS_MAX));

  const rowOf = (place) => {
    const pick = rows.get(place);
    return (
      <Row
        key={keyOf(place)}
        place={place}
        name={nameOf(place)}
        lead={leadOf && leadOf(place)}
        words={wordsOf(place)}
        href={hrefOf([pick])}
        added={isIn(pick)}
        full={picks.length >= PICKS_MAX && !has(pick)}
        onToggle={() => toggle(pick)}
      />
    );
  };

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
          <ul>{here.slice(0, atFirst).map(rowOf)}</ul>
          {here.length > atFirst && (
            <details className="pk-rest">
              <summary>{`Everything else in ${title}`}</summary>
              <ul>{here.slice(atFirst).map(rowOf)}</ul>
            </details>
          )}
        </section>
      ))}
      {picking && (
        <div className="pk-bar" role="region" aria-label="Your plan">
          <div className="pk-bar-line">
            <p className="pk-bar-picks" role="status">
              {/* A pick goes by the name its row has on this list. */}
              <span className="pk-bar-names">{picks.map((p) => nameOf(p) || p.d || p.n).join(', ')}</span>
              <span className="pk-bar-count">{picks.length < PICKS_MAX ? `${picks.length} picked, up to ${PICKS_MAX}` : `${picks.length} picked`}</span>
            </p>
            <button type="button" className="pk-bar-clear hit44" onClick={() => setPicks([])}>Clear</button>
          </div>
          <a className="pk-bar-go" href={hrefOf(picks)}>{picks.length > 1 ? `Put ${picks.length} places to a vote` : 'Plan it with friends'}</a>
        </div>
      )}
    </>
  );
}
