// The venue advisor's HTTP surface.

const express = require('express');
const { body, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { requireVenueTier, getVenueTier, venueBillingEnabled } = require('../services/venueEntitlements');
const advisorPhrasing = require('../services/advisorPhrasing');
const advisorFreeText = require('../services/advisorFreeText');
const { followUpsFor, ANOTHER_MOVE } = require('../services/advisorFollowUps');
const advisorFollowOn = require('../services/advisorFollowOn');
const roostPlaybook = require('../services/roostPlaybook');
const roostDayReader = require('../services/roostDayReader');
const advisorMoneyMove = require('../services/advisorMoneyMove');
const { BULLET, MAX_POINTS } = require('../services/advisorAnswer');
const {
  KIND_FORECAST, isKindForecast, besideCard, besideWeek, besideNight, isBesideNight,
} = require('../services/kindForecast');

// A phrased answer makes a money move a point when the facts point at one (advisorPrompt,
// the venue's own numbers contract).

async function venueContextFor(userId, ctx) {
  if (ctx) return ctx;
  if (!advisorFacts || typeof advisorFacts.getVenueContext !== 'function') return null;
  try {
    return await advisorFacts.getVenueContext(userId);
  } catch (err) {
    return null;
  }
}

// The playbook move a chip answer ends on: the template twin appends it (withMove below)
// and the phrasing model is handed it (advisorPhrasing.phrase).
function chipTactics(answer, intentId, block) {
  if (!answer || answer.mode === 'refusal') return [];
  const move = roostPlaybook.moveFor(intentId, block, block && block.venue ? block.venue : null);
  if (!move) return [];
  if (answer.mode === 'template' && !String(answer.text || '').includes(moveText(move.move, block))) return [];
  return [move.id];
}

function moveText(text, block) {
  return besideCard(text, block && block.facts);
}

// Null for an answer there is nothing to follow on from.
function followContext(answer, question, intentId, tactics, earlier = []) {
  if (!answer || answer.mode === 'refusal' || answer.mode === 'small_talk') return null;
  return {
    question,
    intentId: intentId || null,
    tactics: [...new Set([...earlier, ...tactics])].slice(-advisorFollowOn.MAX_PREVIOUS_TACTICS),
  };
}

async function withMove(answer, intentId, userId, ctx = null, block = null) {
  if (!answer || answer.mode !== 'template' || !roostPlaybook.MOVE_INTENTS.has(intentId)) return answer;
  const points = String(answer.text || '').split('\n').length - 1;
  if (points >= MAX_POINTS) return answer;
  // The fact bridge hands over the venue and its spend; a block from
  // anywhere else costs one lookup.
  let venue = block && block.venue ? block.venue : null;
  let spend = block && block.venue ? block.spend : null;
  let spendAsOf = block && block.spendAsOf ? block.spendAsOf : 'owner-set';
  if (!venue) {
    const venueCtx = await venueContextFor(userId, ctx);
    venue = roostPlaybook.venueOf(venueCtx);
    spend = roostPlaybook.spendOf(venueCtx);
    const p = (venueCtx && venueCtx.profile) || {};
    spendAsOf = p.updated_at ? `owner-set ${String(p.updated_at).slice(0, 10)}` : 'owner-set';
  }
  let lines;
  let sources;
  if (intentId === 'money_move') {
    // The move and what it is worth, the same two lines the Monday email
    // lists under the day (services/advisorMoneyMove.js).
    ({ lines, sources } = advisorMoneyMove.extras({ block, venue, spend, spendAsOf }));
    if (!lines.length) return answer;
  } else {
    const tactic = roostPlaybook.moveFor(intentId, block, venue);
    if (!tactic) return answer;
    lines = [tactic.move];
    sources = [{ ...roostPlaybook.PLAYBOOK_SOURCE }];
  }
  const room = MAX_POINTS - points;
  return {
    ...answer,
    text: [answer.text, ...lines.slice(0, room).map((l) => `${BULLET}${moveText(l, block)}`)].join('\n'),
    sources: [...(answer.sources || []), ...sources],
  };
}
// The measured floor below which an ordering claim is not made.
const { HOUR_ORDERING_MIN_GAP } = require('../services/crowdEngine');

const router = express.Router();

// The feature's user-facing name (product decision 2026-08-19). Backend
// identifiers and the route path stay 'advisor'; owner-visible copy says Roost.
const FEATURE_NAME = 'Roost';
// Every route here, /cards included, is Roost, and 'pro' is its stored name
// (VENUE-PRICING.md section 4: a free venue account and Roost, nothing between).
const requirePro = requireVenueTier('pro');

// The contract consumed here: a fact block { intent, facts: [{ id, value, source, asOf
// }], refusals: [] }, with refusing as a first-class output.
let advisorFacts = null;
try {
  // eslint-disable-next-line global-require
  advisorFacts = require('../services/advisorFacts');
} catch (err) {
  advisorFacts = null;
}

let lastNightVerdict = null;
try {
  // eslint-disable-next-line global-require
  lastNightVerdict = require('../services/lastNightVerdict');
} catch (err) {
  lastNightVerdict = null;
}

// The intent -> facts bridge for /ask If the fact engine ever grows a native
// buildFactBlock(userId, intentId), it wins outright.
function refusalText(r) {
  return [r.reason, r.whatWouldUnlock].filter(Boolean).join(' ');
}

// The trailing YYYY-MM-DD every dated builder id carries (peak_, refuse_peak_,
// event_, weather_, owner_reading_, served_).
const ID_DATE = /(\d{4}-\d{2}-\d{2})$/;
function entryDate(entry) {
  const m = entry && typeof entry.id === 'string' ? entry.id.match(ID_DATE) : null;
  return m ? m[1] : null;
}
// On a Friday, Saturday or Sunday, today through Sunday; on Monday to Thursday, the
// coming Friday to Sunday.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const weekdayOf = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
const addDaysTo = (date, n) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
function weekendWindow(today, scope = 'this') {
  const sunday = addDaysTo(today, (7 - weekdayOf(today)) % 7);
  if (scope === 'next') return { from: addDaysTo(sunday, 5), to: addDaysTo(sunday, 7) };
  return { from: [5, 6, 0].includes(weekdayOf(today)) ? today : addDaysTo(sunday, -2), to: sunday };
}
function inWeekend(date, today, scope = 'this') {
  if (!ISO_DATE.test(String(date)) || !ISO_DATE.test(String(today))) return false;
  const { from, to } = weekendWindow(today, scope);
  return date >= from && date <= to;
}

// The venue's own week walks seven days from its own today (advisorFacts.buildWeekAhead),
// so its first dated entry is today, the same contract tonight_outlook reads.
const gatedVenue = (b) => Boolean(b.ctx && b.ctx.profile && advisorFacts.corpusGate(b.ctx.profile));
const fromCard = (card, week) => ({
  days: [...card.today, ...week],
  today: card.date,
  closed: Array.isArray(card.closed) ? card.closed : [],
  nightInProgress: card.nightInProgress === true,
  asOf: card.asOf || null,
  card: true,
  last: ISO_DATE.test(String(card.date)) ? addDaysTo(card.date, 6) : null,
});
// dropped next Friday, where main, and this tree's own answer to "How busy will Friday
// be?", held it.
async function calendarWeekOf(b) {
  return typeof b.ownWeek === 'function' ? b.ownWeek() : b.week();
}
async function daysFromToday(b) {
  if (gatedVenue(b) && typeof b.card === 'function') {
    const card = await b.card();
    if (card.week.length) return fromCard(card, card.week);
    // No card to read: the venue's own week, which is the corpus refusal.
    return { days: typeof b.ownWeek === 'function' ? await b.ownWeek() : [], today: null, closed: [], asOf: null, card: false, last: null };
  }
  // A venue with crowd history: its own week from the night in progress.
  const own = Boolean(b.ctx) && typeof b.tonight === 'function';
  let week = await (own ? b.tonight() : b.week());
  let last = null;
  if (own && typeof b.week === 'function') {
    const first = week.map(entryDate).find(Boolean);
    const calendar = advisorFacts.venueToday(b.ctx, { now: b.now });
    if (first && calendar && calendar.date > first) {
      if (weekdayOf(first) === 0) week = await b.week();
      else {
        const night = week.filter((e) => entryDate(e) === first);
        week = [...night, ...(await calendarWeekOf(b)).filter((e) => entryDate(e) !== first)];
        last = addDaysTo(calendar.date, 6);
      }
    }
  }
  if (week.some(isKindForecast)) {
    // A builder handed the card's week with no venue on it (a plan driven directly):
    // today and its date off the read it hands over.
    return fromCard(typeof b.card === 'function' ? await b.card() : { today: [], date: null }, week);
  }
  const today = week.map(entryDate).find(Boolean) || null;
  return { days: week, today, closed: [], asOf: null, card: false, last: last || (today ? addDaysTo(today, 6) : null) };
}

async function shutToday(b, tonight) {
  const asOf = (b.now || new Date()).toISOString();
  if (gatedVenue(b) && typeof b.card === 'function') {
    const card = await b.card();
    if (!ISO_DATE.test(String(card.date)) || !(card.closed || []).includes(card.date)) return null;
    return advisorFacts.todayClosedFact({
      listing: true, date: card.date, asOf: card.asOf || asOf, afterTonight: card.nightInProgress === true,
    });
  }
  const night = tonight[0];
  if (!advisorFacts.isShutDay(night)) return null;
  return advisorFacts.todayClosedFact({ listing: false, date: entryDate(night), asOf });
}

// Today alone is today's shut line.
async function namedShut(b, dates) {
  const { days, today, card, closed, nightInProgress, asOf } = await daysFromToday(b);
  const shut = dates.filter((d) => closed.includes(d) || days.some((e) => entryDate(e) === d && advisorFacts.isShutDay(e))).sort();
  if (!shut.length) return null;
  if (shut.length === 1 && shut[0] === today) return shutToday(b, days.filter((e) => entryDate(e) === today));
  return advisorFacts.weekendClosedFact({
    listing: card,
    scope: 'days',
    // "Your Google listing has you closed today and on Saturday."
    todayIn: shut.includes(today),
    afterTonight: shut.includes(today) && nightInProgress === true,
    weekdays: shut.filter((d) => d !== today).map((d) => WEEKDAY_NAMES_LONG[weekdayOf(d)]),
    from: shut[0],
    through: shut[shut.length - 1],
    asOf: asOf || (b.now || new Date()).toISOString(),
  });
}
const isClosedFact = (e) => Boolean(e) && (e.id === advisorFacts.WEEKEND_CLOSED_ID || e.id === advisorFacts.TODAY_CLOSED_ID);

// False when neither can be read.
const SMALL_HOURS_END = 5;
async function inSmallHours(b) {
  if (gatedVenue(b) && typeof b.card === 'function') return (await b.card()).smallHours === true;
  const t = b.ctx ? advisorFacts.venueToday(b.ctx, { now: b.now }) : null;
  return Boolean(t) && Number.isInteger(t.hour) && t.hour < SMALL_HOURS_END;
}

// The shut day is said plainly, with the shut days straight after it ("Your Google
// listing has you closed on Sunday and Monday."), then the next day the venue opens.
async function shutDayAnswer(b, target) {
  if (!target || !target.date) return null;
  const { days, closed } = await daysFromToday(b);
  const shutOn = (d) => closed.includes(d) || days.some((e) => entryDate(e) === d && advisorFacts.isShutDay(e));
  if (!shutOn(target.date)) return null;
  const openOn = (d) => (closed.includes(d) ? null
    : days.find((e) => entryDate(e) === d && isDayEntry(e) && !advisorFacts.isRefusal(e)) || null);
  const w = target.word || {};
  let open = null;
  const run = [target.date];
  if (TODAY_WORDS_AHEAD[w.kind] > 0) {
    const calendar = await todayOf(b);
    if (calendar && daysBetween(calendar, target.date) >= 1 && await inSmallHours(b)) {
      // The coming daytime: given when open, said with the shut line when not.
      const daytime = addDaysTo(target.date, -1);
      open = openOn(daytime);
      if (!open && shutOn(daytime)) run.unshift(daytime);
    }
  }
  if (!open) {
    const last = days.map(entryDate).filter(Boolean).sort().pop();
    for (let d = addDaysTo(target.date, 1); last && d <= last; d = addDaysTo(d, 1)) {
      open = openOn(d);
      if (open || !shutOn(d)) break;
      run.push(d);
    }
  }
  const shut = await namedShut(b, run);
  return shut ? [shut, ...(open ? [open] : [])] : null;
}

// One plan per chip: which builder outputs, filtered how.
const INTENT_PLANS = {
  // The week-ahead builder walks days in order from the venue's own today, so its first
  // entry (fact or refusal) IS tonight.
  tonight_outlook: async (b) => {
    // In the small hours, tonight is the night still running
    // (advisorFacts.buildWeekAhead, nightInProgress).
    const week = await (b.tonight ? b.tonight() : b.week());
    const tonight = week.slice(0, 1);
    const shut = await shutToday(b, tonight);
    if (shut) return [shut];
    const date = tonight.length ? entryDate(tonight[0]) : null;
    const around = await b.around();
    const street = around.filter((e) => {
      const d = entryDate(e);
      return d === null || d === date;
    });
    return [...tonight, ...street];
  },
  peak_hours: (b) => b.week(),
  // A refusal carries no date, so a date filter deletes it.
  weekend_outlook: async (b) => {
    const {
      days, today, card, closed, nightInProgress, asOf, last,
    } = await daysFromToday(b);
    const saidShut = new Set(roostDayReader.saidShut(b.question || ''));
    const said = (d) => saidShut.has(WEEKDAY_NAMES_LONG[weekdayOf(d)]);
    const keep = (scope) => (e) => {
      const d = entryDate(e);
      if (d === null) return advisorFacts.isRefusal(e);
      return inWeekend(d, today, scope) && !said(d);
    };
    // Around-you weather facts are Fridays to Sundays already; keep dated street entries
    // that fall on the weekend asked about, plus the no-events line if present.
    const street = async (scope) => (await b.around()).filter((e) => {
      const d = entryDate(e);
      return (d !== null && inWeekend(d, today, scope) && !said(d)) || e.id === 'no_listed_events';
    });
    const open = (entries) => entries.filter((e) => !advisorFacts.isRefusal(e));
    // Next weekend's dated entries, marked as next weekend's; an undated line
    // ("no listed events") is about the whole week and keeps its words.
    const asNext = (entries) => entries.map((e) => (advisorFacts.isRefusal(e) || entryDate(e) === null ? e : advisorFacts.nextWeekendDay(e)));
    // A card with no today to count from, or no card: its refusals, as before.
    if (!today) return days.filter(keep('this'));
    // In the small hours of a Friday every venue counts the weekend from the Thursday the
    // owner is still in.
    const midweek = [1, 2, 3, 4].includes(weekdayOf(today))
      || (weekdayOf(today) === 5 && today === await todayOf(b) && await inSmallHours(b));
    const asked = b.weekendScope || 'this';
    // asks about weekends in general, and on a Sunday this weekend is that Sunday alone.
    if (asked === 'habit') {
      const through = addDaysTo(today, 6);
      const ahead = (d) => d >= today && d <= through && [5, 6, 0].includes(weekdayOf(d)) && !said(d);
      const around = (await b.around()).filter((e) => {
        const d = entryDate(e);
        return (d !== null && ahead(d)) || e.id === 'no_listed_events';
      });
      return [...days.filter((e) => {
        const d = entryDate(e);
        return d === null ? advisorFacts.isRefusal(e) : ahead(d);
      }), ...around];
    }
    let scope = asked;
    if (asked === 'next_words') scope = midweek ? 'coming' : 'next';
    const reach = (s) => {
      const { from, to } = weekendWindow(today, s);
      const out = [];
      for (let d = from; d <= to && d <= last; d = addDaysTo(d, 1)) out.push(d);
      return out;
    };
    const held = (s) => reach(s).filter((d) => !said(d));
    const shut = (date) => closed.includes(date) || days.some((e) => entryDate(e) === date && advisorFacts.isShutDay(e));
    const stamp = asOf || (b.now || new Date()).toISOString();
    const named = (dates) => dates.map((d) => WEEKDAY_NAMES_LONG[weekdayOf(d)]);
    const shutFact = (s, dates, range = null) => advisorFacts.weekendClosedFact({
      listing: card,
      scope: s,
      todayIn: dates.includes(today),
      // Last night still running on the listing: open now, shut after it.
      afterTonight: nightInProgress === true && dates.includes(today),
      weekdays: named(dates),
      range,
      from: dates[0],
      through: dates[dates.length - 1],
      asOf: stamp,
    });
    const pastNext = () => {
      const { from, to } = weekendWindow(today, 'next');
      const dates = [];
      for (let d = from; d <= to; d = addDaysTo(d, 1)) if (d > last && !said(d)) dates.push(d);
      return dates.length
        ? [advisorFacts.pastForecastFact({ card, weekdays: named(dates), from: dates[0], through: dates[dates.length - 1], asOf: stamp })]
        : [];
    };
    // A street line on a day the venue is shut says nothing about its weekend.
    const streetOpen = async (s) => (await street(s)).filter((e) => entryDate(e) === null || !shut(entryDate(e)));
    if (scope === 'after_next' || (scope === 'next' && !reach('next').length)) {
      // From Monday to Thursday "the weekend after next" is the one after the coming
      // weekend, whose Friday comes into the seven days this Saturday.
      const soon = scope === 'next' || midweek;
      let refused = 'The weekend after next';
      if (scope === 'next') refused = asked === 'next' ? 'The following weekend' : 'Next weekend';
      return [advisorFacts.makeRefusal({
        id: 'refuse_weekend_past_forecast',
        reason: `${refused} is past the seven days the forecast covers.`,
        whatWouldUnlock: soon ? 'Its Friday comes into them on Saturday.' : 'Its Friday comes into them the Saturday before it.',
      })];
    }
    if (scope === 'next') {
      const next = days.filter(keep('next'));
      if (open(next).length) return [...asNext(next), ...pastNext(), ...asNext(await streetOpen('next'))];
      return held('next').length && held('next').every(shut) ? [shutFact('next', held('next')), ...pastNext()] : next;
    }
    let week = days.filter(keep('this'));
    if (scope === 'coming') {
      // The coming weekend, asked about as next weekend: this weekend's days, each marked
      // with the weekend's dates.
      const { from, to } = weekendWindow(today, 'this');
      const range = advisorFacts.weekendRangeWords(from, to);
      const asComing = (entries) => entries.map((e) => (advisorFacts.isRefusal(e) || entryDate(e) === null ? e : advisorFacts.comingWeekendDay(e, range)));
      if (open(week).length) return [...asComing(week), ...(await streetOpen('this'))];
      if (held('this').length && held('this').every(shut)) return [shutFact('coming', held('this'), range)];
    } else {
      if (open(week).length) return [...week, ...(await streetOpen('this'))];
      // Every day left of this weekend is one the owner says the venue is
      // shut on: the weekend that question is about is the next one.
      if (reach('this').length && !held('this').length) {
        const next = days.filter(keep('next'));
        if (open(next).length) return [...asNext(next), ...pastNext(), ...asNext(await streetOpen('next'))];
      }
      if (held('this').length && held('this').every(shut)) {
        const next = open(days.filter(keep('next')));
        return [shutFact('this', held('this')), ...(next.length ? [...asNext(next), ...pastNext(), ...asNext(await streetOpen('next'))] : [])];
      }
    }
    // No day of this weekend to read for another reason: a card's says why
    // through the venue's own week, as today's chip does (tonightFor).
    if (card && typeof b.ownWeek === 'function') week = (await b.ownWeek()).filter(keep('this'));
    return week;
  },
  // The two quietest projected evenings: an ordering of existing peak facts, lowest
  // first.
  quiet_nights: async (b) => {
    const week = await b.week();
    const scored = week
      .filter((e) => !advisorFacts.isRefusal(e) && e.value && Number.isFinite(Number(e.value.peakScore)))
      .sort((a, z) => Number(a.value.peakScore) - Number(z.value.peakScore));
    if (!scored.length) return week;
    const spread = Number(scored[scored.length - 1].value.peakScore) - Number(scored[0].value.peakScore);
    if (spread < HOUR_ORDERING_MIN_GAP) {
      const card = scored.some(isKindForecast);
      return [advisorFacts.makeRefusal({
        id: 'refuse_quiet_nights_flat_week',
        reason: card
          ? `In ${KIND_FORECAST}, no day stands out as quiet in the week ahead: every day projects within ${spread} points of every other on our 0 to 100 index, and we do not name a quietest day inside ${HOUR_ORDERING_MIN_GAP} points because the ordering under that is noise.`
          : `No day stands out as quiet in the week ahead. Every day projects within ${spread} points of every other on our 0 to 100 index, and we do not name a quietest day inside ${HOUR_ORDERING_MIN_GAP} points because the ordering under that is noise.`,
        whatWouldUnlock: card
          ? ((b.ctx && advisorFacts.corpusGate(b.ctx.profile)) || {}).whatWouldUnlock
            || 'Your own slider readings build history for your venue that does not depend on the corpus.'
          : 'A week whose days actually separate. The moment one does, this names it.',
      })];
    }
    const quietest = scored.slice(0, 2);
    // Flock's forecast for places like this venue is the quiet end of that
    // forecast's week, not of the venue's own (advisorFacts.buildWeekProjection).
    const whose = (e) => (isKindForecast(e) ? 'the week Flock forecasts for places like this one' : 'this venue\'s week');
    return quietest.map((e, i) => ({
      ...e,
      note: [
        e.note,
        i === 0
          ? `This is the LOWEST projected day in the week ahead. It is the quiet end of ${whose(e)}, not a busy day.`
          : `This is the second lowest projected day in the week ahead. It is the quiet end of ${whose(e)}, not a busy day.`,
      ].filter(Boolean).join(' '),
    }));
  },
  // The quiet end of the week is the room with the most seats to sell, so the plan hands
  // over the lowest projected day and, for contrast, the highest.
  money_move: async (b) => advisorMoneyMove.pickFacts(await b.week(), advisorFacts.isRefusal),
  // services/lastNightVerdict.js carries the threshold and the reason it is 15 points and
  // not 3.
  last_night_verdict: (b) => b.verdict(),
  // the same-night builder always emits the venue's OWN reading as a fact, and
  // "your highest reading was 20" is not an answer to a question about the
  // street. So when the density floor refuses, the refusal is the whole
  // answer, and the sentence that names the floor reaches the owner instead of
  // being swallowed as a partial. The card keeps both.
  cohort_same_night: async (b) => {
    const entries = await b.cohortNight();
    const refusals = entries.filter((e) => advisorFacts.isRefusal(e));
    return refusals.length ? refusals : entries;
  },
  cohort_typical: (b) => b.cohortTypical(),
  week_recap: (b) => b.readings(),
  // Every other template here runs two to four.
  slow_night: async (b) => {
    const entries = await b.readings();
    const readings = entries.filter((e) => !advisorFacts.isRefusal(e) && e.id.startsWith('owner_reading_')
      && e.value && Number.isFinite(Number(e.value.peakReading)));
    if (!readings.length) return entries;
    const slowest = readings.reduce((lo, e) => (
      Number(e.value.peakReading) < Number(lo.value.peakReading) ? e : lo
    ));
    const date = entryDate(slowest);
    // Copied rather than mutated: the builders are memoised per request and
    // the same reading fact is served to other plans in the same breath.
    const slowDay = {
      ...slowest,
      note: [
        slowest.note,
        `This is the LOWEST of the ${readings.length} days you posted a reading on in this window. It is the slow day the question is about.`,
      ].filter(Boolean).join(' '),
    };
    const sameDay = entries.filter((e) => e !== slowest && entryDate(e) === date);
    const street = (await b.around()).filter((e) => {
      const d = entryDate(e);
      return d === null || d === date;
    });
    return [slowDay, ...sameDay, ...street];
  },
  // Days where a reading and a served estimate can actually be set side by
  // side; when none pair up, everything serves and the refusals speak.
  readings_vs_estimates: async (b) => {
    const entries = await b.readings();
    const facts = entries.filter((e) => !advisorFacts.isRefusal(e));
    const readingDates = new Set(facts.filter((e) => e.id.startsWith('owner_reading_')).map(entryDate));
    const servedDates = new Set(facts.filter((e) => e.id.startsWith('served_')).map(entryDate));
    const paired = [...readingDates].filter((d) => servedDates.has(d));
    // No paired day means no comparison exists, and returning the readings on their own
    // let the answer read like one.
    if (!paired.length) {
      return [advisorFacts.makeRefusal({
        id: 'refuse_readings_vs_estimates',
        reason: readingDates.size
          ? 'We have your own readings, but not one of those days is a day Flock also served a score for your venue, so there is nothing to hold them against.'
          : 'This needs both sides: your own readings for a day, and what Flock served people who looked you up that same day. We have neither yet.',
        whatWouldUnlock: 'Post a reading on a day people are looking your venue up in Flock. The comparison fills in the first time both land on the same day.',
      })];
    }
    return facts.filter((e) => paired.includes(entryDate(e)));
  },
  kitchen_vs_peak: async (b) => (await b.listing()).filter((e) => /kitchen/.test(e.id)),
  capacity_math: async (b) => (await b.listing()).filter((e) => /capacity/.test(e.id)),
  busy_nights_check: async (b) => (await b.listing()).filter((e) => /busy_/.test(e.id)),
  around_you: (b) => b.around(),
  tables_service: async (b) => (await b.tables())
    .filter((e) => advisorFacts.isRefusal(e) || !/^tables_(rarely|usually)_free$/.test(e.id)),
  tables_free: async (b) => {
    const entries = await b.tables();
    const picked = entries.filter((e) => /^(tables_(rarely|usually)_free|refuse_table_free_forecast|refuse_no_table_history|refuse_table_read_failed)$/.test(e.id));
    return picked.length ? picked : entries;
  },
  // The corpus explainer: the gate refusal IS the honest answer for the modal case, and
  // it already names the unlock path.
  data_status: async (b) => {
    const gate = advisorFacts.corpusGate(b.ctx.profile);
    if (gate) return [gate];
    const p = b.ctx.profile;
    const rows = p.corpus_baseline_rows != null ? Number(p.corpus_baseline_rows) : null;
    const checked = p.corpus_checked_at ? String(p.corpus_checked_at).slice(0, 10) : null;
    return [advisorFacts.makeFact({
      id: 'corpus_status',
      // advisorPhrasing's enum vocabulary now renders it, and the key is named so the
      // date part renders as a date too.
      value: { status: p.corpus_status, baselineRows: rows, checkedAt: checked },
      source: 'google_baseline',
      asOf: checked || advisorFacts.CORPUS_AS_OF,
      label: rows != null
        ? `This venue is in our measured corpus with ${rows} baseline rows${checked ? `, last checked ${checked}` : ''}. Model backed answers are on. Your own slider readings add history the corpus cannot.`
        : 'This venue is in our measured corpus, so model backed answers are on. Your own slider readings add history the corpus cannot.',
    })];
  },
};

// The plans for the peaks, the quiet days and the money move are main's already and are
// shared.
function isWeekendDate(date) {
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  return dow === 5 || dow === 6 || dow === 0;
}
const MAIN_PLANS = {
  ...INTENT_PLANS,
  tonight_outlook: async (b) => {
    const week = await (b.tonight ? b.tonight() : b.week());
    const tonight = week.slice(0, 1);
    const date = tonight.length ? entryDate(tonight[0]) : null;
    const around = await b.around();
    const street = around.filter((e) => {
      const d = entryDate(e);
      return d === null || d === date;
    });
    return [...tonight, ...street];
  },
  weekend_outlook: async (b) => {
    const week = (await b.week()).filter((e) => {
      const d = entryDate(e);
      if (d === null) return advisorFacts.isRefusal(e);
      return isWeekendDate(d);
    });
    const street = (await b.around()).filter((e) => {
      const d = entryDate(e);
      return (d !== null && isWeekendDate(d)) || e.id === 'no_listed_events';
    });
    return [...week, ...street];
  },
};

async function mainWeekFor(ctx, ownWeek, card, memo) {
  if (advisorFacts.corpusGate(ctx.profile)) {
    const { week } = await card();
    memo.mainCardRead = week.length > 0;
    if (week.length) return week;
  }
  return ownWeek();
}
async function mainTonightFor(ctx, ownTonight, card, memo) {
  if (memo.mainCardRead !== false && advisorFacts.corpusGate(ctx.profile)) {
    const { today } = await card();
    if (typeof memo.mainCardRead !== 'boolean') memo.mainCardRead = today.length > 0;
    if (today.length) return today;
  }
  return ownTonight();
}

async function weekFor(ctx, ownWeek, card) {
  if (advisorFacts.corpusGate(ctx.profile)) {
    const { week } = await card();
    if (week.length) return week;
  }
  return ownWeek();
}

// TODAY, FOR THE SAME VENUE, OFF THE SAME CARD (2026-11-04). The card's week
// starts tomorrow, and "How does today look?" refused under a dashboard that
// draws today's peak. The card's own function reads today on today's hours
// (venueIntelligence `today`), so where the corpus gate is the reason today
// would refuse, today is that one entry, framed like the week's days
// (advisorFacts.todayProjectionFacts), from the same read as the week.
async function tonightFor(ctx, ownTonight, card) {
  if (advisorFacts.corpusGate(ctx.profile)) {
    const { today } = await card();
    if (today.length) return today;
  }
  return ownTonight();
}

// Every reader in a block now shares this one: { week, today, date }
// (advisorFacts.buildCardProjection).
function cardFor(ctx, opts, memo) {
  if (!memo.card) {
    memo.card = advisorFacts.buildCardProjection(ctx, opts).then((c) => {
      memo.cardRead = c.week.length > 0 || c.today.length > 0;
      return c;
    });
  }
  return memo.card;
}

const NAMED_TODAY_INTENTS = new Set(['peak_hours', 'quiet_nights']);
const isDayEntry = (e) => Boolean(e && e.value && typeof e.value.weekday === 'string' && 'peakScore' in e.value);

// "Today", "tonight" and "this morning" set the day only for the questions about a day's
// crowd: the peaks, the quiet days and today's own outlook.
const DAY_INTENTS = new Set(['money_move', 'tonight_outlook', 'peak_hours', 'quiet_nights', 'weekend_outlook']);
const TODAY_WORD_INTENTS = new Set(['peak_hours', 'quiet_nights', 'tonight_outlook']);
// The routes on which a day asked that the venue is shut on is said to be,
// with the next day it opens (shutDayAnswer).
const SHUT_DAY_INTENTS = TODAY_WORD_INTENTS;
// The words of a question about a day's crowd, which an advice question
// needs before "today" or "tonight" in it sets the day (the advice path).
const CROWD_ASKED = /\b(?:busy|busier|busiest|slow|slower|slowest|quiet|quieter|quietest|dead|packed|full|empty|fill|filling|crowds?|crowded|covers?|guests?|people|customers?|traffic|turnout|rush|staff|staffed|staffing|expect|expecting|looks?|looking|peaks?|demand|walk[\s-]?ins?)\b/i;
// A question about the quiet end of the days it asks about (the template's
// QUIET_ASKED, advisorPhrasing).
const QUIET_END = /\b(?:quiet|quieter|quietest|slow|slower|slowest|dead|deader|deadest|empty|emptier|emptiest)\b/i;
const WEEKDAY_NAMES_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// The venue's own today by the calendar ('YYYY-MM-DD'), or null: the card's,
// or its own week's clock.
async function todayOf(b) {
  if (gatedVenue(b) && typeof b.card === 'function') {
    const card = await b.card();
    return ISO_DATE.test(String(card.date)) ? card.date : null;
  }
  const today = b.ctx ? advisorFacts.venueToday(b.ctx, { now: b.now }) : null;
  return today ? today.date : null;
}
// Tonight: in the small hours, the night still running, the night the today chip answers
// (tonight_outlook reads b.tonight).
async function tonightOf(b) {
  if (b.ctx && !gatedVenue(b) && typeof b.tonight === 'function') {
    const date = (await b.tonight()).map(entryDate).find(Boolean);
    if (date) return date;
  }
  return todayOf(b);
}
// Whether tonight is the night still running: its date the day before the
// calendar's today.
async function nightStillRunning(b) {
  const tonight = await tonightOf(b);
  const today = await todayOf(b);
  return Boolean(tonight && today) && tonight < today;
}
// How many days from `today` the day asked about is (roostPlaybook.askedDay).
function daysAhead(asked, today) {
  const t = weekdayOf(today);
  const w = WEEKDAY_NAMES_LONG.indexOf(asked.weekday);
  const coming = (w - t + 7) % 7;
  if (asked.afterNext) return (coming || 7) + 7;
  // The week after this one runs from the coming Monday.
  if (asked.nextWeek) return ((8 - t) % 7 || 7) + ((w + 6) % 7);
  if (asked.next) return coming || 7;
  return coming;
}
// Today's words count only on the routes about a day's crowd.
const TODAY_WORDS_AHEAD = Object.freeze({ today: 0, tomorrow: 1, dayAfterTomorrow: 2 });
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);
function weekendDates(today, scope) {
  const { from, to } = weekendWindow(today, scope);
  const out = [];
  for (let d = from; d <= to; d = addDaysTo(d, 1)) out.push(d);
  return out;
}
async function targetsFor(b, question, intentId) {
  const words = roostDayReader.dayWords(question);
  if (!words.length) return [];
  const today = await todayOf(b);
  const weekends = words.filter((w) => w.kind === 'weekend');
  const contrast = weekends.some((w) => w.scope === 'this') && weekends.some((w) => w.scope === 'next_words');
  const raw = (w) => (contrast && w.scope === 'next_words' ? 'next' : w.scope);
  const scopeOf = (w) => {
    const s = raw(w);
    if (s !== 'next_words') return s;
    return today && [1, 2, 3, 4].includes(weekdayOf(today)) ? 'this' : 'next';
  };
  const out = [];
  let placedIn = null;
  for (const w of words) {
    if (Object.hasOwn(TODAY_WORDS_AHEAD, w.kind)) {
      if (!TODAY_WORD_INTENTS.has(intentId)) continue;
      const tonight = await tonightOf(b);
      if (!tonight) continue;
      // A morning or an afternoon is never the night still running: "this morning" and
      // "this afternoon" are the day ahead, the calendar's.
      if (w.kind === 'today' && w.part === 'day' && today && today !== tonight) {
        out.push({ kind: 'day', date: today, weekday: WEEKDAY_NAMES_LONG[weekdayOf(today)], word: w });
        continue;
      }
      const date = addDaysTo(tonight, TODAY_WORDS_AHEAD[w.kind]);
      out.push({ kind: 'day', date, weekday: WEEKDAY_NAMES_LONG[weekdayOf(date)], word: w, fromTonight: true });
    } else if (w.kind === 'weekday') {
      if (!today) {
        out.push((w.nextWeek || w.afterNext) ? { kind: 'past', weekday: w.weekday, word: w } : { kind: 'day', date: null, weekday: w.weekday, word: w });
        continue;
      }
      // Weekends as a habit ("Saturdays are big on weekends") place no day.
      const plain = !w.next && !w.nextWeek && !w.afterNext;
      const inside = plain && ['Friday', 'Saturday', 'Sunday'].includes(w.weekday)
        ? weekends.find((we) => !['after_next', 'habit'].includes(scopeOf(we))) : null;
      let date;
      if (inside && scopeOf(inside) !== 'this') {
        date = weekendDates(today, scopeOf(inside)).find((d) => WEEKDAY_NAMES_LONG[weekdayOf(d)] === w.weekday);
      } else {
        date = addDaysTo(today, daysAhead(w, today));
      }
      if (inside) placedIn = placedIn || inside;
      const ahead = daysBetween(today, date);
      out.push(ahead <= 6
        ? { kind: 'day', date, weekday: w.weekday, word: w }
        : {
          kind: 'past', date, ahead, weekday: w.weekday, word: w, ofWeekend: Boolean(inside),
          weekendFirst: Boolean(inside) && words.indexOf(inside) < words.indexOf(w),
        });
    } else if (w.kind === 'weekend') {
      out.push({ kind: 'weekend', scope: scopeOf(w), raw: raw(w), word: w });
    } else {
      out.push({ kind: 'week', word: w });
    }
  }
  const seen = new Set();
  return out.filter((t) => !(t.kind === 'weekend' && placedIn && t.word === placedIn)).filter((t) => {
    const k = t.kind === 'day' || t.kind === 'past' ? `day:${t.date || t.weekday}` : `${t.kind}:${t.scope || ''}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
async function readingFor(b, question, intentId) {
  let targets = await targetsFor(b, question, intentId);
  const todayCue = roostDayReader.todayInRanking(question);
  if (todayCue && TODAY_WORD_INTENTS.has(intentId) && targets.length && !targets.some((t) => t.word && t.word.kind === 'today')) {
    const tonight = await tonightOf(b);
    if (tonight) targets = [{ kind: 'day', date: tonight, weekday: WEEKDAY_NAMES_LONG[weekdayOf(tonight)], word: { kind: 'today' }, fromTonight: true }, ...targets];
  }
  const form = todayCue === 'in' ? roostDayReader.plainFormOf(question) : null;
  if (form && form.cue === 'in') targets = targets.map((t) => (t.word && t.word.kind === 'today' ? { ...t, inRanking: true } : t));
  const fromTonight = targets.some((t) => t.fromTonight);
  if (targets.length > 1) return { targets, fromTonight, todayCue };
  if (todayCue === 'out' && targets.length === 1 && targets[0].word && targets[0].word.kind === 'today') {
    return { targets, fromTonight, todayCue };
  }
  const [t] = targets;
  if (!t || t.kind === 'week') return {};
  if (t.kind === 'weekend') return { weekendScope: t.raw };
  return { askedFor: t.kind === 'day' ? t.weekday : null, target: t, fromTonight };
}
function pastDayName(target) {
  const w = target.word || {};
  let day = `Next ${target.weekday}`;
  if (target.ofWeekend) day = `${target.weekday} of next weekend`;
  if (w.nextWeek) day = `${target.weekday} next week`;
  if (w.afterNext) day = `The ${target.weekday} after next`;
  return day;
}
async function pastDayRefusal(b, target) {
  const day = pastDayName(target);
  const today = await todayOf(b);
  let comesIn = null;
  if (today && target.date) {
    const enters = daysBetween(today, target.date) - 6;
    const name = WEEKDAY_NAMES_LONG[weekdayOf(addDaysTo(today, enters))];
    if (enters === 1 && !await inSmallHours(b)) comesIn = 'tomorrow';
    else comesIn = enters >= 7 ? `on ${name} next week` : `on ${name}`;
  }
  return advisorFacts.dayPastForecastRefusal({ day, comesIn });
}
async function withNamedToday(entries, intentId, b, named) {
  if (!named || !NAMED_TODAY_INTENTS.has(intentId) || typeof b.card !== 'function') return entries;
  if (!entries.some(isKindForecast) && !gatedVenue(b)) return entries;
  const { today, week } = await b.card();
  const day = today.find((f) => f.value && f.value.weekday === named);
  if (!day) return entries;
  const scores = (Array.isArray(week) ? week : []).map((f) => Number(f && f.value && f.value.peakScore)).filter(Number.isFinite);
  const quietEnd = scores.length ? Number(day.value.peakScore) - Math.min(...scores) < HOUR_ORDERING_MIN_GAP : null;
  return [besideWeek(day, { quietEnd }), ...entries.filter((e) => !advisorFacts.isRefusal(e) && !isDayEntry(e))];
}

async function bothAnswer(intentId, b, targets, todayCue = null) {
  const {
    days: fromToday, today, card, asOf, last,
  } = await daysFromToday(b);
  const stamp = asOf || (b.now || new Date()).toISOString();
  const named = (dates) => dates.map((d) => WEEKDAY_NAMES_LONG[weekdayOf(d)]);
  const past = (dates, day = null) => advisorFacts.pastForecastFact({
    card, weekdays: named(dates), from: dates[0], through: dates[dates.length - 1], asOf: stamp, ...(day ? { day } : {}),
  });
  const dayOf = (date) => fromToday.find((e) => entryDate(e) === date && !advisorFacts.isRefusal(e)) || null;
  // twice, once for each, calling the Saturday after next "Next Saturday".
  const pasts = [];
  for (const t of targets.filter((x) => x.kind === 'past' && x.date)) {
    if (!pasts.some((p) => p.value.fromDate === t.date)) pasts.push(past([t.date], pastDayName(t)));
  }
  if (intentId === 'weekend_outlook') {
    const weekends = targets.filter((t) => t.kind === 'weekend');
    const named = targets.filter((t) => t.kind === 'day' && t.date);
    if (!weekends.length && named.length && today) {
      if (named.some((t) => !inWeekend(t.date, today, 'this'))) {
        const week = await bothAnswer('peak_hours', b, targets, todayCue);
        const answered = new Set(week.entries.filter((e) => !advisorFacts.isRefusal(e)).map(entryDate));
        // The peaks' answer says a named day the venue is shut on already.
        const shut = week.entries.some(isClosedFact) ? null
          : await namedShut(b, named.map((t) => t.date).filter((d) => !answered.has(d)));
        return { ...week, entries: [...(shut ? [shut] : []), ...week.entries], intent: 'peak_hours' };
      }
      const main = await INTENT_PLANS.weekend_outlook({ ...b, weekendScope: 'this' });
      if (!main.some((e) => e.id === advisorFacts.WEEKEND_CLOSED_ID)) {
        const dates = new Set(named.map((t) => t.date));
        const asked = main.filter((e) => {
          const d = entryDate(e);
          return d === null ? !advisorFacts.isRefusal(e) : dates.has(d);
        });
        const open = (d) => asked.some((e) => !advisorFacts.isRefusal(e) && entryDate(e) === d);
        if ([...dates].some(open)) {
          const shut = await namedShut(b, [...dates].filter((d) => !open(d)));
          return { entries: [...(shut ? [shut] : []), ...asked, ...pasts], askedFor: undefined, askedDays: named.map((t) => t.weekday) };
        }
      }
      return { entries: [...main, ...pasts], askedFor: undefined };
    }
    const primary = weekends.find((t) => t.scope === 'this') || weekends[0] || { scope: 'this', raw: 'this' };
    const main = await INTENT_PLANS.weekend_outlook({ ...b, weekendScope: primary.raw });
    const have = new Set(main.map(entryDate).filter(Boolean));
    const beside = [];
    if (today) {
      for (const w of weekends.filter((t) => t !== primary)) {
        if (w.scope === 'after_next') continue;
        const dates = weekendDates(today, w.scope).filter((d) => !have.has(d));
        const held = dates.filter((d) => d <= last).map(dayOf).filter(Boolean);
        beside.push(...held.map((e) => advisorFacts.besideAnswer(w.scope === 'next' ? advisorFacts.nextWeekendDay(e) : e)));
        const gone = dates.filter((d) => d > last);
        if (gone.length) beside.push(past(gone));
      }
    }
    return { entries: [...main, ...beside, ...pasts], askedFor: undefined };
  }
  const days = targets.filter((t) => t.kind === 'day' && t.date);
  const isDay = (e) => Boolean(e) && !advisorFacts.isRefusal(e) && entryDate(e) !== null;
  // Today's route keeps today first, then each other day the question names, then the
  // rest of the week in date order (shapeToday says them in turn).
  if (intentId === 'tonight_outlook') {
    const tonightDate = await tonightOf(b);
    const night = await (b.tonight ? b.tonight() : b.week());
    const tonight = todayCue === 'out' ? null : (night.find((e) => isDay(e) && entryDate(e) === tonightDate) || null);
    const shut = tonight || todayCue === 'out' ? null : await shutToday(b, night);
    const end = todayCue === 'out' && QUIET_END.test(String(b.question || '')) ? 'quiet_nights' : 'peak_hours';
    if (!tonight && !shut) return { ...await bothAnswer(end, b, targets, todayCue), intent: end };
    const week = await b.week();
    const others = days.filter((t) => t.date !== tonightDate)
      .map((t) => week.find((e) => isDay(e) && entryDate(e) === t.date)).filter(Boolean);
    // The days asked are said with the answer, as the peaks' route says them, so
    // advice reads the days it names from this one block (the advice path).
    const askedDays = days.map((t) => t.weekday);
    if (shut) return { entries: [shut, ...others, ...pasts], askedFor: undefined, askedDays };
    const rest = week.filter((e) => isDay(e) && !others.includes(e) && entryDate(e) !== tonightDate);
    // A day asked of tonight's weekday, a week on (at 12:30 AM on a Saturday,
    // "tonight or Friday"), is told apart from tonight (sayApart).
    const entries = [tonight, ...others, ...rest, ...pasts];
    const twinAsked = others.some((e) => e.value.weekday === tonight.value.weekday);
    return { entries: twinAsked ? sayApart(entries, tonightDate) : entries, askedFor: undefined, askedDays };
  }
  // The venue's own week holds today already, and a question that leaves today out ranks
  // it without today (roostDayReader.todayInRanking).
  let week;
  let besideToday = [];
  const todayT = days.find((t) => t.word && t.word.kind === 'today');
  if (gatedVenue(b) && typeof b.card === 'function') {
    const c = await b.card();
    const namesToday = days.some((t) => t.date === c.date);
    const rankToday = namesToday && todayCue === 'in';
    week = c.week.length ? [...(rankToday ? c.today : []), ...c.week] : await b.week();
    if (namesToday && !rankToday && todayCue !== 'out' && c.week.length) {
      besideToday = (c.today || []).filter(isDay).map((e) => besideWeek(e));
    }
  } else {
    week = await b.week();
    if (b.nightBeside && todayT && todayCue !== 'out' && !week.some((e) => entryDate(e) === todayT.date)) {
      besideToday = (await b.tonight()).filter((e) => isDay(e) && entryDate(e) === todayT.date).map((e) => besideNight(e));
    }
    if (todayCue === 'out' && todayT) week = week.filter((e) => entryDate(e) !== todayT.date);
  }
  const plan = INTENT_PLANS[intentId === 'money_move' ? 'peak_hours' : intentId];
  const ranked = await plan({ ...b, week: async () => week });
  const have = new Set(ranked.map((e) => e && e.id));
  const inWeek = (date) => week.find((e) => entryDate(e) === date && !advisorFacts.isRefusal(e)) || null;
  // said today's own line among the week's quietest days, before the second of them,
  // though the question asks only which day is slowest with today counted.
  const asked = days.filter((t) => !t.inRanking && !(todayCue === 'out' && todayT && t.date === todayT.date));
  const mentioned = asked.map((t) => inWeek(t.date)).filter((e) => e && !have.has(e.id));
  // The money move ranks its week and names no day asked.
  const held = (d) => Boolean(inWeek(d)) || besideToday.some((e) => entryDate(e) === d);
  const shut = intentId === 'money_move' ? null
    : await namedShut(b, [...new Set(asked.map((t) => t.date))].filter((d) => !held(d)));
  const entries = [...(shut ? [shut] : []), ...ranked, ...mentioned, ...besideToday, ...pasts];
  // Tonight said beside the week holds the calendar's same weekday a week on:
  // the days asked are found by date, and each is named apart (sayApart).
  const night = besideToday.find(isBesideNight);
  return {
    entries: night ? sayApart(entries, entryDate(night)) : entries,
    askedFor: undefined,
    askedDays: asked.map((t) => t.weekday),
    ...(night ? { askedDates: asked.map((t) => t.date) } : {}),
  };
}

// twice, for Nov 6 and Nov 13.
function sayApart(entries, nightDate) {
  const night = entries.find((e) => isDayEntry(e) && !advisorFacts.isRefusal(e) && entryDate(e) === nightDate);
  if (!night) return entries;
  const { weekday } = night.value;
  const twin = (e) => e !== night && isDayEntry(e) && !advisorFacts.isRefusal(e) && e.value.weekday === weekday && entryDate(e) !== nightDate;
  if (!entries.some(twin)) return entries;
  return entries.map((e) => {
    if (e === night) return advisorFacts.saidAs(e, 'tonight');
    return twin(e) ? advisorFacts.saidAs(e, `next ${weekday}`) : e;
  });
}

async function weekendShutSaid(res, b, question, targets) {
  if ((res.intent || 'weekend_outlook') !== 'weekend_outlook' || res.entries.some(isClosedFact)) return res;
  const weekends = targets.filter((t) => t.kind === 'weekend');
  const primary = weekends.find((t) => t.scope === 'this') || weekends[0] || null;
  const raw = primary ? primary.raw : 'this';
  if (raw !== 'this' && raw !== 'habit') return res;
  const {
    days, today, closed, last,
  } = await daysFromToday(b);
  if (!today) return res;
  const covered = raw === 'habit'
    ? [0, 1, 2, 3, 4, 5, 6].map((n) => addDaysTo(today, n)).filter((d) => [5, 6, 0].includes(weekdayOf(d)))
    : weekendDates(today, 'this').filter((d) => d <= last);
  const shut = (d) => closed.includes(d) || days.some((e) => entryDate(e) === d && advisorFacts.isShutDay(e));
  const names = new Set([
    ...targets.filter((t) => t.kind === 'day').map((t) => t.weekday),
    ...roostDayReader.weekdaysNamed(question),
  ]);
  const nameOf = (d) => WEEKDAY_NAMES_LONG[weekdayOf(d)];
  const held = (d) => res.entries.some((e) => isDayEntry(e) && !advisorFacts.isRefusal(e) && entryDate(e) === d);
  const open = covered.filter((d) => names.has(nameOf(d)) && !shut(d) && held(d)).map(nameOf);
  const out = open.length && res.askedFor === undefined && !res.askedDays ? { ...res, askedDays: open } : res;
  if (!covered.some((d) => names.has(nameOf(d)) && shut(d))) return out;
  const saidShut = new Set(roostDayReader.saidShut(question));
  const line = await namedShut(b, covered.filter((d) => shut(d) && !saidShut.has(nameOf(d))));
  return line ? { ...out, entries: [line, ...out.entries] } : out;
}

async function nextWeekendDayAnswer(b, target) {
  const {
    days, today, card, closed, asOf, last,
  } = await daysFromToday(b);
  // From Monday to Thursday next weekend's days say "next" of the coming
  // weekend's, so the day's own refusal answers there, as before.
  if (!today || !target.date || ![5, 6, 0].includes(weekdayOf(today))) return null;
  const shutOn = (d) => closed.includes(d) || days.some((e) => entryDate(e) === d && advisorFacts.isShutDay(e));
  const shutWeekly = (d) => {
    let same = d;
    while (same > last) same = addDaysTo(same, -7);
    return same >= today && shutOn(same);
  };
  const plan = await INTENT_PLANS.weekend_outlook({ ...b, weekendScope: 'next' });
  const held = plan.some((e) => isDayEntry(e) && !advisorFacts.isRefusal(e));
  if (!shutWeekly(target.date)) return held && target.weekendFirst ? plan : null;
  const ownSaid = new Set(roostDayReader.saidShut(b.question || ''));
  const { from, to } = weekendWindow(today, 'next');
  const weekend = [];
  for (let d = from; d <= to; d = addDaysTo(d, 1)) if (!ownSaid.has(WEEKDAY_NAMES_LONG[weekdayOf(d)])) weekend.push(d);
  // Every day of next weekend the venue is shut on, in the seven days or
  // past them, in one line; the days past them it opens on, said to be past.
  const shutDays = weekend.filter(shutWeekly);
  if (!shutDays.length) return held && target.weekendFirst ? plan : null;
  const pastDays = weekend.filter((d) => d > last && !shutWeekly(d));
  const stamp = asOf || (b.now || new Date()).toISOString();
  const named = (dates) => dates.map((d) => WEEKDAY_NAMES_LONG[weekdayOf(d)]);
  const span = (dates) => ({ weekdays: named(dates), from: dates[0], through: dates[dates.length - 1], asOf: stamp });
  // Next weekend's days the forecast holds, then the days of it past the
  // seven days that the venue opens on, then the street.
  const kept = plan.filter((e) => ![advisorFacts.PAST_FORECAST_ID, advisorFacts.WEEKEND_CLOSED_ID].includes(e.id) && !advisorFacts.isRefusal(e));
  return [
    advisorFacts.weekendClosedFact({ listing: card, scope: 'next', ...span(shutDays) }),
    ...kept.filter(isDayEntry),
    ...(pastDays.length ? [advisorFacts.pastForecastFact({ card, ...span(pastDays) })] : []),
    ...kept.filter((e) => !isDayEntry(e)),
  ];
}

// A chip asks about no day and passes through untouched.
async function forQuestion(entries, intentId, b, question, reading = undefined) {
  if (!question || !DAY_INTENTS.has(intentId)) return { entries, askedFor: undefined };
  const r = reading || await readingFor(b, question, intentId);
  if (r.targets) {
    const both = await bothAnswer(intentId, b, r.targets, r.todayCue);
    return intentId === 'weekend_outlook' ? weekendShutSaid(both, b, question, r.targets) : both;
  }
  const { askedFor, target } = r;
  if (target && target.kind === 'past' && target.ofWeekend && intentId === 'weekend_outlook') {
    const said = await nextWeekendDayAnswer(b, target);
    if (said) return { entries: said, askedFor };
  }
  if (askedFor === null && (NAMED_TODAY_INTENTS.has(intentId) || intentId === 'weekend_outlook')) {
    return { entries: [await pastDayRefusal(b, target)], askedFor };
  }
  if (target && target.kind === 'day' && target.date && intentId === 'weekend_outlook') {
    const { today } = await daysFromToday(b);
    if (today && !inWeekend(target.date, today, 'this')) {
      return { entries: await withNamedToday(await INTENT_PLANS.peak_hours(b), 'peak_hours', b, askedFor), askedFor };
    }
  }
  if (target && target.kind === 'day' && target.date && intentId !== 'weekend_outlook') {
    const todayDate = target.fromTonight ? await tonightOf(b) : await todayOf(b);
    if (NAMED_TODAY_INTENTS.has(intentId) && target.date === todayDate) {
      const shut = await shutToday(b, await b.week());
      if (shut) return { entries: [shut], askedFor };
    }
    const own = intentId === 'tonight_outlook' ? await tonightOf(b) : todayDate;
    if (SHUT_DAY_INTENTS.has(intentId) && target.date !== todayDate && target.date !== own) {
      const said = await shutDayAnswer(b, target);
      if (said) return { entries: said, askedFor, ...(intentId === 'tonight_outlook' ? { intent: 'peak_hours' } : {}) };
    }
    const holds = (list) => list.some((e) => entryDate(e) === target.date && !advisorFacts.isRefusal(e));
    let away = false;
    // Today's route holds the night the today chip answers, so a day of the
    // calendar's own in the small hours is away from it.
    if (intentId === 'tonight_outlook') away = target.date !== await tonightOf(b) && !holds(entries);
    if (intentId === 'quiet_nights') {
      const card = typeof b.card === 'function' && gatedVenue(b) ? await b.card() : { today: [] };
      away = !holds(entries) && !holds(card.today || []);
    }
    if (away) {
      // Answered from the peaks plan, so said with the peaks template: today's
      // template would call the day asked about today.
      const intent = intentId === 'tonight_outlook' ? { intent: 'peak_hours' } : {};
      return { entries: await withNamedToday(await INTENT_PLANS.peak_hours(b), 'peak_hours', b, askedFor), askedFor, ...intent };
    }
  }
  const answered = { entries: await withNamedToday(entries, intentId, b, askedFor), askedFor };
  return intentId === 'weekend_outlook' ? weekendShutSaid(answered, b, question, target ? [target] : []) : answered;
}

const QUIET_END_INTENTS = new Set(['quiet_nights', 'peak_hours', 'money_move']);
async function quietEnds(b, entries) {
  // The week the plan read (memoised, so no second read), and today with the
  // card's week.
  let days = await b.week();
  if (gatedVenue(b) && typeof b.card === 'function') {
    const card = await b.card();
    if (card.week.length) days = [...(card.today || []), ...card.week];
  }
  const score = (e) => (isDayEntry(e) && !advisorFacts.isRefusal(e) ? Number(e.value.peakScore) : NaN);
  const scores = days.map(score).filter(Number.isFinite).sort((a, z) => a - z);
  if (!scores.length) return entries;
  const top = scores[scores.length - 1];
  const half = Math.floor(scores.length / 2);
  const median = scores.length % 2 ? scores[half] : (scores[half - 1] + scores[half]) / 2;
  return entries.map((e) => {
    const s = score(e);
    if (!Number.isFinite(s)) return e;
    return { ...e, quietEnd: e.quietEnd !== false && s < top && s <= median };
  });
}

// The reader is sure only of a plain form (roostDayReader.dayConfidence), and the
// catalogs, batteries and sweeps prove each form on the routes a router gives it.
const TODAY_WORD_KINDS = new Set(['today', 'tomorrow', 'dayAfterTomorrow']);
function formOnRoute(question, mode, intentId) {
  const form = roostDayReader.plainFormOf(question);
  if (!form) return false;
  const todayWord = form.words.some((w) => TODAY_WORD_KINDS.has(w.kind));
  if (form.days === 2 && ((mode === 'advice' && todayWord) || intentId === 'money_move')) return false;
  if (intentId === 'weekend_outlook' && form.days === 0) return false;
  return !(intentId === 'weekend_outlook' && todayWord);
}

// Anything else is answered on main's path, exactly as main answers it (MAIN_PLANS
// above).
async function smallHoursTwoWays(b, question) {
  const words = roostDayReader.dayWords(question);
  const next = words.filter((w) => w.kind === 'weekday' && w.next);
  const onMonday = words.some((w) => (w.kind === 'weekday' && w.nextWeek) || (w.kind === 'weekend' && w.scope === 'next'));
  if (!next.length && !onMonday) return false;
  const calendar = await todayOf(b);
  if (!calendar || !await inSmallHours(b)) return false;
  const day = weekdayOf(calendar);
  return next.some((w) => WEEKDAY_NAMES_LONG.indexOf(w.weekday) === day) || (day === 1 && onMonday);
}
async function dayGate(b, question, intentId) {
  if (!roostDayReader.dayConfidence(question).sure || !formOnRoute(question, 'grounded', intentId)) return null;
  if (intentId === 'weekend_outlook') {
    const read = new Set(roostDayReader.dayWords(question).filter((w) => w.kind === 'weekday').map((w) => w.weekday));
    if (roostDayReader.weekdaysNamed(question).some((d) => !read.has(d))) return null;
    if ([...read].some((d) => !['Friday', 'Saturday', 'Sunday'].includes(d))) return null;
  }
  const onward = roostDayReader.dayWords(question).some((w) => w.kind === 'tomorrow' || w.kind === 'dayAfterTomorrow');
  if (onward && await inSmallHours(b)) return null;
  const reading = await readingFor(b, question, intentId);
  if (await smallHoursTwoWays(b, question)) return null;
  if (intentId === 'weekend_outlook' && reading.target && reading.target.kind === 'day' && reading.target.date) {
    const { today } = await daysFromToday(b);
    if (today && !inWeekend(reading.target.date, today, 'this')) return null;
  }
  // ranked from Tuesday night and named Tuesday, tied at 48 with Wednesday, which main
  // named and which is the quietest either way.
  const form = reading.todayCue === 'in' ? roostDayReader.plainFormOf(question) : null;
  if (form && form.cue === 'in' && TODAY_WORD_INTENTS.has(intentId) && await nightStillRunning(b)) return null;
  return reading;
}

// A chip, with no question, is answered by the plans as they read the week now; a route
// not about the week's days, and a question the reader is not sure of, by main's.
async function answerFor(b, mb, intentId, question, force = null) {
  const reading = force === 'main' || !DAY_INTENTS.has(intentId) ? null
    : (question ? await dayGate(b, question, intentId) : {});
  if (!reading) {
    const plan = MAIN_PLANS[intentId];
    return { entries: plan ? await plan(mb) : [], intent: intentId, askedFor: undefined, dayReading: 'main' };
  }
  const fromTonight = Boolean(reading.fromTonight) && NAMED_TODAY_INTENTS.has(intentId) && !advisorFacts.corpusGate(b.ctx.profile);
  const daysAsked = (reading.targets || []).filter((t) => t.kind === 'day' || t.kind === 'past');
  b.nightBeside = fromTonight && (daysAsked.length > 1 || reading.todayCue === 'out') && await nightStillRunning(b);
  b.fromTonight = fromTonight && !b.nightBeside;
  b.weekendScope = reading.weekendScope;
  const plan = INTENT_PLANS[intentId];
  const answered = await forQuestion(plan ? await plan(b) : [], intentId, b, question, reading);
  const entries = QUIET_END_INTENTS.has(answered.intent || intentId) ? await quietEnds(b, answered.entries) : answered.entries;
  return { ...answered, entries, dayReading: 'v2' };
}

// `question`, when there is one, is what the owner asked: a question that names today's
// weekday is answered from today (withNamedToday above).
async function bridgeFactBlock(userId, intentId, { question = '', dayReading = null, mainFacts = false } = {}) {
  const ctx = await advisorFacts.getVenueContext(userId);
  if (!ctx || !ctx.profile.google_place_id) {
    return {
      intent: intentId,
      facts: [],
      refusals: [`${FEATURE_NAME} reads facts about your venue and does not know which venue is yours yet. No Google listing is linked to this venue. Write to social@flockcorp.com to link one.`],
    };
  }
  if (!ctx.profile.verified) {
    return { intent: intentId, facts: [], refusals: [unverifiedReason(ctx.profile)] };
  }

  const opts = { now: new Date(), userId };
  const memo = {};
  // What the builders read, shared by both paths, so either reads each once.
  const built = {
    ctx,
    now: opts.now,
    // The owner's typed question, for the plan that reads which weekend it
    // asks about (weekend_outlook); empty for a chip.
    question: question || '',
    // The venue's own week: its corpus forecast, or the corpus refusal, which
    // is a field read and costs nothing.
    ownWeek: () => (memo.ownWeek = memo.ownWeek || advisorFacts.buildWeekAhead(ctx, opts)),
    // The same week, started from last night's evening while that night is
    // still running: what "tonight" means at 12:30 AM.
    ownTonight: () => (memo.ownTonight = memo.ownTonight || advisorFacts.buildWeekAhead(ctx, { ...opts, nightInProgress: true })),
    // The card's week, today and today's date off one read (cardFor above).
    // Read only for a venue the corpus gate sends to the card.
    card: () => cardFor(ctx, opts, memo),
    around: () => (memo.around = memo.around || advisorFacts.buildAroundYou(ctx, opts)),
    readings: () => (memo.readings = memo.readings || advisorFacts.buildReadingsVsServed(ctx, opts)),
    listing: () => (memo.listing = memo.listing
      || Promise.resolve(built.ownWeek()).then((week) => advisorFacts.buildListingReadBack(ctx, week, opts))),
    verdict: () => (memo.verdict = memo.verdict
      || (lastNightVerdict
        ? lastNightVerdict.buildLastDayVerdict(ctx, opts)
        : Promise.resolve([]))),
    cohortNight: () => (memo.cohortNight = memo.cohortNight || advisorFacts.buildCohortSameNight(ctx, opts)),
    cohortTypical: () => (memo.cohortTypical = memo.cohortTypical || advisorFacts.buildCohortStanding(ctx, opts)),
    tables: () => (memo.tables = memo.tables
      || (typeof advisorFacts.buildTableFacts === 'function'
        ? advisorFacts.buildTableFacts(ctx, opts)
        : Promise.resolve([]))),
  };
  const b = {
    ...built,
    // The week a question about the week ahead reads (weekFor above), from
    // the night in progress for a day counted from tonight (answerFor).
    week: () => (memo.week = memo.week || (b.fromTonight ? b.tonight() : weekFor(ctx, b.ownWeek, b.card))),
    // Tonight: for a venue with no crowd history, today off its dashboard
    // card (tonightFor above).
    tonight: () => (memo.tonight = memo.tonight || tonightFor(ctx, b.ownTonight, b.card)),
  };
  // Main's path reads the same builders, and chooses its week and today as
  // main did (mainWeekFor, mainTonightFor).
  const mainMemo = {};
  const mb = {
    ...built,
    week: () => (mainMemo.week = mainMemo.week || mainWeekFor(ctx, built.ownWeek, built.card, mainMemo)),
    tonight: () => (mainMemo.tonight = mainMemo.tonight || mainTonightFor(ctx, built.ownTonight, built.card, mainMemo)),
  };

  // The question's day words, read against the venue's own today before
  // the plan runs, where the reader is sure of them (answerFor).
  const answered = await answerFor(b, mb, intentId, question, dayReading);
  const {
    askedFor, askedDays, askedDates, intent, entries,
  } = answered;
  const onMain = answered.dayReading === 'main';
  const cardRead = onMain ? mainMemo.mainCardRead : memo.cardRead;
  let mainSaid = null;
  if (mainFacts && !onMain && MAIN_PLANS[intentId]) {
    const held = (await MAIN_PLANS[intentId](mb)).filter((e) => !advisorFacts.isRefusal(e));
    mainSaid = {
      weekdays: [...new Set(held.filter((f) => f && f.value && typeof f.value.weekday === 'string').map((f) => f.value.weekday))],
      cardRead: mainMemo.mainCardRead,
    };
  }

  const facts = entries.filter((e) => !advisorFacts.isRefusal(e));
  const refusals = entries.filter((e) => advisorFacts.isRefusal(e)).map(refusalText);
  return {
    // The plan that answered: a day today's route does not hold is answered
    // from the peaks plan, and said with its template (forQuestion).
    intent: intent || intentId,
    facts,
    refusals: facts.length > 0 ? [] : refusals,
    venue: roostPlaybook.venueOf(ctx),
    // How the room serves, so the phrasing model speaks in the venue's own
    // terms (advisorPhrasing.buildUserPayload, `room`).
    serviceStyle: ctx.profile.service_style || null,
    spend: roostPlaybook.spendOf(ctx),
    spendAsOf: ctx.profile.updated_at ? `owner-set ${String(ctx.profile.updated_at).slice(0, 10)}` : 'owner-set',
    ...(typeof cardRead === 'boolean' ? { cardRead } : {}),
    // Absent when the question names no day.
    ...(askedFor !== undefined ? { askedDay: askedFor } : {}),
    ...(askedDays ? { askedDays } : {}),
    ...(askedDates ? { askedDates } : {}),
    // Which path answered (answerFor): 'main' is said with main's day reader and template
    // (advisorPhrasing.renderTemplate).
    dayReading: answered.dayReading,
    // What main's own plan holds (mainFacts above); never a fact.
    ...(mainSaid ? { mainSaid } : {}),
  };
}

function factEngine() {
  if (router.__factsOverride) return router.__factsOverride;
  if (!advisorFacts) return null;
  if (typeof advisorFacts.buildFactBlock === 'function') return advisorFacts.buildFactBlock;
  if (typeof advisorFacts.getVenueContext === 'function') return bridgeFactBlock;
  return null;
}

// Verified claims only, same soft answer /intelligence and /strip use.

// The same sentences /intelligence and /strip use for the same condition, from the one
// module that owns them (utils/verificationCopy.js).
const { unverifiedReason } = require('../utils/verificationCopy');

// The four MVP cards, in the order the product shape lists them.
const CARDS = [
  { id: 'last_night_verdict', title: 'Yesterday, against your own numbers', tier: 'pro' },
  { id: 'week_ahead', title: 'Week ahead', tier: 'pro' },
  { id: 'around_you', title: 'Around you this week', tier: 'pro' },
  { id: 'listing_read_back', title: 'Your listing, read back', tier: 'pro' },
  { id: 'readings_vs_estimates', title: 'What you said vs what we estimated', tier: 'pro' },
  // services/advisorCohort.js holds the floors and the differencing analysis.
  { id: 'cohort', title: 'You and venues like you', tier: 'pro' },
];

// getVenueTier answers 'free' or 'pro' and nothing else (a stored 'premium'
// resolves to 'pro', services/venueEntitlements.js planOf), and every card is
// 'pro', the same floor as the route. So today a venue that reaches the
// handler is covered for every card. The per-card tier stays so that a card
// can one day sit on a different plan from the route without new plumbing.
function tierCovers(tier, required) {
  return required === 'free' || tier === 'pro';
}

function finishedCard(def, facts) {
  return {
    id: def.id,
    title: def.title,
    facts,
    // 'ok' when at least one real fact rendered; 'refused' when the card is
    // all refusals — the MODAL case for a venue outside the corpus.
    status: facts.some((f) => !advisorFacts.isRefusal(f)) ? 'ok' : 'refused',
  };
}

function lockedCard(def) {
  return {
    id: def.id,
    title: def.title,
    facts: [],
    status: 'locked',
    // The same vocabulary the 403 contract uses, so the client's existing
    // UPGRADE_REQUIRED handling renders this without new plumbing.
    requiredTier: def.tier,
    code: 'UPGRADE_REQUIRED',
  };
}

router.get('/cards', authenticate, requirePro, async (req, res) => {
  try {
    if (!advisorFacts || typeof advisorFacts.getVenueContext !== 'function') {
      return res.status(503).json({ error: `${FEATURE_NAME} is not connected to its data yet. Check back soon.` });
    }
    const userId = req.user.id;
    const ctx = await advisorFacts.getVenueContext(userId);
    if (!ctx || !ctx.profile.google_place_id) {
      return res.json({ available: false, reason: `No Google listing is linked to this venue yet, so ${FEATURE_NAME} is off. Write to social@flockcorp.com to link one.`, cards: [] });
    }
    if (!ctx.profile.verified) {
      return res.json({ available: false, unverified: true, reason: unverifiedReason(ctx.profile), cards: [] });
    }

    // With billing off everyone acts pro, mirroring requireVenueTier itself.
    const tier = venueBillingEnabled() ? await getVenueTier(userId) : 'pro';
    const now = new Date();
    const opts = { now, userId };

    const [verdictDef, weekDef, aroundDef, listingDef, readingsDef, cohortDef] = CARDS;

    // Card 1 is built first because card 3's arithmetic reads its peak facts.
    const weekFacts = tierCovers(tier, weekDef.tier)
      ? await advisorFacts.buildWeekAhead(ctx, { ...opts, nightInProgress: true })
      : null;
    // The listing card below keeps the venue's own week, which is what it sets the
    // owner's answers beside.
    let shownWeek = weekFacts;
    if (weekFacts && advisorFacts.corpusGate(ctx.profile) && typeof advisorFacts.buildWeekProjection === 'function') {
      const projected = await advisorFacts.buildWeekProjection(ctx, opts);
      if (projected.length) shownWeek = projected;
    }

    const cards = [];
    if (lastNightVerdict) {
      cards.push(tierCovers(tier, verdictDef.tier)
        ? finishedCard(verdictDef, await lastNightVerdict.buildLastDayVerdict(ctx, opts))
        : lockedCard(verdictDef));
    }
    cards.push(shownWeek ? finishedCard(weekDef, shownWeek) : lockedCard(weekDef));
    cards.push(tierCovers(tier, aroundDef.tier)
      ? finishedCard(aroundDef, await advisorFacts.buildAroundYou(ctx, opts))
      : lockedCard(aroundDef));
    cards.push(tierCovers(tier, listingDef.tier)
      ? finishedCard(listingDef, await advisorFacts.buildListingReadBack(ctx, weekFacts || [], opts))
      : lockedCard(listingDef));
    cards.push(tierCovers(tier, readingsDef.tier)
      ? finishedCard(readingsDef, await advisorFacts.buildReadingsVsServed(ctx, opts))
      : lockedCard(readingsDef));
    // Both halves on one card, same-night first.
    if (typeof advisorFacts.buildCohortSameNight === 'function') {
      cards.push(tierCovers(tier, cohortDef.tier)
        ? finishedCard(cohortDef, [
          ...await advisorFacts.buildCohortSameNight(ctx, opts),
          ...await advisorFacts.buildCohortStanding(ctx, opts),
        ])
        : lockedCard(cohortDef));
    }

    return res.json({ available: true, cards, generatedAt: now.toISOString() });
  } catch (err) {
    console.error('Advisor cards error:', err);
    return res.status(500).json({ error: 'Failed to build advisor cards' });
  }
});

// 2. WHICH ONES. corpusGate already knows, before anything is built, that a
//    venue outside the measured corpus cannot be given a forecast, and the
//    readings questions already know they have nothing to say for a venue that
//    has not posted a reading. Offering those chips anyway is a menu of dead
//    buttons, which house rule 5 bans in every other surface in this repo.
const ALWAYS_AVAILABLE = new Set(['around_you', 'data_status', 'last_night_verdict']);
// Five of these are also offered to a venue outside the corpus whose dashboard Week Ahead
// card answers them (CARD_INTENTS below).
const NEEDS_CORPUS = new Set(['money_move', 'tonight_outlook', 'peak_hours', 'weekend_outlook', 'quiet_nights', 'cohort_typical']);
// Offered to venues that have their own readings, it always has one, and when the street
// is too thin to publish it answers with the refusal that names the floor.
const NEEDS_HISTORY = new Set(['week_recap', 'slow_night', 'readings_vs_estimates', 'cohort_same_night']);
// The listing read-back questions need the corpus AND the intake field each one reads.
const NEEDS_CORPUS_AND_INTAKE = {
  kitchen_vs_peak: 'kitchen_last_order',
  capacity_math: 'capacity',
  busy_nights_check: 'owner_busy_nights',
};

// The table questions need table history: a closed seating at this place in the last 28
// days.
const NEEDS_TABLES = new Set(['tables_service', 'tables_free']);

async function hasTableHistory(placeId) {
  if (!placeId) return false;
  try {
    const { rows } = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM sensor_table_seatings
                       WHERE venue_place_id = $1
                         AND left_at IS NOT NULL
                         AND seated_at >= NOW() - INTERVAL '28 days') AS tables`,
      [placeId]
    );
    return !!(rows[0] && rows[0].tables);
  } catch (err) {
    // Same posture as hasRecentHistory: a failed check offers the chips, and
    // the builder refuses honestly if there is nothing behind them.
    console.error('Advisor table availability check failed:', err.message);
    return true;
  }
}

function intakeFilled(profile, column) {
  const v = profile ? profile[column] : null;
  if (v === null || v === undefined || v === '') return false;
  return !Array.isArray(v) || v.length > 0;
}

async function hasRecentHistory(placeId) {
  if (!placeId) return false;
  try {
    const { rows } = await pool.query(
      // `source = 'detail'` for migration 038's reason, which this half of the
      // check was missing (money audit). POST /api/crowd/batch writes
      // served_predictions rows for a caller-named place id from caller-supplied
      // scoring inputs, so without the allowlist any authenticated account could
      // keep another venue's history chips lit up, and keep them lit after the
      // venue itself had gone quiet. Every other reader of this table already
      // takes 'detail' only. Allowlist rather than `<> 'batch'`: the pre-038
      // rows carry NULL, and NULL <> 'batch' is NULL, never true.
      `SELECT EXISTS (SELECT 1 FROM venue_owner_reports
                       WHERE google_place_id = $1 AND retracted = false
                         AND created_at >= NOW() - INTERVAL '7 days') AS readings,
              EXISTS (SELECT 1 FROM served_predictions
                       WHERE venue_place_id = $1
                         AND source = 'detail'
                         AND served_at >= NOW() - INTERVAL '7 days') AS served`,
      [placeId]
    );
    return !!(rows[0] && (rows[0].readings || rows[0].served));
  } catch (err) {
    console.error('Advisor question availability check failed:', err.message);
    return true;
  }
}

// Each chip's own plan is run over the card and asked whether it finds anything.
const CARD_INTENTS = Object.freeze(['money_move', 'tonight_outlook', 'peak_hours', 'quiet_nights', 'weekend_outlook']);

async function cardAnswers(ctx, userId) {
  if (typeof advisorFacts.buildCardProjection !== 'function') return new Set();
  // The week and today off one read of the card, so a lookup that fails is
  // paid for once. The weekend reads today's entry and date off the same read.
  const projection = await advisorFacts.buildCardProjection(ctx, { userId });
  const { week: card, today } = projection;
  if (!card.length && !today.length) return new Set();
  const b = {
    ctx, week: async () => card, tonight: async () => today, card: async () => projection, around: async () => [],
  };
  const answered = new Set();
  for (const id of CARD_INTENTS) {
    const entries = await INTENT_PLANS[id](b);
    if (entries.some((e) => !advisorFacts.isRefusal(e))) answered.add(id);
  }
  return answered;
}

async function availableIntents(ctx, userId) {
  const profile = ctx ? ctx.profile : null;
  const inCorpus = !!profile && advisorFacts.corpusGate(profile) === null;
  const [history, tables, fromCard] = await Promise.all([
    hasRecentHistory(profile && profile.google_place_id),
    hasTableHistory(profile && profile.google_place_id),
    // Read only for a venue the corpus cannot answer: a corpus venue's week is
    // its own forecast, and its chips are offered as they always were.
    inCorpus || !profile ? Promise.resolve(new Set()) : cardAnswers(ctx, userId).catch(() => new Set()),
  ]);
  return advisorPhrasing.CHIP_PRIORITY.filter((id) => {
    if (!advisorPhrasing.isKnownIntent(id)) return false;
    if (ALWAYS_AVAILABLE.has(id)) return true;
    if (NEEDS_TABLES.has(id)) return tables;
    if (NEEDS_CORPUS.has(id)) return inCorpus || fromCard.has(id);
    if (NEEDS_HISTORY.has(id)) return history;
    const column = NEEDS_CORPUS_AND_INTAKE[id];
    if (column) return inCorpus && intakeFilled(profile, column);
    // An intent nobody has classified yet is OFFERED, not hidden.
    return true;
  });
}

// The number of chips shown before the disclosure. Four, because the chips are
// sentences and a phone that shows five shows a wall.
const LEAD_CHIP_COUNT = 4;

// A typed question goes to Google's Gemini with the venue's name, its numbers
// and the details the owner filled in, notes included, which is personal data
// sent to a third-party AI. The app asks before the first one, and the answer
// is users.roost_ai_consent_at (migration 127), recorded by POST
// /api/ai/roost-consent: this file has no write path. /question refuses
// without it, before any meter is charged or any byte leaves, for every
// client; /questions reports it so the app knows to ask. The chips are not
// gated: they send the venue's computed numbers and a question id, no words
// anybody typed (privacy policy, "Roost, the advisor for venue owners").
const ROOST_CONSENT_REQUIRED = 'ROOST_CONSENT_REQUIRED';
const ROOST_CONSENT_MESSAGE = `${FEATURE_NAME} needs your OK before it sends a typed question to Google's Gemini.`;

async function roostConsentAt(userId) {
  const r = await pool.query('SELECT roost_ai_consent_at FROM users WHERE id = $1', [userId]);
  return r.rows[0] ? r.rows[0].roost_ai_consent_at || null : null;
}

// The chips, plus the free-text field's own availability.
router.get('/questions', authenticate, requirePro, async (req, res) => {
  try {
    const chip = (id) => ({ id, label: advisorPhrasing.ADVISOR_INTENTS[id].chip });
    let offered = advisorPhrasing.CHIP_PRIORITY.filter((id) => advisorPhrasing.isKnownIntent(id));

    if (advisorFacts && typeof advisorFacts.getVenueContext === 'function') {
      const ctx = await advisorFacts.getVenueContext(req.user.id);
      if (ctx && ctx.profile && ctx.profile.google_place_id && ctx.profile.verified) {
        offered = await availableIntents(ctx, req.user.id);
      } else if (ctx && ctx.profile) {
        // Unlinked or unverified: every chip would answer the same refusal (the route's
        // own comment called that a menu of dead buttons).
        return res.json({
          name: advisorPhrasing.ADVISOR_NAME,
          freeText: false,
          lead: [],
          groups: [],
          reason: unverifiedReason(ctx.profile),
        });
      }
    }

    const lead = offered.slice(0, LEAD_CHIP_COUNT);
    const rest = new Set(offered.slice(LEAD_CHIP_COUNT));
    const groups = advisorPhrasing.ADVISOR_GROUPS.map((g) => ({
      id: g.id,
      label: g.label,
      questions: advisorPhrasing.CHIP_PRIORITY
        .filter((id) => rest.has(id) && advisorPhrasing.ADVISOR_INTENTS[id].group === g.id)
        .map(chip),
    })).filter((g) => g.questions.length > 0);

    const freeText = advisorFreeText.freeTextAvailable();
    return res.json({
      name: advisorPhrasing.ADVISOR_NAME,
      freeText,
      // Whether the owner has said yes to typed questions going to Gemini
      // (ROOST_CONSENT_REQUIRED above). Read only when the field exists.
      aiConsent: freeText ? Boolean(await roostConsentAt(req.user.id)) : false,
      lead: lead.map(chip),
      groups,
    });
  } catch (err) {
    console.error('Advisor questions error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// One chip in, one answer out.
const FREE_TEXT_REFUSAL = `${FEATURE_NAME} takes the suggested questions only. Pick one of the question chips.`;
const UNKNOWN_INTENT = `That question isn't one ${FEATURE_NAME} can take. Pick one of the question chips.`;

router.post('/ask', authenticate, requirePro, [
  body('intentId').isString().withMessage(UNKNOWN_INTENT),
], async (req, res) => {
  try {
    // Free text is rejected by SHAPE, before validation and before anything reads a
    // value: the only key this endpoint has ever heard of is intentId.
    const keys = Object.keys(req.body || {});
    if (keys.some((k) => k !== 'intentId')) {
      return res.status(400).json({ error: FREE_TEXT_REFUSAL });
    }

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const { intentId } = req.body;
    if (!advisorPhrasing.isKnownIntent(intentId)) {
      return res.status(400).json({ error: UNKNOWN_INTENT });
    }

    const buildFactBlock = factEngine();
    if (!buildFactBlock) {
      return res.status(503).json({ error: `${FEATURE_NAME} is not connected to its data yet. Check back soon.` });
    }

    const block = await buildFactBlock(req.user.id, intentId);
    // The chip's own words ride with the facts, so the answer can lead with
    // the thing the chip asks. They are ours, never the owner's.
    const answer = await withMove(await advisorPhrasing.phrase(block, {
      venueUserId: req.user.id,
      question: advisorPhrasing.ADVISOR_INTENTS[intentId].chip,
    }), intentId, req.user.id, null, block);

    return res.json({
      intentId,
      mode: answer.mode, // 'refusal' | 'template' | 'phrased'
      text: answer.text,
      sources: answer.sources,
      // What to ask next (services/advisorFollowUps.js): ours, never typed.
      followUps: followUpsFor({ intentId, block }),
      context: followContext(answer, advisorPhrasing.ADVISOR_INTENTS[intentId].chip, intentId,
        chipTactics(answer, intentId, block)),
    });
  } catch (err) {
    console.error('Advisor ask error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// /ask keeps its shape refusal: one intentId key, prose answered 400 before a value is
// read.
const FREETEXT_OFF = advisorFreeText.UNAVAILABLE_TEXT;

router.post('/question', authenticate, requirePro, async (req, res) => {
  try {
    // Same shape refusal /ask uses: one question, and a non-string is rejected before
    // anything reads it.
    const keys = Object.keys(req.body || {});
    if (!keys.includes('question') || keys.some((k) => k !== 'question' && k !== 'previous')) {
      return res.status(400).json({ error: 'Send one question, as text.' });
    }

    const clean = advisorFreeText.sanitizeQuestion(req.body.question);
    if (!clean.ok) return res.status(400).json({ error: clean.error });
    const prior = advisorFollowOn.readPrevious(req.body.previous, {
      sanitize: advisorFreeText.sanitizeQuestion,
      isIntent: (id) => advisorPhrasing.isKnownIntent(id),
    });
    if (!prior.ok) return res.status(400).json({ error: 'Send one question, as text.' });

    // The flag is checked AFTER the shape so a malformed body still gets the honest 400,
    // and BEFORE any spend so a dark feature costs nothing.
    if (!advisorFreeText.freeTextAvailable()) {
      return res.json({ mode: 'refusal', text: FREETEXT_OFF, sources: [], question: clean.text });
    }

    // Read before the venue lookup, the meters and both model calls, so a refused
    // question costs the owner none of their daily questions and sends Google nothing.
    if (!(await roostConsentAt(req.user.id))) {
      return res.status(403).json({ error: ROOST_CONSENT_MESSAGE, code: ROOST_CONSENT_REQUIRED });
    }

    const buildFactBlock = factEngine();
    if (!buildFactBlock) {
      return res.status(503).json({ error: `${FEATURE_NAME} is not connected to its data yet. Check back soon.` });
    }

    const userId = req.user.id;

    // requirePro DOES NOT ANSWER THAT, and cannot, in the posture this product actually
    // deploys in.
    const canReadVenue = !!advisorFacts && typeof advisorFacts.getVenueContext === 'function';
    const ctx = canReadVenue ? await advisorFacts.getVenueContext(userId) : null;
    // And the same gate /questions APPLIES, before a single unit is charged.
    if (canReadVenue && ctx && ctx.profile
        && !(ctx.profile.google_place_id && ctx.profile.verified)) {
      return res.json({
        mode: 'refusal',
        text: unverifiedReason(ctx.profile),
        sources: [],
        question: clean.text,
      });
    }
    if (canReadVenue && !(ctx && ctx.profile)) {
      return res.json({
        mode: 'refusal',
        text: `${FEATURE_NAME} answers questions about a venue you have claimed. Claim your venue first and every answer here comes from its own numbers.`,
        sources: [],
        question: clean.text,
      });
    }

    // The question that results is what the screens, the router and the answer see.
    const follow = advisorFollowOn.followOn(clean.text, prior.previous, {
      maxChars: advisorFreeText.FREE_TEXT_MAX_CHARS,
      sanitize: advisorFreeText.sanitizeQuestion,
    });
    const asked = follow.question;
    let route = await advisorFreeText.classify({ userId, question: asked });
    // "What else" after a numbers answer asks for another move, not the same
    // numbers again.
    if (follow.kind === 'else' && route.mode === 'grounded') route = { ...route, mode: 'advice' };

    // The chat draws a refusal in quieter ink, and a greeting drawn that way
    // read as a decline (2026-09-02). Nothing was read and nothing was spent,
    // so there are no sources and no intent.
    if (route.mode === 'small_talk') {
      return res.json({ mode: 'small_talk', text: route.text, sources: [], question: clean.text });
    }

    if (route.mode === 'refused') {
      return res.json({ mode: 'refusal', text: route.refusal, sources: [], question: clean.text });
    }

    // Free text is another way in, never a second way to answer.
    if (route.mode === 'grounded') {
      const block = await buildFactBlock(userId, route.intentId, { question: asked });
      const answer = await withMove(
        await advisorPhrasing.phrase(block, { venueUserId: userId, question: asked }),
        route.intentId, userId, ctx, block,
      );
      return res.json({
        mode: answer.mode,
        intentId: route.intentId,
        text: answer.text,
        sources: answer.sources,
        question: clean.text,
        followUps: followUpsFor({ intentId: route.intentId, block, question: asked }),
        context: followContext(answer, asked, route.intentId, chipTactics(answer, route.intentId, block), follow.exclude),
      });
    }

    // Trade knowledge, with any number it claims about this venue checked against the
    // venue's facts.
    let groundedFacts = [];
    let block = null;
    const adviceSure = roostDayReader.dayConfidence(asked).sure && formOnRoute(asked, 'advice', route.intentId);
    if (route.intentId) {
      block = await buildFactBlock(userId, route.intentId, { question: asked, ...(adviceSure ? { mainFacts: true } : { dayReading: 'main' }) });
      groundedFacts = Array.isArray(block.facts) ? block.facts : [];
    }
    const adviseOn = (facts, day) => advisorFreeText.advise({
      userId,
      question: asked,
      ctx,
      groundedFacts: facts,
      intentId: route.intentId || null,
      offline: route.offline === true,
      fallback: route.fallback || null,
      exclude: follow.exclude,
      unrouted: route.unrouted === true,
      ...day,
    });
    // `read`, when the reading has just read that week on main's path already, is that
    // block, never read again.
    const mainAdvice = async (read = null) => {
      let facts = groundedFacts;
      const named = roostPlaybook.mainNamedWeekday(asked);
      if (named && !(block && block.cardRead === false)
          && !facts.some((f) => f && f.value && f.value.weekday === named)) {
        try {
          const week = read || await buildFactBlock(userId, 'peak_hours', { question: asked, dayReading: 'main' });
          const have = new Set(facts.map((f) => f && f.id));
          facts = [...facts, ...(Array.isArray(week && week.facts) ? week.facts : []).filter((f) => f && !have.has(f.id))];
        } catch (err) {
          console.warn('Advisor: the week for a named day could not be read:', err.message);
        }
      }
      return adviseOn(facts, { dayReading: 'main' });
    };
    const onMain = !adviceSure
      || Boolean(block && DAY_INTENTS.has(route.intentId) && block.dayReading === 'main');
    // THE READING, where the reader is sure of the question's day words.
    const readAdvice = async () => {
      // Today's weekday comes off the card's today for a venue with no crowd history
      // (withNamedToday).
      const reading = roostPlaybook.askedDay(asked);
      const todayWord = (r) => Boolean(r) && (r.today || r.tomorrow || r.dayAfterTomorrow);
      const words = reading && reading.several ? reading.several : [];
      const anyToday = todayWord(reading) || words.some((w) => ['today', 'tomorrow', 'dayAfterTomorrow'].includes(w.kind));
      const dayish = Boolean(reading) && (Boolean(reading.weekday) || todayWord(reading)
        || words.some((w) => w.kind !== 'weekend' && w.kind !== 'week'));
      const asksDay = dayish && (!anyToday || (TODAY_WORD_INTENTS.has(route.intentId) && CROWD_ASKED.test(asked)));
      const readDay = (blk) => Boolean(blk) && Object.prototype.hasOwnProperty.call(blk, 'askedDay');
      let named = readDay(block) ? block.askedDay : roostPlaybook.namedWeekday(asked);
      let days = block && Array.isArray(block.askedDays) ? block.askedDays : null;
      let both = Boolean(days);
      const overWeek = words.some((w) => w.kind === 'week');
      // The week is read a second time only where main reads it too: for the weekday
      // main's reader names, when the route's facts lack it.
      const wantsWeek = asksDay && !both && !(block && block.cardRead === false)
        && (named ? !groundedFacts.some((f) => f && f.value && f.value.weekday === named) : !readDay(block));
      const mainNamed = roostPlaybook.mainNamedWeekday(asked);
      // On the reading's block, what main's own plan holds (bridgeFactBlock's
      // `mainSaid`); else the block is main's own.
      const mainSaid = block && block.mainSaid ? block.mainSaid : null;
      const mainReads = Boolean(mainNamed) && !((mainSaid ? mainSaid.cardRead : block && block.cardRead) === false)
        && !(mainSaid ? mainSaid.weekdays.includes(mainNamed) : groundedFacts.some((f) => f && f.value && f.value.weekday === mainNamed));
      if (wantsWeek && !mainReads && (!block || block.dayReading === 'main')) return mainAdvice();
      if (wantsWeek && mainReads) {
        try {
          const week = await buildFactBlock(userId, 'peak_hours', { question: asked });
          // The week read on main's path takes the whole answer there, from
          // this one read.
          if (week && week.dayReading === 'main') return mainAdvice(week);
          if (!readDay(block) && readDay(week)) named = week.askedDay;
          if (!readDay(block) && week && Array.isArray(week.askedDays)) { both = true; days = week.askedDays; }
          const have = new Set(groundedFacts.map((f) => f && f.id));
          groundedFacts = [...groundedFacts, ...(Array.isArray(week && week.facts) ? week.facts : []).filter((f) => f && !have.has(f.id))];
        } catch (err) {
          console.warn('Advisor: the week for a named day could not be read:', err.message);
        }
      }
      const leadFor = () => {
        if (!both) return named;
        if (overWeek || !days.length) return undefined;
        return anyToday ? null : days;
      };
      // The day as read above, when the question asks about one; the days,
      // when it names two or more.
      return adviseOn(groundedFacts, asksDay ? { askedFor: leadFor() } : {});
    };
    const answer = onMain ? await mainAdvice() : await readAdvice();
    return res.json({
      mode: answer.mode,
      intentId: route.intentId || null,
      text: answer.text,
      sources: answer.sources,
      question: clean.text,
      followUps: answer.mode === 'refusal'
        ? []
        : followUpsFor({
          mode: 'advice',
          intentId: route.intentId || null,
          block,
          question: asked,
          // A playbook-only answer offers "What else could we try?", which the
          // playbook can answer; a move's own follow-up needs the model.
          followUp: answer.fromPlaybook ? ANOTHER_MOVE : (answer.followUp || null),
          topic: answer.topic || null,
        }),
      context: followContext(answer, asked, route.intentId, answer.tactics || [], follow.exclude),
    });
  } catch (err) {
    console.error('Advisor question error:', err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// Tests only: inject a fact engine without a services/advisorFacts.js on disk.
router.__setFactsForTests = (fn) => {
  router.__factsOverride = fn;
};

module.exports = router;
// The route plans, for tests.
module.exports.__INTENT_PLANS = INTENT_PLANS;
module.exports.__forQuestion = forQuestion;
// The day words of a typed question read against the venue's own today,
// which the eval's bridge reads before its plan, as bridgeFactBlock does.
module.exports.__readingFor = readingFor;
module.exports.__answerFor = answerFor;
// Whether a plain form is read on the route it was given (formOnRoute), for
// the same stand-in bridge's venues with crowd history.
module.exports.__formOnRoute = formOnRoute;
// Main's plans, kept whole for a question the reader is not sure of.
module.exports.__MAIN_PLANS = MAIN_PLANS;
