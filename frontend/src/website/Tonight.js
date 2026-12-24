// The weekly nights out near a town: /tonight lists the areas, /tonight/<area> the nights in one.
// Every night opens the start form with the place, the day and the hour filled in.
import React, { useEffect, useMemo, useState } from 'react';
import DATA from './tonight.json';
import EVE_AREAS from './newYearsEveAreas.json';
import NightsPage, { AreaLinks, AreasByState } from './NightsPage';
import { eveAhead, nightNow } from './tonightNow';
import { useOwners } from './ownersNights';
import { asOwnersSay, headOf, hourText, inTown, kindsIn, kindsOf, nightsByDay, startHref } from './tonightList';

const FIX = { label: 'Add or fix a night', subject: 'A night for flockcorp.com/tonight' };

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

// A night can have a first date and a last one. It is in the file all along and shows from the week
// it begins in until it is over: functions/_lib/tonight.js keeps these marks to the day.
function Night({ area, place, night, date, through }) {
  const [, at, what, from, until] = night;
  const later = from > through;
  return (
    <li className="tn-row" data-kind={kindsOf(what).join(' ')} data-from={later ? from : undefined} data-until={until} hidden={later || until < date}>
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
  const { day, date, through, notes } = useNight();
  const owners = useOwners();
  const now = useMemo(() => asOwnersSay(area, owners), [area, owners]);
  const days = useMemo(() => nightsByDay(now), [now]);
  const kinds = useMemo(() => kindsIn(now), [now]);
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
            <ul>{nights.map(({ place, night }) => <Night key={`${place.n} ${place.t} ${night.join(' ')}`} area={area} place={place} night={night} date={date} through={through} />)}</ul>
          </section>
        ))}
      </div>
    </div>
  );
}

// The way to New Year's Eve's own page until the night is over. The served file has it whatever
// the day, and functions/_lib/tonight.js takes it out afterwards.
function EveLink({ area }) {
  if (!eveAhead() || (area && !EVE_AREAS.includes(area.id))) return null;
  return (
    <p className="tn-eve">
      <a href={area ? `/new-years-eve/${area.id}` : '/new-years-eve'}>{`New Year's Eve ${area ? `in ${area.short || area.in || area.name}` : 'near you'}`}</a>
    </p>
  );
}

export default function Tonight() {
  const area = useMemo(() => areaAt(window.location.pathname), []);
  return (
    <NightsPage head={headOf(area)} path={area ? `/tonight/${area.id}` : '/tonight'} card="/tonight" fix={FIX}>
      <EveLink area={area} />
      {area ? <AreaNights area={area} /> : <AreasByState base="/tonight" areas={DATA.areas} />}
      {area && <AreaLinks id="tn-more" title="Nearby" base="/tonight" areas={area.near.map((id) => DATA.areas.find((a) => a.id === id))} all />}
    </NightsPage>
  );
}
