// /new-years-eve/drops: what is dropped or raised that night and the public fireworks, everywhere
// on one page.
import React, { useMemo } from 'react';
import DROPS from './newYearsEveDrops.json';
import NightsPage, { AreaLinks, OtherLists } from './NightsPage';
import PlanPicks from './PlanPicks';
import { hourText } from './tonightList';
import { hourOfEve } from './tonightNow';
import { dropsHead, planHref, stillOn } from './newYearsEveList';

const BASE = '/new-years-eve';
const PATH = `${BASE}/drops`;
const FIX = { label: 'Add or fix a drop', subject: 'A drop for flockcorp.com/new-years-eve/drops' };
const NO_AREAS = [];
// A part's name in one or two words, so the links to the parts leave room for the first drops.
const CHIPS = {
  'central-pa': 'Harrisburg',
  river: 'Susquehanna',
  lancaster: 'Lancaster',
  'lehigh-valley': 'Lehigh Valley',
  philadelphia: 'Philadelphia',
  'western-pa': 'Pittsburgh',
  'new-york': 'New York',
  noon: 'At noon',
  fireworks: 'Fireworks',
};
const PARTS = DROPS.parts.map((part) => ({ ...part, chip: CHIPS[part.id] }));
const NBSP = String.fromCharCode(0xa0);

const keyOf = (place) => `${place.n}|${place.t}`;
const nameOf = (place) => place.d;
// The hour it falls, or the hour the night starts where nobody prints one.
const whenOf = (place) => (place.falls ? hourText(place.falls) : `From ${hourText(place.at).replace(' ', NBSP)}`);
const leadOf = (place) => (
  <>
    <img className="pk-pic" src={`/art/drops/${place.a}.webp`} alt="" width="56" height="56" loading="lazy" decoding="async" />
    {whenOf(place)}
    {place.p && <span className="pk-price">{place.p}</span>}
  </>
);
const wordsOf = (place) => place.w.replace(' · ', `${NBSP}· `).replace(/\b(from|at) (?=\d)/g, `$1${NBSP}`);
const hrefOf = (places) => planHref(null, places);

export default function NewYearsEveDrops() {
  const parts = useMemo(() => stillOn(PARTS, hourOfEve()), []);
  return (
    <NightsPage head={dropsHead(DROPS.parts)} path={PATH} card={PATH} fix={FIX} className="pk">
      <PlanPicks kinds="Where" groups={parts} keyOf={keyOf} nameOf={nameOf} leadOf={leadOf} wordsOf={wordsOf} hrefOf={hrefOf} />
      <AreaLinks id="tn-near" title="Parties, dinners and live music" base={BASE} areas={NO_AREAS} all />
      <OtherLists />
    </NightsPage>
  );
}
