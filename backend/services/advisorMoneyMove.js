// Where this week's money is, in one place.

const roostPlaybook = require('./roostPlaybook');
const { besideCard } = require('./kindForecast');

const LOWEST_NOTE = 'This is the LOWEST projected day in the week ahead: the room with the most seats to sell, which is where this week\'s money move is.';
const LEVEL_NOTE = 'This week projects level: no day sits far enough from the rest to be worth filling on its own, so the money is in each check.';
const HIGHEST_NOTE = 'This is the HIGHEST projected day in the week ahead, given for contrast.';

const scored = (f) => Boolean(f && f.value && Number.isFinite(Number(f.value.peakScore)));

/** The plan's selection from a week of entries (facts and refusals). */
function pickFacts(entries, isRefusal) {
  const list = Array.isArray(entries) ? entries : [];
  const days = list
    .filter((e) => !isRefusal(e) && scored(e))
    .sort((a, z) => Number(a.value.peakScore) - Number(z.value.peakScore));
  if (!days.length) return list;
  const low = days[0];
  const best = Number(days[days.length - 1].value.peakScore);
  const top = days.find((d) => Number(d.value.peakScore) === best && d !== low) || days[days.length - 1];
  const level = roostPlaybook.isLevelWeek({ facts: [low, top] });
  const picked = [{ ...low, note: [low.note, level ? LEVEL_NOTE : LOWEST_NOTE].filter(Boolean).join(' ') }];
  if (top !== low) picked.push({ ...top, note: [top.note, HIGHEST_NOTE].filter(Boolean).join(' ') });
  return picked;
}

/** What the move is worth in the venue's own money, or null without a spend. */
function moneyLine(block, spend) {
  if (!(spend > 0)) return null;
  if (roostPlaybook.isLevelWeek(block)) return roostPlaybook.moneyLine({ money: 'check' }, spend);
  const facts = block && Array.isArray(block.facts) ? block.facts : [];
  const low = facts
    .filter((f) => scored(f) && typeof f.value.weekday === 'string')
    .reduce((a, b) => (!a || Number(b.value.peakScore) < Number(a.value.peakScore) ? b : a), null);
  if (!low) return null;
  const week = spend * 10;
  return `At your ${roostPlaybook.dollars(spend)} a head, every 10 extra covers on ${low.value.weekday} is ${roostPlaybook.dollars(week)} a week, about ${roostPlaybook.dollars(week * 52)} a year.`;
}

/**
 * The move and the money, as lines with their sources: what the chip's template twin ends
 * on and what the email lists under the day.
 */
function extras({ block, venue = null, spend = null, spendAsOf = 'owner-set' }) {
  const tactic = roostPlaybook.moveFor('money_move', block, venue);
  if (!tactic) return { lines: [], sources: [], tactic: null };
  const lines = [{ text: tactic.move, source: { ...roostPlaybook.PLAYBOOK_SOURCE } }];
  const money = moneyLine(block, spend);
  if (money) {
    lines.push({ text: money, source: { id: 'intake_typical_spend_per_person', source: 'intake', asOf: spendAsOf } });
  }
  return { lines: lines.map((l) => l.text), sources: lines.map((l) => l.source), tactic: tactic.id };
}

const DIGEST_TITLE = 'This week\'s money move';

/** The Monday email's money move section, or null when the week has nothing to say. */
function digestCard({ weekFacts, ctx, isRefusal, renderLead }) {
  const picked = pickFacts(weekFacts, isRefusal).filter((e) => !isRefusal(e));
  if (!picked.length) return null;
  const lead = renderLead({ intent: 'money_move', facts: picked, refusals: [] });
  if (!lead) return null;
  const p = (ctx && ctx.profile) || {};
  const spendAsOf = p.updated_at ? `owner-set ${String(p.updated_at).slice(0, 10)}` : 'owner-set';
  const { lines, sources } = extras({
    block: { facts: picked },
    venue: roostPlaybook.venueOf(ctx),
    spend: roostPlaybook.spendOf(ctx),
    spendAsOf,
  });
  const facts = [
    { id: 'money_move_day', label: lead, source: picked[0].source, asOf: picked[0].asOf },
    ...lines.map((text, i) => ({ id: `money_move_${i ? 'money' : 'play'}`, label: besideCard(text, picked), source: sources[i].source, asOf: sources[i].asOf })),
  ];
  return { id: 'money_move', title: DIGEST_TITLE, facts, status: 'ok' };
}

module.exports = {
  pickFacts,
  moneyLine,
  extras,
  digestCard,
  DIGEST_TITLE,
  LOWEST_NOTE,
  LEVEL_NOTE,
  HIGHEST_NOTE,
};
