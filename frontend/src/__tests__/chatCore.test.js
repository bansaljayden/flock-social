/** The run grouping, and the components that draw it. */

import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

import {
  groupRows,
  dayKeyOf,
  dayLabelOf,
  isSystemRow,
} from '../components/chat/groupRows';
import MessageGroup from '../components/chat/MessageGroup';
import MessageList from '../components/chat/MessageList';
import MessageRow, { groupReactions, imageOf, aspectOf, timeOf, canQuote } from '../components/chat/MessageRow';
import StatusLine from '../components/chat/StatusLine';
import TypingRow from '../components/chat/TypingRow';
import DayDivider from '../components/chat/DayDivider';

const fs = require('fs');
const path = require('path');

/* Local time strings on purpose. */
const AVA = { id: 2, name: 'Ava' };
const BO = { id: 3, name: 'Bo' };

const row = (over = {}) => ({
  id: over.id || Math.random().toString(36).slice(2),
  sender: 'Ava',
  senderId: AVA.id,
  text: 'hi',
  sentAt: '2026-09-05T20:00:00',
  message_type: 'text',
  reactions: [],
  ...over,
});

const NOW = new Date('2026-09-05T21:30:00');


describe('groupRows: what a run is', () => {
  it('takes nothing and returns nothing', () => {
    expect(groupRows([])).toEqual([]);
    expect(groupRows(undefined)).toEqual([]);
    expect(groupRows(null)).toEqual([]);
    expect(groupRows('not an array')).toEqual([]);
  });

  it('skips holes in the array rather than crashing on them', () => {
    const runs = groupRows([null, row({ id: 'a' }), undefined], { now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0].messages).toHaveLength(1);
  });

  it('one message is one run, and it opens its own day', () => {
    const runs = groupRows([row({ id: 'a' })], { now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0].senderName).toBe('Ava');
    expect(runs[0].senderId).toBe(AVA.id);
    expect(runs[0].isMine).toBe(false);
    expect(runs[0].isSystem).toBe(false);
    expect(runs[0].firstOfDay).toBe(true);
    expect(runs[0].dayLabel).toBe('Today');
    expect(runs[0].messages).toHaveLength(1);
  });

  it('keeps one sender in one run across an hour, because the rule is sender or day and nothing else', () => {
    const runs = groupRows([
      row({ id: 'a', sentAt: '2026-09-05T20:00:00' }),
      row({ id: 'b', sentAt: '2026-09-05T21:00:00' }),
    ], { now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0].messages.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('breaks on a sender change', () => {
    const runs = groupRows([
      row({ id: 'a' }),
      row({ id: 'b', sender: 'Bo', senderId: BO.id }),
      row({ id: 'c' }),
    ], { now: NOW });
    expect(runs.map((r) => r.senderName)).toEqual(['Ava', 'Bo', 'Ava']);
    expect(runs.map((r) => r.messages.length)).toEqual([1, 1, 1]);
  });

  it('breaks a run in half at a day boundary, and labels the second half', () => {
    const runs = groupRows([
      row({ id: 'a', sentAt: '2026-09-04T23:50:00' }),
      row({ id: 'b', sentAt: '2026-09-05T00:10:00' }),
      row({ id: 'c', sentAt: '2026-09-05T00:11:00' }),
    ], { now: NOW });
    expect(runs).toHaveLength(2);
    expect(runs[0].messages.map((m) => m.id)).toEqual(['a']);
    expect(runs[0].dayLabel).toBe('Yesterday');
    expect(runs[1].messages.map((m) => m.id)).toEqual(['b', 'c']);
    expect(runs[1].firstOfDay).toBe(true);
    expect(runs[1].dayLabel).toBe('Today');
  });

  it('a row with no timestamp inherits the day, so a failed send never invents a divider', () => {
    const runs = groupRows([
      row({ id: 'a', sentAt: '2026-09-05T20:00:00' }),
      row({ id: 'b', sentAt: null, failed: true }),
      row({ id: 'c', sentAt: '2026-09-05T20:05:00' }),
    ], { now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0].messages.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('a pending own row stays in the same run as the settled ones around it', () => {
    const runs = groupRows([
      row({ id: 'a', sender: 'You', senderId: 1 }),
      row({ id: 'temp-1', sender: 'You', senderId: null, sentAt: null, pending: true }),
    ], { myId: 1, now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0].isMine).toBe(true);
    expect(runs[0].messages).toHaveLength(2);
  });

  it('keeps the viewer in one run when the server answers with their real name and id', () => {
    /* The settled row comes back as 'Jay' with id 1 and the one still in flight is 'You'
       with no id at all. */
    const runs = groupRows([
      row({ id: 'm1', sender: 'Jay', senderId: 1 }),
      row({ id: 'temp-1', sender: 'You', senderId: null, sentAt: null, pending: true }),
    ], { myId: 1, now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0].isMine).toBe(true);
    expect(runs[0].senderName).toBe('You');
    expect(runs[0].messages.map((m) => m.id)).toEqual(['m1', 'temp-1']);
  });

  it('an unparseable timestamp is treated as no timestamp', () => {
    expect(dayKeyOf('what time is it')).toBeNull();
    expect(dayKeyOf(null)).toBeNull();
    const runs = groupRows([
      row({ id: 'a' }),
      row({ id: 'b', sentAt: 'what time is it' }),
    ], { now: NOW });
    expect(runs).toHaveLength(1);
  });

  it('identifies the viewer by id, and by the You the two mappers already write', () => {
    const byId = groupRows([row({ id: 'a', sender: 'Ava', senderId: 7 })], { myId: 7, now: NOW });
    expect(byId[0].isMine).toBe(true);
    expect(byId[0].senderName).toBe('You');

    const byName = groupRows([row({ id: 'a', sender: 'You', senderId: null })], { now: NOW });
    expect(byName[0].isMine).toBe(true);

    const neither = groupRows([row({ id: 'a' })], { myId: 7, now: NOW });
    expect(neither[0].isMine).toBe(false);
  });

  it('groups on the sender id, so a rename mid thread does not split a run', () => {
    const runs = groupRows([
      row({ id: 'a', sender: 'Ava', senderId: 2 }),
      row({ id: 'b', sender: 'Ava R', senderId: 2 }),
    ], { now: NOW });
    expect(runs).toHaveLength(1);
    expect(runs[0].senderName).toBe('Ava');
  });

  it('falls back to the name when there is no sender id at all', () => {
    const runs = groupRows([
      row({ id: 'a', senderId: null, sender: 'Ava' }),
      row({ id: 'b', senderId: null, sender: 'Bo' }),
    ], { now: NOW });
    expect(runs).toHaveLength(2);
  });

  it('puts system rows in their own run, never under a person name', () => {
    expect(isSystemRow({ message_type: 'system' })).toBe(true);
    expect(isSystemRow({ message_type: 'text' })).toBe(false);
    const runs = groupRows([
      row({ id: 'a' }),
      row({ id: 's1', message_type: 'system', text: 'Maya set the venue: Kome', sender: 'Maya', senderId: 9 }),
      row({ id: 's2', message_type: 'system', text: 'Sam joined', sender: 'Sam', senderId: 8 }),
      row({ id: 'b' }),
    ], { now: NOW });
    expect(runs.map((r) => r.isSystem)).toEqual([false, true, false]);
    expect(runs[1].senderName).toBeNull();
    expect(runs[1].senderId).toBeNull();
    expect(runs[1].isMine).toBe(false);
    expect(runs[1].messages).toHaveLength(2);
  });

  it('speaks the day the way the two screens already do', () => {
    expect(dayLabelOf('2026-09-05T09:00:00', NOW)).toBe('Today');
    expect(dayLabelOf('2026-09-04T09:00:00', NOW)).toBe('Yesterday');
    expect(dayLabelOf('2026-09-02T09:00:00', NOW)).toBe('Wednesday');
    expect(dayLabelOf('2026-08-20T09:00:00', NOW)).toBe(
      new Date('2026-08-20T09:00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
    );
    expect(dayLabelOf(null, NOW)).toBeNull();
  });
});


const RUN_COLOUR = 'rgb(60, 178, 226)';

const runOf = (messages, over = {}) => ({
  key: 'id:2',
  senderId: AVA.id,
  senderName: 'Ava',
  isMine: false,
  isSystem: false,
  firstOfDay: false,
  dayLabel: null,
  messages,
  ...over,
});

describe('MessageGroup: the name once, the bar down the run', () => {
  it('names the sender exactly once for a run of three', () => {
    render(
      <MessageGroup
        run={runOf([row({ id: 'a', text: 'one' }), row({ id: 'b', text: 'two' }), row({ id: 'c', text: 'three' })])}
        colour={RUN_COLOUR}
      />
    );
    expect(screen.getAllByText('Ava')).toHaveLength(1);
    expect(screen.getByText('one')).toBeInTheDocument();
    expect(screen.getByText('two')).toBeInTheDocument();
    expect(screen.getByText('three')).toBeInTheDocument();
  });

  it('draws one bar, in the colour it was handed, and hides it from screen readers', () => {
    const { container } = render(
      <MessageGroup run={runOf([row({ id: 'a' }), row({ id: 'b' })])} colour={RUN_COLOUR} />
    );
    const bars = container.querySelectorAll('span[aria-hidden="true"]');
    expect(bars).toHaveLength(1);
    expect(bars[0].style.background).toContain('rgb(60, 178, 226)');
    expect(bars[0].style.position).toBe('absolute');
  });

  it('never hardcodes a colour: with no colour prop it falls back to a token', () => {
    const { container } = render(<MessageGroup run={runOf([row({ id: 'a' })])} />);
    const bar = container.querySelector('span[aria-hidden="true"]');
    expect(bar.getAttribute('style') || '').not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  it('renders the status under the one row the parent asks for, and nowhere else', () => {
    render(
      <MessageGroup
        run={runOf([row({ id: 'a', text: 'one' }), row({ id: 'b', text: 'two' })])}
        colour={RUN_COLOUR}
        renderStatus={(m) => (m.id === 'b' ? <StatusLine status="delivered" /> : null)}
      />
    );
    expect(screen.getAllByText('Delivered')).toHaveLength(1);
  });

  it('keeps a failed send reachable when it is not the last row of the run', () => {
    /* Send while offline so it fails, reconnect, send again: both rows are yours on the
       same day, so they are one run and the failed one is in the middle. */
    const onRetry = jest.fn();
    render(
      <MessageGroup
        run={runOf(
          [row({ id: 'a', text: 'hey', failed: true }), row({ id: 'b', text: 'you there' })],
          { isMine: true, senderName: 'You' }
        )}
        colour={RUN_COLOUR}
        renderStatus={(m) => {
          if (m.failed) return <StatusLine status="failed" onRetry={onRetry} onRemove={() => {}} />;
          return m.id === 'b' ? <StatusLine status="sent" /> : null;
        }}
      />
    );
    expect(screen.getByText("Didn't send")).toBeInTheDocument();
    expect(screen.getByText('Sent')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Remove this message that did not send')).toBeInTheDocument();
  });

  it('draws a system run centred, with no name and no bar', () => {
    const { container } = render(
      <MessageGroup
        run={runOf(
          [row({ id: 's1', message_type: 'system', text: 'Sam joined' })],
          { isSystem: true, senderName: null, senderId: null }
        )}
        colour={RUN_COLOUR}
      />
    );
    expect(screen.getByText('Sam joined')).toBeInTheDocument();
    expect(screen.queryByText('Ava')).toBeNull();
    expect(container.querySelector('span[aria-hidden="true"]')).toBeNull();
  });

  it('renders nothing for a run with no messages', () => {
    const { container } = render(<MessageGroup run={runOf([])} colour={RUN_COLOUR} />);
    expect(container.firstChild).toBeNull();
  });

  it('hands each row the card the parent renders, and does not draw the card itself', () => {
    render(
      <MessageGroup
        run={runOf([row({ id: 'a', text: null, message_type: 'venue_card', venue_data: { name: 'Kome' } })])}
        colour={RUN_COLOUR}
        renderCard={(m) => (m.message_type === 'venue_card' ? <div>Card for {m.venue_data.name}</div> : null)}
      />
    );
    expect(screen.getByText(/Card for Kome/)).toBeInTheDocument();
  });
});


describe('MessageRow: reactions, photos, quotes', () => {
  it('counts one pill per emoji and tolerates the old bare string shape', () => {
    expect(groupReactions([
      { emoji: '❤️', user_id: 1 },
      { emoji: '❤️', user_id: 2 },
      { emoji: '🔥', user_id: 3 },
    ])).toEqual([
      { emoji: '❤️', count: 2, userIds: [1, 2] },
      { emoji: '🔥', count: 1, userIds: [3] },
    ]);
    expect(groupReactions(['🔥'])).toEqual([{ emoji: '🔥', count: 1, userIds: [] }]);
    expect(groupReactions(null)).toEqual([]);
    expect(groupReactions([{}, null])).toEqual([]);
  });

  it('gives a reaction room under the words, so the pill never hides them', () => {
    // As markup: jsdom throws away a padding written with var().
    const { renderToStaticMarkup } = require('react-dom/server');
    const room = (reactions) => (
      renderToStaticMarkup(<MessageRow message={row({ id: 'a', reactions })} />).match(/padding-bottom:([^;"]+)/) || []
    )[1];
    expect(room([])).toBe('var(--chat-reaction-overlap)');
    expect(room([{ emoji: '🔥', user_id: 4 }])).toBe('calc(var(--chat-reaction-h) - 1px)');
  });

  it('draws the reaction strip at the foot of its row', () => {
    const { container } = render(
      <MessageRow message={row({ id: 'a', reactions: [{ emoji: '🔥', user_id: 4 }] })} />
    );
    const strip = container.querySelector('div[style*="absolute"]');
    expect(strip).toBeTruthy();
    expect(strip.style.position).toBe('absolute');
    expect(strip.style.bottom).toBe('0px');
  });

  it('gives every reaction pill a name that says what it is', () => {
    render(<MessageRow message={row({ id: 'a', reactions: [{ emoji: '🔥', user_id: 4 }] })} />);
    expect(screen.getByLabelText('🔥 1 reaction')).toBeInTheDocument();
  });

  it('gives a pill its own target rather than an overlay that covers the pill beside it', () => {
    /* index.css's `.hit44` lays a 44 WIDE pseudo-element over a button that is about 27
       wide here, sitting 3px from its neighbour, with no pointer-events:none. */
    render(
      <MessageRow
        message={row({
          id: 'a',
          reactions: [{ emoji: '🔥', user_id: 4 }, { emoji: '❤️', user_id: 5 }],
        })}
      />
    );
    for (const label of ['🔥 1 reaction', '❤️ 1 reaction']) {
      const pill = screen.getByLabelText(label);
      expect({ label, hit44: pill.className.includes('hit44') })
        .toEqual({ label, hit44: false });
      expect(pill.style.height).toBe('44px');
    }
  });

  it('reads a photo out of whichever field it arrived in', () => {
    expect(imageOf({ thumb: 'a.jpg', image: 'b.jpg' })).toBe('a.jpg');
    expect(imageOf({ image: 'b.jpg' })).toBe('b.jpg');
    expect(imageOf({ thumb_url: 'c.jpg' })).toBe('c.jpg');
    expect(imageOf({ image_url: 'd.jpg' })).toBe('d.jpg');
    expect(imageOf({})).toBeNull();
    expect(imageOf(null)).toBeNull();
  });

  it('only knows an aspect ratio it was told, and never guesses one', () => {
    expect(aspectOf({ image_width: 3, image_height: 2 })).toBe(1.5);
    expect(aspectOf({ image_aspect: 0.8 })).toBe(0.8);
    expect(aspectOf({ image_width: 0, image_height: 0 })).toBeNull();
    expect(aspectOf({})).toBeNull();
  });

  it('gives a photo an accessible door and does not describe it twice', () => {
    const onOpenImage = jest.fn();
    const { container } = render(
      <MessageRow message={row({ id: 'a', text: null, image: 'x.jpg', sender: 'Ava' })} onOpenImage={onOpenImage} />
    );
    const button = screen.getByLabelText('Open the photo from Ava');
    fireEvent.click(button);
    expect(onOpenImage).toHaveBeenCalledTimes(1);
    // The button carries the name, so the img inside it stays silent.
    expect(container.querySelector('img').getAttribute('alt')).toBe('');
  });

  it('draws the reply quote as plain markup when nothing can jump to it', () => {
    const { container } = render(
      <MessageRow message={row({ id: 'a', reply_to: { id: 'z', sender: 'Bo', text: 'where are we going' } })} />
    );
    expect(screen.queryByLabelText('Replying to Bo')).toBeNull();
    expect(container.querySelector('button')).toBeNull();
    expect(screen.getByText('Bo')).toBeInTheDocument();
    expect(screen.getByText('where are we going')).toBeInTheDocument();
  });

  it('says which reaction is the viewer\'s own, and claims nothing when it cannot tell', () => {
    const { rerender } = render(
      <MessageRow
        message={row({ id: 'a', reactions: [{ emoji: '🔥', user_id: 4 }, { emoji: '❤️', user_id: 7 }] })}
        myId={7}
        onReactionTap={() => {}}
      />
    );
    const theirs = screen.getByLabelText('🔥 1 reaction. Tap to react');
    const yours = screen.getByLabelText('❤️ 1 reaction, including you. Tap to remove your reaction');
    expect(theirs.getAttribute('aria-pressed')).toBe('false');
    expect(yours.getAttribute('aria-pressed')).toBe('true');

    // The old cached shape carries no owners, so there is nothing to press.
    rerender(
      <MessageRow message={row({ id: 'a', reactions: ['🔥'] })} myId={7} onReactionTap={() => {}} />
    );
    expect(screen.getByLabelText('🔥 1 reaction').getAttribute('aria-pressed')).toBeNull();
  });

  it('offers the keyboard a way into the actions a long press opens', () => {
    const onLongPress = jest.fn();
    render(<MessageRow message={row({ id: 'a', sender: 'Ava' })} onLongPress={onLongPress} />);
    fireEvent.click(screen.getByText("Actions for Ava's message"));
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(onLongPress.mock.calls[0][1].source).toBe('keyboard');
  });

  it('draws no actions door when the parent passes no handler', () => {
    render(<MessageRow message={row({ id: 'a', sender: 'Ava' })} />);
    expect(screen.queryByText("Actions for Ava's message")).toBeNull();
  });
});


describe('MessageRow: the time is a tap', () => {
  it('reads the formatted time the mappers already write, and formats the instant when there is none', () => {
    expect(timeOf({ time: '9:41 PM' })).toBe('9:41 PM');
    // Locale is the machine's, so the assertion is that a real instant
    // produces a real string rather than what that string says.
    expect(typeof timeOf({ sentAt: '2026-09-05T20:00:00' })).toBe('string');
    expect(timeOf({ sentAt: 'what time is it' })).toBeNull();
    expect(timeOf({ time: '   ' })).toBeNull();
    expect(timeOf({})).toBeNull();
    expect(timeOf(null)).toBeNull();
  });

  it('toggles the time on a tap and hides it on the next one', () => {
    render(<MessageRow message={row({ id: 'a', text: 'hey', time: '9:41 PM' })} />);
    expect(screen.queryByText('9:41 PM')).toBeNull();
    fireEvent.click(screen.getByText('hey'));
    expect(screen.getByText('9:41 PM')).toBeInTheDocument();
    fireEvent.click(screen.getByText('hey'));
    expect(screen.queryByText('9:41 PM')).toBeNull();
  });

  it('reveals it out of flow, in the space every row already reserves, so nothing else moves', () => {
    render(<MessageRow message={row({ id: 'a', text: 'hey', time: '9:41 PM' })} />);
    fireEvent.click(screen.getByText('hey'));
    const stamp = screen.getByText('9:41 PM');
    expect(stamp.style.position).toBe('absolute');
    expect(stamp.style.bottom).toBe('0px');
  });

  it('reveals only the row that was tapped', () => {
    const runs = groupRows([
      row({ id: 'a', text: 'first', time: '9:41 PM' }),
      row({ id: 'b', text: 'second', time: '9:42 PM' }),
    ], { now: NOW });
    render(<MessageGroup run={runs[0]} colour={RUN_COLOUR} />);
    fireEvent.click(screen.getByText('first'));
    expect(screen.getByText('9:41 PM')).toBeInTheDocument();
    expect(screen.queryByText('9:42 PM')).toBeNull();
  });

  it('offers nothing on a row with no time to show', () => {
    // A failed send has no instant behind it. A tap draws no time rather than
    // an empty slot or a guess.
    const { container } = render(
      <MessageRow message={row({ id: 'temp-1', text: 'hey', time: null, sentAt: null })} />
    );
    fireEvent.click(screen.getByText('hey'));
    expect(container.querySelector('.chat-row-time')).toBeNull();
  });

  it('leaves the space alone on a row that already carries a control', () => {
    /* Retry and Remove live under the message that did not send. The time does
       not fight them for that space, and a tap there belongs to them. */
    const { container } = render(
      <MessageRow
        message={row({ id: 'a', text: 'hey', time: '9:41 PM' })}
        status={<StatusLine status="failed" onRetry={() => {}} onRemove={() => {}} />}
      />
    );
    fireEvent.click(screen.getByText('hey'));
    expect(container.querySelector('.chat-row-time')).toBeNull();
  });

  it('does not open the time behind the menu a long press just asked for', () => {
    jest.useFakeTimers();
    try {
      const onLongPress = jest.fn();
      const { container } = render(
        <MessageRow
          message={row({ id: 'a', text: 'hey', time: '9:41 PM' })}
          onLongPress={onLongPress}
        />
      );
      const node = container.querySelector('.chat-swipe');
      fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
      act(() => { jest.advanceTimersByTime(360); });
      fireEvent.touchEnd(node, { changedTouches: [{ clientX: 10, clientY: 100 }] });
      expect(onLongPress).toHaveBeenCalledTimes(1);
      // The click the browser dispatches on release is spent by the press.
      fireEvent.click(screen.getByText('hey'));
      expect(screen.queryByText('9:41 PM')).toBeNull();

      // And the next real tap still works.
      fireEvent.click(screen.getByText('hey'));
      expect(screen.getByText('9:41 PM')).toBeInTheDocument();
    } finally {
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });
});

describe('MessageRow gestures: 350ms and 48px, reported and not handled', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  const rowNode = (container) => container.querySelector('.chat-swipe');

  it('reports a long press after 350ms and not before', () => {
    const onLongPress = jest.fn();
    const { container } = render(
      <MessageRow message={row({ id: 'a' })} onLongPress={onLongPress} />
    );
    fireEvent.mouseDown(rowNode(container), { clientX: 10, clientY: 10 });
    act(() => { jest.advanceTimersByTime(340); });
    expect(onLongPress).not.toHaveBeenCalled();
    act(() => { jest.advanceTimersByTime(20); });
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(onLongPress.mock.calls[0][0].id).toBe('a');
  });

  it('a press that turns into a scroll is not a long press', () => {
    const onLongPress = jest.fn();
    const { container } = render(
      <MessageRow message={row({ id: 'a' })} onLongPress={onLongPress} />
    );
    const node = rowNode(container);
    fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchMove(node, { touches: [{ clientX: 10, clientY: 160 }] });
    act(() => { jest.advanceTimersByTime(500); });
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('reports a reply on a swipe past 48, and stays quiet under it', () => {
    // A stored row: a reply can only quote an id the server issued (canQuote).
    const onSwipeReply = jest.fn();
    const { container } = render(
      <MessageRow message={row({ id: 41 })} onSwipeReply={onSwipeReply} />
    );
    const node = rowNode(container);

    fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchMove(node, { touches: [{ clientX: 30, clientY: 102 }] });
    fireEvent.touchEnd(node, { changedTouches: [{ clientX: 30, clientY: 102 }] });
    expect(onSwipeReply).not.toHaveBeenCalled();

    fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchMove(node, { touches: [{ clientX: 75, clientY: 104 }] });
    fireEvent.touchEnd(node, { changedTouches: [{ clientX: 75, clientY: 104 }] });
    expect(onSwipeReply).toHaveBeenCalledTimes(1);
    expect(onSwipeReply.mock.calls[0][0].id).toBe(41);
  });

  it('follows the finger without re-rendering on every move', () => {
    /* The row writes its own transform now; the only commits in a whole gesture are the
       drag class going on and off. */
    let commits = 0;
    const { container } = render(
      <React.Profiler id="row" onRender={() => { commits += 1; }}>
        <MessageRow message={row({ id: 41 })} onSwipeReply={jest.fn()} />
      </React.Profiler>
    );
    const node = rowNode(container);
    const before = commits;
    fireEvent.touchStart(node, { touches: [{ clientX: 40, clientY: 100 }] });
    for (let x = 52; x <= 100; x += 6) {
      fireEvent.touchMove(node, { touches: [{ clientX: x, clientY: 101 }] });
    }
    expect(node.style.transform).toMatch(/^translateX\(\d+px\)$/);
    expect(node.style.transition).toBe('none');
    expect(commits - before).toBeLessThanOrEqual(1);
    fireEvent.touchEnd(node, { changedTouches: [{ clientX: 100, clientY: 101 }] });
    expect(node.style.transform).toBe('none');
    expect(node.style.transition).toBe('');
    expect(node.className).not.toMatch(/is-dragging/);
    expect(commits - before).toBeLessThanOrEqual(2);
  });

  it.each([
    ['still sending in a plan', { id: 1700000000001, pending: true }],
    ['failed in a plan', { id: 1700000000002, failed: true }],
    ['still sending in a DM', { id: 'temp-1700000000003-ab12c', pending: true }],
    ['failed in a DM', { id: 'temp-1700000000004-cd34e', failed: true }],
  ])('a bubble %s takes no swipe: its placeholder id can never be quoted', (_label, over) => {
    const onSwipeReply = jest.fn();
    const { container } = render(
      <MessageRow message={row({ sender: 'You', ...over })} onSwipeReply={onSwipeReply} />
    );
    const node = rowNode(container);
    fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchMove(node, { touches: [{ clientX: 90, clientY: 104 }] });
    expect(node.style.transform).toBe('none');
    expect(node.className).not.toMatch(/is-dragging/);
    fireEvent.touchEnd(node, { changedTouches: [{ clientX: 90, clientY: 104 }] });
    expect(onSwipeReply).not.toHaveBeenCalled();
  });

  it('canQuote accepts a stored row and nothing else', () => {
    expect(canQuote({ id: 1 })).toBe(true);
    expect(canQuote({ id: 2147483647 })).toBe(true);
    // A placeholder, a stored id on a row the send has not settled, and junk.
    expect(canQuote({ id: 2147483648 })).toBe(false);
    expect(canQuote({ id: Date.now() })).toBe(false);
    expect(canQuote({ id: 'temp-1-a' })).toBe(false);
    expect(canQuote({ id: '12' })).toBe(false);
    expect(canQuote({ id: 12, pending: true })).toBe(false);
    expect(canQuote({ id: 12, failed: true })).toBe(false);
    expect(canQuote({ id: 0 })).toBe(false);
    expect(canQuote({ id: 1.5 })).toBe(false);
    expect(canQuote(null)).toBe(false);
  });

  it('the same bubble takes the swipe once its echo has settled it', () => {
    const onSwipeReply = jest.fn();
    const { container, rerender } = render(
      <MessageRow message={row({ id: 1700000000005, sender: 'You', pending: true })} onSwipeReply={onSwipeReply} />
    );
    rerender(<MessageRow message={row({ id: 812, sender: 'You', pending: false })} onSwipeReply={onSwipeReply} />);
    const node = rowNode(container);
    fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchMove(node, { touches: [{ clientX: 90, clientY: 104 }] });
    fireEvent.touchEnd(node, { changedTouches: [{ clientX: 90, clientY: 104 }] });
    expect(onSwipeReply).toHaveBeenCalledTimes(1);
    expect(onSwipeReply.mock.calls[0][0].id).toBe(812);
  });

  it('a long press over a photo does not also open the viewer behind the menu', () => {
    const onLongPress = jest.fn();
    const onOpenImage = jest.fn();
    const { container } = render(
      <MessageRow
        message={row({ id: 'a', text: null, image: 'x.jpg', sender: 'Ava' })}
        onLongPress={onLongPress}
        onOpenImage={onOpenImage}
      />
    );
    const node = rowNode(container);
    const photo = screen.getByLabelText('Open the photo from Ava');

    fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
    act(() => { jest.advanceTimersByTime(360); });
    expect(onLongPress).toHaveBeenCalledTimes(1);
    fireEvent.touchEnd(node, { changedTouches: [{ clientX: 10, clientY: 100 }] });
    // The click the browser dispatches on release is spent by the press.
    fireEvent.click(photo);
    expect(onOpenImage).not.toHaveBeenCalled();

    // And the next real tap is not swallowed with it.
    fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchEnd(node, { changedTouches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.click(photo);
    expect(onOpenImage).toHaveBeenCalledTimes(1);
  });

  it('a slow tap on Remove drops the message and does not also open the actions menu', () => {
    const onLongPress = jest.fn();
    const onRemove = jest.fn();
    render(
      <MessageRow
        message={row({ id: 'a', text: 'hey' })}
        onLongPress={onLongPress}
        status={<StatusLine status="failed" onRetry={() => {}} onRemove={onRemove} />}
      />
    );
    const remove = screen.getByLabelText('Remove this message that did not send');
    fireEvent.touchStart(remove, { touches: [{ clientX: 10, clientY: 100 }] });
    act(() => { jest.advanceTimersByTime(500); });
    expect(onLongPress).not.toHaveBeenCalled();
    fireEvent.touchEnd(remove, { changedTouches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.click(remove);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('a drag begun on the failed line does not quote a message that never sent', () => {
    const onSwipeReply = jest.fn();
    render(
      <MessageRow
        message={row({ id: 'a', text: 'hey' })}
        onSwipeReply={onSwipeReply}
        status={<StatusLine status="failed" onRetry={() => {}} onRemove={() => {}} />}
      />
    );
    const line = screen.getByText("Didn't send");
    fireEvent.touchStart(line, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchMove(line, { touches: [{ clientX: 90, clientY: 104 }] });
    fireEvent.touchEnd(line, { changedTouches: [{ clientX: 90, clientY: 104 }] });
    expect(onSwipeReply).not.toHaveBeenCalled();
  });

  it('a vertical drag is a scroll, not a reply, however far right it wanders', () => {
    const onSwipeReply = jest.fn();
    const { container } = render(
      <MessageRow message={row({ id: 'a' })} onSwipeReply={onSwipeReply} />
    );
    const node = rowNode(container);
    fireEvent.touchStart(node, { touches: [{ clientX: 10, clientY: 100 }] });
    fireEvent.touchMove(node, { touches: [{ clientX: 90, clientY: 190 }] });
    fireEvent.touchEnd(node, { changedTouches: [{ clientX: 90, clientY: 190 }] });
    expect(onSwipeReply).not.toHaveBeenCalled();
  });
});


describe('StatusLine: a receipt, or nothing at all', () => {
  it('draws no word for a status the server never sent, and keeps the region it will speak into', () => {
    /* The region is mounted empty on purpose. */
    const { container, rerender } = render(<StatusLine status={undefined} />);
    const region = container.querySelector('[aria-live="polite"]');
    expect(region).toBeTruthy();
    expect(container.textContent).toBe('');

    rerender(<StatusLine status="read-ish" />);
    expect(container.textContent).toBe('');

    rerender(<StatusLine status="delivered" />);
    expect(container.querySelector('[aria-live="polite"]')).toBe(region);
    expect(screen.getByText('Delivered')).toBeInTheDocument();
  });

  it('says the four words it is allowed to say', () => {
    const cases = [['sending', 'Sending'], ['sent', 'Sent'], ['delivered', 'Delivered'], ['opened', 'Opened']];
    for (const [status, word] of cases) {
      const { unmount } = render(<StatusLine status={status} />);
      expect(screen.getByText(word)).toBeInTheDocument();
      unmount();
    }
  });

  it('announces politely, so a receipt does not interrupt', () => {
    const { container } = render(<StatusLine status="delivered" />);
    expect(container.querySelector('[aria-live="polite"]')).toBeTruthy();
  });

  it('counts the readers in a group and expands to their names on tap', () => {
    render(<StatusLine status="opened" openedBy={['Ava', 'Bo', 'Cal']} />);
    const control = screen.getByText('Opened by 3');
    expect(control.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(control);
    expect(screen.getByText('Opened by Ava, Bo and Cal')).toBeInTheDocument();
    expect(screen.getByText('Opened by Ava, Bo and Cal').getAttribute('aria-expanded')).toBe('true');
  });

  it('says the plain word rather than counting zero people', () => {
    render(<StatusLine status="opened" openedBy={[]} />);
    expect(screen.getByText('Opened')).toBeInTheDocument();
    expect(screen.queryByText(/Opened by/)).toBeNull();
  });

  it('a failed send says so in a live region and offers both ways out', () => {
    const onRetry = jest.fn();
    const onRemove = jest.fn();
    render(<StatusLine status="failed" onRetry={onRetry} onRemove={onRemove} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/Didn.t send/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Retry'));
    fireEvent.click(screen.getByLabelText('Remove this message that did not send'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('keeps its place under the message when a send fails and is tried again', () => {
    // React says so when a style shorthand is about to wipe the indent of a kept element.
    const said = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { rerender } = render(<StatusLine status="sending" />);
    for (const status of ['failed', 'sending', 'delivered']) rerender(<StatusLine status={status} />);
    const warnings = said.mock.calls.map((c) => String(c[0]));
    said.mockRestore();
    expect(warnings).toEqual([]);
  });

  it('offers no button it cannot honour', () => {
    render(<StatusLine status="failed" />);
    expect(screen.queryByText('Retry')).toBeNull();
    expect(screen.queryByText('Remove')).toBeNull();
  });
});


describe('TypingRow: who is typing, or an empty strip', () => {
  it('draws no pill when nobody is typing, and still holds the region it speaks into', () => {
    const { container, rerender } = render(<TypingRow name={null} />);
    const region = container.querySelector('[aria-live="polite"]');
    expect(region.className).toContain('chat-sr-only');
    expect(container.textContent).toBe('');
    expect(container.querySelector('span[aria-hidden="true"]')).toBeNull();

    rerender(<TypingRow name="Maya Chen" />);
    expect(container.querySelector('[aria-live="polite"]')).toBe(region);
    expect(region.textContent).toBe('Maya is typing');
    expect(screen.getByText('Maya')).toBeInTheDocument();
  });
});


describe('DayDivider', () => {
  it('is a separator that reads as a sentence', () => {
    render(<DayDivider label="Yesterday" />);
    const sep = screen.getByRole('separator');
    expect(sep.getAttribute('aria-label')).toBe('Messages from Yesterday');
    // The shouting is CSS, so a screen reader says the word.
    expect(screen.getByText('Yesterday')).toBeInTheDocument();
  });

  it('draws nothing without a label', () => {
    const { container } = render(<DayDivider label={null} />);
    expect(container.firstChild).toBeNull();
  });
});


/** jsdom has no layout, so the scroll box has to be described to it. */
function makeScrollable(el, { scrollHeight = 1000, clientHeight = 300, scrollTop = 0 } = {}) {
  let top = scrollTop;
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (v) => { top = v; },
  });
  return () => top;
}

/* jsdom lays nothing out. Rows and runs answer getBoundingClientRect with the tops the test
   gives them, measured down the thread, under a scroller whose own top is 120 down the screen. */
function layOut(tops) {
  const proto = window.HTMLElement.prototype;
  const saved = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect');
  const view = { scroller: null, readTop: () => 0 };
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value() {
      if (this === view.scroller) return { top: 120 };
      const id = this.getAttribute('data-message-id');
      const key = id != null ? id : `run:${this.getAttribute('data-run-sender')}`;
      return { top: key in tops ? 120 + tops[key] - view.readTop() : 0 };
    },
  });
  view.restore = () => {
    delete proto.getBoundingClientRect;
    if (saved) Object.defineProperty(proto, 'getBoundingClientRect', saved);
  };
  return view;
}

/* The ids screens/ChatDetail.js declares synthetic: rows it builds itself rather than
   reading off the server. */
const SYNTHETIC = ['bill-card', 'poll-card', 'nudge-row', 'who-is-here'];

const listProps = {
  myId: 1,
  colourFor: (run) => (run.isMine ? 'rgb(224, 76, 90)' : RUN_COLOUR),
};

describe('MessageList: the scroller', () => {
  it('draws a day divider once per day, above the run that opens it', () => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
    render(
      <MessageList
        {...listProps}
        rows={[
          row({ id: 'a', sentAt: '2026-09-04T20:00:00' }),
          row({ id: 'b', sentAt: '2026-09-05T20:00:00' }),
          row({ id: 'c', sentAt: '2026-09-05T20:01:00' }),
        ]}
      />
    );
    expect(screen.getByLabelText('Messages from Yesterday')).toBeInTheDocument();
    expect(screen.getByLabelText('Messages from Today')).toBeInTheDocument();
    expect(screen.getAllByRole('separator')).toHaveLength(2);
    jest.useRealTimers();
  });

  it('gives the viewer their own colour and everyone else theirs', () => {
    const { container } = render(
      <MessageList
        {...listProps}
        rows={[
          row({ id: 'a', sender: 'You', senderId: 1 }),
          row({ id: 'b' }),
        ]}
      />
    );
    const bars = [...container.querySelectorAll('span[aria-hidden="true"]')];
    expect(bars).toHaveLength(2);
    expect(bars[0].style.background).toContain('rgb(224, 76, 90)');
    expect(bars[1].style.background).toContain('rgb(60, 178, 226)');
  });

  it('shows the empty state only when there is nothing at all', () => {
    const { rerender } = render(
      <MessageList {...listProps} rows={[]} emptyState={<p>Nothing here yet</p>} />
    );
    expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
    rerender(<MessageList {...listProps} rows={[row({ id: 'a' })]} emptyState={<p>Nothing here yet</p>} />);
    expect(screen.queryByText('Nothing here yet')).toBeNull();
  });

  it('never says a thread is empty while its first page is still on the wire', () => {
    const { rerender } = render(
      <MessageList
        {...listProps}
        rows={[]}
        loadingState={<p>Loading messages</p>}
        emptyState={<p>Nothing here yet</p>}
      />
    );
    expect(screen.getByText('Loading messages')).toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet')).toBeNull();

    // The load answered with nothing. NOW the thread is empty.
    rerender(<MessageList {...listProps} rows={[]} emptyState={<p>Nothing here yet</p>} />);
    expect(screen.getByText('Nothing here yet')).toBeInTheDocument();
  });

  it('offers the scrollback control until the thread is fully loaded', () => {
    const onLoadOlder = jest.fn();
    const { rerender } = render(
      <MessageList {...listProps} rows={[row({ id: 'a' })]} onLoadOlder={onLoadOlder} atTop={false} />
    );
    /* The sentence, not a shouted fragment. */
    fireEvent.click(screen.getByText('Load earlier messages'));
    expect(onLoadOlder).toHaveBeenCalledTimes(1);

    rerender(<MessageList {...listProps} rows={[row({ id: 'a' })]} onLoadOlder={onLoadOlder} atTop />);
    expect(screen.queryByText('Load earlier messages')).toBeNull();
  });

  it('says it is loading a page rather than pretending the button is idle', () => {
    render(
      <MessageList {...listProps} rows={[row({ id: 'a' })]} onLoadOlder={jest.fn()} olderLoading />
    );
    const button = screen.getByText('Loading');
    expect(button).toBeDisabled();
  });

  it('does not move the page when a message arrives while the reader is scrolled up', () => {
    const rows = [row({ id: 'a' })];
    const { container, rerender } = render(<MessageList {...listProps} rows={rows} />);
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);
    expect(readTop()).toBe(40);

    rerender(<MessageList {...listProps} rows={[...rows, row({ id: 'b', text: 'and another' })]} />);

    expect(readTop()).toBe(40);
    expect(screen.getByText('1 new message')).toBeInTheDocument();
  });

  it('opens a thread at the newest message when the first page lands', () => {
    const { container, rerender } = render(<MessageList {...listProps} rows={[]} />);
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 0 });

    rerender(<MessageList {...listProps} rows={[row({ id: 'a' }), row({ id: 'b' })]} />);

    // History arrives after the first paint. Landing at the bottom is the
    // thread opening, not fifty messages arriving, so there is no pill.
    expect(readTop()).toBe(1000);
    expect(screen.queryByText(/new message/)).toBeNull();
  });

  it('counts them, and clears the count when the reader takes it', () => {
    const rows = [row({ id: 'a' })];
    const { container, rerender } = render(<MessageList {...listProps} rows={rows} />);
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);

    rerender(<MessageList {...listProps} rows={[...rows, row({ id: 'b' }), row({ id: 'c' })]} />);
    expect(screen.getByText('2 new messages')).toBeInTheDocument();

    fireEvent.click(screen.getByText('2 new messages'));
    expect(screen.queryByText(/new message/)).toBeNull();
    expect(readTop()).toBe(1000);
  });

  it('the pill does not blink back on during its own scroll', () => {
    /* Tapping the pill sets nearBottom true and then animates down. */
    const rows = [row({ id: 'a' })];
    const { container, rerender } = render(<MessageList {...listProps} rows={rows} />);
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    let asked = null;
    scroller.scrollTo = (opts) => { asked = opts; };   // accepted, and goes nowhere yet

    fireEvent.scroll(scroller);
    rerender(<MessageList {...listProps} rows={[...rows, row({ id: 'b' })]} />);
    expect(screen.getByText('1 new message')).toBeInTheDocument();

    fireEvent.click(screen.getByText('1 new message'));
    expect(asked).toEqual({ top: 1000, behavior: 'smooth' });
    expect(readTop()).toBe(40);                        // the animation has not run

    // The first frame of that animation. Still 660 from the bottom.
    fireEvent.scroll(scroller);
    expect(screen.queryByText(/new message/)).toBeNull();
    expect(screen.queryByText(/Jump/i)).toBeNull();

    // And the latch lifts once the scroller really arrives, so a reader who scrolls away
    // afterwards is heard again rather than being held at the bottom forever.
    scroller.scrollTop = 700;                          // 1000 - 700 - 300 = 0
    fireEvent.scroll(scroller);
    scroller.scrollTop = 40;                           // back up past the band
    fireEvent.scroll(scroller);
    rerender(<MessageList {...listProps} rows={[...rows, row({ id: 'b' }), row({ id: 'c' })]} />);
    expect(screen.getByText('1 new message')).toBeInTheDocument();
  });

  it('follows the tail on your own send, whatever the reader was doing', () => {
    const rows = [row({ id: 'a' })];
    const { container, rerender } = render(<MessageList {...listProps} rows={rows} />);
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);

    rerender(
      <MessageList
        {...listProps}
        rows={[...rows, row({ id: 'temp-1', sender: 'You', senderId: 1, pending: true, sentAt: null })]}
      />
    );
    expect(readTop()).toBe(1000);
    expect(screen.queryByText(/new message/)).toBeNull();
  });

  it('does not call an optimistic row settling into its real id a new message', () => {
    const pending = row({ id: 'temp-1', sender: 'Ava', senderId: 2, pending: true });
    const { container, rerender } = render(
      <MessageList {...listProps} rows={[row({ id: 'a' }), pending]} />
    );
    const scroller = container.querySelector('.chat-scroller');
    makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);

    rerender(
      <MessageList {...listProps} rows={[row({ id: 'a' }), { ...pending, id: 55, pending: false }]} />
    );
    expect(screen.queryByText(/new message/)).toBeNull();
  });

  it('a row the screen invented is not a message arriving', () => {
    /* The flock stream carries four rows it builds itself, and two of them go on the END
       with no anchor: the nudge and the who-is-here line. */
    const rows = [row({ id: 'a' })];
    const { container, rerender } = render(
      <MessageList {...listProps} rows={rows} syntheticIds={SYNTHETIC} />
    );
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);

    const nudge = { id: 'nudge-row', message_type: 'system' };
    rerender(
      <MessageList {...listProps} rows={[...rows, nudge]} syntheticIds={SYNTHETIC} />
    );
    expect(screen.queryByText(/new message/)).toBeNull();
    // And the reader is left where they were rather than being moved.
    expect(readTop()).toBe(40);

    // A real message landing beside it still counts ONCE.
    rerender(
      <MessageList {...listProps} rows={[...rows, row({ id: 'b' }), nudge]} syntheticIds={SYNTHETIC} />
    );
    expect(screen.getByText('1 new message')).toBeInTheDocument();
  });

  it('still takes a reader at the bottom down to a card that appears', () => {
    /* A card that lands under the fold is a card nobody sees, so a reader who is already
       at the bottom is carried to it. */
    const rows = [row({ id: 'a' })];
    const { container, rerender } = render(
      <MessageList {...listProps} rows={rows} syntheticIds={SYNTHETIC} />
    );
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 0 });
    rerender(
      <MessageList
        {...listProps}
        rows={[...rows, { id: 'who-is-here', message_type: 'system' }]}
        syntheticIds={SYNTHETIC}
      />
    );
    expect(readTop()).toBe(1000);
    expect(screen.queryByText(/new message/)).toBeNull();
  });

  it('keeps the reader in place when an older page lands above them', () => {
    const first = [row({ id: 'b' }), row({ id: 'c' })];
    const { container, rerender } = render(<MessageList {...listProps} rows={first} />);
    const scroller = container.querySelector('.chat-scroller');
    // The mount pass stored a height of 0, and the page that just landed
    // makes the box 1000 tall, so the correction is the whole 1000.
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    rerender(<MessageList {...listProps} rows={[row({ id: 'a' }), ...first]} />);
    expect(readTop()).toBe(1040);
    expect(screen.queryByText(/new message/)).toBeNull();
  });

  it('corrects by how far the reader\'s row moved, not by how much the box grew', () => {
    /* The flock screen's poll card is anchored to the first venue card in the LOADED
       messages. */
    const saved = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'offsetTop');
    const tops = { b: 0 };
    Object.defineProperty(window.HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get() {
        const id = this.getAttribute('data-message-id');
        return id != null && id in tops ? tops[id] : 0;
      },
    });
    try {
      const poll = row({ id: 'poll-card', sender: 'Poll', senderId: 9, text: 'Where to?' });
      const first = [row({ id: 'b' }), row({ id: 'c' }), poll];
      const { container, rerender } = render(
        <MessageList {...listProps} syntheticIds={SYNTHETIC} rows={first} />
      );
      const scroller = container.querySelector('.chat-scroller');
      const readTop = makeScrollable(scroller, { scrollTop: 40 });
      let height = 1000;
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => height });
      // The same rows in a fresh array, so the scroller records the box at
      // 1000 with 'b' at 0 before the page lands.
      rerender(<MessageList {...listProps} syntheticIds={SYNTHETIC} rows={[...first]} />);
      expect(readTop()).toBe(40);

      height = 1200;
      tops.b = 320;
      rerender(
        <MessageList
          {...listProps}
          syntheticIds={SYNTHETIC}
          rows={[row({ id: 'a', sender: 'Mia', senderId: 3 }), poll, row({ id: 'b' }), row({ id: 'c' })]}
        />
      );
      expect(readTop()).toBe(360);
      expect(screen.queryByText(/new message/)).toBeNull();
    } finally {
      delete window.HTMLElement.prototype.offsetTop;
      if (saved) Object.defineProperty(window.HTMLElement.prototype, 'offsetTop', saved);
    }
  });

  it('shows a new message at the top when the card under it is too tall to share the view, and goes to the end when both fit', () => {
    /* A plan made from the form has no venue card, so its poll card has no anchor and stays
       the last row for good. */
    const tops = {};
    const view = layOut(tops);
    try {
      const poll = { id: 'poll-card', message_type: 'system' };
      const mine = (id) => row({ id, sender: 'You', senderId: 1 });
      const a = row({ id: 'a' });
      const b = row({ id: 'b', sender: 'Bo', senderId: BO.id });
      const { container, rerender } = render(
        <MessageList {...listProps} syntheticIds={SYNTHETIC} rows={[a, poll]} />
      );
      const scroller = container.querySelector('.chat-scroller');
      const readTop = makeScrollable(scroller, { scrollTop: 700 });
      Object.assign(view, { scroller, readTop });
      let height = 1000;
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => height });
      fireEvent.scroll(scroller);
      const show = (rows) => rerender(<MessageList {...listProps} syntheticIds={SYNTHETIC} rows={rows} />);

      // Bo's message opens a run 460 above the end of a list 300 tall: his name leads the view.
      height = 1060;
      Object.assign(tops, { 'run:3': 600, b: 620 });
      show([a, b, poll]);
      expect(readTop()).toBe(592);
      expect(scroller.dataset.holds).toBe('row');
      expect(screen.queryByText(/new message/)).toBeNull();
      expect(screen.queryByText('Jump to latest')).toBeNull();

      // The reader's answer, and then a second line in the same run, which leads by itself.
      height = 1120;
      Object.assign(tops, { 'run:1': 660, c: 680 });
      show([a, b, mine('c'), poll]);
      expect(readTop()).toBe(652);
      height = 1160;
      tops.d = 720;
      show([a, b, mine('c'), mine('d'), poll]);
      expect(readTop()).toBe(712);

      // A card short enough to show the whole message over it, if with none of the room above
      // it: the end, as before. A card that would cut into the message is one too tall.
      height = 1058;
      tops.e = 760;
      show([a, b, mine('c'), mine('d'), mine('e'), poll]);
      expect(readTop()).toBe(1058);
      expect(scroller.dataset.holds).toBe('end');
      height = 1122;
      tops.f = 820;
      show([a, b, mine('c'), mine('d'), mine('e'), mine('f'), poll]);
      expect(readTop()).toBe(812);
      expect(scroller.dataset.holds).toBe('row');
    } finally {
      view.restore();
    }
  });

  it('says it is on its way to the end after a new message, until it is there or the reader pulls it back', () => {
    /* useKeyboardComposer reads this: a tap on Send lowers the keys while the list is still
       gliding, and the dock would put the list back where the keys found it. */
    jest.useFakeTimers();
    try {
      const a = row({ id: 'a' });
      const mine = (id) => row({ id, sender: 'You', senderId: 1 });
      const { container, rerender } = render(<MessageList {...listProps} rows={[a]} />);
      const scroller = container.querySelector('.chat-scroller');
      makeScrollable(scroller, { scrollTop: 640 });
      scroller.scrollTo = () => {};                      // a glide, which the test moves by hand
      const scrollTo = (top) => { scroller.scrollTop = top; fireEvent.scroll(scroller); };
      expect(scroller.dataset.holds).toBeUndefined();

      // Near enough for the pill's latch to let go is not there yet.
      rerender(<MessageList {...listProps} rows={[a, mine('b')]} />);
      expect(scroller.dataset.holds).toBe('end');
      scrollTo(660);
      expect(scroller.dataset.holds).toBe('end');
      scrollTo(700);
      expect(scroller.dataset.holds).toBeUndefined();

      // Pulled back up mid-glide, the list is the reader's again.
      scrollTo(640);
      rerender(<MessageList {...listProps} rows={[a, mine('b'), mine('c')]} />);
      scrollTo(660);
      expect(scroller.dataset.holds).toBe('end');
      scrollTo(600);
      expect(scroller.dataset.holds).toBeUndefined();

      // A glide that something stopped lets go by itself.
      rerender(<MessageList {...listProps} rows={[a, mine('b'), mine('c'), mine('d')]} />);
      expect(scroller.dataset.holds).toBe('end');
      act(() => { jest.advanceTimersByTime(700); });
      expect(scroller.dataset.holds).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('says it holds a message over a tall card for as long as the list stays there', () => {
    jest.useFakeTimers();
    const view = layOut({ 'run:1': 600, b: 620, c: 680, d: 740 });
    try {
      const poll = { id: 'poll-card', message_type: 'system' };
      const a = row({ id: 'a' });
      const mine = (id) => row({ id, sender: 'You', senderId: 1 });
      const show = (rows, threadKey = 'one') => (
        <MessageList {...listProps} syntheticIds={SYNTHETIC} threadKey={threadKey} rows={rows} />
      );
      const { container, rerender } = render(show([a, poll]));
      const scroller = container.querySelector('.chat-scroller');
      const readTop = makeScrollable(scroller, { scrollHeight: 1400, scrollTop: 1100 });
      Object.assign(view, { scroller, readTop });
      const scrollTo = (top) => { scroller.scrollTop = top; fireEvent.scroll(scroller); };
      fireEvent.scroll(scroller);

      rerender(show([a, mine('b'), poll]));
      expect(readTop()).toBe(592);
      fireEvent.scroll(scroller);                        // the scroll its own move reports
      act(() => { jest.advanceTimersByTime(5000); });
      expect(scroller.dataset.holds).toBe('row');

      // The reader looks further down the card, or back up the thread: the list is theirs.
      scrollTo(650);
      expect(scroller.dataset.holds).toBeUndefined();
      rerender(show([a, mine('b'), mine('c'), poll]));
      expect(readTop()).toBe(672);
      expect(scroller.dataset.holds).toBe('row');
      scrollTo(640);
      expect(scroller.dataset.holds).toBeUndefined();

      // Another thread in the same list starts clean.
      rerender(show([a, mine('b'), mine('c'), mine('d'), poll]));
      expect(scroller.dataset.holds).toBe('row');
      rerender(show([row({ id: 'z' })], 'two'));
      expect(scroller.dataset.holds).toBeUndefined();
    } finally {
      view.restore();
      jest.useRealTimers();
    }
  });

  it('stays on the newest message when the list itself gets shorter, and leaves a reader further up alone', () => {
    /* The message bar grows a line, a banner lands above the list: the box loses height and
       no row changes. */
    const real = window.ResizeObserver;
    const watching = [];
    window.ResizeObserver = class {
      constructor(report) { this.report = report; }
      observe() { watching.push(this); }
      disconnect() { watching.splice(watching.indexOf(this), 1); }
    };
    const tops = {};
    const view = layOut(tops);
    try {
      const poll = { id: 'poll-card', message_type: 'system' };
      const a = row({ id: 'a' });
      const b = row({ id: 'b', sender: 'You', senderId: 1 });
      const open = (from) => {
        const { container, rerender, unmount } = render(
          <MessageList {...listProps} syntheticIds={SYNTHETIC} rows={[a, poll]} />
        );
        const scroller = container.querySelector('.chat-scroller');
        const readTop = makeScrollable(scroller, { scrollTop: from });
        Object.assign(view, { scroller, readTop });
        let box = 300;
        Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => box });
        let glide = null;
        scroller.scrollTo = ({ top }) => { glide = top; }; // asked for, and not moved yet
        const resize = (to) => {
          box = to;
          glide = null;
          if (readTop() > 1000 - to) scroller.scrollTop = 1000 - to; // the browser stops it at the end
          act(() => { watching.forEach((w) => w.report([])); });
          return readTop();
        };
        fireEvent.scroll(scroller);
        expect(resize(300)).toBe(from);                  // the report every observer opens with
        return {
          resize,
          unmount,
          glidesTo: () => glide,
          send: () => rerender(<MessageList {...listProps} syntheticIds={SYNTHETIC} rows={[a, b, poll]} />),
        };
      };

      // At the end, with more room and with less: the end stays in view.
      let chat = open(700);
      expect(chat.resize(334)).toBe(666);
      expect(chat.resize(266)).toBe(1000); // 266 tall: the browser stops it at 734, the end
      chat.unmount();

      chat = open(650);
      expect(chat.resize(266)).toBe(650);
      chat.unmount();

      // Short of the end and gliding to a message that fits over its card: on to the end.
      Object.assign(tops, { 'run:1': 710, b: 730 });
      chat = open(650);
      chat.send();
      expect(chat.resize(266)).toBe(650);
      expect(chat.glidesTo()).toBe(1000);
      chat.unmount();

      // Holding a message at the top, over a card too tall to share the view: left on it.
      Object.assign(tops, { 'run:1': 600, b: 620 });
      chat = open(700);
      chat.send();
      expect(chat.resize(266)).toBe(592);
      chat.unmount();

      expect(watching).toEqual([]);
    } finally {
      view.restore();
      window.ResizeObserver = real;
    }
  });

  it('keeps the newest message in view when a row under the reader grows, and leaves a reader further up alone', () => {
    const grow = (from) => {
      const { container, rerender, unmount } = render(
        <MessageList {...listProps} rows={[row({ id: 'a' }), row({ id: 'b' })]} />
      );
      const scroller = container.querySelector('.chat-scroller');
      const readTop = makeScrollable(scroller, { scrollTop: from });
      let height = 1000;
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => height });
      // The same rows in a fresh array: the box is measured as it is now.
      rerender(<MessageList {...listProps} rows={[row({ id: 'a' }), row({ id: 'b' })]} />);
      expect(readTop()).toBe(from);
      height = 1007;
      rerender(<MessageList {...listProps} rows={[row({ id: 'a' }), row({ id: 'b', reactions: [{ emoji: '🔥', user_id: 4 }] })]} />);
      const at = readTop();
      unmount();
      return at;
    };
    expect(grow(700)).toBe(1007); // 300 tall: the browser stops it at 707, the end
    expect(grow(600)).toBe(600);
  });

  it('opens a second thread at its own newest message, not where the last one was', () => {
    /* App.js mounts the chat screen with no key, so a jump from one chat into another
       reuses this component. */
    const { container, rerender } = render(
      <MessageList {...listProps} threadKey="flock-1" rows={[row({ id: 'a' })]} />
    );
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);
    expect(readTop()).toBe(40);

    rerender(
      <MessageList
        {...listProps}
        threadKey="flock-2"
        rows={[row({ id: 'x' }), row({ id: 'y' }), row({ id: 'z' })]}
      />
    );
    expect(readTop()).toBe(1000);
    expect(screen.queryByText(/new message/)).toBeNull();
  });

  it('goes to its newest message when the same thread is asked for again, with no new row', () => {
    const rows = [row({ id: 'a' }), row({ id: 'b' })];
    const { container, rerender } = render(<MessageList {...listProps} threadKey="7:0" rows={rows} />);
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    rerender(<MessageList {...listProps} threadKey="7:0" rows={rows} />);
    expect(readTop()).toBe(40);
    rerender(<MessageList {...listProps} threadKey="7:1" rows={rows} />);
    expect(readTop()).toBe(1000);
  });

  it('passes the long press and the swipe straight through to the parent', () => {
    const onLongPress = jest.fn();
    render(
      <MessageList {...listProps} rows={[row({ id: 'a', sender: 'Ava' })]} onLongPress={onLongPress} />
    );
    fireEvent.click(screen.getByText("Actions for Ava's message"));
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it('keeps following the tail until the reader is well off the bottom', () => {
    const rows = [row({ id: 'a' })];
    const { container, rerender } = render(<MessageList {...listProps} rows={rows} />);
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 250 });
    fireEvent.scroll(scroller);
    expect(screen.queryByText('Jump to latest')).toBeNull();

    rerender(<MessageList {...listProps} rows={[...rows, row({ id: 'b' })]} />);
    expect(readTop()).toBe(1000);
    expect(screen.queryByText(/new message/)).toBeNull();
  });

  it('offers the way back to now to a reader who scrolled up and simply read', () => {
    /* Nothing has arrived, so there is nothing to count, and the reader still needs a way
       out of last Tuesday. */
    const { container } = render(<MessageList {...listProps} rows={[row({ id: 'a' })]} />);
    const scroller = container.querySelector('.chat-scroller');
    const readTop = makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);

    const pill = screen.getByText('Jump to latest');
    expect(pill).toBeInTheDocument();
    fireEvent.click(pill);
    expect(readTop()).toBe(1000);
    expect(screen.queryByText('Jump to latest')).toBeNull();
  });

  it('holds the pill through the band, so it does not flap on one scroll', () => {
    /* Leaving the bottom costs 600 and coming back costs reaching 200. */
    const { container } = render(<MessageList {...listProps} rows={[row({ id: 'a' })]} />);
    const scroller = container.querySelector('.chat-scroller');
    makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);
    expect(screen.getByText('Jump to latest')).toBeInTheDocument();

    // 350 from the bottom: past the 200 it takes to be back, so still off it.
    scroller.scrollTop = 350;
    fireEvent.scroll(scroller);
    expect(screen.getByText('Jump to latest')).toBeInTheDocument();

    // 150 from the bottom: inside the return, so the control has nothing to do.
    scroller.scrollTop = 550;
    fireEvent.scroll(scroller);
    expect(screen.queryByText('Jump to latest')).toBeNull();
  });

  it('says what arrived when something did, and says nothing about arrivals when nothing has', () => {
    const rows = [row({ id: 'a' })];
    const { container, rerender } = render(<MessageList {...listProps} rows={rows} />);
    const scroller = container.querySelector('.chat-scroller');
    makeScrollable(scroller, { scrollTop: 40 });
    fireEvent.scroll(scroller);
    expect(screen.getByText('Jump to latest')).toBeInTheDocument();

    rerender(<MessageList {...listProps} rows={[...rows, row({ id: 'b' })]} />);
    expect(screen.getByText('1 new message')).toBeInTheDocument();
    // One pill, not two, and the count is the headline while there is one.
    expect(screen.queryByText('Jump to latest')).toBeNull();
  });
});


describe('the module obeys the standing rules', () => {
  const DIR = path.join(__dirname, '..', 'components', 'chat');

  /* Named, not listed off the directory. */
  const files = [
    'DayDivider.js',
    'MessageGroup.js',
    'MessageList.js',
    'MessageRow.js',
    'StatusLine.js',
    'TypingRow.js',
    'chat.css',
    'groupRows.js',
    'index.js',
  ];

  it('reads the files it thinks it is reading', () => {
    for (const f of files) {
      expect({ file: f, exists: fs.existsSync(path.join(DIR, f)) })
        .toEqual({ file: f, exists: true });
    }
  });

  it('has no em dash anywhere in it, copy or comment', () => {
    for (const f of files) {
      const source = fs.readFileSync(path.join(DIR, f), 'utf8');
      // Escaped, not typed: a literal one in here is an em dash in src/.
      expect({ file: f, hasEmDash: source.includes('\u2014') }).toEqual({ file: f, hasEmDash: false });
    }
  });

  it('hardcodes no colour outside the stylesheet, because every colour is a token or a prop', () => {
    for (const f of files.filter((n) => n.endsWith('.js'))) {
      const source = fs.readFileSync(path.join(DIR, f), 'utf8');
      const hex = source.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      expect({ file: f, hex }).toEqual({ file: f, hex: [] });
    }
  });

  it('keeps the one fallback hex it does own inside chat.css, in both themes', () => {
    const css = fs.readFileSync(path.join(DIR, 'chat.css'), 'utf8');
    expect(css).toMatch(/:root\s*\{/);
    expect(css).toMatch(/\[data-theme="dark"\]\s*\{/);
    for (const token of ['--chat-quote-bg', '--chat-pill-bg', '--chat-pill-ink', '--chat-pill-shadow']) {
      const dark = css.slice(css.indexOf('[data-theme="dark"]'));
      expect(dark).toContain(token);
    }
  });

  it('respects reduce motion in its own stylesheet, not only the app-wide one', () => {
    const css = fs.readFileSync(path.join(DIR, 'chat.css'), 'utf8');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
