// New Year's Eve out: /new-years-eve lists the areas, /new-years-eve/<area> what is on in one.
import React, { useMemo } from 'react';
import DATA from './newYearsEve.json';
import NightsPage, { AreaLinks, AreasByState, OtherLists } from './NightsPage';
import PlanPicks from './PlanPicks';
import { hourText, inTown } from './tonightList';
import { useOwners } from './ownersNights';
import { hourOfEve } from './tonightNow';
import { asOwnersSay, groupsOf, headOf, planHref } from './newYearsEveList';

const BASE = '/new-years-eve';
const FIX = { label: 'Add or fix a place', subject: 'A place for flockcorp.com/new-years-eve' };
// NewYearsEveDrops.js, as one more area.
const DROPS = { id: 'drops', name: 'Drops and fireworks', towns: 'A 400-pound Peep, a 16-foot bologna and more' };

const areaAt = (pathname) => DATA.areas.find((a) => pathname.toLowerCase().replace(/\/+$/, '') === `${BASE}/${a.id}`) || null;
const keyOf = (place) => `${place.n}|${place.t}|${place.at}|${place.w}`;
const leadOf = (place) => <>{hourText(place.at)}{place.p && <span className="pk-price">{place.p}</span>}</>;

function AreaPlaces({ area }) {
  const owners = useOwners();
  const groups = useMemo(() => groupsOf(asOwnersSay(area, owners), hourOfEve()), [area, owners]);
  return (
    <PlanPicks
      kinds="What kind of night"
      groups={groups}
      keyOf={keyOf}
      leadOf={leadOf}
      wordsOf={(place) => `${place.w}${place.t === area.name ? '' : ` ${inTown(place.t)}`}${place.o ? `, ${place.o} and over` : ''}`}
      hrefOf={(places) => planHref(area, places)}
    />
  );
}

export default function NewYearsEve() {
  const area = useMemo(() => areaAt(window.location.pathname), []);
  return (
    <NightsPage head={headOf(area)} path={area ? `${BASE}/${area.id}` : BASE} card={BASE} fix={FIX} className="pk">
      {!area && <AreaLinks id="tn-drops" title="What towns drop, and when" base={BASE} areas={[DROPS]} />}
      {area ? <AreaPlaces area={area} /> : <AreasByState base={BASE} areas={DATA.areas} />}
      <OtherLists area={area} />
      {area && area.near.length > 0 && <AreaLinks id="tn-near" title="Nearby" base={BASE} areas={[...area.near.map((id) => DATA.areas.find((a) => a.id === id)), DROPS]} all />}
    </NightsPage>
  );
}
