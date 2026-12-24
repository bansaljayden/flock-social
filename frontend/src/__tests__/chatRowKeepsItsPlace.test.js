// A sent message is drawn at once under a temporary id, then takes the server's id. It has to stay
// the same row through that: a rebuilt row loads its photo again and drops a press in progress.
import React from 'react';
import { render, fireEvent, act } from '@testing-library/react';
import MessageList from '../components/chat/MessageList';
import { groupRows } from '../components/chat/groupRows';
import { LONG_PRESS_MS } from '../components/chat/MessageRow';

const ME = 1;
const AT = '2026-12-20T20:00:00';
const PHOTO = 'data:image/png;base64,iVBORw0KGgo=';
const mine = (over) => ({
  sender: 'You', senderId: ME, text: 'on my way', sentAt: AT, message_type: 'text', reactions: [], ...over,
});
const theirs = (id) => ({ ...mine({ id, text: 'where are you' }), sender: 'Ava', senderId: 2 });
const waiting = (over) => mine({ id: 1797748013046, clientId: 'cabc123', pending: true, ...over });
const confirmed = (over) => mine({ id: 41, clientId: 'cabc123', ...over });

const list = (rows, props = {}) => <MessageList rows={rows} myId={ME} threadKey="t" colourFor={() => 'red'} {...props} />;
const rowOf = (container, id) => container.querySelector(`[data-message-id="${id}"]`);

describe('a sent message stays the same row when the server confirms it', () => {
  it('when it opens a run of its own', () => {
    const { container, rerender } = render(list([theirs(40), waiting()]));
    const before = rowOf(container, 1797748013046);
    expect(before).not.toBeNull();
    rerender(list([theirs(40), confirmed()]));
    expect(rowOf(container, 41)).toBe(before);
  });

  it('when it follows another of mine, and its photo is not a new picture', () => {
    const first = mine({ id: 39, text: 'hello' });
    const { container, rerender } = render(list([first, waiting({ message_type: 'image', image: PHOTO })]));
    const photo = container.querySelector('img');
    rerender(list([first, confirmed({ message_type: 'image', thumb: `${PHOTO}AA` })]));
    expect(container.querySelector('img')).toBe(photo);
    expect(photo.getAttribute('src')).toBe(`${PHOTO}AA`);
  });

  it('and a press that started before the answer opens the menu on the confirmed message', () => {
    jest.useFakeTimers();
    try {
      const onLongPress = jest.fn();
      const { container, rerender } = render(list([waiting()], { onLongPress }));
      fireEvent.touchStart(rowOf(container, 1797748013046), { touches: [{ clientX: 120, clientY: 80 }] });
      act(() => { jest.advanceTimersByTime(LONG_PRESS_MS / 2); });
      rerender(list([confirmed()], { onLongPress }));
      act(() => { jest.advanceTimersByTime(LONG_PRESS_MS); });
      expect(onLongPress).toHaveBeenCalledTimes(1);
      expect(onLongPress.mock.calls[0][0].id).toBe(41);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the key a row is drawn under', () => {
  it('is never shared, even while the bubble and the stored row are both listed', () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const rows = [waiting(), confirmed()];
      const { container } = render(list(rows));
      expect(container.querySelectorAll('[data-message-id]')).toHaveLength(2);
      expect(quiet.mock.calls.filter((c) => /same key/.test(String(c[0])))).toEqual([]);
      const keys = groupRows(rows, { myId: ME }).flatMap((r) => r.rowKeys);
      expect(new Set(keys).size).toBe(2);
    } finally {
      quiet.mockRestore();
    }
  });

  it('is the id for a message that carries no send id', () => {
    expect(groupRows([theirs(40), theirs(42)], { myId: ME })[0].rowKeys).toEqual([40, 42]);
  });
});
