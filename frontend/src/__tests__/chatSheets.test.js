/** The two sheets and the two strips that replace the header "Features" drawer. */

import React from 'react';
import { act, render, fireEvent } from '@testing-library/react';
import ComposerPlusSheet from '../components/chat/sheets/ComposerPlusSheet';
import PinStrip from '../components/chat/sheets/PinStrip';
import PinnedMessageBar from '../components/chat/sheets/PinnedMessageBar';

const fs = require('fs');
const path = require('path');

const SHEET_DIR = path.join(__dirname, '..', 'components', 'chat', 'sheets');
const read = (f) => fs.readFileSync(path.join(SHEET_DIR, f), 'utf8');

const CSS = read('sheets.css');
const FILES = ['ComposerPlusSheet.js', 'PinStrip.js', 'PinnedMessageBar.js', 'sheets.css'];

const composerProps = (over = {}) => ({
  open: true,
  onClose: jest.fn(),
  DialogBehavior: FakeDialogBehavior,
  chatName: 'Friday at Kome',
  onPickPhoto: jest.fn(),
  onTakePhoto: jest.fn(),
  onSuggestPlace: jest.fn(),
  onOpenVote: jest.fn(),
  onShareLocation: jest.fn(),
  onSplitBill: jest.fn(),
  onAskBirdie: jest.fn(),
  ...over,
});

/* A MouseEvent carries the coordinate and React dispatches on the event NAME, so
   onPointerDown and onPointerUp still receive it. */
const pointer = (el, type, clientX) => {
  fireEvent(el, new MouseEvent(type, { bubbles: true, cancelable: true, clientX }));
};

/* A stand-in for App.js's DialogBehavior, which is declared at module scope there and
   never exported, which is why the components in this folder take it as a prop. */
function FakeDialogBehavior({ label }) {
  const markerRef = React.useRef(null);
  React.useEffect(() => {
    const node = markerRef.current && markerRef.current.parentElement;
    if (!node) return undefined;
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-modal', 'true');
    if (label) node.setAttribute('aria-label', label);
    return () => {
      node.removeAttribute('role');
      node.removeAttribute('aria-modal');
      node.removeAttribute('aria-label');
    };
  }, [label]);
  return <span ref={markerRef} hidden />;
}

const labelOf = (btn) => (btn.getAttribute('aria-label') || btn.textContent || '').trim();
const buttonLabels = (container) => Array.from(container.querySelectorAll('button')).map(labelOf);

describe('the "+" sheet', () => {
  test('a tile with no handler is absent, not a dead button', () => {
    const { container } = render(<ComposerPlusSheet {...composerProps({ onSuggestPlace: undefined, onAskBirdie: undefined })} />);
    const labels = buttonLabels(container);
    expect(labels).not.toContain('Suggest a place');
    expect(labels).not.toContain('Ask Birdie');
    expect(labels).toContain('Photo');
    // And nothing is left disabled instead.
    expect(container.querySelectorAll('button[disabled]')).toHaveLength(0);
  });
});

describe('the "+" sheet on a short phone', () => {
  test('it can grow to just under the status bar', () => {
    const plus = render(<ComposerPlusSheet {...composerProps()} />);
    const sheet = plus.getByTestId('composer-plus-sheet');
    expect(sheet.getAttribute('style')).toContain('max-height: calc(100% - var(--safe-top) - 16px)');
  });

  test('past that height the tiles scroll under a header that stays, above the home indicator', () => {
    expect(CSS).toMatch(/\.cs-sheet\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*overflow:\s*hidden;/);
    expect(CSS).toMatch(/\.cs-head\s*\{[^}]*flex-shrink:\s*0;/);
    expect(CSS).toMatch(/\.cs-body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/);
    // The inset stays in the sheet's own bottom padding, below the part that scrolls.
    expect(CSS).toMatch(/\.cs-sheet\s*\{[^}]*padding:\s*8px 0 calc\(12px \+ var\(--safe-bottom\)\);/);
  });
});

describe('PinStrip renders exactly one model', () => {
  test('no model renders nothing at all', () => {
    const { container } = render(<PinStrip model={null} onOpen={jest.fn()} />);
    expect(container.querySelectorAll('[data-chat-strip]')).toHaveLength(0);
    expect(container.textContent).toBe('');
  });

  test('a venue model renders one strip with the name and the word Pinned', () => {
    const { container, getByText } = render(
      <PinStrip model={{ kind: 'venue', name: 'Kome', thumbUrl: null }} onOpen={jest.fn()} />
    );
    const strips = container.querySelectorAll('[data-chat-strip]');
    expect(strips).toHaveLength(1);
    expect(strips[0].getAttribute('data-chat-strip')).toBe('venue');
    expect(getByText('Kome')).toBeInTheDocument();
    expect(getByText('Pinned')).toBeInTheDocument();
  });

  test('a vote model renders one strip reading "Vote open, 5 of 8"', () => {
    const { container, getByText } = render(
      <PinStrip model={{ kind: 'vote', votedCount: 5, memberCount: 8 }} onOpen={jest.fn()} />
    );
    const strips = container.querySelectorAll('[data-chat-strip]');
    expect(strips).toHaveLength(1);
    expect(strips[0].getAttribute('data-chat-strip')).toBe('vote');
    const caption = getByText('Vote open, 5 of 8');
    expect(caption).toBeInTheDocument();
    // A running count changes under the user, so it is announced.
    expect(caption.getAttribute('aria-live')).toBe('polite');
  });

  test('an unknown model kind renders nothing rather than a blank strip', () => {
    const { container } = render(<PinStrip model={{ kind: 'something-new' }} />);
    expect(container.querySelectorAll('[data-chat-strip]')).toHaveLength(0);
  });

  test('tapping the strip calls onOpen with the model it was given', () => {
    const onOpen = jest.fn();
    const model = { kind: 'venue', name: 'Kome' };
    const { container } = render(<PinStrip model={model} onOpen={onOpen} />);
    fireEvent.click(container.querySelector('[data-chat-strip]'));
    expect(onOpen).toHaveBeenCalledWith(model);
  });

  test('Change place and Unpin are reachable without a long press', () => {
    const onChangePlace = jest.fn();
    const onUnpin = jest.fn();
    const { container, getByRole, getByText } = render(
      <PinStrip model={{ kind: 'venue', name: 'Kome' }} onChangePlace={onChangePlace} onUnpin={onUnpin} />
    );
    const more = getByRole('button', { name: 'Options for Kome' });
    expect(more.className).toContain('hit44');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(container.querySelector('[role="menu"]')).not.toBeNull();
    fireEvent.click(getByText('Change place'));
    expect(onChangePlace).toHaveBeenCalledTimes(1);
  });

  test('the options button closes the menu it opened', () => {
    const { container, getByRole } = render(
      <PinStrip model={{ kind: 'venue', name: 'Kome' }} onChangePlace={jest.fn()} onUnpin={jest.fn()} />
    );
    const more = getByRole('button', { name: 'Options for Kome' });
    pointer(more, 'pointerdown', 0);
    fireEvent.click(more);
    expect(container.querySelector('[role="menu"]')).not.toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('true');

    pointer(more, 'pointerdown', 0);
    fireEvent.click(more);
    expect(container.querySelector('[role="menu"]')).toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });

  test('closing the menu puts focus back on the control that opened it', () => {
    const { container, getByRole, getByText } = render(
      <PinStrip model={{ kind: 'venue', name: 'Kome' }} onChangePlace={jest.fn()} onUnpin={jest.fn()} />
    );
    const more = getByRole('button', { name: 'Options for Kome' });
    more.focus();
    fireEvent.click(more);
    // Focus lands on the first item one tick late in the browser; put it there
    // now so the close has something to orphan.
    getByText('Change place').focus();
    expect(document.activeElement).not.toBe(more);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(container.querySelector('[role="menu"]')).toBeNull();
    // Not <body>. The strip's options button is clipped to 1x1 unless it holds
    // focus, so dropping the user here would also hide the way back in.
    expect(document.activeElement).toBe(more);
  });

  test('the options control is absent when neither handler was supplied', () => {
    const { queryByRole } = render(<PinStrip model={{ kind: 'venue', name: 'Kome' }} onOpen={jest.fn()} />);
    expect(queryByRole('button', { name: 'Options for Kome' })).toBeNull();
  });

  test('a vote strip has no place menu, because there is no place yet', () => {
    const { queryByRole } = render(
      <PinStrip model={{ kind: 'vote', votedCount: 1, memberCount: 4 }} onChangePlace={jest.fn()} onUnpin={jest.fn()} />
    );
    expect(queryByRole('button', { name: /Options for/ })).toBeNull();
  });

  /* The release order on a device with no hover: pointerup, then pointerout, then the
     compatibility click. */
  test('a touch long press opens the menu and does not also fire the tap', () => {
    jest.useFakeTimers();
    try {
      const onOpen = jest.fn();
      const model = { kind: 'venue', name: 'Kome' };
      const { container } = render(
        <PinStrip model={model} onOpen={onOpen} onChangePlace={jest.fn()} onUnpin={jest.fn()} />
      );
      const strip = container.querySelector('[data-chat-strip]');

      pointer(strip, 'pointerdown', 0);
      act(() => { jest.advanceTimersByTime(500); });
      expect(container.querySelector('[role="menu"]')).not.toBeNull();

      pointer(strip, 'pointerup', 0);
      // relatedTarget null is what a real release outside the element carries.
      fireEvent.pointerOut(strip, { relatedTarget: null });
      fireEvent.click(strip);

      expect(onOpen).not.toHaveBeenCalled();
      expect(container.querySelector('[role="menu"]')).not.toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('an outside tap that closes a long-press menu does not move focus onto the options button', () => {
    jest.useFakeTimers();
    try {
      const { container, getByRole } = render(
        <PinStrip model={{ kind: 'venue', name: 'Kome' }} onChangePlace={jest.fn()} onUnpin={jest.fn()} />
      );
      const more = getByRole('button', { name: 'Options for Kome' });
      const strip = container.querySelector('[data-chat-strip]');

      pointer(strip, 'pointerdown', 0);
      act(() => { jest.advanceTimersByTime(500); });
      act(() => { jest.advanceTimersByTime(0); });
      expect(container.querySelector('[role="menu"]')).not.toBeNull();

      // Nobody touched the options button on this route, and sending focus there flips it
      // from clipped 1x1 to a 32 square button that reflows the 36pt strip around it.
      pointer(document.body, 'pointerdown', 0);
      expect(container.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).not.toBe(more);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a vote strip with no tally yet announces no figure it cannot back', () => {
    const { container, getByText } = render(
      <PinStrip model={{ kind: 'vote', memberCount: 8 }} onOpen={jest.fn()} />
    );
    expect(container.textContent).not.toMatch(/undefined|NaN/);
    expect(getByText('Vote open').getAttribute('aria-live')).toBe('polite');
  });

  test('a venue whose name has not arrived still labels its options control', () => {
    const { getByRole } = render(
      <PinStrip model={{ kind: 'venue' }} onChangePlace={jest.fn()} onUnpin={jest.fn()} />
    );
    const more = getByRole('button', { name: 'Options for this place' });
    fireEvent.click(more);
    expect(getByRole('menu').getAttribute('aria-label')).toBe('Options for this place');
  });
});

describe('PinnedMessageBar', () => {
  const PINS = [
    { id: 'a', preview: 'Venmo @maya $12' },
    { id: 'b', preview: 'Doors at 9' },
    { id: 'c', preview: 'Bring the cooler' },
  ];

  test('renders nothing when nothing is pinned', () => {
    const { container } = render(<PinnedMessageBar pins={[]} activeIndex={0} />);
    expect(container.textContent).toBe('');
  });

  test('reads "Pinned: <message>" and jumps on tap', () => {
    const onJump = jest.fn();
    const { getByText, getByRole } = render(
      <PinnedMessageBar pins={PINS} activeIndex={0} onJump={onJump} onActiveIndexChange={jest.fn()} />
    );
    expect(getByText('Pinned:')).toBeInTheDocument();
    expect(getByText('Venmo @maya $12')).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: 'Go to pinned message 1 of 3: Venmo @maya $12' }));
    expect(onJump).toHaveBeenCalledWith(PINS[0]);
  });

  test('the next control and the arrow keys both move one pin', () => {
    const onActiveIndexChange = jest.fn();
    const { getByRole, container } = render(
      <PinnedMessageBar pins={PINS} activeIndex={0} onActiveIndexChange={onActiveIndexChange} />
    );
    fireEvent.click(getByRole('button', { name: 'Next pinned message' }));
    expect(onActiveIndexChange).toHaveBeenLastCalledWith(1);
    fireEvent.keyDown(container.querySelector('[data-chat-pinbar]'), { key: 'ArrowLeft' });
    expect(onActiveIndexChange).toHaveBeenLastCalledWith(2);
  });

  test('a swipe moves one pin and does not also jump to the one it left', () => {
    const onJump = jest.fn();
    const onActiveIndexChange = jest.fn();
    const { getByRole } = render(
      <PinnedMessageBar pins={PINS} activeIndex={0} onJump={onJump} onActiveIndexChange={onActiveIndexChange} />
    );
    const main = getByRole('button', { name: /^Go to pinned message 1 of 3/ });
    pointer(main, 'pointerdown', 200);
    pointer(main, 'pointerup', 120);
    expect(onActiveIndexChange).toHaveBeenLastCalledWith(1);
    // The browser fires a real click after a drag that starts and ends on the
    // same button, and touch-action: pan-y means it is never cancelled.
    fireEvent.click(main);
    expect(onJump).not.toHaveBeenCalled();
    // And the flag is spent, so the next honest tap is not swallowed.
    fireEvent.click(main);
    expect(onJump).toHaveBeenCalledTimes(1);
  });

  test('a press that travels less than the threshold is a tap, not a swipe', () => {
    const onJump = jest.fn();
    const onActiveIndexChange = jest.fn();
    const { getByRole } = render(
      <PinnedMessageBar pins={PINS} activeIndex={0} onJump={onJump} onActiveIndexChange={onActiveIndexChange} />
    );
    const main = getByRole('button', { name: /^Go to pinned message 1 of 3/ });
    pointer(main, 'pointerdown', 200);
    pointer(main, 'pointerup', 188);
    expect(onActiveIndexChange).not.toHaveBeenCalled();
    fireEvent.click(main);
    expect(onJump).toHaveBeenCalledWith(PINS[0]);
  });

  test('an out of range index is clamped rather than blanking the bar', () => {
    // The shell can be one render behind a pin somebody else removed.
    const { getByText } = render(<PinnedMessageBar pins={PINS.slice(0, 2)} activeIndex={7} />);
    expect(getByText('Doors at 9')).toBeInTheDocument();
  });

  test('at most three pins are offered', () => {
    const four = [...PINS, { id: 'd', preview: 'Fourth' }];
    const { container } = render(<PinnedMessageBar pins={four} activeIndex={0} onActiveIndexChange={jest.fn()} />);
    expect(container.querySelectorAll('.cs-pinbar-dot')).toHaveLength(3);
  });

  test('the position dots are decoration, not three overlapping targets', () => {
    const { container } = render(<PinnedMessageBar pins={PINS} activeIndex={0} onActiveIndexChange={jest.fn()} />);
    expect(container.querySelector('.cs-pinbar-dots').getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelectorAll('.cs-pinbar-dot button')).toHaveLength(0);
  });

  test('there is no unpin control when no unpin handler was supplied', () => {
    const { queryByRole } = render(<PinnedMessageBar pins={PINS} activeIndex={0} />);
    expect(queryByRole('button', { name: /^Unpin/ })).toBeNull();
  });
});

describe('accessibility floor', () => {
  const surfaces = () => [
    ['"+" sheet', render(<ComposerPlusSheet {...composerProps()} />)],
    ['pin strip', render(<PinStrip model={{ kind: 'venue', name: 'Kome' }} onChangePlace={jest.fn()} onUnpin={jest.fn()} onOpen={jest.fn()} />)],
    ['pinned message bar', render(
      <PinnedMessageBar
        pins={[{ id: 'a', preview: 'Venmo @maya $12' }, { id: 'b', preview: 'Doors at 9' }]}
        activeIndex={0}
        onActiveIndexChange={jest.fn()}
        onJump={jest.fn()}
        onUnpin={jest.fn()}
      />
    )],
  ];

  test('every control has an accessible name', () => {
    const nameless = [];
    for (const [surface, view] of surfaces()) {
      Array.from(view.container.querySelectorAll('button')).forEach((btn) => {
        if (labelOf(btn).length === 0) nameless.push(`${surface}: ${btn.className}`);
      });
      view.unmount();
    }
    // Reported as a list rather than one failed assertion, so a regression
    // names every control it broke instead of the first.
    expect(nameless).toEqual([]);
  });

  test('every icon-only control carries an aria-label and the hit44 class', () => {
    for (const [, view] of surfaces()) {
      Array.from(view.container.querySelectorAll('button')).forEach((btn) => {
        const visibleText = (btn.textContent || '').trim();
        if (visibleText.length > 0) return; // labelled by its own text
        expect(btn.getAttribute('aria-label')).toBeTruthy();
        expect(btn.className).toContain('hit44');
      });
      view.unmount();
    }
  });

  test('a sheet is a dialog and closes on Escape', () => {
    // App.js's DialogBehavior answers Escape with the close it was handed.
    const EscapeDialog = (props) => {
      React.useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') props.onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      });
      return <FakeDialogBehavior {...props} />;
    };
    const onClose = jest.fn();
    const { getByRole, unmount } = render(<ComposerPlusSheet {...composerProps({ onClose, DialogBehavior: EscapeDialog })} />);
    const dialog = getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-label')).toBe('Send to Friday at Kome');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
  });

  test('opening a sheet drops the keyboard by blurring the message field', () => {
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    expect(document.activeElement).toBe(field);

    const { unmount } = render(<ComposerPlusSheet {...composerProps()} />);
    // Synchronous on mount: the sheet must not rise into a keyboard.
    expect(document.activeElement).not.toBe(field);

    unmount();
    document.body.removeChild(field);
  });

  test('no surface in this folder renders a text input, so the iOS 16px floor is not at risk', () => {
    for (const [, view] of surfaces()) {
      expect(view.container.querySelectorAll('input, textarea, select')).toHaveLength(0);
      view.unmount();
    }
    // And the source agrees, so a later edit cannot slip one in unnoticed.
    ['ComposerPlusSheet.js', 'PinStrip.js', 'PinnedMessageBar.js'].forEach((f) => {
      expect(read(f)).not.toMatch(/<input|<textarea|<select/);
    });
  });

  test('motion is collapsed under prefers-reduced-motion, in this folder\'s own stylesheet', () => {
    expect(CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toContain('.cs-backdrop');
    expect(block).toContain('.cs-sheet');
    expect(block).toContain('.cs-strip-menu');
  });
});

describe('no fake states', () => {
  test('no em dashes anywhere in the folder', () => {
    FILES.forEach((f) => {
      const src = read(f);
      const at = src.indexOf('—');
      expect(`${f}:${at === -1 ? 'clean' : src.slice(Math.max(0, at - 40), at + 40)}`).toBe(`${f}:clean`);
    });
  });

  test('every colour comes from a token, never a literal hex, except the strip ground', () => {
    const declarations = CSS.split('\n').filter((l) => /#[0-9a-fA-F]{3,8}\b/.test(l));
    declarations.forEach((line) => {
      expect(line).toMatch(/--chat-strip-bg/);
    });
    ['ComposerPlusSheet.js', 'PinStrip.js', 'PinnedMessageBar.js'].forEach((f) => {
      expect(read(f)).not.toMatch(/#[0-9a-fA-F]{6}\b/);
    });
  });

  test('the new tokens are declared for both themes', () => {
    const light = CSS.slice(CSS.indexOf(':root {'), CSS.indexOf('[data-theme="dark"]'));
    const dark = CSS.slice(CSS.indexOf('[data-theme="dark"]'));
    expect(light).toContain('--chat-strip-bg:');
    expect(dark).toContain('--chat-strip-bg:');
    // Measurements have no dark variant by design, so they appear once.
    ['--chat-strip-h', '--chat-pinbar-h', '--chat-row-min'].forEach((t) => {
      expect(light).toContain(`${t}:`);
    });
  });

  test('the two pinned-bar controls have a real 44px box and overlays that stay inside the bar', () => {
    expect(CSS).toMatch(/\.cs-pinbar-next,\s*\.cs-pinbar-unpin\s*\{[^}]*width:\s*44px/);
    expect(CSS).not.toMatch(/\.cs-pinbar-next[^{]*\{[^}]*width:\s*28px/);
    expect(CSS).toMatch(/\.cs-pinbar \.cs-pinbar-next::after,\s*\.cs-pinbar \.cs-pinbar-unpin::after\s*\{[^}]*height:\s*100%/);
  });
});
