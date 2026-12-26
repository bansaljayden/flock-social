/** The card on the Analytics tab has a single box. */

import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { PromoModal, promoEditDescription } from '../App';
import * as api from '../services/api';
import { PROMO_CUSTOM } from '../lib/promoChoice';
import { dashboardProps } from './helpers/tools.cjs';

const fs = require('fs');
const path = require('path');

const { default: VenueDashboard, QUICK_DEAL_MAX, quickDealBody } = require('../screens/VenueDashboard');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const DASH = read('frontend', 'src', 'screens', 'VenueDashboard.js');
const ROUTE = read('backend', 'routes', 'venueDashboard.js');

describe('what the Post a deal card sends', () => {
  test('the text is the title, once, with no description to repeat it', () => {
    const body = quickDealBody('2-for-1 drinks until 8pm', 'Happy Hour');
    expect(body).toEqual({ title: '2-for-1 drinks until 8pm', timeSlot: 'Happy Hour', days: 'Daily' });
    expect(body).not.toHaveProperty('description');
  });

  test('the card posts through that body, not an inline copy of the old one', async () => {
    const post = jest.spyOn(api, 'createVenuePromotion').mockResolvedValue({ id: 4, title: 'Half-price wings' });
    // The slot is the chip, or the owner's words when the Custom chip is picked.
    const typed = { dealDescription: ' Half-price wings ', dealTimeSlot: PROMO_CUSTOM, dealCustomTime: ' 5 to 7pm ' };
    render(<VenueDashboard {...dashboardProps({ venueTab: 'analytics', ...typed })} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Post Deal' })); });
    expect(post.mock.calls).toEqual([[{ title: 'Half-price wings', timeSlot: '5 to 7pm', days: 'Daily' }]]);
  });

  test("the box stops at the server's title limit, so it cannot be refused for length", () => {
    const create = ROUTE.slice(ROUTE.indexOf("router.post('/promotions'"));
    const cap = /freeText\(body\('title'\), 'title'\)\.isLength\(\{ min: 1, max: (\d+) \}\)/.exec(create);
    expect(cap).not.toBeNull();
    expect(QUICK_DEAL_MAX).toBe(Number(cap[1]));

    const card = DASH.slice(DASH.indexOf('Post a deal</h3>'), DASH.indexOf('Post Deal\n'));
    expect(card).toMatch(/<SearchInputLocal aria-label="Deal"\s+type="text"\s+maxLength=\{QUICK_DEAL_MAX\}/);
    // And says so once it is close, so a box that stops taking letters is not
    // a box that looks broken.
    expect(card).toMatch(/\{dealDescription\.length\}\/\{QUICK_DEAL_MAX\}/);
  });
});

describe('a deal the card posted before this reads once too', () => {
  // Those rows carry the title again as the description, and they are still
  // on venue cards, so the display drops a description that only repeats.
  const SHEET = read('frontend', 'src', 'components', 'overlays', 'VenueDetailSheet.js');

  test('the public venue card skips a description equal to the title', () => {
    expect(SHEET).toMatch(/\{p\.description && p\.description !== p\.title && <p /);
  });

  test("a deal seen once has 1 view in the owner's list, and one not seen has no count", () => {
    const deal = (id, title, views) => ({ id, title, time_slot: 'Happy Hour', days: 'Daily', views });
    const { container } = render(<VenueDashboard {...dashboardProps({ promotions: [deal(1, 'Half-price wings', 1), deal(2, 'Two-dollar tacos', 0), deal(3, 'Free nachos', 12)] })} />);
    expect(container.textContent.match(/\d+ views? in the app/g)).toEqual(['1 view in the app', '12 views in the app']);
    expect(container.textContent).not.toMatch(/\b0 views/);
  });

  test("the owner's own list does the same", () => {
    expect(DASH).toMatch(/\(promo\.description \|\| promo\.desc\) && \(promo\.description \|\| promo\.desc\) !== promo\.title \?/);
  });
});

describe('a deal with no description can still be edited', () => {
  const colors = { creamDark: '#e5e0d8', navy: '#0d2847', navyBg: '#0d2847' };

  test('Save Changes is live on a title-only deal, and saves it as it is', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(
      <PromoModal
        editing={{ id: 5, title: 'Half-price wings', description: null, time_slot: 'Happy Hour', days: 'Daily' }}
        onSave={onSave}
        onCancel={() => {}}
        colors={colors}
      />
    );
    const save = screen.getByRole('button', { name: 'Save Changes' });
    expect(save).not.toBeDisabled();
    await act(async () => { fireEvent.click(save); });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ title: 'Half-price wings', desc: '' });
  });

  test('a blank title is still refused', () => {
    render(<PromoModal editing={null} onSave={jest.fn()} onCancel={() => {}} colors={colors} />);
    fireEvent.change(screen.getByLabelText('Deal title'), { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText('Deal description'), { target: { value: 'Something' } });
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  });
});

// A deal the card posted before the fix carries its title again as the description.
describe('editing a deal the card posted twice drops the copy', () => {
  const colors = { creamDark: '#e5e0d8', navy: '#0d2847', navyBg: '#0d2847' };

  test('the form opens the copied description as empty, and a real one as it is', () => {
    expect(promoEditDescription({ title: '2-for-1 drinks', description: '2-for-1 drinks' })).toBe('');
    expect(promoEditDescription({ title: '2-for-1 drinks', description: 'Wells and drafts only' })).toBe('Wells and drafts only');
    expect(promoEditDescription({ title: '2-for-1 drinks', description: null })).toBe('');
    expect(promoEditDescription({ title: '2-for-1 drinks', desc: '2-for-1 drinks' })).toBe('');
    expect(promoEditDescription(null)).toBe('');
  });

  test('retitling one saves an empty description, so the old sentence cannot come back', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(
      <PromoModal
        editing={{ id: 9, title: '2-for-1 drinks until 8pm', description: '2-for-1 drinks until 8pm', time_slot: 'Happy Hour', days: 'Daily' }}
        onSave={onSave}
        onCancel={() => {}}
        colors={colors}
      />
    );
    expect(screen.getByLabelText('Deal description')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Deal title'), { target: { value: '2-for-1 drinks until 9pm' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save Changes' })); });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ title: '2-for-1 drinks until 9pm', desc: '' });
  });

  test('a deal with its own description opens with it', () => {
    render(
      <PromoModal
        editing={{ id: 10, title: 'Half-price wings', description: 'Tuesdays at the bar', time_slot: 'Happy Hour', days: 'Daily' }}
        onSave={jest.fn()}
        onCancel={() => {}}
        colors={colors}
      />
    );
    expect(screen.getByLabelText('Deal description')).toHaveValue('Tuesdays at the bar');
  });

  test('the dashboard sends the box as it is, so an empty one reaches the server as empty', () => {
    const save = DASH.slice(DASH.indexOf('<PromoModal'), DASH.indexOf('{showEventModal && ('));
    expect(save).toMatch(/updateVenuePromotion\(editingPromo\.id, changesIn\(\s*\{ title: form\.title, description: form\.desc, /);
  });
});
