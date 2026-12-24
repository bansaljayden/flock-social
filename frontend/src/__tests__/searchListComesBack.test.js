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
const hooks = new Function('useRef', 'useCallback', 'useEffect', 'venueDetailModal', 'setShowSearchResults', 'showSearchResults',
  `${block}\nreturn { keepListUnderSheet, reopenSearchList, takeListScroll };`);

function Harness({ modal, setShowSearchResults, out, shown = false }) {
  Object.assign(out, hooks(useRef, useCallback, useEffect, modal, setShowSearchResults, shown));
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
  const tap = LIST.slice(LIST.indexOf('if (keepListUnderSheet) keepListUnderSheet(listRef.current ? listRef.current.scrollTop : 0, listPlaces);'));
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

test('back from the sheet, the list opens where it was left, once', () => {
  const setShowSearchResults = jest.fn();
  const out = {};
  const { rerender } = render(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} />);
  out.keepListUnderSheet(340, 'p-kome|p-sola');
  rerender(<Harness modal={{ name: 'Kome' }} setShowSearchResults={setShowSearchResults} out={out} />);
  out.reopenSearchList();
  expect(out.takeListScroll('p-kome|p-sola')).toBe(340);
  expect(out.takeListScroll('p-kome|p-sola')).toBe(0);
});

test('a list that comes back holding other places starts at the top', () => {
  const setShowSearchResults = jest.fn();
  const out = {};
  const { rerender } = render(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} />);
  out.keepListUnderSheet(340, 'p-kome|p-sola');
  rerender(<Harness modal={{ name: 'Kome' }} setShowSearchResults={setShowSearchResults} out={out} />);
  out.reopenSearchList();
  expect(out.takeListScroll('p-pizza|p-slice')).toBe(0);
});

test('a list closed before it took its spot back leaves nothing for a later open', () => {
  const setShowSearchResults = jest.fn();
  const out = {};
  const { rerender } = render(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} />);
  out.keepListUnderSheet(340, 'p-kome|p-sola');
  rerender(<Harness modal={{ name: 'Kome' }} setShowSearchResults={setShowSearchResults} out={out} />);
  out.reopenSearchList();
  rerender(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} shown />);
  rerender(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} shown={false} />);
  expect(out.takeListScroll('p-kome|p-sola')).toBe(0);
});

test('a list opened afresh after the sheet closed some other way starts at the top', () => {
  const setShowSearchResults = jest.fn();
  const out = {};
  const { rerender } = render(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} />);
  out.keepListUnderSheet(340, 'p-kome|p-sola');
  rerender(<Harness modal={{ name: 'Kome' }} setShowSearchResults={setShowSearchResults} out={out} />);
  rerender(<Harness modal={null} setShowSearchResults={setShowSearchResults} out={out} />);
  expect(out.takeListScroll('p-kome|p-sola')).toBe(0);
});

jest.mock('../lib/tableSummaries', () => ({ ...jest.requireActual('../lib/tableSummaries'), useTableSummaries: () => ({}) }));

test('the list hands over its scroll position on a tap and takes it back when it opens', () => {
  const { fireEvent, screen } = require('@testing-library/react');
  const SearchResultsOverlay = require('../components/SearchResultsOverlay').default;
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get() { return this.flockTop || 0; },
    set(v) { this.flockTop = v; },
  });
  try {
    const none = () => null;
    const venue = { place_id: 'p-kome', name: 'Kome', addr: '1 Main St', stars: 4.5, price: '$$', crowd: 40, location: { latitude: 40.6, longitude: -75.4 } };
    const keep = jest.fn();
    const { container } = render(
      <SearchResultsOverlay
        DialogBehavior={none} EmptyMark={none} ListSkeleton={none} crowdColorFor={none} crowdInkFor={none} ownerReportShown={none}
        allVenues={[venue]} budgetFilteredVenues={[venue]}
        colors={{ navy: '#1a3a5c', navyBg: '#1a3a5c', borderDefault: '#ccc', textTertiary: '#999', steel: '#456' }}
        crowdPredictions={{}} handleVenueQueryChange={() => {}} keepListUnderSheet={keep} openVenueDetail={() => {}}
        searchResultsInputRef={{ current: null }} searchResultsSort="recommended" setSearchResultsSort={() => {}}
        setShowSearchDropdown={() => {}} setShowSearchResults={() => {}} setVenueQuery={() => {}} setVenueResults={() => {}}
        tableParty={2} takeListScroll={(places) => (places === 'p-kome' ? 340 : 0)} userLocation={null} venueLoadError={null} venueQuery="dinner"
        SearchInputLocal={({ initialValue, onCommit, inputRef, ...rest }) => <input defaultValue={initialValue} {...rest} />}
        venueSearching={false}
      />,
    );
    const list = [...container.querySelectorAll('div')].find((d) => d.style.overflowY === 'auto' && d.style.padding === '4px 12px 80px');
    expect(list.scrollTop).toBe(340);
    list.scrollTop = 410;
    fireEvent.click(screen.getByRole('button', { name: /Kome/ }));
    expect(keep).toHaveBeenCalledWith(410, 'p-kome');
  } finally {
    delete HTMLElement.prototype.scrollTop;
  }
});

test('while results are still loading the list keeps its place to come back to', () => {
  const SearchResultsOverlay = require('../components/SearchResultsOverlay').default;
  const none = () => null;
  const take = jest.fn(() => 340);
  const props = {
    DialogBehavior: none, EmptyMark: none, ListSkeleton: none, crowdColorFor: none, crowdInkFor: none, ownerReportShown: none,
    allVenues: [], budgetFilteredVenues: [],
    colors: { navy: '#1a3a5c', navyBg: '#1a3a5c', borderDefault: '#ccc', textTertiary: '#999', steel: '#456' },
    crowdPredictions: {}, handleVenueQueryChange: () => {}, keepListUnderSheet: () => {}, openVenueDetail: () => {},
    searchResultsInputRef: { current: null }, searchResultsSort: 'recommended', setSearchResultsSort: () => {},
    setShowSearchDropdown: () => {}, setShowSearchResults: () => {}, setVenueQuery: () => {}, setVenueResults: () => {},
    tableParty: 2, takeListScroll: take, userLocation: null, venueLoadError: null, venueQuery: 'dinner',
    SearchInputLocal: ({ initialValue, onCommit, inputRef, ...rest }) => <input defaultValue={initialValue} {...rest} />,
  };
  const { rerender } = render(<SearchResultsOverlay {...props} venueSearching />);
  expect(take).not.toHaveBeenCalled();
  rerender(<SearchResultsOverlay {...props} venueSearching={false} />);
  expect(take).toHaveBeenCalledTimes(1);
});

test('the same places come back as the same list when opening one re-ranked them', () => {
  const SearchResultsOverlay = require('../components/SearchResultsOverlay').default;
  const { fireEvent, screen } = require('@testing-library/react');
  const none = () => null;
  const kome = { place_id: 'p-kome', name: 'Kome', addr: '1 Main St', stars: 4.5, price: '$$', crowd: 40, location: { latitude: 40.6, longitude: -75.4 } };
  const sola = { place_id: 'p-sola', name: 'Sola', addr: '2 Main St', stars: 4.5, price: '$$', crowd: 80, location: { latitude: 40.6, longitude: -75.4 } };
  const props = {
    DialogBehavior: none, EmptyMark: none, ListSkeleton: none, crowdColorFor: none, crowdInkFor: none, ownerReportShown: none,
    colors: { navy: '#1a3a5c', navyBg: '#1a3a5c', borderDefault: '#ccc', textTertiary: '#999', steel: '#456' },
    crowdPredictions: {}, handleVenueQueryChange: () => {}, openVenueDetail: () => {},
    searchResultsInputRef: { current: null }, searchResultsSort: 'recommended', setSearchResultsSort: () => {},
    setShowSearchDropdown: () => {}, setShowSearchResults: () => {}, setVenueQuery: () => {}, setVenueResults: () => {},
    tableParty: 2, userLocation: null, venueLoadError: null, venueQuery: 'dinner', venueSearching: false,
    SearchInputLocal: ({ initialValue, onCommit, inputRef, ...rest }) => <input defaultValue={initialValue} {...rest} />,
  };
  const keep = jest.fn();
  const first = render(<SearchResultsOverlay {...props} allVenues={[kome, sola]} budgetFilteredVenues={[kome, sola]} keepListUnderSheet={keep} takeListScroll={() => 0} />);
  fireEvent.click(screen.getByRole('button', { name: /Sola/ }));
  first.unmount();
  // The sheet read Sola as quiet, so the recommended order turns over, and the refreshed list
  // arrives in another order too.
  const quiet = { ...sola, crowd: 10 };
  const take = jest.fn(() => 0);
  render(<SearchResultsOverlay {...props} allVenues={[quiet, kome]} budgetFilteredVenues={[quiet, kome]} keepListUnderSheet={() => {}} takeListScroll={take} />);
  expect(screen.getAllByRole('button', { name: /Kome|Sola/ }).map((b) => (/Sola/.test(b.textContent) ? 'Sola' : 'Kome'))).toEqual(['Sola', 'Kome']);
  expect(take).toHaveBeenCalledWith(keep.mock.calls[0][1]);
});
