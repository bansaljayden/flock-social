/**
 * Off a phone, flockcorp.com/app draws the app inside a 375px phone frame on a dark
 * backdrop (App.js makeStyles, phoneContainer with fullBleed off).
 */
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const SKELETON = read('components', 'ui', 'Skeleton.js');

function between(src, open, close) {
  const start = src.indexOf(open);
  if (start === -1) throw new Error(`"${open}" moved`);
  const end = src.indexOf(close, start + open.length);
  if (end === -1) throw new Error(`the close after "${open}" moved`);
  return src.slice(start, end);
}

// The desktop half of phoneContainer: everything after its `} : {`.
const PHONE = (() => {
  const block = between(APP, 'phoneContainer: fullBleed ? {', 'consoleContainer: {');
  return block.slice(block.indexOf('} : {'));
})();
const CONSOLE = between(APP, 'consoleContainer: {', '\n  },');
// The outer wrapper's desktop style: the second branch of its ternary.
const WRAPPER = (() => {
  const block = between(APP, '<div style={fullBleed', '<style>{');
  return block.slice(block.indexOf("      : { minHeight: '100vh'"));
})();
const BOOT_FRAME = between(SKELETON, 'function BootFrame(', '\n}\n');

const FRAME_HEIGHT = "height: 'calc(100vh - 40px - var(--notice-h, 0px))'";
const WRAPPER_PADDING = "padding: 'calc(20px + var(--notice-h, 0px)) 20px 20px'";

function fits(wrapper, frame) {
  const pad = wrapper.match(/padding: 'calc\((\d+)px \+ var\(--notice-h, 0px\)\) (\d+)px (\d+)px'/);
  const height = frame.match(/height: 'calc\(100vh - (\d+)px - var\(--notice-h, 0px\)\)'/);
  const margin = frame.match(/margin: '(\d+)(?:px)? auto'/);
  if (!pad || !height || !margin) return { pad: !!pad, height: !!height, margin: !!margin };
  const around = Number(pad[1]) + Number(pad[3]) + 2 * Number(margin[1]);
  return around === Number(height[1]) ? true : { around, takenOff: Number(height[1]) };
}

describe('the app frame in a desktop browser', () => {
  test('the phone frame is the window less the padding around it, and no taller than a phone', () => {
    expect(PHONE).toContain(FRAME_HEIGHT);
    expect(PHONE).toContain("maxHeight: '812px'");
    expect(PHONE).toContain("margin: '0 auto'");
    expect(PHONE).not.toMatch(/height: '100vh'/);
    expect(fits(WRAPPER, PHONE)).toBe(true);
  });

  test('the admin console frame fits the same way', () => {
    expect(CONSOLE).toContain(FRAME_HEIGHT);
    expect(CONSOLE).toContain("margin: '0 auto'");
    expect(fits(WRAPPER, CONSOLE)).toBe(true);
  });

  test('the space above the frame clears the notice bar while one is up', () => {
    expect(WRAPPER).toContain(WRAPPER_PADDING);
    expect(WRAPPER).toContain("minHeight: '100vh'");
  });

  test('on a phone nothing changed: the shell is the screen and its spacer makes the room', () => {
    const phone = between(APP, 'phoneContainer: fullBleed ? {', '} : {');
    expect(phone).toContain("height: '100dvh'");
    expect(phone).toContain('margin: 0,');
    expect(between(APP, 'notch: fullBleed ? {', '} : {')).toContain("height: 'var(--safe-top)'");
  });
});

describe('the cold-start skeleton draws the same frame', () => {
  test('same padding, same height, same margin, so nothing moves when the app arrives', () => {
    expect(BOOT_FRAME).toContain(WRAPPER_PADDING);
    expect(BOOT_FRAME).toContain(FRAME_HEIGHT);
    expect(BOOT_FRAME).toContain("maxHeight: '812px'");
    expect(BOOT_FRAME).toContain("margin: '0 auto'");
    expect(BOOT_FRAME).not.toMatch(/height: '100vh'/);
    expect(fits(BOOT_FRAME, BOOT_FRAME.slice(BOOT_FRAME.indexOf('aria-busy="true" style={{')))).toBe(true);
  });
});
