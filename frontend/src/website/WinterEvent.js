// /winter/<list>/<id>: one festival, plunge, show or restaurant week. Its days and hours, where it
// is, and what else is on nearby.
import React, { useRef } from 'react';
import PAGES from './winterPages.json';
import useHour from '../hooks/useHour';
import NightsPage, { AreaLinks, OtherLists } from './NightsPage';
import { MapLinks, ORIGIN, ShareButton, siteOf, useQuietTop } from './EventParts';
import { hourText } from './tonightList';
import { nightNow } from './tonightNow';
import { BY_THE_WEEK, daysText, listLinks, LISTS, winterHref, winterWords } from './winterList';
import { closesBy, eventOf, eventHead, hoursText, inRows, openText, othersOf, passedBy, pathOf, picOf, plungeAt, rowOf, rowText, saidHour, weekOf, whenText } from './winterEvents';
import './PlanPicks.css';
import './NewYearsEveDrop.css';

const BASE = '/winter';
// A plunge and a run have one moment that matters, a festival is open from one hour to another.
const PLUNGE = 'polar-plunges';
const MOMENT = { [PLUNGE]: 'Plunge', runs: 'Start' };
const MORE = { 'christmas-lights': 'More Christmas lights', 'ice-rinks': 'More ice rinks', 'igloo-dining': 'More igloo dining', 'ice-festivals': 'More ice festivals', [PLUNGE]: 'More plunges', runs: 'More runs', 'shows-and-fairs': 'More shows and fairs', 'card-and-record-shows': 'More card and record shows', 'model-train-shows': 'More train shows', 'reptile-shows': 'More reptile shows', 'bridal-shows': 'More bridal shows', 'owl-prowls-and-moon-hikes': 'More owl prowls and moon hikes', 'restaurant-weeks': 'More restaurant weeks', 'murder-mystery-dinners': 'More murder mystery dinners', 'laser-shows-and-stargazing': 'More laser shows and star nights', 'mlk-day': 'More for MLK Day', 'groundhog-day': 'More on Groundhog Day', 'lunar-new-year': 'More for Lunar New Year', 'st-patricks-parades': 'More parades' };
const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

const Fact = ({ name, children }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);

const Hours = ({ rows }) => rows.map(([, hour, what]) => (
  <li key={`${hour}${what}`} className="ed-hour">
    <span className="tn-hour">{hour ? hourText(hour) : ''}</span>
    <span>{what}</span>
  </li>
));

const Days = ({ days, hours }) => (days.length > 1 ? (
  <section className="tn-day" aria-labelledby="ed-hours">
    <h2 id="ed-hours">Day by day</h2>
    {days.map((row) => {
      const [day] = row;
      const rows = hours.filter(([date]) => date === day[0]);
      return (
        <React.Fragment key={day[0]}>
          <h3 className="ed-date">{rowText(row)}{hoursText(day) && <span>{capital(hoursText(day))}</span>}</h3>
          {rows.length > 0 && <ul><Hours rows={rows} /></ul>}
        </React.Fragment>
      );
    })}
  </section>
) : hours.length > 1 && (
  <section className="tn-day" aria-labelledby="ed-hours">
    <h2 id="ed-hours">The day</h2>
    <ul><Hours rows={hours} /></ul>
  </section>
));

export default function WinterEvent() {
  const at = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  const page = PAGES.find((one) => pathOf(one) === at);
  const top = useRef(null);
  useQuietTop(top);
  // The hour on the day of what is on one day alone.
  const now = useHour(page ? page.days[0][0] : '');
  if (!page) {
    window.location.replace(at.split('/').slice(0, 3).join('/'));
    return null;
  }
  const { list, n, t, e, days, spot, p, r, hours, more, u, official } = page;
  const path = pathOf(page);
  const { name } = LISTS.find(({ id }) => id === list);
  const { date } = nightNow();
  const open = openText(page);
  const others = othersOf(page, date);
  const dining = list === 'restaurant-weeks';
  // Neither has one event a day: a restaurant week is each kitchen's own hours, and a rink or an igloo has its hours by the week.
  const daily = !dining && !BY_THE_WEEK.has(list);
  const week = weekOf(page, date);
  const over = e < date || passedBy(page, now);
  const closes = closesBy(page, now);
  return (
    <NightsPage
      head={{ ...eventHead(page), heading: n }}
      path={path}
      trail={['Winter', name, n]}
      card={`${BASE}/${list}`}
      fix={{ label: 'Fix this page', subject: `For flockcorp.com${path}` }}
      owners={false}
      className="pk ed"
    >
      <div ref={top}>
        <p className="ed-day">{capital(whenText(page))}</p>
        <div className="ed-plate"><img src={picOf(page)} alt="" width="240" height="240" decoding="async" /></div>
        <dl className="ed-facts">
          {open && <Fact name={MOMENT[list] || 'Hours'}>{capital(MOMENT[list] ? hourText(days[0][1]) : open)}</Fact>}
          <Fact name="Where">{`${spot}, ${t}`}<MapLinks find={dining ? `Restaurants in ${t}` : `${spot}, ${t}`} /></Fact>
          {(p || r) && <Fact name={p ? 'Price' : 'Entry'}>{capital([p, r && 'sign up first'].filter(Boolean).join(', '))}</Fact>}
        </dl>
        {over || closes
          ? <p className="ed-over">{(closes && `This one ends at ${saidHour(closes)}.`) || (e >= date && plungeAt(page) && `This one was at ${saidHour(plungeAt(page))}.`) || 'This one is over for this winter.'}</p>
          : <a className="ed-btn ed-go" href={winterHref([rowOf(page)])}>Plan it with friends</a>}
      </div>
      <ShareButton title={n} path={path} />
      {daily && !page.every && <Days days={inRows(page)} hours={hours} />}
      {week.length > 0 && (
        <section className="tn-day" aria-labelledby="ed-hours">
          <h2 id="ed-hours">Hours</h2>
          {week.map(([label, said]) => <p key={label} className="ed-date">{label}<span>{said}</span></p>)}
        </section>
      )}
      <section className="tn-day" aria-labelledby="ed-more">
        <h2 id="ed-more">Good to know</h2>
        <ul>{more.map((line) => <li key={line} className="ed-line">{line}</li>)}</ul>
      </section>
      <p className="ed-from"><a href={u}>{`${official ? 'Official page' : 'Read more'}: ${siteOf(u)}`}</a></p>
      {others.length > 0 && (
        <section className="tn-day" id="more" aria-labelledby="ed-others">
          <h2 id="ed-others">{MORE[list]}</h2>
          <ul>
            {others.map((place) => (
              <li key={`${place.n}${place.t}`} className="tn-row" data-until={place.e}>
                <span className="tn-hour">{daysText(place)}</span>
                <span className="tn-words">
                  <a className="tn-place" href={place.page || place.u}>{place.n}</a>
                  <span className="tn-what">{winterWords(place)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <AreaLinks id="tn-lists-winter" title="Also this winter" base={BASE} areas={listLinks()} all="Everything this winter" />
      <OtherLists area={page.area && { id: page.area[0], name: page.area[1] }} here={BASE} />
      {daily && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(eventOf(page, ORIGIN)).replace(/</g, '\\u003c') }} />}
    </NightsPage>
  );
}
