// Winter's festivals and shows: /winter leads to its lists and shows everything by month, and
// /winter/<list> is one of them, by state.
import React, { useMemo } from 'react';
import NightsPage, { AreaLinks, OtherLists } from './NightsPage';
import PlanPicks, { Price } from './PlanPicks';
import { AT_FIRST, nightNow } from './tonightNow';
import { byMonth, daysText, listLinks, LISTS, stillAhead, winterHead, winterHref, winterWords } from './winterList';

const BASE = '/winter';
// A festival in the street or a plunge that names no price does not send people to ask for it.
const FREE = ['ice-festivals', 'polar-plunges', 'groundhog-day', 'lunar-new-year', 'st-patricks-parades'];

const keyOf = (place) => `${place.n}|${place.t}`;
const leadOf = (place) => <>{daysText(place)}{(place.p || !FREE.includes(place.k)) && <Price place={place} />}</>;

export default function Winter() {
  const list = useMemo(() => {
    const at = window.location.pathname.toLowerCase().replace(/\/+$/, '');
    return LISTS.find(({ id }) => at === `${BASE}/${id}`) || null;
  }, []);
  const groups = useMemo(() => stillAhead(list ? list.parts : byMonth(), nightNow().date), [list]);
  const path = list ? `${BASE}/${list.id}` : BASE;
  const others = listLinks().filter(({ id }) => !list || id !== list.id);
  const links = <AreaLinks id="tn-lists-winter" title={list ? 'Also this winter' : 'What to do'} base={BASE} areas={others} all={list && 'Everything this winter'} />;
  return (
    <NightsPage head={winterHead(list)} path={path} trail={['Winter', ...(list ? [list.name] : [])]} card={path} fix={{ label: 'Add or fix one', subject: `For flockcorp.com${path}` }} owners={false} className="pk">
      {!list && links}
      <PlanPicks kinds={list ? 'Where' : 'When'} many={Boolean(list) && list.parts.length > 8} atFirst={list ? undefined : AT_FIRST} shelf="winter" groups={groups} keyOf={keyOf} leadOf={leadOf} wordsOf={winterWords} hrefOf={winterHref} />
      {list && links}
      <OtherLists here={BASE} />
    </NightsPage>
  );
}
