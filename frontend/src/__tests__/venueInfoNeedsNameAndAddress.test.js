/** Settings, Venue Information: an emptied name or address is asked for, not dropped on save. */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';
import { updateVenueProfile } from '../services/api';
import { dashboardProps } from './helpers/tools.cjs';

const PROFILE = { business_name: 'Hoppers', location: '12 Dock St', phone: '610 555 0100', verification_status: 'verified', google_place_id: 'place_1' };
const Box = ({ initialValue, onCommit, as, ...rest }) => <input value={initialValue} onChange={(e) => onCommit(e.target.value)} {...rest} />;
const showToast = jest.fn();

function Owner({ profile = PROFILE }) {
  const [venueInfo, setVenueInfo] = React.useState({ name: profile.business_name, address: profile.location || '', phone: profile.phone });
  const [venueProfile, setVenueProfile] = React.useState(profile);
  const [editingVenueInfo, setEditingVenueInfo] = React.useState(true);
  const [stubs] = React.useState(() => dashboardProps({ venueTab: 'settings', SearchInputLocal: Box, showToast }));
  return <VenueDashboard {...stubs} {...{ venueInfo, setVenueInfo, venueProfile, setVenueProfile, editingVenueInfo, setEditingVenueInfo }} />;
}
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });

beforeEach(() => { showToast.mockClear(); updateVenueProfile.mockReset(); });

test.each([
  ['Venue Name', 'Your venue needs a name.'],
  ['Address', 'Your venue needs an address.'],
])('an emptied %s is asked for, and the editor stays open', async (label, said) => {
  render(<Owner />);
  type(label, ' ');
  await save();
  expect(showToast).toHaveBeenCalledWith(said, 'error');
  expect(updateVenueProfile).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
});

test('a save shows what the server stored', async () => {
  updateVenueProfile.mockResolvedValue({ ...PROFILE, business_name: 'Hoppers Bar', phone: '' });
  render(<Owner />);
  type('Venue Name', ' Hoppers Bar ');
  type('Phone', '');
  await save();
  expect(screen.getByLabelText('Venue Name')).toHaveValue('Hoppers Bar');
  expect(screen.getByLabelText('Phone')).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
});

test('a venue that never had an address can still save its phone', async () => {
  updateVenueProfile.mockResolvedValue({ ...PROFILE, location: null });
  render(<Owner profile={{ ...PROFILE, location: null }} />);
  await save();
  expect(updateVenueProfile).toHaveBeenCalledTimes(1);
});

test('a save sends only what was changed here, so a change made on another device stays', async () => {
  updateVenueProfile.mockResolvedValue({ ...PROFILE, business_name: 'Hoppers Bar', phone: '610 555 0199' });
  render(<Owner />);
  type('Venue Name', 'Hoppers Bar');
  await save();
  expect(updateVenueProfile).toHaveBeenCalledWith({ businessName: 'Hoppers Bar' });
  expect(screen.getByLabelText('Phone')).toHaveValue('610 555 0199');
});

test('the editor opens on what the profile says now', async () => {
  updateVenueProfile.mockResolvedValue({ ...PROFILE, business_name: 'Hoppers Bar' });
  render(<Owner />);
  await save();
  updateVenueProfile.mockClear();
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
  type('Phone', '610 555 0142');
  await save();
  expect(updateVenueProfile).toHaveBeenCalledWith({ phone: '610 555 0142' });
});

describe('About Your Venue', () => {
  const stored = { category: 'Bar', goals: ['Events'], capacity: '80', agePolicy: '21_plus', ageRestrictedAfter: '21:00', eventNights: [], anchorTypes: [] };
  async function saveWith(changes) {
    updateVenueProfile.mockResolvedValue(PROFILE);
    const setVenueIntakeDraft = jest.fn();
    render(<VenueDashboard {...dashboardProps({
      venueTab: 'settings', SearchInputLocal: Box, showToast, venueProfile: PROFILE, setVenueIntakeDraft,
      venueProfileToIntake: () => ({ ...stored, goals: [...stored.goals], eventNights: [], anchorTypes: [] }),
      venueIntakeDraft: { ...stored, ...changes }, venueCategories: [], venueGoals: [],
    })} />);
    await save();
    expect(setVenueIntakeDraft).toHaveBeenCalledWith(null);
    return updateVenueProfile.mock.calls[0][0];
  }
  test.each([
    ['one answer', { category: 'Restaurant' }, { category: 'Restaurant' }],
    ['a list and a cleared number', { goals: ['Events', 'Regulars'], capacity: '' }, { goals: ['Events', 'Regulars'], capacity: '' }],
    ['the hour of an age rule, with its policy', { ageRestrictedAfter: '22:00' }, { agePolicy: '21_plus', ageRestrictedAfter: '22:00' }],
    ['nothing', {}, {}],
  ])('sends %s alone', async (_, changes, sent) => {
    expect(await saveWith(changes)).toEqual(sent);
  });
});
