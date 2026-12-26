// The weekly nights out near a town: /tonight lists the areas, /tonight/<area> the nights in one and
// /tonight/<area>/<kind> those of one kind. Every night opens the start form with the place, the day
// and the hour filled in.
import React, { useEffect, useMemo, useState } from 'react';
import DATA from './tonight.json';
import NightsPage, { AreaLinks, AreasByState, EveLink, OtherLists } from './NightsPage';
import { nightNow } from './tonightNow';
import { useOwners } from './ownersNights';
import {
  asOwnersSay, headOf, headOfKind, hourText, inTown, kindsIn, kindsOf, nightsByDay, nightsWithin, onlyKind, pagesIn, startHref,
} from './tonightList';

const FIX = { label: 'Add or fix a night', subject: 'A night for flockcorp.com/tonight' };

const pageAt = (pathname) => {
  const [, , id, kind, more] = pathname.toLowerCase().replace(/\/+$/, '').split('/');
  const area = (!more && DATA.areas.find((a) => a.id === id)) || null;
  return { area, kind: area && area.pages.includes(kind) ? kind : '' };
};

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

const Week = ({ area, days, date, through, notes }) => (
  <div className="tn-week">
    {days.map(({ id, name, nights }) => (
      <section key={id} className="tn-day" id={id} data-day={id} aria-labelledby={`tn-${id}`}>
        <h2 id={`tn-${id}`}>{name} <span className="tn-now">Tonight</span></h2>
        <p className="tn-note" data-for={id}>{notes[id] || ''}</p>
        <ul>{nights.map(({ place, night }) => <Night key={`${place.n} ${place.t} ${night.join(' ')}`} area={area} place={place} night={night} date={date} through={through} />)}</ul>
      </section>
    ))}
  </div>
);

function KindNights({ area, kind }) {
  const { day, date, through, notes } = useNight();
  const owners = useOwners();
  const days = useMemo(() => nightsByDay(onlyKind(asOwnersSay(area, owners), kind)), [area, owners, kind]);
  const path = `/tonight/${area.id}`;
  return (
    <div className="tn-list" data-day={day} data-show="">
      <nav className="tn-kinds" aria-label="What kind of night">
        <a className="tn-kind" href={path}>All</a>
        {pagesIn(area).map(([id, label]) => <a key={id} className="tn-kind" href={`${path}/${id}`} aria-current={id === kind ? 'page' : undefined}>{label}</a>)}
      </nav>
      <Week area={area} days={days} date={date} through={through} notes={notes} />
    </div>
  );
}

function AreaNights({ area }) {
  const { day, date, through, notes } = useNight();
  const owners = useOwners();
  const now = useMemo(() => asOwnersSay(area, owners), [area, owners]);
  const days = useMemo(() => nightsByDay(now), [now]);
  const kinds = useMemo(() => kindsIn(now), [now]);
  // The kinds with a night this week: a class can start next month.
  const here = useMemo(() => ['', ...kindsIn(nightsWithin(now, { date, through })).map(([id]) => id)], [now, date, through]);
  const [show, setShow] = useState(() => {
    const asked = new URLSearchParams(window.location.search).get('show');
    return here.includes(asked) ? asked : '';
  });
  const pick = (e, kind) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    window.history.replaceState(null, '', e.currentTarget.getAttribute('href'));
    setShow(kind);
  };
  const path = `/tonight/${area.id}`;
  const hrefOf = (id) => `${path}${area.pages.includes(id) ? `/${id}` : id && `?show=${id}`}`;
  return (
    <div className="tn-list" data-day={day} data-show={show}>
      <nav className="tn-kinds" aria-label="What kind of night">
        {[['', 'All'], ...kinds].map(([id, label]) => (
          <a key={id} className="tn-kind" data-kind={id} href={hrefOf(id)} hidden={!here.includes(id)} aria-current={show === id ? 'true' : undefined} onClick={area.pages.includes(id) ? undefined : (e) => pick(e, id)}>{label}</a>
        ))}
      </nav>
      <Week area={area} days={days} date={date} through={through} notes={notes} />
    </div>
  );
}

export default function Tonight() {
  const { area, kind } = useMemo(() => pageAt(window.location.pathname), []);
  const near = area ? area.near.map((id) => DATA.areas.find((a) => a.id === id)) : [];
  const alike = near.filter((a) => a.pages.includes(kind));
  return (
    <NightsPage head={kind ? headOfKind(area, kind) : headOf(area)} path={['/tonight', area && area.id, kind].filter(Boolean).join('/')} trail={['Weekly nights', area && area.name, kind && kindsIn(area).find(([id]) => id === kind)[1]].filter(Boolean)} card="/tonight" fix={FIX}>
      <EveLink area={area} />
      {!area && <AreasByState base="/tonight" areas={DATA.areas} />}
      {area && (kind ? <KindNights area={area} kind={kind} /> : <AreaNights area={area} />)}
      <OtherLists area={area} here="/tonight" />
      {area && <AreaLinks id="tn-more" title="Nearby" base="/tonight" under={alike.length ? `/${kind}` : ''} areas={alike.length ? alike : near} all />}
    </NightsPage>
  );
}
