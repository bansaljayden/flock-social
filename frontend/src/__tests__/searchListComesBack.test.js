/** Closing a place opened from the search list wiped the list, so the search had to be typed again. */

import React, { useRef, useCallback, useEffect } from 'react';
import { render } from '@testing-library/react';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const LIST = read('components', 'SearchResultsOverlay.js');
const SHEET = read('components', 'overlays', 'VenueDetailSheet.js');

const start = APP.indexOf('  const listUnderSheetRef = useRef(false);');
const end = APP.indexOf('\n', APP.indexOf('useEffect(() => { if (!venueDetailModal) listUnderSheetRef.current = false; }, [venueDetailModal]);', start));
const block = APP.slice(start, end);
const hooks = new Function('useRef', 'useCallback', 'useEffect', 'venueDetailModal', 'setShowSearchResults',
  `${block}\nreturn { keepListUnderSheet, reopenSearchList };`);

function Harness({ modal, setShowSearchResults, out }) {
  Object.assign(out, hooks(useRef, useCallback, useEffect, modal, setShowSearchResults));
  return null;
}

test('a place opened from the list goes back to the list when its sheet is closed, once', () => {
  const setShowSearchResults = jest.fn();
  const out = {};
  const { rerender } = render(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} />);
  out.keepListUnderSheet();
  rerender(<Harness modal={{ name: 'Kome' }} setShowSearchResults={setShowSearchResults} out={out} />);
  out.reopenSearchList();
  expect(setShowSearchResults).toHaveBeenCalledTimes(1);
  expect(setShowSearchResults).toHaveBeenCalledWith(true);
  out.reopenSearchList();
  expect(setShowSearchResults).toHaveBeenCalledTimes(1);
});

test('a sheet that closed some other way leaves no list to come back to', () => {
  const setShowSearchResults = jest.fn();
  const out = {};
  const { rerender } = render(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} />);
  out.keepListUnderSheet();
  rerender(<Harness modal={{ name: 'Kome' }} setShowSearchResults={setShowSearchResults} out={out} />);
  rerender(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} />);
  rerender(<Harness modal={{ name: 'A map pin' }} setShowSearchResults={setShowSearchResults} out={out} />);
  out.reopenSearchList();
  expect(setShowSearchResults).not.toHaveBeenCalled();
});

test('the list marks itself before it hides, and the sheet asks for it back on every close the user makes', () => {
  expect(start).toBeGreaterThan(-1);
  const tap = LIST.slice(LIST.indexOf('if (keepListUnderSheet) keepListUnderSheet();'));
  expect(tap.indexOf('setShowSearchResults(false);')).toBeGreaterThan(-1);
  expect(tap.indexOf('setShowSearchResults(false);')).toBeLessThan(tap.indexOf('openVenueDetail('));
  expect(SHEET).toMatch(/const closeVenueDetail = \(\) => \{ if \(reopenSearchList\) reopenSearchList\(\); setVenueDetailModal\(null\); \};/);
  expect(SHEET).toMatch(/<PlaceNotLoaded [^\n]*onClose=\{\(\) => \{ if \(reopenSearchList\) reopenSearchList\(\); setVenueDetailModal\(null\); \}\}/);
  expect(APP).toMatch(/setVenueDetailModal=\{closeVenueDetailSheet\}\n\s*reopenSearchList=\{reopenSearchList\}/);
  expect(APP).toMatch(/handleVenueQueryChange,\n\s*keepListUnderSheet,\n\s*openVenueDetail,/);
});

test("the card shown when a place's page cannot download goes back to the list too", () => {
  expect(APP).toMatch(/const VenueDetailUnavailable = \(\{[^}]*reopenSearchList[^}]*\}\) => \{\n  const close = \(\) => \{ rearmVenueDetailSheet\(\); if \(reopenSearchList\) reopenSearchList\(\); setVenueDetailModal\(null\); \};/);
});
