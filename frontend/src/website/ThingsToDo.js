// Things to do with friends near a town: /things-to-do lists the areas, /things-to-do/<area> the
// places in one.
import React, { useMemo } from 'react';
import DATA from './thingsToDo.json';
import NightsPage, { AreaLinks, AreasByState, EveLink, OtherLists } from './NightsPage';
import PlanPicks from './PlanPicks';
import { nightNow } from './tonightNow';
import { groupsOf, headOf, planHref } from './thingsToDoList';

const BASE = '/things-to-do';
const FIX = { label: 'Add or fix a place', subject: 'A place for flockcorp.com/things-to-do' };
const DOT = String.fromCharCode(0xb7);
// Many of the places were found on its map.
const CREDIT = <a href="https://www.openstreetmap.org/copyright">&copy; OpenStreetMap contributors</a>;

const areaAt = (pathname) => DATA.areas.find((a) => pathname.toLowerCase().replace(/\/+$/, '') === `${BASE}/${a.id}`) || null;
const keyOf = (place) => `${place.n}|${place.t}`;

function AreaPlaces({ area }) {
  const groups = useMemo(() => groupsOf(area, nightNow().date), [area]);
  return (
    <PlanPicks
      kinds="What kind of place"
      shelf="things"
      area={area}
      groups={groups}
      keyOf={keyOf}
      wordsOf={(place) => (place.t === area.name ? place.w : `${place.t} ${DOT} ${place.w}`)}
      hrefOf={planHref}
    />
  );
}

export default function ThingsToDo() {
  const area = useMemo(() => areaAt(window.location.pathname), []);
  return (
    <NightsPage head={headOf(area)} path={area ? `${BASE}/${area.id}` : BASE} trail={['Things to do', ...(area ? [area.name] : [])]} card={BASE} fix={FIX} credit={CREDIT} className="pk">
      <EveLink area={area} />
      {area ? <AreaPlaces area={area} /> : <AreasByState base={BASE} areas={DATA.areas} />}
      <OtherLists area={area} here={BASE} />
      {area && <AreaLinks id="tn-near" title="Nearby" base={BASE} areas={area.near.map((id) => DATA.areas.find((a) => a.id === id))} all />}
    </NightsPage>
  );
}
