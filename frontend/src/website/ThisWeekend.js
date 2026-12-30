// What is on from Friday to Sunday near a town: /this-weekend lists the areas, /this-weekend/<area>
// has an area's festivals, shows and weekly nights in one list.
import React, { useMemo } from 'react';
import DATA from './tonight.json';
import NightsPage, { AreaLinks, AreasByState, EveLink, OtherLists } from './NightsPage';
import PlanPicks, { Price } from './PlanPicks';
import { useOwners } from './ownersNights';
import { asOwnersSay, hourText } from './tonightList';
import { weekendNow } from './tonightNow';
import { groupsOf, headOf, weekendHref, weekendWords } from './weekendList';

const BASE = '/this-weekend';
const FIX = { label: 'Add or fix an event', subject: 'An event for flockcorp.com/this-weekend' };
// Mostly free, so these ask nothing about a price nobody gives.
const FREE = ['ice-festivals', 'polar-plunges', 'groundhog-day', 'lunar-new-year', 'st-patricks-parades', 'day-first-day-hikes'];

const areaAt = (pathname) => DATA.areas.find((a) => pathname.toLowerCase().replace(/\/+$/, '') === `${BASE}/${a.id}`) || null;
const keyOf = ({ n, t, at, w, what }) => `${n}|${t}|${at}|${w || what}`;
const leadOf = (place) => <>{place.hour && hourText(place.hour)}{!place.what && (place.p || !FREE.includes(place.k)) && <Price place={place} />}</>;

function AreaWeekend({ area, weekend }) {
  const owners = useOwners();
  // scripts/build-cloudflare.js writes every weekend into the file, and functions/_lib/tonight.js
  // leaves the one it is.
  const groups = useMemo(() => groupsOf(asOwnersSay(area, owners), weekend, Boolean(window.flockWritesFile)), [area, owners, weekend]);
  return <PlanPicks kinds="Which day" shelf="weekend" area={area} groups={groups} keyOf={keyOf} leadOf={leadOf} wordsOf={weekendWords} hrefOf={weekendHref} />;
}

export default function ThisWeekend() {
  const area = useMemo(() => areaAt(window.location.pathname), []);
  const weekend = useMemo(() => weekendNow(), []);
  return (
    <NightsPage head={headOf(area, weekend.said)} path={area ? `${BASE}/${area.id}` : BASE} trail={['This weekend', ...(area ? [area.name] : [])]} card={BASE} fix={FIX} className="pk">
      <EveLink area={area} />
      {area ? <AreaWeekend area={area} weekend={weekend} /> : <AreasByState base={BASE} areas={DATA.areas} />}
      <OtherLists area={area} here={BASE} />
      {area && <AreaLinks id="tn-near" title="Nearby" base={BASE} areas={area.near.map((id) => DATA.areas.find((a) => a.id === id))} all />}
    </NightsPage>
  );
}
