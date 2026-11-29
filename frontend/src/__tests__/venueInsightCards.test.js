/**
 * ROOST, THE ADVISOR'S T0 SURFACE — VenueInsightCards.js
 *
 * Fixtures mirror what routes/advisor.js actually serves (verified against
 * services/advisorFacts.js 2026-08-19): facts are { id, value, source, asOf,
 * label, note? }, refusals are { id, status: 'refused', reason,
 * whatWouldUnlock } living INSIDE the facts array, and the envelope is
 * { available, cards, generatedAt }.
 *
 * What this suite pins:
 *   1. NOTHING INVENTED. Labels print verbatim; every fact row carries its
 *      source in plain words and its date; non-date asOf strings (the frozen
 *      corpus line, "owner-set ...") render verbatim rather than being
 *      squeezed through Date.parse into a precision they do not have.
 *   2. REFUSAL IS A FIRST-CLASS STATE with no upsell and no button.
 *   3. The week scrubber, the daypart-aware lead card, and the optimistic
 *      slider reflection actually respond to input.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test venueInsightCards --watchAll=false
 */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, waitFor, within } = require('@testing-library/react');

const VenueInsightCards = require('../components/VenueInsightCards').default;
const SRC = fs.readFileSync(path.resolve(__dirname, '..', 'components', 'VenueInsightCards.js'), 'utf8');

// A fixed clock: Aug 19 2026, 9:00 PM local. Every fixture date hangs off it.
const NOW = new Date(2026, 7, 19, 21, 0, 0);
const MORNING = new Date(2026, 7, 19, 7, 30, 0);
const NOON = new Date(2026, 7, 19, 12, 0, 0);

const D = (n) => `2026-08-${String(n).padStart(2, '0')}`;
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const wd = (n) => WD[new Date(2026, 7, n).getDay()];

const peakFact = (n, hour, score) => ({
  id: `peak_${D(n)}`,
  value: { date: D(n), weekday: wd(n), peakHour: hour, peakScore: score },
  source: 'model_holdout',
  asOf: '2026-08-19T20:00:00Z',
  predictionMethod: 'ml',
  label: `${wd(n)} projects busiest around ${hour - 12} PM, at ${score} on our 0 to 100 index. This is an estimate, not a promise of foot traffic.`,
});

const PAYLOAD = {
  available: true,
  generatedAt: '2026-08-19T20:00:00Z',
  cards: [
    {
      id: 'week_ahead',
      title: 'Week ahead',
      status: 'ok',
      facts: [
        peakFact(19, 21, 64),
        peakFact(20, 22, 41),
        {
          id: `refuse_peak_${D(21)}`,
          status: 'refused',
          reason: `${wd(21)} was scored by category rules, not by the model, so the number would be the same for every venue like yours. We do not present that as your forecast.`,
          whatWouldUnlock: 'A model scored evening for this venue. The baseline curve exists, so this is usually transient.',
        },
        peakFact(22, 22, 78),
        peakFact(23, 20, 52),
        peakFact(24, 20, 33),
        peakFact(25, 21, 45),
      ],
    },
    {
      id: 'around_you',
      title: 'Around you this week',
      status: 'ok',
      facts: [
        {
          id: `event_${D(19)}`,
          value: { date: D(19), weekday: wd(19), name: 'Stadium show', distanceKm: 0.4 },
          source: 'events',
          asOf: '2026-08-19T20:00:00Z',
          note: 'A ticketed listing near you. Whether an event night feeds your room or drains it is not something we can measure yet.',
          label: `${wd(19)}: a listed event about 0.4 km away, Stadium show.`,
        },
        {
          id: `weather_${D(21)}`,
          value: { date: D(21), weekday: wd(21), conditions: 'light rain', middayTempF: 74 },
          source: 'weather',
          asOf: '2026-08-19T20:00:00Z',
          label: `${wd(21)} ${D(21)}: light rain, around 74 F midday.`,
        },
      ],
    },
    {
      id: 'listing_read_back',
      title: 'Your listing, read back',
      status: 'ok',
      facts: [
        {
          id: 'intake_kitchen_last_order',
          value: '21:00',
          source: 'intake',
          asOf: 'owner-set 2026-08-18',
          label: 'You told us the kitchen takes last orders at 21:00.',
        },
        {
          id: 'google_baseline_busy_nights',
          value: { nights: ['Friday', 'Saturday'] },
          source: 'google_baseline',
          asOf: '2026-05-18 (corpus frozen, collected spring 2026)',
          label: "Your Google profile's strongest evenings in the spring 2026 corpus: Friday, Saturday.",
        },
        {
          id: 'prompt_capacity',
          status: 'refused',
          reason: 'You have not told us your capacity.',
          whatWouldUnlock: 'Add it in venue settings and the 0 to 100 index turns into people.',
        },
      ],
    },
    {
      id: 'readings_vs_estimates',
      title: 'What you said vs what we estimated',
      status: 'ok',
      facts: [
        {
          id: `owner_reading_${D(18)}`,
          value: { date: D(18), peakReading: 70, readings: 2 },
          source: 'owner_report',
          asOf: D(18),
          label: `Your highest reading on ${D(18)} was 70, from 2 readings. Your own numbers, read back.`,
        },
        {
          id: 'refuse_no_served_predictions',
          status: 'refused',
          reason: 'Flock has not served predictions for your venue in the last 7 days.',
          whatWouldUnlock: 'Users looking at your venue. Serves are logged the moment they happen.',
        },
      ],
    },
  ],
};

const ok = () => Promise.resolve(PAYLOAD);
const mount = (props = {}) => render(React.createElement(VenueInsightCards, { fetchCards: ok, now: NOW, ...props }));

beforeEach(() => {
  window.localStorage.clear();
});

// The source and date line and the note under each fact went with the
// dashboard's fine print (2026-11-28). The server's label is printed verbatim
// and carries its own qualifier ("This is an estimate", "you told us").
describe('Roost: served facts render verbatim, with nothing printed under them', () => {
  test('labels come through untouched, and no source, date or note line follows them', async () => {
    mount();
    expect(await screen.findByText('Roost')).toBeInTheDocument();
    expect(screen.getByText('You told us the kitchen takes last orders at 21:00.')).toBeInTheDocument();
    expect(screen.queryByText('you told us, owner-set 2026-08-18.')).toBeNull();
    expect(screen.queryByText(/corpus frozen/)).toBeNull();
    expect(screen.queryByText(/our estimate, as of/)).toBeNull();
    expect(screen.queryByText(/Whether an event night feeds your room or drains it/)).toBeNull();
    expect(screen.queryByText(/every line names its source/)).toBeNull();
  });

  test('refusals show the reason and the path, with no upsell and no button', async () => {
    mount();
    expect(await screen.findByText('You have not told us your capacity.')).toBeInTheDocument();
    expect(screen.getByText(/Add it in venue settings/)).toBeInTheDocument();
    expect(screen.getByText(/Flock has not served predictions/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/upgrade/i);
    // The only buttons on a served screen are the day chips. None of them
    // sells anything.
    for (const b of document.querySelectorAll('button')) {
      expect(b.textContent).not.toMatch(/upgrade|plan|pro|premium/i);
    }
  });
});

describe('Roost: the week scrubber', () => {
  test('renders a chip per day, defaults to today, and swaps the panel on tap', async () => {
    mount();
    await screen.findByText('Week ahead');
    const group = screen.getByRole('group', { name: 'Pick a day' });
    const chips = within(group).getAllByRole('button');
    expect(chips.length).toBe(7);

    // Today is selected by default and today's forecast shows.
    const pressed = chips.filter((c) => c.getAttribute('aria-pressed') === 'true');
    expect(pressed.length).toBe(1);
    expect(pressed[0].textContent).toContain('19');
    expect(screen.getAllByText(peakFact(19, 21, 64).label).length).toBeGreaterThan(0);
    // Other days' forecasts are not on screen yet.
    expect(screen.queryByText(peakFact(23, 20, 52).label)).toBeNull();

    // Tap the 23rd: its forecast appears, today's leaves the scrubber panel.
    fireEvent.click(chips.find((c) => c.textContent.includes('23')));
    expect(screen.getByText(peakFact(23, 20, 52).label)).toBeInTheDocument();
    const nowPressed = within(group).getAllByRole('button').filter((c) => c.getAttribute('aria-pressed') === 'true');
    expect(nowPressed.length).toBe(1);
    expect(nowPressed[0].textContent).toContain('23');
  });

  test('a refused day is selectable and shows the refusal as its content', async () => {
    mount();
    await screen.findByText('Week ahead');
    const group = screen.getByRole('group', { name: 'Pick a day' });
    const chip21 = within(group).getAllByRole('button').find((c) => c.textContent.includes('21'));
    // The scrubber owns dated context now, so Friday's weather is nowhere on
    // screen until Friday is the selected day.
    expect(screen.queryByText(/light rain, around 74 F midday/)).toBeNull();
    fireEvent.click(chip21);
    // The refusal is the day's honest content.
    expect(screen.getByText(/scored by category rules/)).toBeInTheDocument();
    // And that day's known context joins it, once.
    expect(screen.getAllByText(/light rain, around 74 F midday/).length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// A VENUE WITH NO CROWD HISTORY OF ITS OWN (2026-11-03). Its Week ahead card
// holds the dashboard's Week Ahead (backend routes/advisor.js GET /cards):
// six days from tomorrow, each a category_pattern fact whose label says it is
// Flock's forecast for places like this one. The card used to refuse under the
// dashboard card's numbers.
//
// SAID ONCE (2026-11-04). Each day said it three times: its label, a note
// under it, and the sources line. The note is gone (backend
// advisorFacts.projectionFacts), and since 2026-11-28 the sources line and
// every note under a fact are too: the label says it, once, where the owner
// reads first.
// ---------------------------------------------------------------------------
describe('Roost: a no-history venue\'s Week ahead is the dashboard\'s, said whose it is', () => {
  const OLD_NOTE = /This is Flock's forecast for places like this one|not this venue's own forecast/;
  const kindFact = (n, hour, score, extra = {}) => ({
    id: `typical_peak_${D(n)}`,
    value: { date: D(n), weekday: wd(n), peakHour: hour, peakScore: score },
    source: 'category_pattern',
    asOf: '2026-08-19T20:00:00Z',
    predictionMethod: 'rule_engine_no_baseline',
    unit: '0-100 index',
    label: `${wd(n)} night projects busiest around ${hour > 12 ? `${hour - 12} PM` : `${hour} AM`}, at ${score} on our 0 to 100 index, in Flock's forecast for places like yours.`,
    ...extra,
  });
  // The 21st's peak is at 1 AM, early on the 22nd: the one day with a note.
  const NIGHT_NOTE = `This peak is in the small hours, early on ${wd(22)}. It belongs to ${wd(21)} night.`;
  const KIND_WEEK = [
    kindFact(20, 21, 64), kindFact(21, 1, 74, { value: { date: D(21), weekday: wd(21), peakHour: 1, peakScore: 74, afterMidnight: true }, note: NIGHT_NOTE }),
    kindFact(22, 22, 74), kindFact(23, 20, 45), kindFact(24, 21, 48), kindFact(25, 21, 48),
  ];
  const kindPayload = () => Promise.resolve({
    available: true,
    generatedAt: '2026-08-19T20:00:00Z',
    cards: [{ id: 'week_ahead', title: 'Week ahead', status: 'ok', facts: KIND_WEEK }],
  });
  // How many times the Week ahead card says whose forecast it is.
  const saidOnCard = () => (screen.getByText('Week ahead').parentElement.textContent.match(/forecast for places like yours/g) || []).length;

  test('the scrubber opens on the card\'s first day, and each day says whose forecast it is once, in its label', async () => {
    mount({ fetchCards: kindPayload });
    await screen.findByText('Week ahead');
    const group = screen.getByRole('group', { name: 'Pick a day' });
    const chips = within(group).getAllByRole('button');
    expect(chips.length).toBe(6);
    // Today is not on the card, so the first day it holds is selected.
    const pressed = chips.filter((c) => c.getAttribute('aria-pressed') === 'true');
    expect(pressed.length).toBe(1);
    expect(pressed[0].textContent).toContain('20');
    expect(screen.getByText(KIND_WEEK[0].label)).toBeInTheDocument();
    // The label, and nothing a second time.
    expect(saidOnCard()).toBe(1);
    // Any other day reads the same way, every number still on it.
    fireEvent.click(chips.find((c) => c.textContent.includes('23')));
    expect(screen.getByText(KIND_WEEK[3].label)).toBeInTheDocument();
    expect(screen.getByText(KIND_WEEK[3].label).textContent).toMatch(/around 8 PM, at 45 on our 0 to 100 index/);
    expect(saidOnCard()).toBe(1);
    // A small-hours peak's label names its night ("night projects busiest
    // around 1 AM"); the note under it went with the rest.
    fireEvent.click(chips.find((c) => c.textContent.includes('21')));
    expect(screen.getByText(KIND_WEEK[1].label).textContent).toMatch(/ night projects busiest around 1 AM/);
    expect(screen.queryByText(NIGHT_NOTE)).toBeNull();
    expect(saidOnCard()).toBe(1);
    // The note that said it a third time is nowhere, the key never reaches
    // the screen, and nothing calls it the venue's own.
    expect(document.body.textContent).not.toMatch(OLD_NOTE);
    expect(document.body.textContent).not.toMatch(/category[ _]pattern/i);
    expect(document.body.textContent).not.toMatch(/our estimate/);
  });
});

// ---------------------------------------------------------------------------
// ONE FACT, ONE PLACE ON THE SCREEN.
//
// Events and weather are dated, and three things used to join them by date at
// once: the lead card, the week scrubber, and the standalone Around-you card
// listing all seven days underneath both. One listed event printed twice on
// one screen, word for word, and the lead card repeated the scrubber's forecast
// sentence on top of that. The scrubber reaches every day the week card holds,
// so it owns the dated lines and nothing below reprints them.
// ---------------------------------------------------------------------------
describe('Roost: nothing prints twice on one screen', () => {
  test("the selected day's event appears once, not once per card", async () => {
    mount();
    await screen.findByText('Week ahead');
    // Today is the lead card's day AND the scrubber's default day.
    expect(screen.getAllByText(/a listed event about 0.4 km away/).length).toBe(1);
    // The forecast sentence for that same day is printed once too: the
    // scrubber leaves those lines to the lead card, and says nothing in their
    // place.
    expect(screen.getAllByText(peakFact(19, 21, 64).label).length).toBe(1);
    expect(screen.queryByText('Shown in the card above.')).toBeNull();
  });

  test('the scrubber fills normally on any day the lead card does not hold', async () => {
    mount();
    await screen.findByText('Week ahead');
    const group = screen.getByRole('group', { name: 'Pick a day' });
    fireEvent.click(within(group).getAllByRole('button').find((c) => c.textContent.includes('23')));
    expect(screen.queryByText('Shown in the card above.')).toBeNull();
    expect(screen.getByText(peakFact(23, 20, 52).label)).toBeInTheDocument();
  });

  test('the standalone Around-you card does not render when the scrubber reaches all of it', async () => {
    mount();
    await screen.findByText('Week ahead');
    expect(screen.queryByText('Around you this week')).toBeNull();
  });

  test('context the scrubber cannot reach still renders under its own title', async () => {
    const street = {
      id: 'intake_anchor_types',
      value: ['stadium_arena'],
      source: 'intake',
      asOf: 'owner-set 2026-08-18',
      label: 'You told us you are next to a stadium or arena.',
    };
    const payload = {
      ...PAYLOAD,
      cards: PAYLOAD.cards.map((c) => (c.id === 'around_you' ? { ...c, facts: [...c.facts, street] } : c)),
    };
    mount({ fetchCards: () => Promise.resolve(payload) });
    expect(await screen.findByText('Around you this week')).toBeInTheDocument();
    expect(screen.getByText(street.label)).toBeInTheDocument();
    // And the dated lines the scrubber owns are still not repeated here.
    expect(screen.queryByText(/light rain, around 74 F midday/)).toBeNull();
  });

  test('with no scrubber to reach them, the dated lines keep their own card', async () => {
    // Fewer than two forecastable days means no day chips, so the Around-you
    // card is the only place these facts can render and it renders them.
    const payload = {
      ...PAYLOAD,
      cards: PAYLOAD.cards.map((c) => (c.id === 'week_ahead' ? { ...c, facts: [peakFact(19, 21, 64)] } : c)),
    };
    mount({ fetchCards: () => Promise.resolve(payload) });
    expect(await screen.findByText('Around you this week')).toBeInTheDocument();
    expect(screen.getByText(/light rain, around 74 F midday/)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// A REFUSAL THAT NAMES A DESTINATION OFFERS THE DOOR TO IT.
//
// Three refusals say the missing value goes in venue settings. The Settings
// tab is in the strip above this screen, which the owner has to already know
// to act on the sentence. The affordance is one plain button, and it exists
// only when the screen mounting this component handed it somewhere to go.
// ---------------------------------------------------------------------------
describe('Roost: the venue-settings affordance', () => {
  test('a card whose refusal names venue settings offers one way to get there', async () => {
    const calls = [];
    mount({ onOpenSettings: () => calls.push(1) });
    fireEvent.click(await screen.findByText('Open venue settings'));
    expect(calls.length).toBe(1);
  });

  test('it appears on the card that asked, and nowhere else', async () => {
    mount({ onOpenSettings: () => {} });
    await screen.findByText('Week ahead');
    // One card carries a settings refusal in this payload, so one door.
    expect(screen.getAllByText('Open venue settings').length).toBe(1);
  });

  test('without a destination the card reads exactly as before', async () => {
    mount();
    await screen.findByText('Week ahead');
    expect(screen.queryByText('Open venue settings')).toBeNull();
  });
});

describe('Roost: the daypart-aware lead card', () => {
  test('an evening with no listed hours leads with Tonight', async () => {
    mount({ now: NOW });
    expect(await screen.findByRole('heading', { name: 'Tonight' })).toBeInTheDocument();
  });

  test('a morning venue open by its listed hours leads with This morning', async () => {
    mount({ now: MORNING, operatingHours: [{ days: 'daily', open: '6am', close: '2pm' }] });
    expect(await screen.findByRole('heading', { name: 'This morning' })).toBeInTheDocument();
  });

  test('midday reads Today', async () => {
    mount({ now: NOON, operatingHours: [{ days: 'daily', open: '6am', close: '2pm' }] });
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();
  });

  test('a venue closed by its own listed hours leads with its next opening', async () => {
    // A lunch spot at 9 PM: closed now, next open tomorrow morning.
    mount({ now: NOW, operatingHours: [{ days: 'Mon-Fri', open: '7am', close: '2 PM' }] });
    // The day it leads with is in the title (the line under it went with the
    // fine print, 2026-11-28).
    expect(await screen.findByRole('heading', { name: `When you open next: ${wd(20)}` })).toBeInTheDocument();
    expect(screen.queryByText(/Closed right now/)).toBeNull();
    // And it leads with that day's outlook, not tonight's.
    expect(screen.getAllByText(peakFact(20, 22, 41).label).length).toBeGreaterThan(0);
  });

  test('unparseable hours make no open or closed claims', async () => {
    mount({ now: NOW, operatingHours: [{ days: 'ask us', open: 'varies', close: 'late' }] });
    expect(await screen.findByRole('heading', { name: 'Tonight' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /When you open next/ })).toBeNull();
    expect(screen.queryByText(/Closed right now/)).toBeNull();
  });
});

describe('Roost: the slider reflects instantly', () => {
  test('a new live reading appears the moment the prop lands', async () => {
    const view = mount({ liveReading: null });
    await screen.findByText('Roost');
    expect(screen.queryByText(/Users currently see/)).toBeNull();

    view.rerender(React.createElement(VenueInsightCards, {
      fetchCards: ok, now: NOW, liveReading: { percent: 62, expiresAt: '2026-08-20T02:30:00Z' },
    }));
    const rows = await screen.findAllByText('Users currently see 62% full, set by you.');
    expect(rows.length).toBeGreaterThan(0);
    // The row says whose number it is itself; the chip under it went with
    // the fine print (2026-11-28).
    expect(screen.queryByText('your reading, showing now.')).toBeNull();
  });
});

// The first-run note on why some cards decline, and its Got it, went with the
// fine print (2026-11-28): each refusal says what is missing in its own words.
describe('Roost: no first-run note', () => {
  test('a payload with refusals draws no explainer and no dismissal', async () => {
    mount();
    expect(await screen.findByText('You have not told us your capacity.')).toBeInTheDocument();
    expect(screen.queryByText(/instead of guessing/)).toBeNull();
    expect(screen.queryByText('Got it')).toBeNull();
  });
});

describe('Roost: envelope and failure states', () => {
  test('an unavailable envelope shows the server reason as a designed answer', async () => {
    mount({ fetchCards: () => Promise.resolve({ available: false, reason: 'No Google listing is linked to this venue yet, so the advisor is off. Write to social@flockcorp.com to link one.', cards: [] }) });
    expect(await screen.findByText(/No Google listing is linked/)).toBeInTheDocument();
  });

  test('a network failure gets a retry that actually retries', async () => {
    let calls = 0;
    const fetchCards = () => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('boom')) : ok();
    };
    mount({ fetchCards });
    fireEvent.click(await screen.findByText('Try again'));
    expect(await screen.findByText('Week ahead')).toBeInTheDocument();
    expect(calls).toBe(2);
  });

  test('a 403 repeats the server tier line instead of guessing', async () => {
    const err = new Error('forbidden');
    err.status = 403;
    err.data = { error: 'The advisor is part of the Pro plan.' };
    mount({ fetchCards: () => Promise.reject(err) });
    expect(await screen.findByText('The advisor is part of the Pro plan.')).toBeInTheDocument();
  });

  test('an empty cards array renders nothing rather than an apology', async () => {
    const { container } = mount({ fetchCards: () => Promise.resolve({ available: true, cards: [] }) });
    await waitFor(() => expect(container.firstChild).toBeNull());
  });

  test('no fetchCards means no render at all', () => {
    const { container } = render(React.createElement(VenueInsightCards, {}));
    expect(container.firstChild).toBeNull();
  });

  test('a locked card names its plan quietly, without a button', async () => {
    // Roost is the one paid venue plan, so a locked card names Roost, never
    // "Pro" (the consumer plan) and never the retired middle plan.
    const payload = {
      available: true,
      cards: [
        PAYLOAD.cards[0],
        { id: 'around_you', title: 'Around you this week', status: 'locked', facts: [], requiredTier: 'pro', code: 'UPGRADE_REQUIRED' },
      ],
    };
    mount({ fetchCards: () => Promise.resolve(payload) });
    expect(await screen.findByText('Part of Roost.')).toBeInTheDocument();
    expect(screen.queryByText(/Premium|Pro plan/)).toBeNull();
  });
});

describe('Roost: design-standard pins on the source itself', () => {
  test('no em dash anywhere in the file, and no literal en dash either', () => {
    // DESIGN-STANDARD A2/H18. The dash-normalizing regex uses escape sequences so
    // even the character class carries no literal dash.
    expect(SRC).not.toContain(String.fromCharCode(0x2014));
    expect(SRC).not.toContain(String.fromCharCode(0x2013));
  });

  test('the component ships no digits of its own copy', () => {
    // Every number on screen must come from a fact object or a prop. JSX
    // text segments (what can reach the screen outside an expression) may
    // not contain digits.
    const segments = (SRC.match(/>(?:[^<>{}]*)</g) || [])
      .map((s) => s.slice(1, -1))
      // A ">" also ends comparison operators in plain JS, so drop anything
      // that reads as code rather than a text node.
      .filter((s) => s.trim() && !/[;()=&|]/.test(s));
    expect(segments.length).toBeGreaterThan(0);
    for (const s of segments) {
      expect(s).not.toMatch(/\d/);
    }
  });

  test('no invented-benchmark or upsell vocabulary', () => {
    expect(SRC).not.toMatch(/\dx more/i);
    expect(SRC).not.toMatch(/venues like you/i);
    expect(SRC).not.toMatch(/coming soon/i);
    expect(SRC).not.toMatch(/upgrade to (see|unlock)/i);
    expect(SRC).not.toMatch(/unlock deeper/i);
    expect(SRC).not.toMatch(/seamless|effortless/i);
  });

  test('the feature name lives behind one constant', () => {
    expect(SRC).toContain("const FEATURE_NAME = 'Roost';");
    // The word appears once in the constant and nowhere else in copy, so a
    // rename stays a one-line change.
    expect(SRC.match(/'Roost'/g).length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// THE VERDICT LEADS THE STACK.
//
// "How did we just do" is the most asked question in the operator category and
// explicit forecasting is the least asked (Toast prompt telemetry across
// 125,000+ locations, ROOST-OWNER-INPUT.md), so the verdict on yesterday
// renders above the week-ahead forecast rather than falling through to the
// generic tail this file keeps for cards it has never met.
// ---------------------------------------------------------------------------
describe('Roost: the verdict card leads', () => {
  const verdictCard = {
    id: 'last_night_verdict',
    title: 'Yesterday, against your own numbers',
    status: 'ok',
    facts: [{
      id: 'last_day_verdict_2026-08-18',
      value: { verdict: 'below' },
      source: 'arithmetic',
      asOf: D(18),
      label: 'Tuesday came in 39 points below your own Tuesdays (middle 59, across 4 days).',
    }],
  };

  test('it renders before the week ahead, not after every other card', async () => {
    const payload = { ...PAYLOAD, cards: [...PAYLOAD.cards, verdictCard] };
    const { container } = mount({ fetchCards: () => Promise.resolve(payload) });
    await screen.findByText('Yesterday, against your own numbers');
    const text = container.textContent;
    expect(text.indexOf('Yesterday, against your own numbers'))
      .toBeLessThan(text.indexOf('Week ahead'));
  });

  test('with no reading yesterday the refusal is the card, with no button', async () => {
    const refused = {
      id: 'last_night_verdict',
      title: 'Yesterday, against your own numbers',
      status: 'refused',
      facts: [{
        id: 'refuse_no_reading_2026-08-18',
        status: 'refused',
        reason: 'You did not post a reading on Tuesday 2026-08-18, so there is no measurement of your room that day for us to grade.',
        whatWouldUnlock: 'One move of the busy slider at your busiest hour.',
      }],
    };
    const payload = { ...PAYLOAD, cards: [refused] };
    const { container } = mount({ fetchCards: () => Promise.resolve(payload) });
    await screen.findByText('Yesterday, against your own numbers');
    expect(screen.getByText(/One move of the busy slider/)).toBeInTheDocument();
    expect(within(container).queryByRole('button', { name: /upgrade|unlock/i })).toBeNull();
  });
});

// The caption under the strip went with the fine print (2026-11-28). Its one
// qualifier, whether the bars are this venue's or what is typical for its
// category, is in the strip's title, still read off the bars drawn first.
describe('the hourly title comes from the bars drawn, before the current score', () => {
  // With the venue's pattern served (CROWD_SERVE_MODE=curve_offset) the
  // current hour can lack a baseline, so the rule engine answers it and
  // /intelligence carries no model version, while every later bar is the
  // pattern's. The caption used to branch on the model version first.
  const bar = (hour, extra) => ({ hour, score: 40, label: 'Steady', ...extra });
  const patternDay = [
    bar('9 PM', { predictionMethod: 'rule_engine_no_baseline', liveReadings: false }),
    bar('10 PM', { predictionMethod: 'ml', numberSource: 'venue_pattern_live', liveReadings: true }),
    bar('11 PM', { predictionMethod: 'ml', numberSource: 'venue_pattern', liveReadings: false }),
  ];

  test('pattern bars under a rule-engine current hour say only that hour is typical, not every bar', async () => {
    mount({ intel: { model: null, todayHourly: patternDay } });
    expect(await screen.findByText('Today hour by hour (some hours typical for your category)')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Flock rule engine|our estimate from/);
  });

  test('every bar the category\'s is titled so', async () => {
    const typical = [
      bar('9 PM', { predictionMethod: 'ml', numberSource: 'category_typical', liveReadings: false }),
      bar('10 PM', { predictionMethod: 'ml', numberSource: 'category_typical', liveReadings: false }),
    ];
    mount({ intel: { model: '2.6.0-starling', todayHourly: typical } });
    expect(await screen.findByText('Today hour by hour (typical for your category)')).toBeInTheDocument();
  });

  test('with no source on any bar the model version decides (both switches off)', async () => {
    const plain = [bar('9 PM', { predictionMethod: 'ml' }), bar('10 PM', { predictionMethod: 'ml' })];
    const first = mount({ intel: { model: '2.6.0-starling', todayHourly: plain } });
    expect(await screen.findByText('Today hour by hour (projected)')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/2\.6\.0-starling/);
    first.unmount();
    const rules = [bar('9 PM', { predictionMethod: 'rule_engine_no_baseline' }), bar('10 PM', { predictionMethod: 'rule_engine_no_baseline' })];
    mount({ intel: { model: null, todayHourly: rules } });
    expect(await screen.findByText('Today hour by hour (typical for your category)')).toBeInTheDocument();
  });
});
