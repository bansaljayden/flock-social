// New Year's Day: /new-years-day leads to its lists and shows what else is on, and
// /new-years-day/<list> is one of them, everywhere on one page.
import React, { useMemo } from 'react';
import NightsPage, { AreaLinks, OtherLists } from './NightsPage';
import PlanPicks, { Price } from './PlanPicks';
import { hourText } from './tonightList';
import { NEW_YEARS_DAY } from './tonightNow';
import useHour from '../hooks/useHour';
import { stillOn } from './newYearsEveList';
import { dayHead, dayHref, dayWords, ELSE, listLinks, LISTS, STATE_LISTS } from './newYearsDayList';

const BASE = '/new-years-day';
const ALL = "Everything on New Year's Day";
// Nobody sells a walk in the park, so one that names no price does not send people to ask for it.
const FREE = ['first-day-hikes', 'polar-plunges'];

const keyOf = (place) => `${place.n}|${place.t}|${place.at}`;
const leadOf = (place) => <>{hourText(place.at)}{(place.p || !FREE.includes(place.k)) && <Price place={place} />}</>;

export default function NewYearsDay() {
  const list = useMemo(() => {
    const at = window.location.pathname.toLowerCase().replace(/\/+$/, '');
    return LISTS.find(({ id }) => at === `${BASE}/${id}`) || null;
  }, []);
  const hour = useHour(NEW_YEARS_DAY);
  const groups = useMemo(() => stillOn(list ? list.parts : ELSE, hour), [list, hour]);
  const path = list ? `${BASE}/${list.id}` : BASE;
  const others = listLinks().filter(({ id }) => !list || id !== list.id);
  const links = <AreaLinks id="tn-lists-day" title={list ? "Also on New Year's Day" : 'What to do'} base={BASE} areas={others} all={list && ALL} />;
  return (
    <NightsPage head={dayHead(list)} path={path} trail={["New Year's Day", ...(list ? [list.name] : [])]} card={path} fix={{ label: 'Add or fix one', subject: `For flockcorp.com${path}` }} owners={false} className="pk">
      {!list && links}
      {/* functions/_lib/tonight.js writes the same line into the served file. */}
      {list && groups.length === 0 && <p className="tn-note">These are over for this year.</p>}
      <PlanPicks kinds="Where" many={Boolean(list) && list.parts.length > 8} shelf="day" groups={groups} keyOf={keyOf} leadOf={leadOf} wordsOf={dayWords} hrefOf={dayHref} />
      {list && list.id === 'first-day-hikes' && <AreaLinks id="tn-states" title="More from the state parks" areas={STATE_LISTS} />}
      {list && links}
      <OtherLists here={BASE} />
    </NightsPage>
  );
}
