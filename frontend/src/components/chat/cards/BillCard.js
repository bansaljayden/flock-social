import React from 'react';
import { CardShell, MemberAvatar, formatMoney } from './SystemRow';
import { isEstimateBill, isQuarantinedBill, shellEstimate } from '../../../lib/billShares';
import './cards.css';

/** Counted from `shares`: the server's own three figures are from the first read. `hidden` is
 *  the shares of anyone the reader has blocked. */
export const billTally = (bill) => {
  const shares = Array.isArray(bill?.shares) ? bill.shares : [];
  const visibleSettled = shares.filter((s) => !!s.settled).length;
  const total = Math.max(shares.length, Number(bill?.shareCount) || 0);
  const hidden = total - shares.length;
  const settled = Math.min(total, Math.max(visibleSettled, Number(bill?.settledCount) || 0));
  return {
    settled,
    total,
    all: total > 0 && (hidden === 0 ? visibleSettled === shares.length : !!bill?.fullySettled),
  };
};

// The comparison the route makes.
export const coveredByCredit = (share) => Number(share?.paidAmount) >= Number(share?.amount);

const same = (a, b) => a != null && b != null && String(a) === String(b);

export default function BillCard({
  bill,
  viewerId,
  members,
  estimatedShare = null,
  pendingAction = null,
  onSettle,
  onUndo,
  onCommit,
  onOpen,
  onRemind,
}) {
  if (!bill) return null;

  const shares = Array.isArray(bill.shares) ? bill.shares : [];
  const mine = shares.find((s) => same(s.userId, viewerId)) || null;
  const tally = billTally(bill);
  // `payerless`: nothing on this card pays or settles anyone. `isShell`: nobody posted the bill, so
  // its figures are the budget's. A posted bill whose payer deleted their account is payerless and
  // not a shell.
  const payerless = bill.hasPayer === false;
  const isShell = isEstimateBill(bill);
  const quarantined = isQuarantinedBill(bill);
  const viewerIsPayer = !payerless && same(bill.paidBy?.id, viewerId);
  const roster = members || {};

  const stop = (fn) => (e) => {
    e.stopPropagation();
    if (typeof fn === 'function') fn(e);
  };

  // The control that takes a tapped one's place would otherwise accept a second tap.
  const busy = pendingAction != null;

  // With no share known there is no figure.
  const shellFigure = formatMoney(shellEstimate(bill, viewerId, estimatedShare));
  const billFigure = formatMoney(
    typeof bill.totalWithTip === 'number' ? bill.totalWithTip
      : (typeof bill.totalAmount === 'number' ? bill.totalAmount : null)
  );

  const title = isShell
    ? (shellFigure ? `Estimated share ${shellFigure}` : 'Estimated share')
    : (billFigure ? `Bill ${billFigure}` : 'Bill');

  // The server has no name for a payer who deleted their account.
  const subtitle = quarantined
    ? null
    : isShell
      ? 'Nobody has paid yet'
      : (payerless
        ? 'Paid by someone who has deleted their account'
        : (bill.paidBy?.name ? `Paid by ${bill.paidBy.name}` : 'Paid by a member'));

  const footerLeft = (isShell || quarantined)
    ? null
    : (tally.all
      ? 'All settled up'
      : (tally.total > 0 ? `${tally.settled} of ${tally.total} settled` : null));

  const settleFigure = formatMoney(
    typeof mine?.outstanding === 'number' ? mine.outstanding
      : (typeof mine?.amount === 'number' ? mine.amount : null)
  );

  const actionStyle = {
    minHeight: '44px',
    padding: '0 14px',
    borderRadius: 'var(--r-md)',
    border: 'none',
    background: 'var(--chat-accent)',
    color: 'var(--chat-on-fill)',
    fontSize: 'var(--t-label)',
    fontWeight: 600,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };

  const linkStyle = {
    minHeight: '44px',
    padding: '0 8px',
    border: 'none',
    background: 'transparent',
    color: 'var(--chat-accent)',
    fontSize: 'var(--t-meta)',
    fontWeight: 600,
    textDecoration: 'underline',
    cursor: 'pointer',
  };

  let footerRight = null;

  if (quarantined) {
    // The server refuses a settle, an undo and a commit on this bill.
  } else if (isShell) {
    // No committing to a figure nobody can see.
    if (mine?.committed) {
      footerRight = (
        <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--accent-amber-text)' }}>
          Promised
        </span>
      );
    } else if (shellFigure && typeof onCommit === 'function') {
      footerRight = (
        <button
          type="button"
          className="hit44"
          onClick={stop(onCommit)}
          disabled={busy}
          style={{ ...actionStyle, opacity: busy ? 0.6 : 1 }}
        >
          {pendingAction === 'commit' ? 'Saving' : `Promise to pay ${shellFigure}`}
        </button>
      );
    }
  } else if (viewerIsPayer) {
    const waiting = Math.max(0, tally.total - tally.settled);
    footerRight = waiting > 0
      ? (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--text-secondary)' }}>
            {`Waiting on ${waiting}`}
          </span>
          {typeof onRemind === 'function' && (
            <button
              type="button"
              className="hit44"
              onClick={stop(onRemind)}
              disabled={busy}
              style={{ ...linkStyle, opacity: busy ? 0.6 : 1 }}
            >
              {pendingAction === 'remind' ? 'Reminding' : 'Remind'}
            </button>
          )}
        </span>
      )
      : null;
  } else if (mine?.settled) {
    footerRight = coveredByCredit(mine)
      ? (
        <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--accent-green-text)' }}>
          You&apos;re settled
        </span>
      )
      : (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--accent-green-text)' }}>Paid</span>
          {/* POST /settle refuses a payerless bill, so a payment taken back there could never
              be marked paid again. */}
          {typeof onUndo === 'function' && !payerless && (
            <button
              type="button"
              className="hit44"
              onClick={stop(onUndo)}
              disabled={busy}
              style={{ ...linkStyle, opacity: busy ? 0.6 : 1 }}
            >
              Undo
            </button>
          )}
        </span>
      );
  } else if (mine && typeof onSettle === 'function' && !payerless) {
    const label = settleFigure ? `Settle up ${settleFigure}` : 'Settle up';
    footerRight = (
      <button
        type="button"
        className="hit44"
        onClick={stop(onSettle)}
        disabled={busy}
        style={{ ...actionStyle, opacity: busy ? 0.6 : 1 }}
      >
        {pendingAction === 'settle' ? 'Settling' : label}
      </button>
    );
  }

  return (
    <CardShell
      tone={tally.all ? 'settled' : 'default'}
      onOpen={onOpen}
      ariaLabel={onOpen ? `${title}. Open the bill.` : undefined}
      data-card="bill"
      data-bill-shell={isShell ? 'true' : 'false'}
      data-bill-quarantined={quarantined ? 'true' : 'false'}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div>
          <div style={{ fontSize: 'var(--t-body)', fontWeight: 700, color: 'var(--text-primary)', lineHeight: '20px' }}>
            {title}
          </div>
          {subtitle && (
            <div style={{ fontSize: 'var(--t-label)', fontWeight: 500, color: 'var(--text-secondary)', lineHeight: '18px', marginTop: '2px' }}>
              {subtitle}
            </div>
          )}
        </div>

        {shares.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {shares.map((s) => (
              <MemberAvatar
                key={s.userId}
                name={s.name}
                src={roster[s.userId]?.avatarUrl}
                color={roster[s.userId]?.color}
                size={28}
                badge={s.settled ? 'settled' : (s.committed ? 'committed' : null)}
              />
            ))}
          </div>
        )}

        {/* No count and no action is a card with no footer. */}
        {(footerLeft || footerRight) && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', minHeight: '44px' }}>
            {/* It changes without a touch, so it announces itself. */}
            <span
              aria-live="polite"
              style={{
                fontSize: 'var(--t-meta)',
                fontWeight: 600,
                color: tally.all ? 'var(--accent-green-text)' : 'var(--text-secondary)',
              }}
            >
              {footerLeft}
            </span>
            {footerRight}
          </div>
        )}
      </div>
    </CardShell>
  );
}
