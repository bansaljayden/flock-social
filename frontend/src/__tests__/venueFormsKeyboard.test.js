/**
 * THE OWNER'S FORMS STAY ABOVE THE KEYBOARD.
 *
 * The deal and event forms are drawn in App.js, outside the screens/ sweep in
 * scrollBoxKeyboard.test.js, so they are checked here as rendered: every text
 * field sits in one box the hook keeps, and that box ends with the empty
 * element the hook sizes. The dashboard's own dialogs must sit beside its page
 * scroll box, or typing in one would scroll the page behind it too.
 */
import React from 'react';
import { render, fireEvent, screen } from '@testing-library/react';
import { PromoModal, EventModal } from '../App';

const colors = { navy: '#112', creamDark: '#ccc', red: '#c00' };

const checkBox = (container) => {
  const fields = [...container.querySelectorAll('input:not([type="checkbox"]), textarea')];
  expect(fields.length).toBeGreaterThan(0);
  const boxes = new Set(fields.map((f) => f.closest('[data-kb-scroll]')));
  expect(boxes.size).toBe(1);
  const box = [...boxes][0];
  expect(box).not.toBeNull();
  expect(box.style.overflowY).toBe('auto');
  // A flex box would squeeze the room back to nothing.
  expect(box.style.display).not.toBe('flex');
  const room = box.lastElementChild;
  expect(room.getAttribute('aria-hidden')).toBe('true');
  expect(room.childNodes.length).toBe(0);
  // React must not own the room's height: a style prop would reset it.
  expect(room.hasAttribute('style')).toBe(false);
  fields.forEach((f) => expect(f.closest('[data-kb-keep]')).not.toBeNull());
  return { box, room, fields };
};

const keysUp = (height) => {
  const e = new Event('keyboardWillShow');
  e.keyboardHeight = height;
  window.dispatchEvent(e);
};

describe('the owner\'s deal and event forms', () => {
  test('the deal form keeps every field, the custom time and days included', () => {
    const { container } = render(<PromoModal editing={null} onSave={() => {}} onCancel={() => {}} colors={colors} />);
    screen.getAllByRole('combobox').forEach((s) => fireEvent.change(s, { target: { value: 'Custom' } }));
    checkBox(container);
  });

  test('the event form keeps every field', () => {
    const { container } = render(<EventModal editing={null} onSave={() => {}} onCancel={() => {}} colors={colors} />);
    checkBox(container);
  });

  test('the form makes room when the keys come up, and gives it back when they go', () => {
    const { container } = render(<PromoModal editing={null} onSave={() => {}} onCancel={() => {}} colors={colors} />);
    const { box, room, fields } = checkBox(container);
    const rect = (top, bottom) => () => ({ top, bottom, left: 0, right: 320, width: 320, height: bottom - top });
    box.getBoundingClientRect = rect(0, window.innerHeight);
    const before = window.innerHeight;
    room.getBoundingClientRect = rect(before - 16, before - 16);
    fields[0].focus();
    keysUp(300);
    // The keys, less the box's own 16px of bottom padding, plus the 12px gap.
    expect(parseFloat(room.style.height)).toBe(300 - 16 + 12);
    window.dispatchEvent(new Event('keyboardWillHide'));
    expect(parseFloat(room.style.height)).toBe(0);
  });
});

describe('the dashboard\'s dialogs', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8').replace(/\r\n/g, '\n');

  test('sit after the page\'s scroll box has closed', () => {
    const room = src.indexOf('<div ref={kbSpacerRef} aria-hidden="true" />\n        </div>');
    expect(room).toBeGreaterThan(src.indexOf('<div ref={pageRef}'));
    for (const dialog of ['{showUpgradeModal && (', '{venueLogoPicker && (', '{showPromoModal && (', '{showEventModal && (', '{showHoursModal && (']) {
      expect(src.indexOf(dialog)).toBeGreaterThan(room);
    }
  });

  // Without it a text box keeps the browser's own width, and the closing time
  // and the delete button ran off the side of a 390pt phone.
  test('every box in the hours editor can shrink to the row it is in', () => {
    const editor = src.slice(src.indexOf('{showHoursModal && ('));
    const boxes = editor.match(/<input [^\n]*/g);
    expect(boxes).toHaveLength(3);
    boxes.forEach((b) => expect(b).toContain('style={hoursInput}'));
    expect(src).toMatch(/const hoursInput = \{ flex: 1, minWidth: 0,/);
  });

  test('an empty hours row is not saved', () => {
    expect(src).toContain('await updateVenueProfile({ operatingHours: filled });');
  });
});
