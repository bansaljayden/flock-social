// The venue vote, as a card in the chat.
import React, { useEffect, useState } from 'react';
import { CardShell } from './SystemRow';
import Icons from '../../ui/Icons';
import VenueDealLine from '../../venue/VenueDealLine';
import { GoogleMapsMark } from '../../ui/GoogleCredit';
import './cards.css';
import { localeDate, localeTime } from '../../../lib/localeFormat';

// The deadline is read once, as a number, and then answered twice: what the
// footer says, and whether the rows still take a vote. Those used to be two
// separate reads, one of them buried inside the formatter, which is how the
// card came to print "Voting closed" over rows that were still live.
const deadlineMs = (iso) => {
  if (!iso) return null;
  const at = typeof iso === 'number' ? iso : Date.parse(iso);
  return Number.isFinite(at) ? at : null;
};

const formatDeadline = (at, nowMs) => {
  if (at === null) return null;
  if (at <= nowMs) return 'Voting closed';
  const d = new Date(at);
  const time = localeTime(d, [], { hour: 'numeric', minute: '2-digit' });
  const sameDay = d.toDateString() === new Date(nowMs).toDateString();
  return sameDay
    ? `Closes ${time}`
    : `Closes ${localeDate(d, [], { weekday: 'short' })} ${time}`;
};

const countOf = (o) => (Number.isFinite(Number(o?.voteCount)) ? Number(o.voteCount) : 0);

export default function PollCard({
  title,
  options,
  votedCount,
  memberCount,
  deadlineAt = null,
  isHost = false,
  lockedName = null,
  onVote,
  onLock,
  onOpen,
}) {
  // A deadline is a moment, not a tick.
  const [, closeTick] = useState(0);
  useEffect(() => {
    const at = deadlineMs(deadlineAt);
    if (at === null) return undefined;
    const ms = at - Date.now();
    if (ms <= 0) return undefined;
    const t = setTimeout(() => closeTick((n) => n + 1), ms);
    return () => clearTimeout(t);
  }, [deadlineAt]);

  const rows = Array.isArray(options) ? options : [];

  // A poll with nothing to vote on is not a poll.
  if (rows.length === 0) return null;

  const locked = typeof lockedName === 'string' && lockedName.length > 0;
  const topCount = rows.reduce((m, o) => Math.max(m, countOf(o)), 0);
  const leaders = topCount > 0 ? rows.filter((o) => countOf(o) === topCount) : [];
  const tied = leaders.length > 1;
  const hasVoted = rows.some((o) => !!o.voted);
  const state = locked ? 'locked' : (tied ? 'tie' : (hasVoted ? 'voted' : 'open'));

  // A figure is a figure only when the parent sent a number.
  const isCount = (v) => typeof v === 'number' && Number.isFinite(v);
  const haveVoted = isCount(votedCount);
  const haveMembers = isCount(memberCount);

  // The bar reads as a share of the vote, so the denominator is the number of people who
  // have voted when we know it and the leading row's count when we do not.
  const denominator = Math.max(haveVoted ? votedCount : 0, topCount, 1);

  const footerCount = (haveVoted && haveMembers)
    ? `${votedCount} of ${memberCount} voted`
    : null;

  // One read of the clock, two answers off it.
  const nowMs = Date.now();
  const closesAt = deadlineMs(deadlineAt);
  const deadline = formatDeadline(closesAt, nowMs);
  const closed = closesAt !== null && closesAt <= nowMs;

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
          {locked ? `Locked: ${lockedName}` : (title || 'Where are we going?')}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {rows.map((o) => {
            const count = countOf(o);
            const pct = Math.max(0, Math.min(100, Math.round((count / denominator) * 100)));
            const isLeader = !locked && topCount > 0 && count === topCount;
            const canVote = !locked && !closed && typeof onVote === 'function';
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
                    // Only a key pressed on the row itself votes. "Lock it in"
                    // is rendered inside this row and its keydown bubbles
                    // here, so without the guard a host reaching for the lock
                    // with the keyboard cast a vote for that option and
                    // onLock was never called. stop() covers the click path
                    // only.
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
                  // The track is the unfilled part of the count bar.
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

                {!locked && tied && isLeader && (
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

        {(footerCount || deadline) && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
            <span aria-live="polite" style={{ fontSize: 'var(--t-meta)', fontWeight: 600, color: 'var(--text-secondary)' }}>
              {footerCount}
            </span>
            <span style={{ fontSize: 'var(--t-meta)', fontWeight: 500, color: 'var(--text-tertiary)' }}>
              {deadline}
            </span>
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
