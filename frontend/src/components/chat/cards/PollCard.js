import React from 'react';
import { CardShell } from './CardShell';
import Icons from '../../ui/Icons';
import VenueDealLine from '../../venue/VenueDealLine';
import { GoogleMapsMark } from '../../ui/GoogleCredit';
import './cards.css';

const countOf = (o) => (Number.isFinite(Number(o?.voteCount)) ? Number(o.voteCount) : 0);

export default function PollCard({
  options,
  votedCount,
  memberCount,
  isHost = false,
  lockedName = null,
  closed = false,
  onVote,
  onLock,
  onOpen,
}) {
  const rows = Array.isArray(options) ? options : [];

  if (rows.length === 0) return null;

  const locked = typeof lockedName === 'string' && lockedName.length > 0;
  const topCount = rows.reduce((m, o) => Math.max(m, countOf(o)), 0);
  const leaders = topCount > 0 ? rows.filter((o) => countOf(o) === topCount) : [];
  const tied = leaders.length > 1;
  const hasVoted = rows.some((o) => !!o.voted);
  const state = locked ? 'locked' : (closed ? 'closed' : (tied ? 'tie' : (hasVoted ? 'voted' : 'open')));

  // A figure is a figure only when the parent sent a number.
  const isCount = (v) => typeof v === 'number' && Number.isFinite(v);
  const haveVoted = isCount(votedCount);
  const haveMembers = isCount(memberCount);

  // Out of the people who have voted when we know it, else the leading row's count.
  const denominator = Math.max(haveVoted ? votedCount : 0, topCount, 1);

  const footerCount = (haveVoted && haveMembers)
    ? `${votedCount} of ${memberCount} voted`
    : null;

  const stop = (fn, arg) => (e) => {
    e.stopPropagation();
    if (typeof fn === 'function') fn(arg);
  };

  return (
    <CardShell
      onOpen={onOpen}
      ariaLabel={onOpen ? 'Open the venue vote' : undefined}
      data-card="poll"
      data-poll-state={state}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div
          className="chat-truncate"
          style={{ fontSize: 'var(--t-body)', fontWeight: 700, color: 'var(--text-primary)', lineHeight: '20px' }}
        >
          {locked ? `Locked: ${lockedName}` : (closed ? 'The vote' : 'Where are we going?')}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {rows.map((o) => {
            const count = countOf(o);
            const pct = Math.max(0, Math.min(100, Math.round((count / denominator) * 100)));
            const isLeader = !locked && topCount > 0 && count === topCount;
            const canVote = !locked && typeof onVote === 'function';
            const rating = typeof o.rating === 'number' && Number.isFinite(o.rating) ? o.rating : null;

            return (
              <div
                key={o.id ?? o.name}
                className={`chat-card-row${canVote ? ' chat-card-tappable' : ''}`}
                role={canVote ? 'button' : undefined}
                tabIndex={canVote ? 0 : undefined}
                aria-pressed={canVote ? !!o.voted : undefined}
                onClick={canVote ? stop(onVote, o) : undefined}
                onKeyDown={canVote
                  ? (e) => {
                    // "Lock it in" is inside this row and its keydown bubbles here, so without the
                    // guard the keyboard would cast a vote instead of locking.
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      onVote(o);
                    }
                  }
                  : undefined}
                style={{
                  position: 'relative',
                  overflow: 'hidden',
                  minHeight: '44px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '0 12px',
                  borderRadius: 'var(--r-md)',
                  boxSizing: 'border-box',
                  border: o.voted
                    ? '1.5px solid var(--chat-accent)'
                    : '1px solid var(--chat-card-border)',
                  backgroundColor: 'var(--chat-vote-track)',
                }}
              >
                <span
                  aria-hidden="true"
                  className="chat-poll-bar"
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: `${pct}%`,
                    backgroundColor: 'var(--chat-vote-fill)',
                  }}
                />

                {o.deal ? (
                  <span style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <span
                      className="chat-truncate"
                      style={{ fontSize: 'var(--t-label)', fontWeight: 600, color: 'var(--text-primary)', lineHeight: '18px' }}
                    >
                      {o.name}
                    </span>
                    <VenueDealLine deal={o.deal} iconColor="var(--chat-accent)" style={{ fontSize: 'var(--t-meta)', lineHeight: '16px' }} />
                  </span>
                ) : (
                  <span
                    className="chat-truncate"
                    style={{ position: 'relative', flex: 1, fontSize: 'var(--t-label)', fontWeight: 600, color: 'var(--text-primary)' }}
                  >
                    {o.name}
                  </span>
                )}

                {rating !== null && (
                  <span
                    style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '3px', flexShrink: 0, fontSize: 'var(--t-meta)', fontWeight: 500, color: 'var(--text-secondary)' }}
                  >
                    {Icons.starFilled('var(--accent-amber-text)', 12)}
                    {rating.toFixed(1)}
                  </span>
                )}

                {count > 0 && (
                  <span
                    style={{ position: 'relative', flexShrink: 0, fontSize: 'var(--t-label)', fontWeight: 700, color: o.voted ? 'var(--chat-accent)' : 'var(--text-secondary)' }}
                  >
                    {count}
                  </span>
                )}

                {!locked && !closed && tied && isLeader && (
                  <span
                    style={{ position: 'relative', flexShrink: 0, fontSize: 'var(--t-micro)', fontWeight: 600, color: 'var(--text-secondary)' }}
                  >
                    Tied
                  </span>
                )}

                {!locked && isHost && isLeader && typeof onLock === 'function' && (
                  <button
                    type="button"
                    className="hit44"
                    onClick={stop(onLock, o)}
                    style={{
                      position: 'relative',
                      flexShrink: 0,
                      padding: '5px 10px',
                      borderRadius: 'var(--r-sm)',
                      border: 'none',
                      background: 'var(--btn-primary-bg)',
                      color: 'var(--btn-primary-fg)',
                      fontSize: 'var(--t-meta)',
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Lock it in
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {footerCount && (
          <div aria-live="polite" style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--text-secondary)' }}>
            {footerCount}
          </div>
        )}

        {rows.some((o) => o.placeId) && (
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <GoogleMapsMark />
          </div>
        )}
      </div>
    </CardShell>
  );
}
