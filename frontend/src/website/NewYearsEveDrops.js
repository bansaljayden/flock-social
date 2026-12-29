// /new-years-eve/drops, what is dropped or raised that night, and /new-years-eve/fireworks, the
// public fireworks and drone shows: everywhere on one page.
import React, { useMemo } from 'react';
import DROPS from './newYearsEveDrops.json';
import NightsPage, { AreaLinks, OtherLists } from './NightsPage';
import PlanPicks from './PlanPicks';
import { hourText } from './tonightList';
import { NEW_YEARS_EVE } from './tonightNow';
import useHour from '../hooks/useHour';
import { dropsHead, dropsIn, EVERYWHERE, planHref, showsHead, showsIn, stillOn, withTown } from './newYearsEveList';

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

// Everything a state drops in one picture, to post or to print.
const POSTERS = [
  { id: 'pennsylvania.jpg', name: 'Pennsylvania', towns: 'From the pickle in Dillsburg to the Peep in Bethlehem' },
  { id: 'new-jersey-delaware.jpg', name: 'New Jersey and Delaware', towns: 'From a giant blueberry to a giant orange crush' },
  { id: 'new-york-connecticut.jpg', name: 'New York and Connecticut', towns: 'From the ball in Times Square to one in Mystic' },
  { id: 'maryland.jpg', name: 'Maryland', towns: 'From a rockfish to a giant donut' },
];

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
      const said = words[0].toUpperCase() + words.slice(1);
      return oneLine((place.n + words).includes(town) ? said : withTown(said, town));
    },
    fix: 'Add or fix a show',
  },
};

export default function NewYearsEveDrops() {
  const id = window.location.pathname.toLowerCase().startsWith(`${BASE}/fireworks`) ? 'fireworks' : 'drops';
  const { groups, headOf, nameOf, wordsOf, fix } = LISTS[id];
  const path = `${BASE}/${id}`;
  const hour = useHour(NEW_YEARS_EVE);
  const left = useMemo(() => stillOn(groups, hour), [groups, hour]);
  return (
    <NightsPage head={headOf(groups)} path={path} trail={["New Year's Eve", id === 'drops' ? 'Drops' : 'Fireworks']} card={path} fix={{ label: fix, subject: `For flockcorp.com${path}` }} className="pk">
      <PlanPicks kinds="Where" shelf="eve" groups={left} keyOf={keyOf} nameOf={nameOf} leadOf={leadOf} wordsOf={wordsOf} hrefOf={planHref} />
      {id === 'drops' && <AreaLinks id="tn-posters" title="Posters to share" base="/cards/posters" areas={POSTERS} />}
      <AreaLinks id="tn-near" title="Also on New Year's Eve" base={BASE} areas={EVERYWHERE.filter((list) => list.id !== id)} all="Parties, dinners and live music" />
      <OtherLists />
    </NightsPage>
  );
}
