// A plan started on the website with no account, at /start. The answer is a link for a group
// chat, and the guest page it leads to knows this browser as the plan's host.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnotherTime, ChoiceChip, FLOCK_DAY_CHOICES } from '../components/ui/FormBits';
import { AFTERNOON_HOURS, DAYTIME_HOURS, DINNER_HOURS, EVENING_HOURS } from '../lib/planHours';
import {
  WEEKDAYS, choiceOfClock, clockOfChoice, dateKeyOf, hourChoicesWith, hourGoneAt, hourSaid, isDaytimePlan, isDinnerPlan, isSmallHour, nextHourChoice, nextWeekday,
  nightOf, onNightOf, resolveEventTime, timeChoiceOf, timeOfChoice, whenSaidIn,
} from '../lib/planTime';
import { START_DAYS_AHEAD, forgetPlanPlace, keptPlanEntry } from '../lib/planLink';
import { guestKeyFor, hostLinkFor, startedPlanClosed } from '../lib/guestLink';
import { samePlace } from '../lib/venuePick';
import useRestoredPage from '../hooks/useRestoredPage';
import { ask, failureText, mintGuestToken, writeStore } from './GuestInvite';
import { forgetPicks } from './keptPicks';
import YourPlans from './YourPlans';
import { publicVenue } from '../lib/publicVenue';
import { copyText } from '../lib/copyText';
import { NEW_YEARS_DAY, NEW_YEARS_EVE, clockThere, momentThere } from './tonightNow';
import HEAD from './startPlanHead.json';
import './GuestInvite.css';

const API = process.env.REACT_APP_API_URL || 'https://api.flockcorp.com';

// The server's own bounds (POST /api/guest in backend/routes/guest.js).
const TITLE_MAX = 60;
const NAME_MAX = 60;
const PLACE_MAX = 80;
const PLACES_MAX = 4;
const TOKEN_MIN = 8;
const TOKEN_MAX = 64;

// The identity a send went out under and the plan it carried, kept for the tab until that plan
// comes back. A reload during a lost reply sends the same identity for the same plan, and the
// server answers with the plan the first send made. Any other plan gets a new identity.
const HELD_KEY = 'flock_start_guest';
const HELD_FOR_KEY = 'flock_start_guest_for';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const heldGuestToken = (sentAs) => {
  try {
    const kept = window.sessionStorage.getItem(HELD_KEY);
    return kept && UUID_RE.test(kept) && window.sessionStorage.getItem(HELD_FOR_KEY) === sentAs ? kept : null;
  } catch {
    return null;
  }
};
const holdGuestToken = (token, sentAs) => {
  try {
    if (token) {
      window.sessionStorage.setItem(HELD_KEY, token);
      window.sessionStorage.setItem(HELD_FOR_KEY, sentAs);
    } else {
      window.sessionStorage.removeItem(HELD_KEY);
      window.sessionStorage.removeItem(HELD_FOR_KEY);
    }
  } catch { /* the page itself still holds it until a reload */ }
};

const TRY_AGAIN = 'That did not go through. Try again.';

const DOT = String.fromCharCode(0xb7);
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const daysOn = (now, n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
const dayLabel = (key) => {
  const m = DATE_KEY_RE.exec(key);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
};
const whenLabel = (at) => {
  const day = { weekday: 'short', month: 'short', day: 'numeric' };
  const choice = timeChoiceOf(at);
  return hourSaid(choice) === choice
    ? at.toLocaleString('en-US', { ...day, hour: 'numeric', minute: '2-digit' })
    : `${nightOf(at).toLocaleDateString('en-US', day)}, ${hourSaid(choice)}`;
};

// Tonight at an hour already gone moves to the next hour still ahead, or to tomorrow, so the
// chips never say tonight for tomorrow. A picked date that has come round is tonight, and with
// `dated` (today was picked as a date) it is never tomorrow.
const settleWhen = (picked, hour, hours, now, dated = false) => {
  const day = DATE_KEY_RE.test(picked) && picked <= dateKeyOf(now) ? 'Tonight' : picked;
  if (day !== 'Tonight' || !hourGoneAt(hour, now)) return { day, hour };
  const left = hours.filter((t) => !hourGoneAt(t, now));
  if (hours.includes(hour) && left.length > 0) return { day, hour: left[0] };
  return dated ? { day, hour: nextHourChoice(now) } : { day: 'Tomorrow', hour };
};

const hoursFor = (title, place) => {
  if (isDaytimePlan(title)) return DAYTIME_HOURS;
  return isDinnerPlan(title) ? DINNER_HOURS : place;
};

// The day and hour as they stand: the ones picked, else the ones the plan's name says, else tonight
// at the first hour there is.
const whenOf = (picked, title, place, now) => {
  const said = whenSaidIn(title, now);
  const { first, choices } = hoursFor(title, place);
  return settleWhen(picked.day || said.day || 'Tonight', picked.hour || said.hour || first, choices, now, picked.day === dateKeyOf(now));
};

// What the link here filled in: /start#plan=New Year's Eve&on=2026-12-31, or a weekly night as
// /start#plan=Trivia&on=tue&at=19:00&where=The Copper Finch. More than one `where` goes to a vote.
// After a ? it reads the same, as in /nye and links already sent. `open` says the places keep
// earlier hours than a night out.
// A day a plan cannot be on any more fills in nothing, so an old link opens the empty form.
const OPEN = new Map([['day', DAYTIME_HOURS], ['afternoon', AFTERNOON_HOURS]]);
const NOTHING_FILLED = { title: '', day: '', hour: '', given: [], hours: EVENING_HOURS, places: [] };
const filledIn = (now) => {
  try {
    const q = new URLSearchParams(`${window.location.search.slice(1)}&${window.location.hash.slice(1)}`);
    const places = q.getAll('where').map((place) => place.trim().slice(0, PLACE_MAX)).filter(Boolean).slice(0, PLACES_MAX);
    const filled = {
      title: (q.get('plan') || '').trim().slice(0, TITLE_MAX),
      day: '',
      hour: choiceOfClock(q.get('at')) || '',
      // The hours the link names, when it starts and when the thing falls: they stay in the row whatever is picked.
      given: [q.get('at'), q.get('by')].map(choiceOfClock).filter(Boolean),
      hours: OPEN.get(q.get('open')) || EVENING_HOURS,
      places,
    };
    const on = (q.get('on') || '').toLowerCase();
    if (!on) return filled;
    const weekday = on.length >= 3 ? WEEKDAYS.findIndex((d) => d.startsWith(on)) : -1;
    if (weekday >= 0) return { ...filled, day: nextWeekday(weekday, filled.hour, now) };
    const m = DATE_KEY_RE.exec(on);
    const real = m && dateKeyOf(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) === on;
    // Before 4 AM a small hour of last night's date can still be ahead.
    const { h, min } = timeOfChoice(filled.hour);
    if (real && on < dateKeyOf(now) && on === dateKeyOf(nightOf(now)) && isSmallHour(filled.hour) && onNightOf(nightOf(now), h, min) > now) {
      return { ...filled, day: 'Tonight' };
    }
    if (!real || on < dateKeyOf(now) || on > dateKeyOf(daysOn(now, START_DAYS_AHEAD))) return NOTHING_FILLED;
    // On the day itself an hour already gone gives way to the next one, or to `by` when that comes
    // sooner, and after the last to midnight, never to tomorrow.
    if (on !== dateKeyOf(now) || (filled.hour && !hourGoneAt(filled.hour, now))) return { ...filled, day: on };
    const by = choiceOfClock(q.get('by'));
    if (filled.hour) return { ...filled, day: on, hour: by && !hourGoneAt(by, now) && timeOfChoice(by).h === now.getHours() ? by : nextHourChoice(now) };
    return { ...filled, day: on, hour: filled.hours.choices.every((t) => hourGoneAt(t, now)) ? '12 AM' : '' };
  } catch {
    return NOTHING_FILLED;
  }
};

// What the person has typed or picked and not sent, kept for the tab: a phone drops a page that is
// out of sight for a while, and the lists the Where row leads to come back by a link of their own.
const DRAFT_KEY = 'flock_start_draft';
const linkOpened = () => `${window.location.search}${window.location.hash}`;
const keepDraft = (draft, now) => {
  try {
    if (draft) window.sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ from: linkOpened(), on: dateKeyOf(now), ...draft }));
    else window.sessionStorage.removeItem(DRAFT_KEY);
  } catch { /* the page itself still holds it until a reload */ }
};
const keptDraft = (now) => {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(DRAFT_KEY)) || {};
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined);
    // "Tomorrow" is another day once the date has changed. A date is the same one until it has passed.
    const sameDay = clockOfChoice(kept.hour) && (DATE_KEY_RE.test(kept.day) ? kept.day >= dateKeyOf(now)
      : kept.on === dateKeyOf(now) && FLOCK_DAY_CHOICES.includes(kept.day));
    return {
      from: kept.from,
      venue: kept.venue,
      venuePlace: kept.venuePlace,
      name: text(kept.name, NAME_MAX),
      title: text(kept.title, TITLE_MAX),
      places: Array.isArray(kept.places) ? kept.places.map((p) => text(p, PLACE_MAX) || '').slice(0, PLACES_MAX) : undefined,
      ...(sameDay ? { day: kept.day, hour: kept.hour } : {}),
    };
  } catch {
    return {};
  }
};

// A place this tab kept on a venue's /plan/ page. One an account already took is the app's.
const keptPlace = () => {
  try {
    const kept = keptPlanEntry();
    return kept && kept.userId === undefined ? kept : null;
  } catch {
    return null;
  }
};

// The form as it opens. The same page again is as it was left. A link that has come since brings its
// own day and places, and a venue's page opened since its venue unless a box still names it, and the
// plan keeps the name the person gave it. `own` is what they changed.
const formAsLeft = (now) => {
  const link = filledIn(now);
  const draft = keptDraft(now);
  const same = draft.from === linkOpened();
  const venue = keptPlace();
  const own = {
    title: draft.title !== undefined && (same || draft.title !== ''),
    when: draft.day !== undefined && (same || !(link.day || link.hour)),
    places: draft.places !== undefined && (!venue || venue.id === draft.venue || venue.placeId === draft.venuePlace) && (same || link.places.length === 0),
  };
  return {
    own,
    name: draft.name || '',
    title: own.title ? draft.title : link.title,
    day: own.when ? draft.day : link.day,
    hour: own.when ? draft.hour : link.hour,
    given: link.given,
    hours: link.hours,
    places: own.places ? draft.places : link.places,
  };
};

// December 31 as a day of its own while it is close. On the day itself it is tonight.
const newYearsEve = (now) => (now.getMonth() === 11 && now.getDate() >= 20 && now.getDate() < 31 ? `${now.getFullYear()}-12-31` : '');

// How long after an answer that did not come the kept place's name is asked for again.
const NAME_AGAIN_MS = [2000, 4000];

// The list that helps with a plan's Where, on the days that have one of their own.
const LIST_FOR = { [NEW_YEARS_EVE]: ['/new-years-eve', "New Year's Eve"], [NEW_YEARS_DAY]: ['/new-years-day', "New Year's Day"] };

// A link off our own lists names a day and an hour where its places are, which is not every browser's.
const clockHere = () => new Date();
const clockOfLink = () => (/[?#&]zone=ET(?:&|$)/.test(linkOpened()) && Math.abs(clockThere() - clockHere()) > 60000 ? clockThere : clockHere);

// Any later day, from the browser's own date picker. It reads as the picked day once there is one.
// Not every phone's picker stops at min and max, so a day outside them is said and not dropped.
function AnotherDay({ value, min, max, onPick, onOutside }) {
  const picked = DATE_KEY_RE.test(value);
  // A date typed by hand passes through years like 0002, and must stay in the field until it is whole.
  const [typed, setTyped] = useState('');
  return (
    <label className="hit44" style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '9px 10px', borderRadius: 'var(--r-sm)', border: picked ? '1.5px solid transparent' : '1.5px solid var(--border-default)', backgroundColor: picked ? '#2d5a87' : 'var(--bg-card-solid)', color: picked ? '#ffffff' : 'var(--text-primary)', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>
      {picked ? dayLabel(value) : 'Another day'}
      <input
        type="date"
        aria-label="Pick another day"
        min={min}
        max={max}
        value={typed || (picked ? value : '')}
        onBlur={() => setTyped('')}
        // Desktop browsers open a date input's calendar only from its own icon.
        onClick={(e) => { try { if (e.currentTarget.showPicker) e.currentTarget.showPicker(); } catch { /* the field still takes a typed date */ } }}
        onChange={(e) => {
          const v = e.target.value;
          if (!DATE_KEY_RE.test(v)) return;
          const inRange = v >= min && v <= max;
          setTyped(inRange ? '' : v);
          if (inRange) onPick(v);
          else if (v >= '1000') onOutside(v);
        }}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', margin: 0 }}
      />
    </label>
  );
}

export default function StartPlan() {
  const [clock] = useState(() => clockOfLink());
  const elsewhere = clock === clockThere;
  const [filled] = useState(() => formAsLeft(clock()));
  const own = useRef(filled.own);
  const [title, setTitle] = useState(filled.title);
  // The day and hour the person or the link picked. The plan's name fills in the other.
  const picked = useRef({ day: filled.day, hour: filled.hour });
  // The day an hour already gone moved to tomorrow. A typed time passes through such hours.
  const movedFrom = useRef('');
  const [{ day, hour }, setWhen] = useState(() => whenOf(filled, filled.title, filled.hours, clock()));
  const [placeHours, setPlaceHours] = useState(filled.hours);
  const kind = hoursFor(title, placeHours);
  const hours = kind.choices;
  const daytime = kind === DAYTIME_HOURS;
  const afternoon = kind === AFTERNOON_HOURS;
  const [dayProblem, setDayProblem] = useState('');
  const [where, setWhere] = useState(filled.places[0] || '');
  // The boxes added under Where, for a plan whose place goes to a vote: { id, value }.
  const [others, setOthers] = useState(() => filled.places.slice(1).map((value, i) => ({ id: i + 1, value })));
  const [name, setName] = useState(filled.name);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // Which field the line under the button is about: 'title' | 'name' | ''.
  const [bad, setBad] = useState('');
  const [notOpen, setNotOpen] = useState(false);
  // The plan's link, shown here when this browser could not keep the host's mark for the guest page.
  const [linkHere, setLinkHere] = useState('');
  const [ownToken, setOwnToken] = useState('');
  const [copied, setCopied] = useState({ kind: '', text: '' });
  // The kept place's name, once Flock's server has given one.
  const [placeName, setPlaceName] = useState('');
  const kept = useMemo(keptPlace, []);
  // Minted at a plan's first send and held until that plan comes back, here and for the tab, so
  // a send repeated after a lost reply is answered with the plan the first one made.
  const guestTokenRef = useRef(null);
  // The plan the held identity went out with, and the last plan made with the link it came back with.
  const sentAsRef = useRef(null);
  const madeRef = useRef(null);
  const titleRef = useRef(null);
  const whereRef = useRef(null);
  const otherRefs = useRef({});
  const nextOtherId = useRef(Math.max(1, filled.places.length));
  const addPlaceRef = useRef(null);
  // What takes the focus once a box has been added or removed: a box's id, or 'add'.
  const focusNext = useRef(null);
  const nameRef = useRef(null);
  const copyRef = useRef(null);
  // Back from the guest page: the button works again, and opens the same plan until the form changes.
  useRestoredPage(() => setBusy(false));

  useEffect(() => {
    document.title = HEAD.title;
    const meta = document.querySelector('meta[name="description"]');
    if (!meta) return undefined;
    const before = meta.getAttribute('content');
    meta.setAttribute('content', HEAD.description);
    return () => { meta.setAttribute('content', before); };
  }, []);

  useEffect(() => {
    if (!kept) return undefined;
    const controller = new AbortController();
    let timer = null;
    const askName = ([wait, ...later]) => publicVenue(kept.placeId, controller.signal).then((venue) => {
      if (controller.signal.aborted) return;
      // A plan already sent stays the plan it was, so a second send of it finds the first.
      if (!venue || sentAsRef.current || madeRef.current) {
        if (wait) timer = setTimeout(askName, wait, later);
        return;
      }
      setPlaceName(venue.name);
      setWhere((typed) => typed || venue.name);
      // The hours of a plan for somewhere else are not this venue's.
      const places = [whereRef.current, ...Object.values(otherRefs.current)].map((box) => (box ? box.value.trim() : '')).filter(Boolean);
      if (places.length > 0 && !places.some((place) => samePlace(place, venue.name))) return;
      const its = (venue.daytime && DAYTIME_HOURS) || (venue.afternoon && AFTERNOON_HOURS) || (venue.dinner && DINNER_HOURS);
      if (!its) return;
      setPlaceHours(its);
      // Never over a day or an hour the person picked, or an hour the link did.
      if (!own.current.when && !filled.hour) setWhen(whenOf(picked.current, titleRef.current ? titleRef.current.value : filled.title, its, clock()));
    });
    askName(NAME_AGAIN_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [kept, filled, clock]);

  // Read again each half minute, so an hour that has just gone by stops showing as tonight's.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setTick((n) => n + 1);
      setWhen((w) => {
        const at = clock();
        const next = settleWhen(w.day, w.hour, hours, at, picked.current.day === dateKeyOf(at));
        return next.day === w.day && next.hour === w.hour ? w : next;
      });
    }, 30000);
    return () => clearInterval(timer);
  }, [hours, clock]);

  const now = clock();
  const hourGone = (label) => hourGoneAt(label, now);
  const tonightLeft = hours.filter((t) => !hourGone(t));
  const todayKey = dateKeyOf(now);
  const lastKey = dateKeyOf(daysOn(now, START_DAYS_AHEAD));
  const eveKey = newYearsEve(now);

  // Tonight is the person's word, so a time that has gone gives way to the next hour still ahead.
  const pickDay = (d) => {
    picked.current.day = d;
    movedFrom.current = '';
    own.current.when = true;
    setDayProblem('');
    setWhen(d === 'Tonight' && hourGone(hour) && tonightLeft.length > 0 ? { day: d, hour: tonightLeft[0] } : settleWhen(d, hour, hours, clock()));
  };
  const pickHour = (t) => {
    picked.current.hour = t;
    own.current.when = true;
    setDayProblem('');
    const from = movedFrom.current || day;
    const next = settleWhen(from, t, hours, clock(), picked.current.day === todayKey);
    movedFrom.current = next.day === 'Tomorrow' && from !== 'Tomorrow' ? from : '';
    setWhen(next);
  };

  // A field that was missing is being filled in, so the line that asked for it goes.
  const filling = (field) => {
    if (bad !== field) return;
    setBad('');
    setProblem('');
  };

  const nameIt = (value) => {
    own.current.title = true;
    setTitle(value);
    filling('title');
    const next = whenOf(picked.current, value, placeHours, now);
    const was = whenOf(picked.current, title, placeHours, now);
    if (next.day !== was.day || next.hour !== was.hour) {
      movedFrom.current = '';
      setWhen(next);
    }
  };

  const at = resolveEventTime(day, hour, now);
  const listFor = LIST_FOR[dateKeyOf(nightOf(at))] || ['/things-to-do', 'Things to do'];

  // What the server is sent for the form as it stands, at a time.
  const planAt = (when) => {
    const places = [];
    for (const typed of [where, ...others.map((o) => o.value)]) {
      const place = typed.trim();
      if (!place) continue;
      // The place id goes only while a box still holds the name it came with.
      const mine = { ...(kept && placeName && samePlace(place, placeName) ? { placeId: kept.placeId } : {}), name: place };
      if (!places.some((p) => samePlace(p.name, place, p.placeId, mine.placeId))) places.push(mine);
    }
    const withId = places.some((p) => p.placeId);
    return {
      withId,
      body: {
        name: name.trim(),
        title: title.trim(),
        eventTime: (elsewhere ? momentThere(when) : when).toISOString(),
        ...(places.length > 0 ? { venue: places[0] } : {}),
        ...(places.length > 1 ? { otherPlaces: places.slice(1) } : {}),
      },
    };
  };

  const forgetIdentity = useCallback(() => {
    guestTokenRef.current = null;
    sentAsRef.current = null;
    holdGuestToken(null);
  }, []);
  // The identity belongs to the plan it went out with, so a change to any field lets go of it.
  const shownAs = JSON.stringify(planAt(at).body);
  useEffect(() => {
    if (sentAsRef.current !== null && sentAsRef.current !== shownAs) forgetIdentity();
  }, [shownAs, forgetIdentity]);

  useEffect(() => {
    const mine = own.current;
    const places = [where, ...others.map((o) => o.value)];
    // A plan that is made is not a draft of the next one.
    if (madeRef.current && madeRef.current.sentAs === shownAs) { keepDraft(null); return; }
    if (!name && !mine.title && !mine.when && !mine.places) return;
    keepDraft({
      name,
      ...(mine.title ? { title } : {}),
      ...(mine.when ? { day, hour } : {}),
      ...(mine.places ? { places } : {}),
      ...(kept ? { venue: kept.id } : {}),
      ...(kept && placeName && places.some((place) => samePlace(place, placeName)) ? { venuePlace: kept.placeId } : {}),
    }, clock());
  }, [name, title, day, hour, where, others, shownAs, kept, placeName, clock]);

  useEffect(() => {
    if (linkHere && copyRef.current) copyRef.current.focus();
  }, [linkHere]);

  const linkUrl = linkHere ? `${window.location.origin}/w/${encodeURIComponent(linkHere)}` : '';
  const copyLink = async () => {
    try {
      await copyText(linkUrl);
      setCopied({ kind: 'note', text: 'Link copied. Paste it in your group chat.' });
    } catch {
      setCopied({ kind: 'problem', text: 'That did not copy. Select the link above and copy it.' });
    }
  };
  const copyOwnLink = async () => {
    try {
      await copyText(hostLinkFor(linkUrl, ownToken));
      setCopied({ kind: 'note', text: 'Copied. Keep this one for yourself: it changes the plan from any phone.' });
    } catch {
      setCopied({ kind: 'problem', text: 'That did not copy. Try it again.' });
    }
  };

  // Enter, or the keyboard's next key, goes on to the next box. Only the last box sends the plan.
  const onward = (next) => (e) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (next.current) next.current.focus();
  };
  // From a place box, that is the place box after it, or the name after the last one.
  const placeAfter = (i) => (others[i] ? { current: otherRefs.current[others[i].id] } : nameRef);

  useEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === null) return;
    const el = target === 'add' ? addPlaceRef.current : otherRefs.current[target];
    if (el) el.focus();
  }, [others]);
  const addPlace = () => {
    const id = nextOtherId.current;
    nextOtherId.current += 1;
    focusNext.current = id;
    setOthers((list) => [...list, { id, value: '' }]);
  };
  const removePlace = (id) => {
    own.current.places = true;
    focusNext.current = 'add';
    setOthers((list) => list.filter((o) => o.id !== id));
  };

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    const plan = title.trim();
    const who = name.trim();
    if (!plan) {
      setBad('title');
      setProblem('Give the plan a name first.');
      if (titleRef.current) titleRef.current.focus();
      return;
    }
    if (!who) {
      setBad('name');
      setProblem('Put your first name in so they know who is asking.');
      if (nameRef.current) nameRef.current.focus();
      return;
    }
    // The time sent is the time the readout shows: both are read off the clock again at the tap.
    const tapped = clock();
    const when = settleWhen(day, hour, hours, tapped, picked.current.day === dateKeyOf(tapped));
    if (when.day !== day || when.hour !== hour) setWhen(when);
    setTick((n) => n + 1);
    const { body, withId } = planAt(resolveEventTime(when.day, when.hour, tapped));
    const sentAs = JSON.stringify(body);

    // The plan this form already made: its link again, and no second plan unless it was called off.
    if (madeRef.current && startedPlanClosed(madeRef.current.link)) madeRef.current = null;
    if (madeRef.current && madeRef.current.sentAs === sentAs) {
      setBusy(true);
      window.location.assign(`/w/${encodeURIComponent(madeRef.current.link)}`);
      return;
    }
    if (sentAsRef.current !== sentAs) guestTokenRef.current = null;
    const guestToken = guestTokenRef.current || heldGuestToken(sentAs) || mintGuestToken();
    if (!guestToken) {
      setBad('');
      setProblem('This browser cannot start a plan here. Try another one.');
      return;
    }
    guestTokenRef.current = guestToken;
    sentAsRef.current = sentAs;
    holdGuestToken(guestToken, sentAs);
    setBad('');
    setProblem('');
    setBusy(true);

    const r = await ask(`${API}/api/guest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, guestToken }),
    });

    if (r.status === 404) {
      setBusy(false);
      setNotOpen(true);
      return;
    }
    const link = typeof r.body.token === 'string' ? r.body.token : '';
    if (r.status >= 200 && r.status < 300 && !r.torn && link.length >= TOKEN_MIN && link.length <= TOKEN_MAX) {
      // The guest page reads this and knows the browser as the host (website/GuestInvite.js).
      const place = r.body.flock && r.body.flock.chosenVenue;
      const marked = writeStore(guestKeyFor(link), {
        guestToken, name: who, status: 'in', host: true, plan: { title: body.title, when: body.eventTime }, ...(place ? { vote: place, place } : {}),
      });
      // The plan has its link, so its identity is done with: a changed form starts another plan.
      forgetIdentity();
      madeRef.current = { sentAs, link };
      keepDraft(null);
      forgetPicks();
      if (withId) forgetPlanPlace(kept.id);
      // With no mark the guest page would take this browser for a stranger, so the link is given here.
      if (!marked) {
        setBusy(false);
        setOwnToken(guestToken);
        setLinkHere(link);
        return;
      }
      // /w/ and not /i/: the iPhone app claims /i/ links, and it cannot answer a plan no account has kept.
      window.location.assign(`/w/${encodeURIComponent(link)}`);
      return;
    }
    setBusy(false);
    // The server will not take this identity again and the next send starts from a new one, so
    // the page says to try again where the server's sentence says to reload.
    if (r.status === 409) {
      forgetIdentity();
      setProblem(TRY_AGAIN);
      return;
    }
    setProblem(r.torn === 'cut'
      ? 'The reply did not arrive in one piece. Try that again.'
      : failureText(r, TRY_AGAIN));
  };

  return (
    <main className="gi gi-start">
      <div className="gi-wrap">
        <p className="gi-brand">
          <a className="gi-mark hit44" href="/">
            <img src="/marks/logo-64.png?v=2" width="24" height="24" alt="" aria-hidden="true" />
            Flock
          </a>
          <span className="gi-brand-line">{HEAD.line}</span>
        </p>
        <YourPlans className="gi-yours" />
        <header className="gi-header">
          <h1>{HEAD.heading}</h1>
        </header>

        {notOpen ? (
          <>
            <p role="status">Starting a plan without an account is not open yet.</p>
            <div className="gi-row">
              <button type="button" className="gi-btn gi-btn-strong" onClick={() => window.location.assign('/signup')}>
                Create your account
              </button>
            </div>
          </>
        ) : linkHere ? (
          <div className="gi-join gi-host" role="region" aria-labelledby="sp-link-h">
            <div className="gi-join-body">
              <h2 id="sp-link-h">Send this link to your group</h2>
              <p className="gi-host-link">{linkUrl.replace(/^https?:\/\//, '')}</p>
              <div className="gi-host-row">
                <button ref={copyRef} type="button" className="gi-join-btn" onClick={copyLink}>Copy link</button>
              </div>
              <p className="gi-msg" role="status">{copied.kind === 'note' ? copied.text : ''}</p>
              <p className="gi-msg gi-msg-bad" role="alert">{copied.kind === 'problem' ? copied.text : ''}</p>
              <p className="gi-join-alt">
                <button type="button" className="gi-join-link hit44" onClick={copyOwnLink}>Copy your own link</button>
              </p>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} noValidate>
            <span className="gi-field">
              <label className="gi-label" htmlFor="sp-title">What is the plan?</label>
              <input
                id="sp-title"
                ref={titleRef}
                className="gi-input"
                type="text"
                value={title}
                onChange={(e) => nameIt(e.target.value)}
                onKeyDown={onward(whereRef)}
                placeholder={daytime ? 'Coffee Saturday' : afternoon ? 'Birthday Saturday' : 'Dinner Friday'}
                autoComplete="off"
                enterKeyHint="next"
                maxLength={TITLE_MAX}
                aria-invalid={bad === 'title' ? 'true' : undefined}
                aria-describedby="sp-problem"
              />
            </span>

            <div className="gi-when" role="group" aria-labelledby="sp-when">
              <div className="gi-label gi-when-head" id="sp-when">
                <span>When</span>
                <span className="gi-when-at">{`${whenLabel(at)}${elsewhere ? ' ET' : ''}`}</span>
              </div>
              <div className="gi-chips">
                {FLOCK_DAY_CHOICES.map((d) => (
                  <ChoiceChip key={d} selected={day === d} disabled={d === 'Tonight' && tonightLeft.length === 0 && hourGone(hour)} onClick={() => pickDay(d)}>{(daytime || afternoon) && d === 'Tonight' ? 'Today' : d}</ChoiceChip>
                ))}
                {eveKey ? <ChoiceChip selected={day === eveKey} onClick={() => pickDay(eveKey)}>New Year&apos;s Eve</ChoiceChip> : null}
                <AnotherDay
                  value={day === eveKey ? '' : day}
                  min={todayKey}
                  max={lastKey}
                  onPick={(v) => pickDay(v === todayKey ? 'Tonight' : v)}
                  onOutside={(v) => setDayProblem(v < todayKey ? 'That day has passed.' : `Pick a day by ${dayLabel(lastKey)}.`)}
                />
              </div>
              <p className="gi-msg gi-msg-bad" aria-live="polite">{dayProblem}</p>
              <div className="gi-chips gi-chips-hours">
                {[...filled.given, hour].reduce((row, one) => hourChoicesWith(row, one), hours).map((t) => (
                  <ChoiceChip key={t} selected={hour === t} disabled={day === 'Tonight' && hourGone(t)} onClick={() => pickHour(t)} style={{ flex: '1 1 auto', padding: '9px 10px' }}>{hourSaid(t)}</ChoiceChip>
                ))}
                <AnotherTime value={hour} onPick={pickHour} style={{ flex: '1 1 auto', fontSize: 'var(--t-label)' }} />
              </div>
            </div>

            <span className="gi-field">
              <span className="gi-label gi-when-head">
                <label htmlFor="sp-where">Where</label>
                {where ? null : <a className="hit44" href={listFor[0]}>{`${listFor[1]} near you`}</a>}
              </span>
              <input
                id="sp-where"
                ref={whereRef}
                className="gi-input"
                type="text"
                value={where}
                onChange={(e) => { own.current.places = true; setWhere(e.target.value); }}
                onKeyDown={(e) => onward(placeAfter(0))(e)}
                placeholder="Optional"
                autoComplete="off"
                enterKeyHint="next"
                maxLength={PLACE_MAX}
              />
            </span>

            {others.map((other, i) => (
              <span className="gi-field" key={other.id}>
                <label className="gi-label" htmlFor={`sp-where-${other.id}`}>{`Place ${i + 2}`}</label>
                <span className="gi-place-row">
                  <input
                    id={`sp-where-${other.id}`}
                    ref={(el) => { if (el) otherRefs.current[other.id] = el; else delete otherRefs.current[other.id]; }}
                    className="gi-input"
                    type="text"
                    value={other.value}
                    onChange={(e) => {
                      const { value } = e.target;
                      own.current.places = true;
                      setOthers((list) => list.map((o) => (o.id === other.id ? { ...o, value } : o)));
                    }}
                    onKeyDown={(e) => onward(placeAfter(i + 1))(e)}
                    placeholder="Optional"
                    autoComplete="off"
                    enterKeyHint="next"
                    maxLength={PLACE_MAX}
                  />
                  <button
                    type="button"
                    className="gi-btn-quiet"
                    aria-label={`Remove place ${i + 2}`}
                    onClick={() => removePlace(other.id)}
                  >
                    Remove
                  </button>
                </span>
              </span>
            ))}
            {others.length < PLACES_MAX - 1 ? (
              <span className="gi-field">
                <button ref={addPlaceRef} type="button" className="gi-btn-quiet" onClick={addPlace}>
                  Add another place
                </button>
              </span>
            ) : null}

            <span className="gi-field">
              <label className="gi-label" htmlFor="sp-name">Your first name</label>
              <input
                id="sp-name"
                ref={nameRef}
                className="gi-input"
                type="text"
                value={name}
                onChange={(e) => { setName(e.target.value); filling('name'); }}
                autoComplete="given-name"
                enterKeyHint="go"
                maxLength={NAME_MAX}
                aria-invalid={bad === 'name' ? 'true' : undefined}
                aria-describedby="sp-problem"
              />
            </span>

            <div className="gi-row">
              <button type="submit" className="gi-btn gi-btn-strong" aria-disabled={busy}>
                {busy ? 'Getting the link' : 'Get the link'}
              </button>
            </div>
            <p className="gi-msg gi-msg-bad" id="sp-problem" role="alert">{problem}</p>
          </form>
        )}

        <footer className="gi-footer">
          <p>
            Flock {DOT} <a href="/">flockcorp.com</a> {DOT} <a href="/privacy" target="_blank" rel="noopener">Privacy</a>{' '}
            {DOT} <a href="/terms" target="_blank" rel="noopener">Terms</a>
          </p>
        </footer>
      </div>
    </main>
  );
}
