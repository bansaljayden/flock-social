// What this covers `components/chat/ChatInputBar.js`, the composer that replaces the two
// inline input rows in `screens/ChatDetail.js` and `screens/DmDetail.js`.

// The haptic is a bridge call, so it is stubbed rather than exercised.
jest.mock('../services/haptics', () => ({ hapticTap: jest.fn() }));

const React = require('react');
const { render, screen, fireEvent, renderHook, act } = require('@testing-library/react');

const ChatInputBar = require('../components/chat/ChatInputBar').default;
const MessageList = require('../components/chat/MessageList').default;
const {
  default: useKeyboardComposer,
  KEYBOARD_HIDE_MS,
  KEYBOARD_SHOW_MS,
} = require('../hooks/useKeyboardComposer');
const { hapticTap } = require('../services/haptics');

const LINE_H = 20;
const PADDING = 20;

let scrollHeightSpy;
let rafSpy;
let cafSpy;

beforeAll(() => {
  scrollHeightSpy = Object.getOwnPropertyDescriptor(
    window.HTMLElement.prototype,
    'scrollHeight'
  );
  Object.defineProperty(window.HTMLTextAreaElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      const lines = String(this.value || '').split('\n').length;
      return lines * LINE_H + PADDING;
    },
  });
  rafSpy = jest.spyOn(window, 'requestAnimationFrame');
  cafSpy = jest.spyOn(window, 'cancelAnimationFrame');
});

// react-scripts turns on jest's `resetMocks`, which strips every mock IMPLEMENTATION
// before each test while leaving the spy in place.
beforeEach(() => {
  rafSpy.mockImplementation((cb) => {
    cb(0);
    return 1;
  });
  cafSpy.mockImplementation(() => {});
  hapticTap.mockClear();
});

afterAll(() => {
  delete window.HTMLTextAreaElement.prototype.scrollHeight;
  if (scrollHeightSpy) {
    Object.defineProperty(window.HTMLElement.prototype, 'scrollHeight', scrollHeightSpy);
  }
  rafSpy.mockRestore();
  cafSpy.mockRestore();
});

const baseProps = (over = {}) => ({
  variant: 'dm',
  threadName: 'Maya',
  value: '',
  onChange: jest.fn(),
  onSend: jest.fn(),
  onCamera: jest.fn(),
  onLibrary: jest.fn(),
  onPlus: jest.fn(),
  ...over,
});

const mount = (over) => {
  const props = baseProps(over);
  const view = render(React.createElement(ChatInputBar, props));
  return { props, view };
};

const field = () => screen.getByRole('textbox');

/* ── 1. growth, and the five-line ceiling ───────────────────────────────── */

describe('the field grows with the text and stops at five lines', () => {
  test.each([
    ['one line of text is one line tall', 'sounds good', '40px', 'hidden'],
    ['an empty field is still one line tall, never zero', '', '40px', 'hidden'],
    ['three lines grow the pill', 'one\ntwo\nthree', '80px', 'hidden'],
    ['five lines is the ceiling', 'a\nb\nc\nd\ne', '120px', 'hidden'],
    ['past five lines the text scrolls inside the box', 'a\nb\nc\nd\ne\nf\ng\nh', '120px', 'auto'],
  ])('%s', (_, value, height, overflowY) => {
    mount({ value });
    expect(field().style.height).toBe(height);
    expect(field().style.overflowY).toBe(overflowY);
  });

  test('the height follows the text back down again', () => {
    const props = baseProps({ value: 'a\nb\nc\nd\ne\nf' });
    const { rerender } = render(React.createElement(ChatInputBar, props));
    expect(field().style.height).toBe('120px');
    rerender(React.createElement(ChatInputBar, { ...props, value: 'a' }));
    expect(field().style.height).toBe('40px');
    expect(field().style.overflowY).toBe('hidden');
  });

  test('typing on the end never collapses the box to measure it; deleting does', () => {
    /* Collapsing to auto lays the column out twice per character, so it is
       kept for the edits that can shrink the box. */
    const props = baseProps({ value: 'a' });
    const { rerender } = render(React.createElement(ChatInputBar, props));
    const el = field();
    const writes = [];
    // The original accessor, from the prototype chain (jsdom's setProperty
    // calls it, so the spy must not call setProperty back).
    let proto = Object.getPrototypeOf(el.style);
    let original = null;
    while (proto && !original) {
      original = Object.getOwnPropertyDescriptor(proto, 'height');
      proto = Object.getPrototypeOf(proto);
    }
    Object.defineProperty(el.style, 'height', {
      configurable: true,
      get() { return original.get.call(this); },
      set(v) { writes.push(v); original.set.call(this, v); },
    });
    for (const value of ['ab', 'abc', 'abc\nd', 'abc\nde']) {
      rerender(React.createElement(ChatInputBar, { ...props, value }));
    }
    expect(writes).not.toContain('auto');
    expect(el.style.height).toBe('60px');
    rerender(React.createElement(ChatInputBar, { ...props, value: 'abc' }));
    expect(writes).toContain('auto');
    expect(el.style.height).toBe('40px');

    // A wider box (a rotated phone) can hold the same text in fewer lines, so
    // a keystroke after the width changes measures from nothing again.
    writes.length = 0;
    Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => 600 });
    rerender(React.createElement(ChatInputBar, { ...props, value: 'abcd' }));
    expect(writes).toContain('auto');
    writes.length = 0;
    rerender(React.createElement(ChatInputBar, { ...props, value: 'abcde' }));
    expect(writes).not.toContain('auto');
  });

  test('the pill keeps its height while the box is measured, and has its own back after', () => {
    const props = baseProps({ value: 'abc\nd' });
    const { rerender } = render(React.createElement(ChatInputBar, props));
    const pill = field().parentElement;
    Object.defineProperty(pill, 'offsetHeight', { configurable: true, get: () => 60 });
    const read = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'scrollHeight');
    const held = [];
    Object.defineProperty(field(), 'scrollHeight', {
      configurable: true,
      get() { held.push([this.style.height, pill.style.minHeight]); return read.get.call(this); },
    });
    rerender(React.createElement(ChatInputBar, { ...props, value: 'abc' }));
    expect(held).toEqual([['auto', '60px']]);
    expect(pill.style.minHeight).toBe('var(--chat-composer-pill-h)');
    expect(field().style.height).toBe('40px');
  });

  test('a width change with no keystroke, or the font arriving, measures from nothing', async () => {
    const observers = [];
    const RealRO = window.ResizeObserver;
    window.ResizeObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} };
    let fontsReady;
    const hadFonts = Object.prototype.hasOwnProperty.call(document, 'fonts');
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise((r) => { fontsReady = r; }) } });
    try {
      render(React.createElement(ChatInputBar, baseProps({ value: 'abc\nd' })));
      const el = field();
      const writes = [];
      let proto = Object.getPrototypeOf(el.style);
      let original = null;
      while (proto && !original) { original = Object.getOwnPropertyDescriptor(proto, 'height'); proto = Object.getPrototypeOf(proto); }
      Object.defineProperty(el.style, 'height', { configurable: true, get() { return original.get.call(this); }, set(v) { writes.push(v); original.set.call(this, v); } });
      const report = (width) => act(() => observers[0].cb([{ contentRect: { width } }]));
      // The first report measures (a composer mounted hidden is first reported
      // when shown); the same width again does nothing.
      report(400.25);
      expect(writes).toContain('auto');
      writes.length = 0;
      report(400.25);
      expect(writes).toEqual([]);
      // A sub-pixel change is a change (clientWidth would round it away).
      report(400.75);
      expect(writes).toContain('auto');
      writes.length = 0;
      await act(async () => { fontsReady(); await Promise.resolve(); });
      expect(writes).toContain('auto');
    } finally {
      window.ResizeObserver = RealRO;
      if (!hadFonts) delete document.fonts;
    }
  });
});

/* ── 2. Enter sends, Shift with Enter does not ──────────────────────────── */

describe('Enter sends and Shift with Enter makes a newline', () => {
  test('Enter with text sends', () => {
    const { props } = mount({ value: 'on my way' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(props.onSend).toHaveBeenCalledTimes(1);
  });

  test('Shift with Enter does not send', () => {
    const { props } = mount({ value: 'on my way' });
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    expect(props.onSend).not.toHaveBeenCalled();
  });

  test('Enter on an empty field sends nothing', () => {
    const { props } = mount({ value: '   ' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(props.onSend).not.toHaveBeenCalled();
  });

  test('the return key on the phone is labelled to agree with that', () => {
    mount({ value: 'hi' });
    expect(field().getAttribute('enterkeyhint')).toBe('send');
  });
});

/* ── 3. the send control exists only when there is something to send ────── */

describe('there is no send button until there is something to send', () => {
  test('an empty field shows the plus and no send control', () => {
    mount({ value: '' });
    expect(screen.queryByLabelText('Send message')).toBeNull();
    expect(screen.getByLabelText('More to send')).toBeTruthy();
  });

  test('whitespace alone is not something to send', () => {
    mount({ value: '   ' });
    expect(screen.queryByLabelText('Send message')).toBeNull();
  });

  test('the plus has no grey square behind it after a message goes', () => {
    // Send and the plus are one DOM button to React.
    const props = baseProps({ value: 'hi' });
    const { rerender } = render(React.createElement(ChatInputBar, props));
    rerender(React.createElement(ChatInputBar, { ...props, value: '' }));
    expect(screen.getByRole('button', { name: 'More to send' }).style.backgroundColor).toBe('transparent');
  });

  test('a caller with no sheet behind the plus gets no plus', () => {
    // The slot is simply empty instead.
    mount({ value: '', onPlus: undefined });
    expect(screen.queryByLabelText('More to send')).toBeNull();
    expect(screen.queryByLabelText('Send message')).toBeNull();
  });

  test('one character turns the plus into send', () => {
    mount({ value: 'k' });
    expect(screen.getByLabelText('Send message')).toBeTruthy();
    expect(screen.queryByLabelText('More to send')).toBeNull();
  });

  test('a photo waiting to go arms send with no caption', () => {
    // The one exception to the empty-field rule, and it is deliberate: a
    // caption-free photo would otherwise have no way out of the preview bar.
    mount({ value: '', pendingImage: 'data:image/png;base64,iVBORw0KGgo=' });
    expect(screen.getByLabelText('Send message')).toBeTruthy();
  });

  test('the send control is never rendered disabled', () => {
    mount({ value: 'ready' });
    expect(screen.getByLabelText('Send message').disabled).toBe(false);
  });

  test('a disabled composer shows the reason and no send control', () => {
    mount({
      value: 'hello',
      disabled: true,
      disabledReason: 'You cannot message this account. Unblock them in Settings to write again.',
    });
    expect(screen.queryByLabelText('Send message')).toBeNull();
    expect(
      screen.getByText('You cannot message this account. Unblock them in Settings to write again.')
    ).toBeTruthy();
  });
});

/* ── 4. the placeholder ─────────────────────────────────────────────────── */

describe('the placeholder says where you are', () => {
  test.each([
    ['a DM says "Send a chat"', 'dm', 'Maya', 'Send a chat'],
    ['a flock names the flock', 'flock', 'Friday at Kome', 'Message Friday at Kome'],
    ['a flock with no name yet falls back rather than printing "Message undefined"', 'flock', '', 'Send a chat'],
  ])('%s', (_, variant, threadName, placeholder) => {
    mount({ variant, threadName });
    expect(field().getAttribute('placeholder')).toBe(placeholder);
  });

  test('a long name stays on one line, so an empty box is not four lines tall', () => {
    const css = require('fs').readFileSync(require('path').join(__dirname, '..', 'components', 'chat', 'chatInput.css'), 'utf8');
    const rule = (selector) => css.slice(css.indexOf(`\n${selector} {`), css.indexOf('\n}', css.indexOf(`\n${selector} {`)));
    expect(rule('.chat-composer-field::placeholder')).toMatch(/white-space: nowrap;\s+overflow: hidden;\s+text-overflow: ellipsis;/);
    expect(rule('.chat-composer-field')).toContain('text-overflow: ellipsis;');
  });
});

/* ── 5. the accessibility floor ─────────────────────────────────────────── */

describe('every icon-only control is labelled and finger sized', () => {
  const everything = {
    value: 'a caption',
    variant: 'flock',
    threadName: 'Friday at Kome',
    replyTo: { id: 4, sender: 'Maya', preview: 'is anyone driving' },
    pendingImage: 'data:image/png;base64,iVBORw0KGgo=',
    sharingLocation: true,
  };

  test('no button reaches the screen without a name', () => {
    mount(everything);
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(0);
    const unnamed = buttons.filter(
      (b) => !b.getAttribute('aria-label') && !(b.textContent || '').trim()
    );
    expect(unnamed).toEqual([]);
  });

  test('every button carries the 44pt hit class', () => {
    mount(everything);
    const missing = screen
      .getAllByRole('button')
      .filter((b) => !b.className.split(/\s+/).includes('hit44'))
      .map((b) => b.getAttribute('aria-label') || b.textContent);
    expect(missing).toEqual([]);
  });

  test('the field is named for the conversation, not left to the placeholder', () => {
    mount({ variant: 'dm', threadName: 'Maya' });
    expect(field().getAttribute('aria-label')).toBe('Message Maya');
    expect(field().getAttribute('placeholder')).toBe('Send a chat');
  });

  test('the field stays at 16px so iOS does not zoom the screen on focus', () => {
    mount({ value: 'hi' });
    // The size lives on .chat-composer-field in chatInput.css, which jsdom does not
    // apply, so the class is what is asserted here.
    expect(field().className.split(/\s+/)).toContain('chat-composer-field');
  });

  test('the polite region is in the tree before there is anything to say', () => {
    // A region created together with its own first message is an element insertion, and
    // VoiceOver routinely says nothing about one.
    const props = baseProps({ disabledReason: '' });
    const { container, rerender } = render(React.createElement(ChatInputBar, props));

    const region = container.querySelector('[aria-live="polite"]');
    expect(region).toBeTruthy();
    expect(region.textContent).toBe('');

    rerender(React.createElement(ChatInputBar, {
      ...props,
      disabled: true,
      disabledReason: 'This flock ended. You can still read it.',
    }));

    expect(container.querySelector('[aria-live="polite"]')).toBe(region);
    expect(region.textContent).toBe('This flock ended. You can still read it.');
  });
});

/* ── 6. the banner does not depend on the field being off ───────────────── */

describe('a live field can still carry a banner', () => {
  // Gating the sentence on `disabled` made that combination unreachable from the props.
  const notConnected = 'Not connected yet. Your first message goes with a friend request.';

  test('the sentence renders with the field still live', () => {
    mount({ value: 'hey, it is Sam', disabledReason: notConnected });
    expect(screen.getByText(notConnected)).toBeTruthy();
    expect(field().disabled).toBe(false);
    expect(screen.getByLabelText('Send message')).toBeTruthy();
  });

  test('and it still sends', () => {
    const { props } = mount({ value: 'hey, it is Sam', disabledReason: notConnected });
    fireEvent.click(screen.getByLabelText('Send message'));
    expect(props.onSend).toHaveBeenCalledTimes(1);
  });

  test('a composer that is off with nothing to say draws no sentence', () => {
    const { view } = mount({ disabled: true, disabledReason: '' });
    expect(view.container.querySelector('[aria-live="polite"]').textContent).toBe('');
  });
});

/* ── 7. one send path ───────────────────────────────────────────────────── */

describe('sending is one path, and the haptic is on it', () => {
  test('the return key sends once and buzzes once', () => {
    const { props } = mount({ value: 'on my way' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(hapticTap).toHaveBeenCalledTimes(1);
  });

  test('the send button sends once and buzzes once', () => {
    const { props } = mount({ value: 'on my way' });
    fireEvent.click(screen.getByLabelText('Send message'));
    expect(props.onSend).toHaveBeenCalledTimes(1);
    expect(hapticTap).toHaveBeenCalledTimes(1);
  });

  test('a send that cannot happen does not buzz', () => {
    const { props } = mount({ value: '   ' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(props.onSend).not.toHaveBeenCalled();
    expect(hapticTap).not.toHaveBeenCalled();
  });
});

/* ── 8. the caret ───────────────────────────────────────────────────────── */

describe('the caret colour is not inline', () => {
  test('nothing writes caret-color inline', () => {
    mount({ value: 'hi' });
    expect(field().getAttribute('style')).not.toMatch(/caret-color/);
  });
});

/* ── the controls call what they say they call ──────────────────────────── */

describe('the buttons are wired to their props', () => {
  test('the camera opens the camera', () => {
    const { props } = mount({ value: '' });
    fireEvent.click(screen.getByLabelText('Take a photo'));
    expect(props.onCamera).toHaveBeenCalledTimes(1);
  });

  test('the library icon inside the pill opens the library', () => {
    const { props } = mount({ value: '' });
    fireEvent.click(screen.getByLabelText('Choose a photo from your library'));
    expect(props.onLibrary).toHaveBeenCalledTimes(1);
  });

  test('the library icon steps aside once there is text', () => {
    mount({ value: 'typing' });
    expect(screen.queryByLabelText('Choose a photo from your library')).toBeNull();
  });

  test('the plus opens the composer sheet', () => {
    const { props } = mount({ value: '' });
    fireEvent.click(screen.getByLabelText('More to send'));
    expect(props.onPlus).toHaveBeenCalledTimes(1);
  });

  test('typing reports the new value up, not a DOM event', () => {
    const { props } = mount({ value: '' });
    fireEvent.change(field(), { target: { value: 'yes' } });
    expect(props.onChange).toHaveBeenCalledWith('yes');
  });
});

/* ── 9. the keyboard dock: the state it opens into, and what it leaves ──── */


const installViewport = (height) => {
  const bound = {};
  const vv = {
    height,
    offsetTop: 0,
    addEventListener: (type, fn) => { bound[type] = fn; },
    removeEventListener: (type, fn) => { if (bound[type] === fn) delete bound[type]; },
    bound,
  };
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    writable: true,
    value: vv,
  });
  return vv;
};

// Nothing here may be loaded or awaited for the bar to move.
const keys = (name, height) => {
  const event = new Event(name);
  if (height !== undefined) event.keyboardHeight = height;
  act(() => { window.dispatchEvent(event); });
};
const asIPhone = () => {
  const touched = [];
  const Keyboard = new Proxy({}, {
    get: (_, prop) => { touched.push(String(prop)); return () => new Promise(() => {}); },
  });
  window.Capacitor = { isNativePlatform: () => true, Plugins: { Keyboard } };
  return touched;
};

describe('the keyboard dock reads the state the chat opens into', () => {
  afterEach(() => {
    delete window.visualViewport;
    delete window.Capacitor;
  });

  test('a keyboard already up at mount is read on the first paint', () => {
    installViewport(window.innerHeight - 300);
    const { result } = renderHook(() => useKeyboardComposer());
    expect(result.current.keyboardHeight).toBe(300);
    expect(result.current.bottomInset).toBe(300);
  });

  test('a keyboard that is down at mount commits nothing', () => {
    installViewport(window.innerHeight);
    const { result } = renderHook(() => useKeyboardComposer());
    expect(result.current.bottomInset).toBe(0);
    expect(result.current.transitioning).toBe(false);
  });

  test('on an iPhone the first will-show after the mount moves the bar, with no plugin loaded', () => {
    // The message box stayed under the keys on every iPhone.
    jest.useFakeTimers();
    try {
      const touched = asIPhone();
      installViewport(window.innerHeight);   // resize: 'none', so it never changes
      const bar = document.createElement('div');
      const { result } = renderHook(() => useKeyboardComposer());
      act(() => { result.current.registerBar(bar); });

      keys('keyboardWillShow', 336);
      expect(bar.style.transform).toBe('translate3d(0, -336px, 0)');
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });

      expect(result.current.bottomInset).toBe(336);
      expect(result.current.transitioning).toBe(false);
      expect(bar.style.transform).toBe('');
      expect(touched).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a viewport that did not move cannot drop the bar behind a keyboard that is up', () => {
    jest.useFakeTimers();
    try {
      asIPhone();
      const vv = installViewport(window.innerHeight);
      const { result } = renderHook(() => useKeyboardComposer());
      keys('keyboardWillShow', 336);
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });
      act(() => { vv.bound.resize(); jest.advanceTimersByTime(100); });
      expect(result.current.bottomInset).toBe(336);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a keyboard already up on an iPhone is read from the height the shell wrote down', () => {
    asIPhone();
    installViewport(window.innerHeight);
    document.documentElement.style.setProperty('--kb-height', '336px');
    try {
      const { result } = renderHook(() => useKeyboardComposer());
      expect(result.current.bottomInset).toBe(336);
      expect(result.current.transitioning).toBe(false);
    } finally {
      document.documentElement.style.removeProperty('--kb-height');
    }
  });

  test('a second will-show naming the same height moves nothing twice, and a different one still moves', () => {
    jest.useFakeTimers();
    try {
      asIPhone();
      const bar = document.createElement('div');
      const { result } = renderHook(() => useKeyboardComposer());
      act(() => { result.current.registerBar(bar); });
      keys('keyboardWillShow', 336);
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });

      keys('keyboardWillShow', 336);
      expect(result.current.transitioning).toBe(false);
      expect(bar.style.transform).toBe('');

      // The emoji keyboard changes height while open and reports a second show.
      keys('keyboardWillShow', 420);
      expect(result.current.transitioning).toBe(true);
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });
      expect(result.current.bottomInset).toBe(420);
      expect(bar.style.transform).toBe('');
    } finally {
      jest.useRealTimers();
    }
  });

  test('going down, the layout comes first and both elements travel to it', () => {
    jest.useFakeTimers();
    try {
      asIPhone();
      const bar = document.createElement('div');
      const { result } = renderHook(() => useKeyboardComposer());
      act(() => { result.current.registerBar(bar); });
      keys('keyboardWillShow', 336);
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });

      keys('keyboardWillHide');
      expect(result.current.bottomInset).toBe(0);
      expect(result.current.transitioning).toBe(true);
      expect(bar.style.transform).toBe('translate3d(0, 0px, 0)');
      act(() => { jest.advanceTimersByTime(KEYBOARD_HIDE_MS); });
      expect(result.current.transitioning).toBe(false);
      expect(bar.style.transform).toBe('');
    } finally {
      jest.useRealTimers();
    }
  });

  test('the tail of an interrupted fall does not bury the bar, and a real did-hide still lowers it', () => {
    jest.useFakeTimers();
    try {
      asIPhone();
      const { result } = renderHook(() => useKeyboardComposer());
      keys('keyboardWillShow', 336);
      act(() => { jest.advanceTimersByTime(2000); });
      keys('keyboardWillHide');
      act(() => { jest.advanceTimersByTime(100); });
      keys('keyboardWillShow', 336);          // tapped back in, part way down
      act(() => { jest.advanceTimersByTime(150); });
      keys('keyboardDidHide');                // the fall it interrupted, reporting late
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });
      expect(result.current.bottomInset).toBe(336);

      act(() => { jest.advanceTimersByTime(5000); });
      keys('keyboardDidHide');                // the will-hide never came
      act(() => { jest.advanceTimersByTime(KEYBOARD_HIDE_MS); });
      expect(result.current.bottomInset).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('on an iPhone focus leaving the field moves nothing, because the keys say when they go', () => {
    jest.useFakeTimers();
    try {
      asIPhone();
      const input = document.createElement('textarea');
      const { result } = renderHook(() => useKeyboardComposer());
      act(() => { result.current.registerInput(input); });
      keys('keyboardWillShow', 336);
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });

      act(() => { input.dispatchEvent(new Event('focusout')); });   // a tap on Send
      act(() => { jest.advanceTimersByTime(KEYBOARD_HIDE_MS); });
      expect(result.current.bottomInset).toBe(336);

      keys('keyboardWillHide');
      expect(result.current.bottomInset).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a short thread stays put while the bar rises over it, and a long one rides up, clipped under the header', () => {
    jest.useFakeTimers();
    try {
      asIPhone();
      const list = document.createElement('div');
      list.appendChild(document.createElement('p'));
      const size = (scroll, client) => {
        Object.defineProperty(list, 'scrollHeight', { value: scroll, configurable: true });
        Object.defineProperty(list, 'clientHeight', { value: client, configurable: true });
      };
      const { result } = renderHook(() => useKeyboardComposer());
      act(() => { result.current.registerList(list); });

      size(600, 600);
      keys('keyboardWillShow', 300);
      expect(list.style.transform).toMatch(/^translate3d\(0, -?0px, 0\)$/);
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });
      keys('keyboardWillHide');
      act(() => { jest.advanceTimersByTime(KEYBOARD_HIDE_MS); });

      size(2000, 600);
      keys('keyboardWillShow', 300);
      expect(list.style.transform).toBe('translate3d(0, -300px, 0)');
      expect(list.style.clipPath).toBe('inset(300px 0px 0px 0px)');
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });
      expect(list.style.clipPath).toBe('');
    } finally {
      jest.useRealTimers();
    }
  });

  test('a tap on Send, which lowers the keys, still lands the thread on the message it sent', () => {
    // On an iPhone the keys start down while the list is still gliding to the new row.
    jest.useFakeTimers();
    try {
      asIPhone();
      const line = (id) => ({ id, sender: 'You', senderId: 1, text: 'hi', sentAt: '2026-09-05T20:00:00', message_type: 'text' });
      let dock = null;
      const Chat = ({ rows }) => {
        dock = useKeyboardComposer();
        return React.createElement(MessageList, { rows, myId: 1, colourFor: () => 'rgb(224, 76, 90)', registerScroller: dock.registerList });
      };
      const { container, rerender } = render(React.createElement(Chat, { rows: [line('a')] }));
      // 2000 of thread in a box of 600, which the keys take 300 of while they are up.
      const list = container.querySelector('.chat-scroller');
      let thread = 2000;
      let top = 1400;
      Object.defineProperty(list, 'scrollHeight', { get: () => thread, configurable: true });
      Object.defineProperty(list, 'clientHeight', { get: () => 600 - dock.bottomInset, configurable: true });
      Object.defineProperty(list, 'scrollTop', { get: () => top, set: (v) => { top = v; }, configurable: true });
      list.scrollTo = () => {};                          // the glide, which has not moved yet
      keys('keyboardWillShow', 300);
      act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); });
      expect(top).toBe(1700);

      thread = 2060;
      rerender(React.createElement(Chat, { rows: [line('a'), line('b')] }));
      keys('keyboardWillHide');
      act(() => { jest.advanceTimersByTime(KEYBOARD_HIDE_MS); });
      expect(top).toBe(1460);
    } finally {
      jest.useRealTimers();
    }
  });

  test('a thread that says where it is putting its newest message is not put back where the keys found it', () => {
    jest.useFakeTimers();
    try {
      asIPhone();
      let dock = null;
      const Dock = () => { dock = useKeyboardComposer(); return null; };
      render(React.createElement(Dock));
      // 2000 of thread in a box of 600, which the keys take 300 of while they are up.
      const list = document.createElement('div');
      Object.defineProperty(list, 'scrollHeight', { value: 2000, configurable: true });
      Object.defineProperty(list, 'clientHeight', { get: () => 600 - dock.bottomInset, configurable: true });
      act(() => { dock.registerList(list); });
      const up = () => { keys('keyboardWillShow', 300); act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); }); };
      const down = () => { keys('keyboardWillHide'); act(() => { jest.advanceTimersByTime(KEYBOARD_HIDE_MS); }); };

      // Read 60 above the end with nothing said: the same 60 either side of the slide.
      list.scrollTop = 1340;
      up();
      expect(list.scrollTop).toBe(1640);
      down();
      expect(list.scrollTop).toBe(1340);

      // 60 short of the end and on its way there: it lands on the end, keys going or coming.
      up();
      list.dataset.holds = 'end';
      down();
      expect(list.scrollTop).toBe(1400);
      list.scrollTop = 1340;
      up();
      expect(list.scrollTop).toBe(1700);

      // Holding its newest message at the top, 500 above the end: the room the keys give back
      // shows what is under it, and the list does not move.
      list.scrollTop = 1200;
      list.dataset.holds = 'row';
      down();
      expect(list.scrollTop).toBe(1200);
      // Keys coming up take their room from the top, as they do for any thread.
      up();
      expect(list.scrollTop).toBe(1500);
    } finally {
      jest.useRealTimers();
    }
  });

  test('keys that a drag puts away from a held newest message show what is under it', () => {
    jest.useFakeTimers();
    try {
      asIPhone();
      let dock = null;
      const Dock = () => { dock = useKeyboardComposer(); return null; };
      render(React.createElement(Dock));
      // 2000 of thread in a box of 600, which the keys take 300 of while they are up.
      const list = document.createElement('div');
      Object.defineProperty(list, 'scrollHeight', { value: 2000, configurable: true });
      Object.defineProperty(list, 'clientHeight', { get: () => 600 - dock.bottomInset, configurable: true });
      act(() => { dock.registerList(list); dock.registerInput(document.createElement('textarea')); });
      const up = () => { keys('keyboardWillShow', 300); act(() => { jest.advanceTimersByTime(KEYBOARD_SHOW_MS); }); };
      const down = () => { keys('keyboardWillHide'); act(() => { jest.advanceTimersByTime(KEYBOARD_HIDE_MS); }); };
      const touch = (type, y) => dock.dismissOnDrag({ type, touches: [{ clientY: y }] });

      // Held 500 above the end. The drag scrolls the list 40 as it goes, and MessageList takes
      // its mark off for that: the list still stays where the finger left it.
      up();
      list.scrollTop = 1200;
      list.dataset.holds = 'row';
      touch('touchstart', 300);
      list.scrollTop = 1160;
      delete list.dataset.holds;
      touch('touchmove', 340);
      down();
      expect(list.scrollTop).toBe(1160);

      // Once. Read 200 above the end after that: the same 200 either side of the slide.
      up();
      list.scrollTop = 1500;
      down();
      expect(list.scrollTop).toBe(1200);
    } finally {
      jest.useRealTimers();
    }
  });

  test('unmount releases every listener and the pending timer', () => {
    asIPhone();
    const vv = installViewport(window.innerHeight);
    const input = document.createElement('textarea');
    const removeInputListener = jest.spyOn(input, 'removeEventListener');
    const bar = document.createElement('div');
    const { result, unmount } = renderHook(() => useKeyboardComposer());
    act(() => { result.current.registerInput(input); result.current.registerBar(bar); });
    expect(Object.keys(vv.bound).sort()).toEqual(['resize', 'scroll']);

    jest.useFakeTimers();
    try {
      keys('keyboardWillShow', 300);
      expect(jest.getTimerCount()).toBeGreaterThan(0);
      unmount();
      expect(jest.getTimerCount()).toBe(0);
      expect(vv.bound).toEqual({});
      expect(removeInputListener).toHaveBeenCalledWith('focusout', expect.any(Function));

      const at = bar.style.transform;
      keys('keyboardWillShow', 420);
      keys('keyboardWillHide');
      expect(bar.style.transform).toBe(at);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a short phone keeps room for the messages while typing', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');

  test('the box stops at three lines where the stylesheet caps it there', () => {
    const real = window.getComputedStyle;
    window.getComputedStyle = (el, ...rest) => {
      const style = real(el, ...rest);
      if (el && el.tagName === 'TEXTAREA') return { ...style, maxHeight: '80px' };
      return style;
    };
    try {
      mount({ value: 'a\nb\nc\nd\ne' });
      expect(field().style.height).toBe('80px');
      expect(field().style.overflowY).toBe('auto');
    } finally {
      window.getComputedStyle = real;
    }
  });

  test('the cap is three lines under 700px of height, five above', () => {
    const css = read('components', 'chat', 'chatInput.css');
    expect(css).toMatch(/--chat-composer-pill-max-h: 120px;/);
    expect(css).toMatch(/@media \(max-height: 699px\) \{\n\s+:root \{ --chat-composer-pill-max-h: 80px; \}\n\}/);
  });

  test('the notification ask waits while the keys are up, in a plan chat and a DM', () => {
    expect(read('screens', 'ChatDetail.js')).toMatch(/!notifAskDismissed && keyboard\.bottomInset === 0 && \(/);
    expect(read('screens', 'DmDetail.js')).toMatch(/!notifAskDismissed && keyboard\.bottomInset === 0 && \(/);
  });
});
