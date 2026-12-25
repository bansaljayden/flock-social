// /new-years-eve/kids: noon countdowns and what else is over before bedtime, by area.
import React, { useMemo } from 'react';
import KIDS from './newYearsEveKids.json';
import NightsPage, { AreaLinks, OtherLists } from './NightsPage';
import PlanPicks from './PlanPicks';
import { hourText } from './tonightList';
import { hourOfEve } from './tonightNow';
import { EVERYWHERE, kidsHead, planHref, stillOn } from './newYearsEveList';

const BASE = '/new-years-eve';
const PATH = `${BASE}/kids`;
const FIX = { label: 'Add or fix a place', subject: `For flockcorp.com${PATH}` };

const keyOf = (place) => `${place.n}|${place.t}|${place.at}|${place.w}`;
const leadOf = (place) => <>{hourText(place.at)}{place.p && <span className="pk-price">{place.p}</span>}</>;
const wordsOf = (place) => place.w;
const hrefOf = (places) => planHref(null, places);

export default function NewYearsEveKids() {
  const groups = useMemo(() => stillOn(KIDS.parts, hourOfEve()), []);
  return (
    <NightsPage head={kidsHead(KIDS.parts)} path={PATH} card={PATH} fix={FIX} className="pk">
      <PlanPicks kinds="Where" many shelf="eve" groups={groups} keyOf={keyOf} leadOf={leadOf} wordsOf={wordsOf} hrefOf={planHref} />
      <AreaLinks id="tn-near" title="Also on New Year's Eve" base={BASE} areas={EVERYWHERE.filter(({ id }) => id !== 'kids')} all="Parties, dinners and live music" />
      <OtherLists />
    </NightsPage>
  );
}
