// New Year's Eve out: /new-years-eve lists the areas, /new-years-eve/<area> what is on in one.
import React, { useMemo } from 'react';
import DATA from './newYearsEve.json';
import NightsPage, { AreaLinks, AreasByState, OtherLists } from './NightsPage';
import PlanPicks, { Price } from './PlanPicks';
import { hourText } from './tonightList';
import { useOwners } from './ownersNights';
import { NEW_YEARS_EVE } from './tonightNow';
import useHour from '../hooks/useHour';
import { asOwnersSay, EVERYWHERE, groupsOf, headOf, planHref, wordsFor } from './newYearsEveList';

const BASE = '/new-years-eve';
const FIX = { label: 'Add or fix a place', subject: 'A place for flockcorp.com/new-years-eve' };

const areaAt = (pathname) => DATA.areas.find((a) => pathname.toLowerCase().replace(/\/+$/, '') === `${BASE}/${a.id}`) || null;
const keyOf = (place) => `${place.n}|${place.t}|${place.at}|${place.w}`;
const leadOf = (place) => <>{hourText(place.at)}<Price place={place} /></>;

function AreaPlaces({ area }) {
  const owners = useOwners();
  const hour = useHour(NEW_YEARS_EVE);
  const groups = useMemo(() => groupsOf(asOwnersSay(area, owners), hour), [area, owners, hour]);
  return (
    <PlanPicks
      kinds="What kind of night"
      shelf="eve"
      area={area}
      groups={groups}
      keyOf={keyOf}
      leadOf={leadOf}
      wordsOf={(place) => wordsFor(place, place.t === area.name ? '' : place.t)}
      hrefOf={planHref}
    />
  );
}

export default function NewYearsEve() {
  const area = useMemo(() => areaAt(window.location.pathname), []);
  return (
    <NightsPage head={headOf(area)} path={area ? `${BASE}/${area.id}` : BASE} trail={["New Year's Eve", ...(area ? [area.name] : [])]} card={BASE} fix={FIX} className="pk">
      {!area && <AreaLinks id="tn-everywhere" title="Every area on one list" base={BASE} areas={EVERYWHERE} />}
      {area ? <AreaPlaces area={area} /> : <AreasByState base={BASE} areas={DATA.areas} />}
      <OtherLists area={area} />
      {area && area.near.length > 0 && <AreaLinks id="tn-near" title="Nearby" base={BASE} areas={[...area.near.map((id) => DATA.areas.find((a) => a.id === id)), ...EVERYWHERE]} all />}
    </NightsPage>
  );
}
