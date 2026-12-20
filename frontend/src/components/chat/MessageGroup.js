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
  const keyAt = (i) => (run.rowKeys ? run.rowKeys[i] : run.messages[i].id);

  if (run.isSystem) {
    return (
      /* The rail on the left only, so a card in a system run is the same box as a card in
         a sender run. */
      <div style={{ padding: '4px 0 8px', paddingLeft: 'var(--chat-content-x)' }}>
        {run.messages.map((m, i) => {
          const node = renderCard ? renderCard(m) : null;
          if (node) return <div key={keyAt(i)}>{node}</div>;
          return (
          <p
            key={keyAt(i)}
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

  /* The receipt sits under the newest own message, which is always last. "Didn't send", with Retry
     and Remove, belongs to the message that failed, which need not be last: fail one offline,
     reconnect, send another, and both are in one run. So every row is asked, and a failed row
     carries its status inside the block. */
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
            padding: '0 16px 0 var(--chat-name-x)',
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
            key={keyAt(i)}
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
