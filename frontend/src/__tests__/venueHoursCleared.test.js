/** Saving the hours editor with no rows left goes back to Google's hours, and says so. */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';
import { dashboardProps } from './helpers/tools.cjs';

const GOOGLE = [{ days: 'Mon to Sun', open: '4:00 PM', close: '11:00 PM' }];
const OWN = [{ days: 'Fri', open: '5:00 PM', close: '10:00 PM' }];

async function saveWithNoRows(over) {
  const props = dashboardProps({
    showHoursModal: true,
    operatingHours: [],
    hoursBeforeEditRef: { current: OWN },
    ownerVenuePlaceId: 'place_1',
    setOperatingHours: jest.fn(),
    setShowHoursModal: jest.fn(),
    showToast: jest.fn(),
    ...over,
  });
  render(<VenueDashboard {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save Hours' }));
  await waitFor(() => expect(props.setShowHoursModal).toHaveBeenCalledWith(false));
  return props;
}

test('the hours Google gave are back on the card', async () => {
  const props = await saveWithNoRows({ googleHours: GOOGLE });
  expect(props.setOperatingHours).toHaveBeenLastCalledWith(GOOGLE);
  expect(props.showToast.mock.calls).toEqual([['Following your Google hours.']]);
});

test('an owner whose own hours were on file has them read from Google', async () => {
  const props = await saveWithNoRows({ googleHours: null, loadGoogleHours: jest.fn(async () => GOOGLE) });
  expect(props.setOperatingHours).toHaveBeenLastCalledWith(GOOGLE);
  expect(props.showToast.mock.calls).toEqual([['Following your Google hours.']]);
});

test('with none to read, the save still stands', async () => {
  const props = await saveWithNoRows({ googleHours: null, loadGoogleHours: jest.fn(async () => { throw new Error('offline'); }) });
  expect(props.setOperatingHours).toHaveBeenLastCalledWith([]);
  expect(props.showToast.mock.calls).toEqual([['Hours saved.']]);
});
