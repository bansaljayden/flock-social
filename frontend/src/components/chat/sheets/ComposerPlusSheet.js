/** Opened by the plus at the right of the input bar. */
import React, { useEffect } from 'react';
import Icons from '../../ui/Icons';
import './sheets.css';

/** Lower the keyboard for a sheet that is about to rise over it. */
function useKeyboardDismiss(open) {
  useEffect(() => {
    if (!open) return;
    // Blurring a button would steal focus for no reason.
    const active = document.activeElement;
    const tag = active && active.tagName ? active.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || (active && active.isContentEditable)) {
      try { active.blur(); } catch { /* detached */ }
    }
  }, [open]);
}

function Tile({ glyph, label, onClick, size = 22 }) {
  return (
    <button type="button" className="cs-tile" onClick={onClick}>
      <span className="cs-tile-well" aria-hidden="true">{glyph('currentColor', size)}</span>
      <span className="cs-tile-label">{label}</span>
    </button>
  );
}

export default function ComposerPlusSheet({
  open,
  onClose,
  chatName,
  DialogBehavior,
  onPickPhoto,
  onTakePhoto,
  onSuggestPlace,
  onOpenVote,
  onShareLocation,
  onOnMyWay,
  onNeedRide,
  onSplitBill,
  onAskBirdie,
  onSearchMessages,
  onInviteFriends,
  onCashPool,
  onVenueVotes,
}) {
  useKeyboardDismiss(open);
  if (!open) return null;

  // A tile with no handler is not drawn. Order is the order of use: the two photo actions are what the "+" is opened for most.
  const tiles = [
    { key: 'photo', glyph: Icons.image, label: 'Photo', onClick: onPickPhoto },
    { key: 'camera', glyph: Icons.camera, label: 'Take a photo', onClick: onTakePhoto },
    { key: 'suggest', glyph: Icons.mapPin, label: 'Suggest a place', onClick: onSuggestPlace },
    { key: 'vote', glyph: Icons.vote, label: 'Vote on a venue', onClick: onOpenVote },
    { key: 'location', glyph: Icons.crosshair, label: 'Share location', onClick: onShareLocation },
    { key: 'omw', glyph: Icons.compass, label: 'On my way', onClick: onOnMyWay },
    { key: 'ride', glyph: Icons.users, label: 'Need a ride', onClick: onNeedRide },
    { key: 'money', glyph: Icons.splitBill, label: 'Split the bill', onClick: onSplitBill },
    { key: 'birdie', glyph: Icons.birdie, label: 'Ask Birdie', onClick: onAskBirdie, size: 20 },
    { key: 'votes', glyph: Icons.vote, label: 'Venue votes', onClick: onVenueVotes },
    { key: 'pool', glyph: Icons.nestEgg, label: 'Group budget', onClick: onCashPool },
    { key: 'invite', glyph: Icons.userPlus, label: 'Invite friends', onClick: onInviteFriends },
    { key: 'search', glyph: Icons.search, label: 'Search chat', onClick: onSearchMessages },
  ].filter((t) => typeof t.onClick === 'function');

  return (
    <div
      className="cs-backdrop"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="cs-sheet"
        data-testid="composer-plus-sheet"
        tabIndex={-1}
        // Up to just under the status bar, so a short phone shows every row; past that the
        // tiles scroll under the header.
        style={{ maxHeight: 'calc(100% - var(--safe-top) - 16px)' }}
      >
        {/* Inside the sheet: it makes its parent the dialog. */}
        <DialogBehavior onClose={onClose} label={chatName ? `Send to ${chatName}` : 'Send something'} />
        <div className="cs-grabber" aria-hidden="true" />
        <div className="cs-head">
          <div className="cs-head-text">
            <h2 className="cs-title">Send something</h2>
          </div>
          <button
            type="button"
            aria-label="Close"
            className="hit44 cs-close"
            onClick={onClose}
          >
            {Icons.x('currentColor', 18)}
          </button>
        </div>
        <div className="cs-body">
          <div className="cs-tiles" data-chat-section="send">
            {tiles.map((t) => (
              <Tile key={t.key} glyph={t.glyph} label={t.label} onClick={t.onClick} size={t.size} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
