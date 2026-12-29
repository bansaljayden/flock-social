// /new-years-eve/kids: noon countdowns and what else is over before bedtime, by area.
import React, { useMemo } from 'react';
import KIDS from './newYearsEveKids.json';
import NightsPage, { AreaLinks, OtherLists } from './NightsPage';
import PlanPicks, { Price } from './PlanPicks';
import { hourText } from './tonightList';
import { NEW_YEARS_EVE } from './tonightNow';
import useHour from '../hooks/useHour';
import { EVERYWHERE, kidsHead, planHref, stillOn, wordsFor } from './newYearsEveList';

const BASE = '/new-years-eve';
const PATH = `${BASE}/kids`;
const FIX = { label: 'Add or fix a place', subject: `For flockcorp.com${PATH}` };

const keyOf = (place) => `${place.n}|${place.t}|${place.at}|${place.w}`;
const leadOf = (place) => <>{hourText(place.at)}<Price place={place} /></>;
const partOf = new Map(KIDS.parts.flatMap((part) => part.places.map((place) => [place, part])));
// A town goes without its state in its area's own, and without its name where the area has the same.
const wordsOf = (place) => {
  const { title, state } = partOf.get(place);
  const town = place.t.endsWith(`, ${state}`) ? place.t.slice(0, -4) : place.t;
  return wordsFor(place, town === title ? '' : town);
};

export default function NewYearsEveKids() {
  const hour = useHour(NEW_YEARS_EVE);
  const groups = useMemo(() => stillOn(KIDS.parts, hour), [hour]);
  return (
    <NightsPage head={kidsHead(KIDS.parts)} path={PATH} trail={["New Year's Eve", 'For kids']} card={PATH} fix={FIX} className="pk">
      <PlanPicks kinds="Where" many shelf="eve" groups={groups} keyOf={keyOf} leadOf={leadOf} wordsOf={wordsOf} hrefOf={planHref} />
      <AreaLinks id="tn-near" title="Also on New Year's Eve" base={BASE} areas={EVERYWHERE.filter(({ id }) => id !== 'kids')} all="Parties, dinners and live music" />
      <OtherLists />
    </NightsPage>
  );
}
