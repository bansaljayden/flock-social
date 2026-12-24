import React from 'react';
import LinkSheet, { LINK_SHEET_TITLE } from './LinkSheet';
import { SkeletonBar, SkeletonCircle } from './ui/Skeleton';
import { initialOf } from '../lib/initialOf';

const FACE = 64;

export default function FriendCodeSheet({
  DialogBehavior,
  sheet,
  isDark,
  onSend,
  onDone,
  onNotNow,
  onRetry,
}) {
  if (!sheet) return null;
  const { phase, user, status, busy } = sheet;
  const name = (user && user.name) || 'your friend';

  // What the sheet says, and its one button, for each answer.
  let title = '';
  let body = '';
  let primary = null;
  if (phase === 'loading') {
    title = 'Finding your friend';
  } else if (phase === 'missing') {
    title = "That code didn't match anyone";
    body = 'Check the code with whoever sent it.';
    primary = { label: 'Done', run: onDone };
  } else if (phase === 'error') {
    title = "That didn't load";
    body = 'Check your connection and try again.';
    primary = { label: 'Try again', run: onRetry };
  } else if (status === 'incoming') {
    title = `${name} asked to be your friend`;
    primary = { label: busy ? 'Accepting…' : 'Accept', run: onSend };
  } else if (status === 'outgoing') {
    title = `You've already asked ${name}`;
    body = 'Your request is waiting for them.';
    primary = { label: 'Done', run: onDone };
  } else if (status === 'accepted') {
    title = "You're already friends";
    body = `You and ${name} are friends on Flock.`;
    primary = { label: 'Done', run: onDone };
  } else if (status === 'self') {
    title = "That's your own code";
    body = 'Send it to a friend and they can add you.';
    primary = { label: 'Done', run: onDone };
  } else {
    title = `Add ${name}?`;
    primary = { label: busy ? 'Sending…' : 'Send request', run: onSend };
  }

  const showFace = phase === 'ready' && user && status !== 'self';
  // Nothing closes the sheet while its one request is out, so the answer
  // always has somewhere to land.
  const close = busy ? () => {} : onNotNow;

  return (
    <LinkSheet DialogBehavior={DialogBehavior} label="Add a friend" testId="friend-code-sheet" isDark={isDark} onClose={close} primary={primary} busy={Boolean(busy)}>
      {phase === 'loading' ? (
        <div role="status" aria-label="Finding your friend" style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: '26px' }}>
          <SkeletonCircle size={FACE} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <SkeletonBar width="60%" height={16} style={{ marginBottom: '8px' }} />
            <SkeletonBar width="40%" height={12} />
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', marginBottom: body ? '8px' : '18px' }}>
          {showFace && (
            <div aria-hidden="true" data-testid="friend-code-face" style={{ width: `${FACE}px`, height: `${FACE}px`, borderRadius: 'var(--r-pill)', flexShrink: 0, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'var(--face-bg)', color: 'var(--text-primary)', fontSize: 'var(--t-title)', fontWeight: '600' }}>
              {user.profile_image_url
                ? <img src={user.profile_image_url} alt="" style={{ width: `${FACE}px`, height: `${FACE}px`, objectFit: 'cover', display: 'block' }} />
                : initialOf(user.name)}
            </div>
          )}
          <h3 style={{ ...LINK_SHEET_TITLE, flex: 1, minWidth: 0, margin: 0 }}>{title}</h3>
        </div>
      )}
      {body && <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-secondary)', margin: '0 0 18px', lineHeight: 1.5 }}>{body}</p>}
    </LinkSheet>
  );
}
