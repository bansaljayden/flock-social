import React from 'react';
import MessageRow from './MessageRow';
import './chat.css';

/** The name once, the coloured bar down the whole run, and the rows. */
function MessageGroup({
  run,
  colour = 'var(--chat-name-fallback)',
  showName = true,
  myId = null,
  renderCard,
  renderStatus,
  onLongPress,
  onSwipeReply,
  onOpenImage,
  onQuoteTap,
  onReactionTap,
}) {
  if (!run || !Array.isArray(run.messages) || run.messages.length === 0) return null;

  if (run.isSystem) {
    return (
      /* The rail on the left only, so a card in a system run is the same box as a card in
         a sender run. */
      <div style={{ padding: '4px 0 8px', paddingLeft: 'var(--chat-content-x)' }}>
        {run.messages.map((m) => {
          const node = renderCard ? renderCard(m) : null;
          if (node) return <div key={m.id}>{node}</div>;
          return (
          <p
            key={m.id}
            style={{
              margin: 0,
              /* The rail is on the wrapper, so pull back off it to stay
                 optically centred in the column. */
              marginLeft: 'calc(-1 * var(--chat-content-x))',
              paddingInline: 'var(--chat-content-x)',
              textAlign: 'center',
              fontSize: 'var(--chat-notice-size)',
              lineHeight: 'var(--chat-notice-line)',
              fontWeight: 600,
              letterSpacing: '0.7px',
              textTransform: 'uppercase',
              color: 'var(--chat-notice)',
            }}
          >
            {m.text}
          </p>
          );
        })}
      </div>
    );
  }

  const last = run.messages.length - 1;

  /*
     A failed send is not a receipt, and it is why the other rows are asked as well.

     A FAILED SEND IS NOT A RECEIPT, and it is why the other rows are asked as
     well. The receipt does sit under the newest own message, which is always
     last. "Didn't send", with its Retry and Remove, sits under the message
     that did not send, and that one need not be last: send while offline so it
     fails, reconnect, send again, and both rows are yours on the same day, so
     they are one run with the failed one in the middle. Asking about the last
     row only would leave it dimmed with no way to retry it and no way to drop
     it. Those rows carry their status inside the block, pulled back to the
     name's x 22 by the negative inset below, so it lines up with the run's own
     status word underneath. */
  const statusNode = renderStatus ? renderStatus(run.messages[last]) : null;

  const rowStatus = (m) => {
    const node = renderStatus ? renderStatus(m) : null;
    if (!node) return null;
    return <div style={{ marginLeft: 'calc(-1 * var(--chat-content-x))' }}>{node}</div>;
  };

  return (
    <div
      data-run-sender={run.senderId == null ? '' : String(run.senderId)}
      style={{ marginBottom: 'calc(var(--chat-run-gap) - var(--chat-reaction-overlap))' }}
    >
      {showName && (
        <div
          style={{
            paddingLeft: 'var(--chat-name-x)',
            marginBottom: '4.4px',
            fontSize: 'var(--chat-name-size)',
            lineHeight: 'var(--chat-name-line)',
            fontWeight: 600,
            letterSpacing: 'var(--chat-name-track)',
            color: colour,
          }}
        >
          {run.senderName}
        </div>
      )}

      <div style={{ position: 'relative', paddingLeft: 'var(--chat-content-x)' }}>
        {/* The bar. Decorative: the name above it already says whose run this
            is, so a screen reader hearing "line" here would be noise. */}
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            left: 'var(--chat-bar-x)',
            top: '-0.5px',
            bottom: 'calc(var(--chat-reaction-overlap) + 1px)',
            width: 'var(--chat-bar-w)',
            borderRadius: '1px',
            background: colour,
          }}
        />
        {run.messages.map((m, i) => (
          <MessageRow
            key={m.id}
            message={m}
            isMine={!!run.isMine}
            colour={colour}
            myId={myId}
            renderCard={renderCard}
            onLongPress={onLongPress}
            onSwipeReply={onSwipeReply}
            onOpenImage={onOpenImage}
            onQuoteTap={onQuoteTap}
            onReactionTap={onReactionTap}
            status={i === last ? null : rowStatus(m)}
            gapBelow={i === last ? '0px' : 'var(--chat-row-gap)'}
          />
        ))}
      </div>
      {statusNode}
    </div>
  );
}

/* Memoised because the screen above this one re-renders on every socket event it holds
   state for, and one person typing fires several of them. */
export default React.memo(MessageGroup);
