// The reconciled lines in services/costModel.js (Google Cloud off an invoice, Railway off
// its own estimated bill) are hand-entered.

const pool = require('../config/database');
const { opsAlert } = require('./opsAlert');
const costModel = require('./costModel');
// Accessed through the module object rather than destructured, so a test can stub
// photoStore.photoSpendStatus after this file is loaded and the sweep sees the stub.
const photoStore = require('./photoStore');

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RECONCILED_STALE_DAYS = 35;
const PHOTO_WARN_FRACTION = 0.9;

function costHeartbeatEnabled() {
  // Shares the collection heartbeat's kill switch, because a person turning
  // off "email me about ops" means all of it.
  return String(process.env.HEARTBEAT_DISABLED || '').toLowerCase() !== 'true';
}

// Days since a YYYY-MM-DD string, or null if it cannot be read.
function daysSince(isoDate, now = new Date()) {
  if (typeof isoDate !== 'string') return null;
  const t = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return Math.floor((now.getTime() - t) / 86400000);
}

// The two checks, split out so a test can drive each with plain inputs and no clock or
// database.
function reconciledFinding(reconciled, now = new Date()) {
  const lines = reconciled && Array.isArray(reconciled.lines) ? reconciled.lines : [];
  const stale = [];
  for (const l of lines) {
    const line = l && typeof l === 'object' ? l : {};
    const age = daysSince(line.asOf, now);
    if (age === null || age >= RECONCILED_STALE_DAYS) stale.push({ line, age });
  }
  if (lines.length > 0 && stale.length === 0) return null;

  const named = [];
  if (lines.length === 0) {
    named.push('The reconciled block in services/costModel.js has no lines, so there is no readable date to judge.');
  }
  for (const { line, age } of stale) {
    const name = line.label || line.id || 'unnamed';
    named.push(age === null
      ? `The reconciled ${name} line carries no readable date.`
      : `The reconciled ${name} line was last read ${age} days ago, on ${line.asOf}.`);
    if (line.readFrom) named.push(`  Its next figure comes from ${line.readFrom}.`);
  }
  return {
    key: 'cost_reconciled_stale',
    subject: 'Flock cost panel needs a fresh bill figure',
    lines: [
      ...named,
      '',
      'Read each figure from the place named above, then open the admin',
      'dashboard, Revenue, the Costs tab, and type the amount and the date into',
      'that line on the Reconciled card. The cost panel, this heartbeat and the',
      'DECA financial model all read that entry, so nothing in code needs editing.',
      '',
      `This alert repeats at most once a day while any line is older than ${RECONCILED_STALE_DAYS} days.`,
    ],
  };
}

function photoFinding(status) {
  if (!status || !status.limits) return null;
  const cap = Number(status.limits.fetchesPerMonth);
  const used = Number(status.monthUsed);
  if (!Number.isFinite(cap) || cap <= 0 || !Number.isFinite(used)) return null;
  const fraction = used / cap;
  if (fraction < PHOTO_WARN_FRACTION) return null;
  const pct = Math.round(fraction * 100);
  return {
    key: 'cost_photo_budget',
    subject: fraction >= 1 ? 'Flock photo budget is spent for the month' : 'Flock photo budget is nearly spent',
    lines: [
      `${used} of ${cap} Place Details Photos have been bought this month, ${pct}% of the ceiling.`,
      `That is about $${Number(status.monthUsd || 0).toFixed(2)} of paid photos so far against the $${Number(status.limits.budgetUsdPerMonth || 0).toFixed(2)} a month the budget allows.`,
      '',
      fraction >= 1
        ? 'New venues will show no photo until the 1st. Cached venues are unaffected.'
        : 'When it reaches the ceiling, new venues will show no photo until the 1st. Cached venues are unaffected.',
      'To allow more, raise PHOTO_BUDGET_USD_PER_YEAR on the Railway service. To spend less, lower it.',
      '',
      'This alert repeats at most once a day while the month stays above the warning line.',
    ],
  };
}

async function runCostHeartbeat() {
  try {
    if (!costHeartbeatEnabled()) return;

    const findings = [];
    // The merged block: a dashboard entry wins over the code constant.
    findings.push(reconciledFinding(await costModel.readReconciled(pool)));
    let photo = null;
    try {
      photo = await photoStore.photoSpendStatus();
    } catch (readErr) {
      // A ledger read failing is not a cost finding; it is logged and the
      // reconciled check still runs.
      console.error('[COST-HEARTBEAT] photo spend read failed:', readErr && readErr.message ? readErr.message : readErr);
    }
    findings.push(photoFinding(photo));

    for (const f of findings) {
      if (!f) continue;
      await opsAlert({ key: f.key, subject: f.subject, text: f.lines.join('\n'), tag: '[COST-HEARTBEAT]' });
    }
  } catch (err) {
    // The heartbeat must never take the app down with it.
    console.error('[COST-HEARTBEAT] sweep failed:', err && err.message ? err.message : err);
  }
}

module.exports = {
  runCostHeartbeat,
  costHeartbeatEnabled,
  reconciledFinding,
  photoFinding,
  daysSince,
  SWEEP_INTERVAL_MS,
  RECONCILED_STALE_DAYS,
  PHOTO_WARN_FRACTION,
};
