/** Opened by the plus at the right of the input bar. */
import React from 'react';
import Icons from '../../ui/Icons';
import { ChatSheet } from './FlockProfileSheet';
import './sheets.css';

/* The visible label IS the accessible name, so there is no aria-label here and the glyph
   stays decorative. */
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
  isDm = false,
  // The name of the thread, used only in the sheet's accessible label so a
  // screen reader user knows which chat they are about to post into.
  chatName,
  DialogBehavior = null,

  onPickPhoto,      // library
  onTakePhoto,      // camera
  onSuggestPlace,   // DM
  onOpenVote,       // flock
  onShareLocation,
  onOnMyWay,        // flock
  onNeedRide,       // flock
  onRequestCash,    // DM
  onSplitBill,      // flock
  onAskBirdie,
  onCheckIn,
  /* Flock and DM both search; only a flock has friends to invite or a pool to put money in. */
  onSearchMessages,
  onInviteFriends,
  onCashPool,
  onVenueVotes,
}) {
  const venueHandler = isDm ? onSuggestPlace : onOpenVote;
  const venueLabel = isDm ? 'Suggest a place' : 'Vote on a venue';
  const venueGlyph = isDm ? Icons.mapPin : Icons.vote;

  const moneyHandler = isDm ? onRequestCash : onSplitBill;
  const moneyLabel = isDm ? 'Request cash' : 'Split the bill';
  const moneyGlyph = isDm ? Icons.dollar : Icons.splitBill;

  // Order is the order of use, not of importance: the two photo actions are what the "+"
  // is opened for most, and Check in is the end of a night.
  const tiles = [
    { key: 'photo', glyph: Icons.image, label: 'Photo', onClick: onPickPhoto },
    { key: 'camera', glyph: Icons.camera, label: 'Take a photo', onClick: onTakePhoto },
    { key: 'venue', glyph: venueGlyph, label: venueLabel, onClick: venueHandler },
    { key: 'location', glyph: Icons.crosshair, label: 'Share location', onClick: onShareLocation },
    { key: 'omw', glyph: Icons.compass, label: 'On my way', onClick: onOnMyWay },
    { key: 'ride', glyph: Icons.users, label: 'Need a ride', onClick: onNeedRide },
    { key: 'money', glyph: moneyGlyph, label: moneyLabel, onClick: moneyHandler },
    /* Two sizes under the bird, and only under the bird. */
    { key: 'birdie', glyph: Icons.birdie, label: 'Ask Birdie', onClick: onAskBirdie, size: 20 },
    { key: 'votes', glyph: Icons.vote, label: 'Venue votes', onClick: onVenueVotes },
    { key: 'pool', glyph: Icons.nestEgg, label: 'Group budget', onClick: onCashPool },
    { key: 'invite', glyph: Icons.userPlus, label: 'Invite friends', onClick: onInviteFriends },
    { key: 'search', glyph: Icons.search, label: 'Search chat', onClick: onSearchMessages },
    { key: 'checkin', glyph: Icons.checkCircle, label: 'Check in', onClick: onCheckIn },
  ].filter((t) => typeof t.onClick === 'function');

  return (
    <ChatSheet
      open={open}
      onClose={onClose}
      label={chatName ? `Send to ${chatName}` : 'Send something'}
      title="Send something"
      DialogBehavior={DialogBehavior}
      // Up to just under the status bar, so a short phone shows every row; past that the
      // tiles scroll under the header (cs-sheet-fit).
      maxHeight="calc(100% - var(--safe-top) - 16px)"
      className="cs-sheet-fit"
      testId="composer-plus-sheet"
    >
      {tiles.length > 0 ? (
        <div className="cs-tiles" data-chat-section="send">
          {tiles.map((t) => (
            <Tile key={t.key} glyph={t.glyph} label={t.label} onClick={t.onClick} size={t.size} />
          ))}
        </div>
      ) : (
        // Reachable only if the integration pass wires no handler at all.
        <p className="cs-empty" data-chat-section="send">
          Nothing can be sent from here yet. Close this and use the message field.
        </p>
      )}
    </ChatSheet>
  );
}
