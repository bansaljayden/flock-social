// A chat opens at its newest message and stays there while the rest of the screen arrives: a
// strip above the list, a card, a control. Only the reader scrolling up lets go of it.
import React from 'react';
import { render, fireEvent, act } from '@testing-library/react';
import MessageList from '../components/chat/MessageList';
import useKeyboardComposer, { KEYBOARD_SHOW_MS, KEYBOARD_HIDE_MS } from '../hooks/useKeyboardComposer';

const row = (id, over) => ({
  id, sender: 'Ava', senderId: 2, text: 'hi', sentAt: '2026-12-20T20:00:00', message_type: 'text', reactions: [], ...over,
});
const PAGE = [row(1), row(2), row(3)];
const BILL = { id: 'bill-card', message_type: 'system' };
const base = {
  myId: 1,
  threadKey: 't',
  colourFor: () => 'red',
  syntheticIds: ['bill-card', 'poll-card', 'nudge-row', 'who-is-here'],
};
const list = (rows, props) => <MessageList {...base} rows={rows} {...props} />;

let observers = [];
beforeEach(() => {
  observers = [];
  window.ResizeObserver = class {
    constructor(cb) { this.cb = cb; this.els = new Set(); observers.push(this); }
    observe(el) { this.els.add(el); }
    disconnect() { this.els.clear(); }
  };
});
afterEach(() => { delete window.ResizeObserver; });

/* jsdom lays nothing out, so this is the layout: scrollTop stops at the end, a smooth scroll heads
   for the end as it was when asked, and a frame reports the scroll before a box that changed. */
function layOut(el, box) {
  let top = 0;
  let glide = null;
  let moved = false;
  let seenHeight = null;
  const end = () => Math.max(0, box.content - box.height);
  const settled = () => {
    if (top > end()) { top = end(); moved = true; }
    return top;
  };
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => box.height });
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => Math.max(box.content, box.height) });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: settled,
    set: (v) => {
      glide = null;
      const to = Math.max(0, Math.min(v, end()));
      if (to !== top) { top = to; moved = true; }
    },
  });
  el.scrollTo = ({ top: to }) => { glide = Math.min(to, end()); };
  return {
    fromEnd: () => end() - settled(),
    frame: (glideBy = Infinity) => act(() => {
      if (glide != null) {
        const to = Math.min(glide, end(), top + glideBy);
        if (to !== top) { top = to; moved = true; }
        if (to >= Math.min(glide, end())) glide = null;
      }
      settled();
      if (moved) { moved = false; fireEvent.scroll(el); }
      if (box.height !== seenHeight) {
        seenHeight = box.height;
        observers.filter((o) => o.els.has(el)).forEach((o) => o.cb([{ target: el }]));
      }
    }),
    // The reader's own scroll, not yet reported: the next frame reports it.
    dragUp: (px) => { glide = null; top = Math.max(0, settled() - px); moved = true; },
  };
}

/* The box is on screen while the thread loads, and the first page lands in it. */
function open(box, props, ui = list) {
  const view = render(ui([], props));
  const scroller = view.container.querySelector('.chat-scroller');
  const page = layOut(scroller, box);
  view.rerender(ui(PAGE, props));
  return { ...view, scroller, page };
}

describe('an opened chat stays at its newest message', () => {
  it('when the venue strip lands above a private chat after the first scroll', () => {
    const box = { content: 1400, height: 600 };
    const { page } = open(box);
    page.frame();
    expect(page.fromEnd()).toBe(0);

    box.height -= 37; // the strip is 36 tall over a 1px rule, and the list gives the room up
    page.frame();
    expect(page.fromEnd()).toBe(0);
  });

  it('when the strip lands before the browser has reported the opening scroll', () => {
    const box = { content: 1400, height: 600 };
    const { page } = open(box);
    box.height -= 37;
    page.frame();
    expect(page.fromEnd()).toBe(0);
  });

  it('when a band lands on a plan chat while the list is gliding to the bill card', () => {
    const box = { content: 1400, height: 600 };
    const { rerender, page } = open(box);
    page.frame();

    box.content += 89;
    rerender(list([...PAGE, BILL]));
    page.frame(40);
    expect(page.fromEnd()).toBe(49);

    box.height -= 37;
    page.frame(40);
    expect(page.fromEnd()).toBe(46); // still gliding, and now to the new end
    page.frame();
    expect(page.fromEnd()).toBe(0);
  });

  it('when the control for earlier messages comes back above the same rows', () => {
    const box = { content: 1400, height: 600 };
    const older = { onLoadOlder: () => {} };
    const { rerender, page } = open(box, { ...older, atTop: true });
    page.frame();

    box.content += 37;
    rerender(list(PAGE, { ...older, atTop: false }));
    page.frame();
    expect(page.fromEnd()).toBe(0);
  });

  it('when the reader went up, came back down to it, and a strip lands after that', () => {
    const box = { content: 1400, height: 600 };
    const { page } = open(box);
    page.frame();
    page.dragUp(300);
    page.frame();
    page.dragUp(-300);
    page.frame();

    box.height -= 37;
    page.frame();
    expect(page.fromEnd()).toBe(0);
  });

  it('when a row grew by itself, the reader scrolled down to it, and more lands after that', () => {
    const box = { content: 1400, height: 600 };
    const { rerender, page } = open(box);
    page.frame();

    box.content += 14; // the names under a message open onto a second line, with no render of the list
    page.dragUp(-14);
    page.frame();
    expect(page.fromEnd()).toBe(0);

    box.content += 7;
    rerender(list([row(1), row(2), row(3, { reactions: [{ emoji: 'ok', user_id: 4 }] })]));
    page.frame();
    expect(page.fromEnd()).toBe(0);
    box.height -= 37;
    page.frame();
    expect(page.fromEnd()).toBe(0);
  });

  it('when its last message is taken back and a reaction lands before the scroll is reported', () => {
    const box = { content: 1400, height: 600 };
    const { rerender, page } = open(box);
    page.frame();

    box.content -= 50;
    rerender(list([row(1), row(2)]));
    box.content += 7;
    rerender(list([row(1), row(2, { reactions: [{ emoji: 'ok', user_id: 4 }] })]));
    page.frame();
    expect(page.fromEnd()).toBe(0);
  });

  it('when the same chat is asked for again and a strip lands after that', () => {
    const box = { content: 1400, height: 600 };
    const { rerender, page } = open(box);
    page.frame();
    page.dragUp(500);
    page.frame();

    rerender(list(PAGE, { threadKey: 't:1' }));
    page.frame();
    expect(page.fromEnd()).toBe(0);
    box.height -= 37;
    page.frame();
    expect(page.fromEnd()).toBe(0);
  });
});

describe('and lets go of it when the reader does', () => {
  it('leaves a reader who scrolled up where they are, whatever lands', () => {
    const box = { content: 1400, height: 600 };
    const older = { onLoadOlder: () => {} };
    const { rerender, scroller, page } = open(box, { ...older, atTop: true });
    page.frame();
    page.dragUp(300);
    page.frame();
    expect(scroller.scrollTop).toBe(500);

    box.height -= 37;
    page.frame();
    box.content += 37;
    rerender(list(PAGE, { ...older, atTop: false }));
    page.frame();
    box.content += 7;
    rerender(list([row(1), row(2), row(3, { reactions: [{ emoji: 'ok', user_id: 4 }] })], { ...older, atTop: false }));
    page.frame();
    expect(scroller.scrollTop).toBe(500);
  });

  it('leaves a reader who took hold of the list while it was gliding to a card', () => {
    const box = { content: 1400, height: 600 };
    const { rerender, scroller, page } = open(box);
    page.frame();
    box.content += 89;
    rerender(list([...PAGE, BILL]));
    page.frame(40);

    page.dragUp(200);
    page.frame();
    box.height -= 37;
    page.frame();
    expect(scroller.scrollTop).toBe(640);
  });

  it('leaves a reader whose scroll the browser has not reported yet', () => {
    const box = { content: 1400, height: 600 };
    const older = { onLoadOlder: () => {} };
    const { rerender, scroller, page } = open(box, { ...older, atTop: true });
    page.frame();

    page.dragUp(200);
    box.content += 37;
    rerender(list(PAGE, { ...older, atTop: false }));
    page.frame();
    box.height -= 37;
    page.frame();
    expect(scroller.scrollTop).toBe(600);
  });
});

describe('and the keyboard dock still places the list', () => {
  function Thread({ rows, box }) {
    const keyboard = useKeyboardComposer();
    // The screen pads its column by this much, and the list's box loses it.
    box.inset = keyboard.bottomInset;
    return list(rows, { registerScroller: keyboard.registerList, onTouch: keyboard.dismissOnDrag });
  }
  const keys = (name, height) => {
    const event = new Event(name);
    if (height !== undefined) event.keyboardHeight = height;
    act(() => { window.dispatchEvent(event); });
  };

  it.each([[0], [300]])('a reader %i from the end is that far from it with the keys up and down again', (above) => {
    jest.useFakeTimers();
    try {
      const box = { content: 1400, inset: 0, get height() { return 600 - this.inset; } };
      const { scroller, page } = open(box, undefined, (rows) => <Thread rows={rows} box={box} />);
      page.frame();
      if (above) { page.dragUp(above); page.frame(); }

      keys('keyboardWillShow', 336);
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });
      page.frame();
      expect(scroller.clientHeight).toBe(264);
      expect(page.fromEnd()).toBe(above);

      keys('keyboardWillHide');
      act(() => { jest.advanceTimersByTime(KEYBOARD_HIDE_MS); });
      page.frame();
      expect(scroller.clientHeight).toBe(600);
      expect(page.fromEnd()).toBe(above);
    } finally {
      jest.useRealTimers();
    }
  });
});
