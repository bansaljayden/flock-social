// The bill, as one card in the chat that updates as people settle.
import React from 'react';
import { CardShell, MemberAvatar, formatMoney } from './SystemRow';
import { isEstimateBill, isQuarantinedBill, shellEstimate } from '../../../lib/billShares';
import './cards.css';

// Kept out of the component so the tests can reason about it and so the
// integration pass can see it is the same rule ChatDetail.js applies today.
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

// Settled by credit rather than by a tap.
const coveredByCredit = (share) => Number(share?.paidAmount) >= Number(share?.amount);

const same = (a, b) => a != null && b != null && String(a) === String(b);

export default function BillCard({
  bill,
  viewerId,
  members,
  estimatedShare = null,
  canPayOnline,
  pendingAction = null,
  error = null,
  onSettle,
  onUndo,
  onCommit,
  onRetry,
  onOpen,
  // The payer's "remind the people who owe me" (POST /api/billing/:id/remind).
  onRemind,
}) {
  if (!bill) return null;

  const shares = Array.isArray(bill.shares) ? bill.shares : [];
  const mine = shares.find((s) => same(s.userId, viewerId)) || null;
  const tally = billTally(bill);
  // Two questions, and answering them as one drew a real bill whose payer
  // deleted their account as an estimate: "~$40" off the budget over a $180
  // dinner, and "Nobody has paid yet" over rows people had paid. `payerless`
  // is whether anybody is recorded as having paid, which decides that nothing
  // on this card pays or settles anyone. `isShell` is whether anybody ever
  // posted the bill, which decides whether its figures are the budget's
  // (lib/billShares.js isEstimateBill). Every shell is payerless; a posted
  // bill whose payer has gone is payerless and is not a shell.
  const payerless = bill.hasPayer === false;
  const isShell = isEstimateBill(bill);
  const quarantined = isQuarantinedBill(bill);
  const viewerIsPayer = !payerless && same(bill.paidBy?.id, viewerId);
  const roster = members || {};

  const stop = (fn) => (e) => {
    e.stopPropagation();
    if (typeof fn === 'function') fn(e);
  };

  // A settle or an undo changes the row on the tap, so the control that takes its place
  // would otherwise accept a second tap the parent is going to ignore.
  const busy = pendingAction != null;

  // ---------------------------------------------------------------- title
  // The shell prints the viewer's estimated share, because that is the only
  // number that means anything before a bill exists. It is the settled budget
  // ceiling the parent holds (`estimatedShare`, the figure POST /ghost-commit
  // answers with) and, failing that, the viewer's own committed row, in that
  // order: a committed row can be older than the number the budget sheet is
  // showing, and the card quoted the old cap beside the new one. Neither
  // present means no figure at all, never a total divided by a member count
  // this response does not carry. lib/billShares.js, shared with the header.
  const shellFigure = formatMoney(shellEstimate(bill, viewerId, estimatedShare));
  const billFigure = formatMoney(
    typeof bill.totalWithTip === 'number' ? bill.totalWithTip
      : (typeof bill.totalAmount === 'number' ? bill.totalAmount : null)
  );

  const title = isShell
    ? (shellFigure ? `Estimated share ${shellFigure}` : 'Estimated share')
    : (billFigure ? `Bill ${billFigure}` : 'Bill');

  // The second line says who paid, and nothing else. A posted bill whose
  // payer deleted their account keeps its title and its figures; what changes
  // is who it is paid by, the one thing the server no longer has a name for.
  const subtitle = quarantined
    ? null
    : isShell
      ? 'Nobody has paid yet'
      : (payerless
        ? 'Paid by someone who has deleted their account'
        : (bill.paidBy?.name ? `Paid by ${bill.paidBy.name}` : 'Paid by a member'));

  // The shell's footer is its action and nothing else.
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
    // No control, whatever the parent hands in. The server refuses a settle,
    // an undo and a commit on this bill, so a button here could only fail.
  } else if (isShell) {
    // Committing to a figure nobody can see is not a thing this card will
    // offer. With a number in hand the chip is the commit; without one there
    // is no control at all.
    if (mine?.committed) {
      footerRight = (
        <span style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--accent-amber-text)' }}>
          Pre-committed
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
          {pendingAction === 'commit' ? 'Committing' : `Commit ${shellFigure}`}
        </button>
      );
    }
  } else if (viewerIsPayer) {
    // The payer does not settle.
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
          {/* Not on a payerless bill. POST /settle refuses one, so a payment
              taken back there could never be marked paid again. */}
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
    // "Mark as paid" is the honest label when the parent has told us there is
    // no payment route to hand off to: the payer has no Venmo, Cash App or
    // Zelle handle on file, so the only thing a tap can do is record it.
    const label = canPayOnline === false
      ? 'Mark as paid'
      : (settleFigure ? `Settle up ${settleFigure}` : 'Settle up');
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

        {/* No count and no action is a card with no footer, not a 44px band of nothing. */}
        {(footerLeft || footerRight) && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', minHeight: '44px' }}>
            {/* The count is the one thing on this card that changes under the
                reader without them touching it, so it announces itself. */}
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

        {/* An error says what happened and offers the way forward. */}
        {error && (
          <div role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <span style={{ fontSize: 'var(--t-meta)', fontWeight: 500, color: 'var(--accent-red-text)' }}>{error}</span>
            {typeof onRetry === 'function' && (
              <button type="button" className="hit44" onClick={stop(onRetry)} style={linkStyle}>
                Try again
              </button>
            )}
          </div>
        )}
      </div>
    </CardShell>
  );
}
