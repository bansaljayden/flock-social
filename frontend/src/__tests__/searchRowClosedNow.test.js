/** A search result Google reports closed right now says so instead of showing a crowd guess. */
import React from 'react';
import { render, screen } from '@testing-library/react';
import SearchResultsOverlay from '../components/SearchResultsOverlay';

const none = () => null;

const CAFE = {
  place_id: 'cafe', name: 'Morning Ridge Coffee House', type: 'Coffee Shop', addr: '118 W Broad St',
  stars: 4.7, crowd: null, location: null, photo_url: null, opening_hours: { openNow: false },
};
const BISTRO = {
  place_id: 'bistro', name: 'Lantern & Lark Bistro', type: 'American Restaurant', addr: '412 Main St',
  stars: 4.6, crowd: null, location: null, photo_url: null, opening_hours: { openNow: true },
};

function mount(venues, predictions) {
  return render(
    <SearchResultsOverlay
      DialogBehavior={none}
      EmptyMark={none}
      ListSkeleton={none}
      crowdColorFor={() => '#16a34a'}
      crowdInkFor={() => '#166534'}
      ownerReportShown={() => false}
      allVenues={venues}
      budgetFilteredVenues={venues}
      colors={{ navy: '#1a3a5c', navyBg: '#1a3a5c', borderDefault: '#ccc', textTertiary: '#999', steel: '#456' }}
      crowdPredictions={predictions}
      handleVenueQueryChange={() => {}}
      openVenueDetail={() => {}}
      searchResultsInputRef={{ current: null }}
      searchResultsSort="rating"
      setSearchResultsSort={() => {}}
      setShowSearchDropdown={() => {}}
      setShowSearchResults={() => {}}
      setVenueQuery={() => {}}
      setVenueResults={() => {}}
      tableParty={2}
      userLocation={null}
      venueLoadError={null}
      venueQuery="coffee"
      SearchInputLocal={({ initialValue, onCommit, inputRef, ...rest }) => <input defaultValue={initialValue} {...rest} />}
      venueSearching={false}
    />,
  );
}

test('a closed place reads Closed now, an open one keeps its crowd', () => {
  mount([CAFE, BISTRO], {
    cafe: { score: 12, label: 'Usually quiet' },
    bistro: { score: 57, label: 'Usually steady' },
  });
  const cafeRow = screen.getByText('Morning Ridge Coffee House').closest('button');
  expect(cafeRow.textContent).toContain('Closed now');
  expect(cafeRow.textContent).not.toContain('Usually quiet');
  expect(cafeRow.textContent).not.toContain('12');
  const bistroRow = screen.getByText('Lantern & Lark Bistro').closest('button');
  expect(bistroRow.textContent).toContain('Usually steady 57');
  expect(bistroRow.textContent).not.toContain('Closed now');
});

test('no word from Google about the hours changes nothing', () => {
  mount([{ ...CAFE, opening_hours: null }], { cafe: { score: 12, label: 'Usually quiet' } });
  const row = screen.getByText('Morning Ridge Coffee House').closest('button');
  expect(row.textContent).toContain('Usually quiet 12');
  expect(row.textContent).not.toContain('Closed now');
});
