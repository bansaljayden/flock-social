import React, { useEffect, useState } from 'react';
import { getVenueBillingStatus, startVenueCheckout, openVenuePortal } from '../../services/api';
import { isNativeShell } from '../../lib/nativeShell';
import useRestoredPage from '../../hooks/useRestoredPage';

// Manage billing shows while the venue's Stripe subscription is still running (canManage: active,
// trialing, past due or unpaid).

// One read shared by every consumer that mounts while it is in flight: the plans sheet
// mounts two (its price and these buttons), and opening it asks once.
let statusInFlight = null;
function readVenueBillingStatus() {
  if (statusInFlight) return statusInFlight;
  const pending = Promise.resolve(getVenueBillingStatus());
  statusInFlight = pending;
  const settle = () => { if (statusInFlight === pending) statusInFlight = null; };
  pending.then(settle, settle);
  return pending;
}

export function useVenueBillingStatus() {
  const native = isNativeShell();
  const [status, setStatus] = useState(null);
  const [failed, setFailed] = useState(false);
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    if (native) return undefined;
    let live = true;
    readVenueBillingStatus()
      .then((s) => {
        if (!live) return;
        if (s && typeof s === 'object') setStatus(s);
        else setFailed(true);
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [native, visit]);
  useRestoredPage(() => setVisit((n) => n + 1));
  // A later read that fails leaves the answer already held.
  return { native, status, failed: failed && !status };
}

// The same status for a line of dashboard copy, as a render prop, so the
// dashboard itself stays free of state.
export function VenueBillingStatus({ children }) {
  const billing = useVenueBillingStatus();
  return children(billing);
}

// The Roost price the plans sheet prints, from Stripe's own prices: the monthly one when
// it is on sale, otherwise the yearly one.
export function roostPlanPriceLabel(status) {
  if (!status || !status.checkoutAvailable || !Array.isArray(status.plans)) return null;
  const monthly = status.plans.find((p) => p && p.interval === 'month' && p.label);
  if (monthly) return `${monthly.label}/mo`;
  const yearly = status.plans.find((p) => p && p.interval === 'year' && p.label);
  return yearly ? `${yearly.label}/yr` : null;
}

const buttonStyle = (primary) => ({
  width: '100%',
  padding: '8px',
  borderRadius: 'var(--r-sm)',
  border: primary ? 'none' : '1px solid var(--accent-steel)',
  background: primary ? '#2d5a87' : 'var(--bg-card-solid)',
  color: primary ? 'white' : 'var(--accent-steel)',
  fontWeight: '600',
  fontSize: 'var(--t-meta)',
  cursor: 'pointer',
  marginTop: '8px',
});

const noteStyle = { fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '8px 0 0', lineHeight: 1.5, textAlign: 'center' };

function perInterval(plan) {
  return plan.interval === 'year' ? `${plan.label} a year` : `${plan.label} a month`;
}

export function longDate(iso) {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
    : null;
}

// The date a running plan is at, under Manage billing, from Stripe's own dates in the
// status (trialEnd, currentPeriodEnd, cancelAt).
export function runningPlanNote(status) {
  if (!status || !status.subscriptionStatus) return null;
  if (status.cancelAt) {
    const ends = longDate(status.cancelAt);
    return ends ? `Ends on ${ends}. Nothing more is charged.` : null;
  }
  if (status.subscriptionStatus === 'trialing' || status.inNoticeWindow) {
    const first = longDate(status.trialEnd || status.currentPeriodEnd);
    return first ? `First charge on ${first}.` : null;
  }
  if (status.subscriptionStatus === 'active') {
    const renews = longDate(status.currentPeriodEnd);
    return renews ? `Renews on ${renews}.` : null;
  }
  return null;
}

export default function VenueBillingControl({ current = false, fallback = null }) {
  const { native, status, failed } = useVenueBillingStatus();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  useRestoredPage(() => setBusy(null));

  if (native) return current ? null : fallback;
  if (failed) return current ? null : fallback;
  // The current plan's card has no request to keep, so it waits for the answer as before.
  if (!status) {
    if (current) return null;
    return (
      <>
        <p role="status" style={noteStyle}>Checking Roost plans…</p>
        {fallback}
      </>
    );
  }

  const go = async (key, action) => {
    setBusy(key);
    setError(null);
    try {
      const { url } = await action();
      if (url) window.location.assign(url);
      else setBusy(null);
    } catch (err) {
      setError(err?.message || 'Could not reach billing. Try again.');
      setBusy(null);
    }
  };

  if (status.canManage) {
    const note = runningPlanNote(status);
    return (
      <>
        <button className="hit44" disabled={!!busy} onClick={() => go('portal', openVenuePortal)} style={buttonStyle(!current)}>
          {busy === 'portal' ? 'Opening billing…' : 'Manage billing'}
        </button>
        {note && <p style={noteStyle}>{note}</p>}
        {error && <p role="alert" style={noteStyle}>{error}</p>}
      </>
    );
  }

  const windowUntil = status.inNoticeWindow ? longDate(status.freeUntil) : null;
  if (current && !windowUntil) return null;

  if (status.checkoutAvailable && status.plans?.length) {
    if (!status.verified) {
      return (
        <>
          <p style={noteStyle}>Roost can be bought once your venue is verified. Settings has the request.</p>
          {fallback}
        </>
      );
    }
    // Yearly first.
    const plans = [...status.plans].sort((a, b) => (a.interval === 'year' ? -1 : 0) - (b.interval === 'year' ? -1 : 0));
    const trial = status.trialDays > 0;
    return (
      <>
        {windowUntil && (
          <p style={noteStyle}>Your venue keeps everything until {windowUntil}. Subscribe to keep Roost after that; nothing is charged before then.</p>
        )}
        {plans.map((plan, i) => (
          <button
            key={plan.id}
            className="hit44"
            disabled={!!busy}
            onClick={() => go(plan.id, () => startVenueCheckout(plan.id))}
            style={buttonStyle(i === 0)}
          >
            {busy === plan.id
              ? 'Opening checkout…'
              : windowUntil
                ? `Free until ${windowUntil}, then ${perInterval(plan)}`
                : `${trial ? `Try free for ${status.trialDays} days, then` : 'Subscribe,'} ${perInterval(plan)}`}
          </button>
        ))}
        <p style={noteStyle}>
          {trial || windowUntil ? 'Card required. ' : ''}Renews until you cancel{status.taxAdded ? ', plus tax' : ''}. Cancel any time from Manage billing.
        </p>
        {error && <p role="alert" style={noteStyle}>{error}</p>}
      </>
    );
  }

  return fallback;
}
