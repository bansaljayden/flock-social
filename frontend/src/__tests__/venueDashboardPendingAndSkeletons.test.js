/** Each is a BusyButton now, held and labelled from the tap until the save settles. */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import VenueDashboard from '../screens/VenueDashboard';
import { dashboardProps } from './helpers/tools.cjs';
import * as api from '../services/api';

const DASH = fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8').replace(/\r\n/g, '\n');

function dashboard(overrides = {}) {
  const props = dashboardProps({ hoursBeforeEditRef: { current: [] }, ...overrides });
  return { ...render(<VenueDashboard {...props} />), props };
}
const settle = () => act(async () => {});
const skeletons = (container) => [...container.querySelectorAll('.skeleton')];
const expectLineBesideBusy = (text) => {
  const line = screen.getAllByRole('status').find((s) => s.textContent === text);
  expect(line).toBeDefined();
  expect(line.closest('[aria-busy="true"]')).toBeNull();
  const busy = line.nextElementSibling;
  expect(busy.getAttribute('aria-busy')).toBe('true');
  expect(busy.querySelector('.skeleton')).not.toBeNull();
};

describe('a list whose first read is out draws its rows, not a sentence', () => {
  test('deals: two rows in the deal\'s shape, and no claim either way', async () => {
    const { container } = dashboard({ venueListLoaded: {} });
    await settle();
    expect(screen.getByRole('status').textContent).toBe('Loading your deals.');
    expect(container.textContent).not.toMatch(/Loading your deals…|No promotions yet/);
    // Two rows, each a title, a time line, Edit, Delete and the views count.
    expect(skeletons(container).length).toBe(10);
    expectLineBesideBusy('Loading your deals.');
  });

  test('events and the flocks voting on the venue: two rows each', async () => {
    const { container } = dashboard({ venueTab: 'events', venueListLoaded: {} });
    await settle();
    const statuses = screen.getAllByRole('status').map((s) => s.textContent);
    expect(statuses).toEqual(expect.arrayContaining(['Loading the flocks voting on you.', 'Loading your events.']));
    expect(container.textContent).not.toMatch(/No events yet|No flock has you in its vote for the week ahead/);
    // Flock rows: name, when and the status pill. Event rows: title, when,
    // the status line, Edit and Delete.
    expect(skeletons(container).length).toBe(2 * 3 + 2 * 5);
    expectLineBesideBusy('Loading the flocks voting on you.');
    expectLineBesideBusy('Loading your events.');
  });

  test('reviews: the score block and five 6px bars, with no number in them', async () => {
    const { container } = dashboard({ venueTab: 'reviews', venueReviewsData: { reviews: [], stats: null, loaded: false } });
    await settle();
    expect(screen.getByRole('status').textContent).toBe('Loading your reviews.');
    expect(container.textContent).not.toMatch(/No reviews yet|\d(\.\d)? out of 5/);
    const bars = skeletons(container).filter((el) => el.style.height === '6px');
    expect(bars).toHaveLength(5);
    expectLineBesideBusy('Loading your reviews.');
    // The card's own row layout stays on the busy part.
    const card = screen.getByText('Loading your reviews.').nextElementSibling;
    expect(card.style.display).toBe('flex');
    expect(card.style.gap).toBe('16px');
  });

  test('the logo picker: four tiles at the tiles\' own size, not a spinner', async () => {
    const { container } = dashboard({ venueLogoPicker: 'loading' });
    await settle();
    expect(screen.getByRole('status').textContent).toBe('Loading photos');
    const tiles = skeletons(container).filter((el) => el.style.height === '96px');
    expect(tiles).toHaveLength(4);
    expectLineBesideBusy('Loading photos');
    expect(screen.getByText('Loading photos').nextElementSibling.style.display).toBe('grid');
    const loading = DASH.slice(DASH.indexOf("{venueLogoPicker === 'loading' && ("), DASH.indexOf("{venueLogoPicker === 'error' && ("));
    expect(loading.length).toBeGreaterThan(0);
    expect(loading).not.toMatch(/animation: 'spin/);
  });
});

describe('a save holds its button from the tap until the server answers', () => {
  const realConfirm = window.confirm;
  afterEach(() => { window.confirm = realConfirm; });

  test('a deal\'s trash asks first, and a cancel holds nothing and sends nothing', async () => {
    window.confirm = jest.fn(() => false);
    dashboard({ promotions: [{ id: 4, title: 'Two-for-one', time_slot: 'Happy Hour', days: 'Daily' }] });
    await settle();
    const trash = screen.getByRole('button', { name: 'Delete Two-for-one' });
    fireEvent.click(trash);
    expect(window.confirm).toHaveBeenCalledWith('Delete "Two-for-one"? This can\'t be undone.');
    expect(api.deleteVenuePromotion).not.toHaveBeenCalled();
    expect(trash.disabled).toBe(false);
  });

  test('a confirmed delete is held, one request however fast the taps, then the row goes', async () => {
    window.confirm = jest.fn(() => true);
    let answer;
    api.deleteVenuePromotion.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { props } = dashboard({ promotions: [{ id: 4, title: 'Two-for-one', time_slot: 'Happy Hour', days: 'Daily' }] });
    await settle();
    const trash = screen.getByRole('button', { name: 'Delete Two-for-one' });
    fireEvent.click(trash);
    fireEvent.click(trash);
    expect(api.deleteVenuePromotion).toHaveBeenCalledTimes(1);
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(trash.disabled).toBe(true);
    expect(trash.getAttribute('aria-busy')).toBe('true');
    await act(async () => { answer({}); });
    expect(props.showToast).toHaveBeenCalledWith('Deal deleted');
    const drop = props.setPromotions.mock.calls[0][0];
    expect(drop([{ id: 4 }, { id: 5 }])).toEqual([{ id: 5 }]);
  });

  test('an event\'s trash works the same way', async () => {
    window.confirm = jest.fn(() => true);
    api.deleteVenueEvent.mockRejectedValueOnce(Object.assign(new Error('This event was taken down. Delete it and create a new one.'), { status: 409, userFacing: true }));
    const { props } = dashboard({ venueTab: 'events', venueEventsList: [{ id: 8, title: 'Quiz night', date: null, time: null }] });
    await settle();
    const trash = screen.getByRole('button', { name: 'Delete Quiz night' });
    fireEvent.click(trash);
    expect(window.confirm).toHaveBeenCalledWith('Delete "Quiz night"? This can\'t be undone.');
    await settle();
    // The server's own sentence, which says what to do next, and the button
    // is free again for that.
    expect(props.showToast).toHaveBeenCalledWith('This event was taken down. Delete it and create a new one.', 'error');
    expect(trash.disabled).toBe(false);
  });

  test('Save Hours says Saving and takes one tap', async () => {
    let answer;
    api.updateVenueProfile.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { props } = dashboard({ showHoursModal: true, operatingHours: [{ days: 'Mon-Fri', open: '5 PM', close: '1 AM' }] });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Save Hours' }));
    const saving = screen.getByRole('button', { name: 'Saving' });
    fireEvent.click(saving);
    expect(api.updateVenueProfile).toHaveBeenCalledTimes(1);
    expect(saving.disabled).toBe(true);
    await act(async () => { answer({}); });
    expect(props.setShowHoursModal).toHaveBeenCalledWith(false);
  });

  test('Save Hours sends times as Google writes them', async () => {
    api.updateVenueProfile.mockResolvedValueOnce({});
    const { props } = dashboard({ showHoursModal: true, operatingHours: [{ days: 'Mon-Fri', open: '4pm', close: '23:00' }, { days: '', open: '', close: '' }] });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Save Hours' }));
    await settle();
    expect(api.updateVenueProfile).toHaveBeenCalledWith({ operatingHours: [{ days: 'Mon-Fri', open: '4:00 PM', close: '11:00 PM' }] });
    expect(props.setShowHoursModal).toHaveBeenCalledWith(false);
  });

  test('hours that do not read as a time are not saved, and the box that needs one is named and focused', async () => {
    api.updateVenueProfile.mockClear();
    const { container, props } = dashboard({ showHoursModal: true, operatingHours: [{ days: 'Mon-Fri', open: '4 PM', close: '11 PM' }, { days: 'Sat', open: 'late', close: '2 AM' }] });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Save Hours' }));
    await settle();
    expect(api.updateVenueProfile).not.toHaveBeenCalled();
    expect(props.setShowHoursModal).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Use a time like 9:00 PM.');
    const box = container.querySelector('[data-hours="1-open"]');
    expect(box.value).toBe('late');
    expect(box.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(box);
    expect(container.querySelectorAll('[aria-invalid="true"]').length).toBe(1);
  });

  test('Save Hours that failed frees the button and says so in plain words', async () => {
    api.updateVenueProfile.mockRejectedValueOnce(new TypeError("Cannot read properties of undefined (reading 'rows')"));
    const { props } = dashboard({ showHoursModal: true, operatingHours: [{ days: 'Mon-Fri', open: '5 PM', close: '1 AM' }] });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Save Hours' }));
    await settle();
    expect(props.showToast).toHaveBeenCalledWith("Those hours didn't save. Try again.", 'error');
    expect(screen.getByRole('button', { name: 'Save Hours' }).disabled).toBe(false);
    expect(props.setShowHoursModal).not.toHaveBeenCalled();
  });

  test('a review reply says Sending while it posts', async () => {
    let answer;
    api.replyToReview.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { props } = dashboard({
      venueTab: 'reviews',
      venueReviewsData: { reviews: [{ id: 3, name: 'Ana', rating: 4, text: 'Good', created_at: '2026-10-01T20:00:00Z' }], stats: { total: 1, average: 4, distribution: [0, 0, 0, 1, 0] }, loaded: true },
      replyingToReview: 3,
      replyText: 'Thank you',
    });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('button', { name: 'Sending' }).disabled).toBe(true);
    expect(api.replyToReview).toHaveBeenCalledWith(3, 'Thank you');
    await act(async () => { answer({ venue_reply: 'Thank you', venue_replied_at: '2026-10-02T10:00:00Z' }); });
    // Its own box closes. One opened on another review since stays, with what is typed in it.
    const [close] = props.setReplyingToReview.mock.calls[0];
    expect([close(3), close(8)]).toEqual([null, 8]);
    expect(props.setReplyText).not.toHaveBeenCalled();
  });

  test.each([
    ['deal', { showPromoModal: true }, 'PromoModal', 'createVenuePromotion', 'setShowPromoModal', 'setEditingPromo'],
    ['event', { showEventModal: true }, 'EventModal', 'createVenueEvent', 'setShowEventModal', 'setEditingEvent'],
  ])('a saved %s closes its own form, not one opened after a cancel', async (_, open, Modal, call, setShow, setEditing) => {
    api[call].mockResolvedValue({ id: 5, title: 'Trivia' });
    let form;
    const { props } = dashboard({ ...open, [Modal]: (p) => { form = p; return null; } });
    await settle();
    const save = (stillOpen) => act(async () => { await form.onSave({ title: 'Trivia', desc: '', time: '', days: '', date: '', capacity: '' }, () => stillOpen); });
    await save(false);
    expect(props[setShow]).not.toHaveBeenCalled();
    await save(true);
    expect(props[setShow].mock.calls).toEqual([[false]]);
    expect(props[setEditing].mock.calls).toEqual([[null]]);
  });

  test.each([
    ['deal', { showPromoModal: true }, 'PromoModal', 'createVenuePromotion', 'setPromotions'],
    ['event', { showEventModal: true }, 'EventModal', 'createVenueEvent', 'setVenueEventsList'],
  ])('a %s answered with the row already in the list is there once', async (_, open, Modal, call, setList) => {
    api[call].mockResolvedValue({ id: 5, title: 'Trivia' });
    let form;
    const { props } = dashboard({ ...open, [Modal]: (p) => { form = p; return null; } });
    await settle();
    await act(async () => { await form.onSave({ title: 'Trivia' }, () => true); });
    const [add] = props[setList].mock.calls[0];
    expect(add([{ id: 6 }, { id: 5 }]).map(({ id }) => id)).toEqual([5, 6]);
  });

  test('a form whose row a moderator took down closes, and marks the row', async () => {
    api.updateVenuePromotion.mockRejectedValue(Object.assign(new Error('Taken down.'), { status: 409, code: 'CONTENT_HIDDEN', userFacing: true }));
    let form;
    const { props } = dashboard({ showPromoModal: true, editingPromo: { id: 5, title: 'Trivia' }, PromoModal: (p) => { form = p; return null; } });
    await settle();
    await act(async () => { await form.onSave({ title: 'Trivia' }, () => true); });
    expect(props.setShowPromoModal.mock.calls).toEqual([[false]]);
    const [mark] = props.setPromotions.mock.calls[0];
    expect(mark([{ id: 5 }, { id: 6 }])).toEqual([{ id: 5, hidden_by_moderation: true }, { id: 6 }]);
  });

  // The row as the form opened with it, and what the form hands back.
  const EDITS = {
    event: [{ showEventModal: true, editingEvent: { id: 5, title: 'Trivia', date: '2027-01-08', time: '19:30', capacity: null, weekly: false } }, 'EventModal', 'updateVenueEvent', 'setVenueEventsList',
      { title: 'Trivia', date: '2027-01-08', time: '7:30 PM', capacity: '', weekly: false }],
    deal: [{ showPromoModal: true, editingPromo: { id: 5, title: 'Wings', description: null, time_slot: 'All Day', days: 'Daily' } }, 'PromoModal', 'updateVenuePromotion', 'setPromotions',
      { title: 'Wings', desc: '', time: 'All Day', days: 'Daily' }],
  };
  test.each([
    ['event', { capacity: '60' }, { capacity: 60 }],
    ['event', { date: '2027-01-09', weekly: true }, { eventDate: '2027-01-09', repeatsWeekly: true }],
    ['event', { title: 'Quiz', date: undefined, time: '' }, { title: 'Quiz', eventTime: '' }],
    ['deal', { days: 'Fridays' }, { days: 'Fridays' }],
    ['deal', { title: 'Half-price wings', desc: 'All night', time: 'Late Night' }, { title: 'Half-price wings', description: 'All night', timeSlot: 'Late Night' }],
  ])('an edited %s sends only what the owner changed: %o', async (what, changed, sent) => {
    const [open, Modal, call, , same] = EDITS[what];
    api[call].mockResolvedValue({ id: 5, title: 'Saved' });
    let form;
    dashboard({ ...open, [Modal]: (p) => { form = p; return null; } });
    await settle();
    await act(async () => { await form.onSave({ ...same, ...changed }, () => true); });
    expect(api[call]).toHaveBeenLastCalledWith(5, sent);
  });

  test.each([['event', 'setShowEventModal'], ['deal', 'setShowPromoModal']])('an edit of a %s deleted somewhere else drops its row and closes the form', async (what, setShow) => {
    const [open, Modal, call, setList, same] = EDITS[what];
    api[call].mockRejectedValue(Object.assign(new Error('Not found'), { status: 404, userFacing: true }));
    let form;
    const { props } = dashboard({ ...open, [Modal]: (p) => { form = p; return null; } });
    await settle();
    await act(async () => { await form.onSave({ ...same, title: 'New' }, () => true); });
    expect(props[setShow].mock.calls).toEqual([[false]]);
    expect(props[setList].mock.calls[0][0]([{ id: 5 }, { id: 6 }])).toEqual([{ id: 6 }]);
  });

  test('the Venue Information Save says Saving while it saves', async () => {
    let answer;
    api.updateVenueProfile.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { props } = dashboard({ venueTab: 'settings', editingVenueInfo: true });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'Saving' }).disabled).toBe(true);
    await act(async () => { answer({ business_name: 'Hoppers' }); });
    expect(props.setEditingVenueInfo).toHaveBeenCalledWith(false);
  });
});
