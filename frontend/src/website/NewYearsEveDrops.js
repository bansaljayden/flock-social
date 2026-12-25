// /new-years-eve/drops, what is dropped or raised that night, and /new-years-eve/fireworks, the
// public fireworks and drone shows: everywhere on one page.
import React, { useMemo } from 'react';
import DROPS from './newYearsEveDrops.json';
import NightsPage, { AreaLinks, OtherLists } from './NightsPage';
import PlanPicks from './PlanPicks';
import { hourText, inTown } from './tonightList';
import { hourOfEve } from './tonightNow';
import { dropsHead, dropsIn, EVERYWHERE, planHref, showsHead, showsIn, stillOn } from './newYearsEveList';

const BASE = '/new-years-eve';
const NBSP = String.fromCharCode(0xa0);
const MIDDOT = ` ${String.fromCharCode(0xb7)} `;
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
};

const keyOf = (place) => `${place.n}|${place.t}`;
const oneLine = (words) => words.replace(/\b(from|at) (?=\d)/g, `$1${NBSP}`);
// The hour it falls, or the hour the night starts where nobody prints one.
const whenOf = (place) => (place.falls ? hourText(place.falls) : `From ${hourText(place.at).replace(' ', NBSP)}`);
const leadOf = (place) => (
  <>
    <img className="pk-pic" src={`/art/drops/${place.a}.webp`} alt="" width="56" height="56" loading="lazy" decoding="async" />
    {whenOf(place)}
    {place.p && <span className="pk-price">{place.p}</span>}
  </>
);
const hrefOf = (places) => planHref(null, places);

// A drop goes by what falls, "A giant pickle", and a show by its own name.
const LISTS = {
  drops: {
    groups: dropsIn(DROPS.parts).map((part) => ({ ...part, chip: CHIPS[part.id] })),
    headOf: dropsHead,
    nameOf: (place) => place.d,
    wordsOf: (place) => oneLine(place.w.replace(MIDDOT, `${NBSP}${MIDDOT.trim()} `)),
    fix: 'Add or fix a drop',
  },
  fireworks: {
    groups: showsIn(DROPS.parts),
    headOf: showsHead,
    nameOf: (place) => place.n,
    wordsOf: (place) => {
      const [, words] = place.w.split(MIDDOT);
      const town = place.t.slice(0, -', PA'.length);
      return oneLine(`${words[0].toUpperCase()}${words.slice(1)}${place.n.includes(town) ? '' : ` ${inTown(town)}`}`);
    },
    fix: 'Add or fix a show',
  },
};

export default function NewYearsEveDrops() {
  const id = window.location.pathname.toLowerCase().startsWith(`${BASE}/fireworks`) ? 'fireworks' : 'drops';
  const { groups, headOf, nameOf, wordsOf, fix } = LISTS[id];
  const path = `${BASE}/${id}`;
  const left = useMemo(() => stillOn(groups, hourOfEve()), [groups]);
  return (
    <NightsPage head={headOf(groups)} path={path} card={path} fix={{ label: fix, subject: `For flockcorp.com${path}` }} className="pk">
      <PlanPicks kinds="Where" shelf="eve" groups={left} keyOf={keyOf} nameOf={nameOf} leadOf={leadOf} wordsOf={wordsOf} hrefOf={planHref} />
      <AreaLinks id="tn-near" title="Also on New Year's Eve" base={BASE} areas={EVERYWHERE.filter((list) => list.id !== id)} all="Parties, dinners and live music" />
      <OtherLists />
    </NightsPage>
  );
}
