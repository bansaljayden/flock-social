// /new-years-eve/drops/<id> and /new-years-eve/fireworks/<id>: one thing a town drops, or one show.
// Where to stand, what happens when, and what else is near.
import React, { useRef } from 'react';
import PAGES from './newYearsEveDropPages.json';
import NightsPage, { AreaLinks } from './NightsPage';
import { MapLinks, ORIGIN, ShareButton, siteOf, useQuietTop } from './EventParts';
import { hourText, inTown } from './tonightList';
import { NEW_YEARS_EVE } from './tonightNow';
import useHour from '../hooks/useHour';
import { dropHead, endsAt, eventOf, EVERYWHERE, fallsWord, isFull, isOver, pageOf, planHref, saidHour, startOf, tooLateToPlan, wordsFor } from './newYearsEveList';
import './PlanPicks.css';
import './NewYearsEveDrop.css';

const BASE = '/new-years-eve';
const pageAt = (pathname) => {
  const [, , list, id] = pathname.toLowerCase().split('/');
  return PAGES.find((page) => page.id === id && page.list === list);
};
const townOf = (t) => t.slice(0, -', PA'.length);
const wayTo = (t, miles) => (miles < 1 ? `Also ${inTown(townOf(t))}` : `${t}, about ${miles} ${miles === 1 ? 'mile' : 'miles'} away`);
// The hour stands before the name in a list: "Noon", "Ball drop at the Pittsburgh Zoo".
const lessHour = (h) => h.replace(/^Noon (.)/, (_, letter) => letter.toUpperCase()).replace(/ (noon|midnight)(?= )/, '');
const inDaylight = ([hour]) => hour >= '06:00' && hour < '17:00';
// "A giant pickle" reads on as "a giant pickle"; "Lincoln's hat" keeps its capital. "A ball, twice" is a painting of a ball.
const painted = ({ list, a, d }) => {
  if (list === 'fireworks') return a.startsWith('drone') ? 'a drone show' : 'fireworks';
  const thing = d.split(',')[0];
  return /^(An?|The) /.test(thing) || !/^\S+( \S+)?'/.test(thing) ? thing.charAt(0).toLowerCase() + thing.slice(1) : thing;
};

// On a wide screen the name of the place stays on one line: "Noon ball drop at" / "Da Vinci Science Center".
const Heading = ({ h }) => {
  const [, before, name] = /^(.* (?:at|over) )(.+)$/.exec(h) || [null, h];
  return <>{before}{name && <span className="ed-name">{name}</span>}</>;
};

const Facts = ({ page }) => {
  const { list, d, falls, spot, t, p, m } = page;
  const starts = startOf(page);
  const where = spot ? `${spot}, ${t}` : t;
  return (
    <dl className="ed-facts">
      {list === 'drops' && (
        <div>
          <dt>What</dt>
          <dd>{d}</dd>
        </div>
      )}
      {falls && (
        <div>
          <dt>{fallsWord(page)}</dt>
          <dd>{hourText(falls)}</dd>
        </div>
      )}
      {starts !== falls && (
        <div>
          <dt>Starts</dt>
          <dd>{hourText(starts)}</dd>
        </div>
      )}
      <div>
        <dt>Where</dt>
        <dd>
          {where}
          {/* m is what a map finds where the words for people would lose it. */}
          <MapLinks find={m || where} />
        </dd>
      </div>
      {p && (
        <div>
          <dt>{isFull(page) ? 'Tickets' : 'Price'}</dt>
          <dd>{p}</dd>
        </div>
      )}
    </dl>
  );
};

const Row = ({ until, lead, name, href, words }) => (
  <li className="tn-row" data-until={until}>
    <span className="tn-hour">{lead}</span>
    <span className="tn-words">
      <a className="tn-place" href={href}>{name}</a>
      <span className="tn-what">{words}</span>
    </span>
  </li>
);

// Nobody plans for what is over or sold out: the way on is what else is near.
const Go = ({ page, now, onward }) => {
  const { list, e, falls } = page;
  // A single show is done once it starts. What drops can have a party that goes on after it.
  const done = isOver(page, now) || (list === 'fireworks' && e && falls <= now) || tooLateToPlan(page, now);
  const ends = endsAt(page, now);
  if (done) return <p className="ed-over">{(falls && `This one was at ${saidHour(falls)}.`) || (ends && `This one ends at ${saidHour(ends)}.`) || 'This one is over for this year.'}</p>;
  if (!isFull(page)) return <a className="ed-btn ed-go" href={planHref([page])}>Plan it with friends</a>;
  return (
    <>
      <p className="ed-over">{page.full}</p>
      {onward && <a className="ed-btn ed-go" href={onward}>See what else is near</a>}
    </>
  );
};

const Picture = ({ page }) => <img className="pk-pic" src={`/art/drops/${page.a}.webp`} alt="" width="56" height="56" loading="lazy" decoding="async" />;

export default function NewYearsEveDrop() {
  const page = pageAt(window.location.pathname);
  const top = useRef(null);
  useQuietTop(top);
  const now = useHour(NEW_YEARS_EVE);
  if (!page) {
    window.location.replace(`${BASE}/drops`);
    return null;
  }
  const { h, a, list, t, hours, more, near, also, later = [], area, kids, u, official, v } = page;
  const path = pageOf(page);
  const nearby = near.map(([id, miles]) => ({ miles, page: PAGES.find((other) => other.id === id) })).filter((row) => !isOver(row.page, now));
  const parties = also.filter((place) => !isOver(place, now));
  const event = eventOf(page, ORIGIN);
  // The list for kids opens at the part this page belongs to.
  const everywhere = EVERYWHERE.map((one) => (one.id === 'kids' && kids ? { ...one, href: `${BASE}/kids#${kids}` } : one));
  const lists = area ? [area, ...everywhere] : everywhere;
  return (
    <NightsPage
      head={{ ...dropHead(page), heading: <Heading h={h} /> }}
      path={path}
      trail={["New Year's Eve", list === 'drops' ? 'Drops' : 'Fireworks', h]}
      card={{ image: `${ORIGIN}/cards/${list}/${page.id}.jpg?v=${v}`, alt: `${h}. A painting of ${painted(page)}.` }}
      fix={{ label: 'Fix this page', subject: `For flockcorp.com${path}` }}
      owners={false}
      className="pk ed"
    >
      <div ref={top}>
        <p className="ed-day">{`${startOf(page) < '06:00' ? 'The night of ' : ''}Thursday, December 31, 2026`}</p>
        <div className="ed-plate"><img src={`/art/drops/big/${a}.webp`} alt="" width="240" height="240" decoding="async" /></div>
        <Facts page={page} />
        <Go page={page} now={now} onward={nearby.length > 0 ? '#near' : parties.length > 0 && '#also'} />
      </div>
      <ShareButton title={h} path={path} />
      {hours.length > 1 && (
        <section className="tn-day" aria-labelledby="ed-hours">
          <h2 id="ed-hours">{hours.every(inDaylight) ? 'The day' : 'The night'}</h2>
          <ul>
            {hours.map(([hour, what]) => (
              <li key={`${hour}${what}`} className="ed-hour">
                <span className="tn-hour">{hourText(hour)}</span>
                <span>{what}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {more.length > 0 && (
        <section className="tn-day" aria-labelledby="ed-more">
          <h2 id="ed-more">Good to know</h2>
          <ul>{more.map((line) => <li key={line} className="ed-line">{line}</li>)}</ul>
        </section>
      )}
      <p className="ed-from"><a href={u}>{official ? `Official page: ${siteOf(u)}` : `Read more: ${siteOf(u)}`}</a></p>
      {nearby.length > 0 && (
        <section className="tn-day" id="near" aria-labelledby="ed-near">
          <h2 id="ed-near">{list === 'fireworks' ? 'The nearest drops and fireworks' : 'The nearest other drops'}</h2>
          <ul>
            {nearby.map(({ miles, page: other }) => (
              <Row
                key={other.id}
                until={other.e}
                lead={<><Picture page={other} />{other.falls ? hourText(other.falls) : `From ${hourText(other.at)}`}</>}
                name={lessHour(other.h)}
                href={pageOf(other)}
                words={wayTo(other.t, miles)}
              />
            ))}
          </ul>
        </section>
      )}
      {parties.length > 0 && (
        <section className="tn-day" id="also" aria-labelledby="ed-also">
          <h2 id="ed-also">{`Also happening near ${townOf(t)}`}</h2>
          <ul>
            {parties.map((place) => (
              <Row
                key={`${place.n}${place.at}`}
                until={place.e}
                lead={<>{hourText(place.at)}{place.p && <span className="pk-price">{place.p}</span>}</>}
                name={place.n}
                href={place.u}
                words={wordsFor(place, place.t.endsWith(t.slice(-4)) ? townOf(place.t) : place.t)}
              />
            ))}
          </ul>
        </section>
      )}
      {later.length > 0 && (
        <section className="tn-day" id="later" aria-labelledby="ed-later">
          <h2 id="ed-later">{`Later this winter near ${townOf(t)}`}</h2>
          <ul>
            {later.map(([at, days, name, town, miles]) => <Row key={at} lead={days.replace(/ (?!to)/g, '\u00a0')} name={name} href={`/winter/${at}`} words={wayTo(town, miles)} />)}
          </ul>
        </section>
      )}
      <AreaLinks id="tn-near" title="All of New Year's Eve" base={BASE} areas={lists} all="Parties, dinners and live music" />
      {event && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(event).replace(/</g, '\\u003c') }} />}
    </NightsPage>
  );
}
