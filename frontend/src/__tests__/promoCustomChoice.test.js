/** lib/promoChoice.js holds the two helpers. */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { PromoModal } from '../App';
import { PROMO_CUSTOM, PROMO_CUSTOM_MAX, splitPromoChoice, joinPromoChoice } from '../lib/promoChoice';
import { venueWords } from '../lib/venueWords';
import { dashboardProps } from './helpers/tools.cjs';

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..');
const read = (...p) => fs.readFileSync(path.join(REPO, ...p), 'utf8').replace(/\r\n/g, '\n');
const DASH = read('frontend', 'src', 'screens', 'VenueDashboard.js');
const ROUTE = read('backend', 'routes', 'venueDashboard.js');

const { default: VenueDashboard, quickDealTimeSlot } = require('../screens/VenueDashboard');

const colors = { creamDark: '#e5e0d8', navy: '#0d2847', navyBg: '#0d2847' };
const PRESETS = ['Happy Hour', 'Late Night', 'All Day'];

describe('the two helpers', () => {
  test('a stored value is a named choice, or Custom with its words, or the fallback when empty', () => {
    expect(splitPromoChoice('Late Night', PRESETS, 'All Day')).toEqual({ choice: 'Late Night', custom: '' });
    expect(splitPromoChoice('  5 to 7pm ', PRESETS, 'All Day')).toEqual({ choice: PROMO_CUSTOM, custom: '5 to 7pm' });
    expect(splitPromoChoice('', PRESETS, 'All Day')).toEqual({ choice: 'All Day', custom: '' });
    expect(splitPromoChoice(null, PRESETS, 'All Day')).toEqual({ choice: 'All Day', custom: '' });
    expect(splitPromoChoice('x'.repeat(80), PRESETS, 'All Day').custom).toHaveLength(PROMO_CUSTOM_MAX);
  });

  test('what is saved is the named choice, or the trimmed words, or empty for an empty Custom box', () => {
    expect(joinPromoChoice('Late Night', 'ignored')).toBe('Late Night');
    expect(joinPromoChoice(PROMO_CUSTOM, '  5 to 7pm  ')).toBe('5 to 7pm');
    expect(joinPromoChoice(PROMO_CUSTOM, '   ')).toBe('');
    expect(joinPromoChoice(PROMO_CUSTOM, undefined)).toBe('');
    expect(joinPromoChoice(PROMO_CUSTOM, 'y'.repeat(90))).toHaveLength(PROMO_CUSTOM_MAX);
  });

  test("the box's limit is the server's own limit on both fields", () => {
    for (const route of ["router.post('/promotions'", "router.put('/promotions/:id'"]) {
      const chain = ROUTE.slice(ROUTE.indexOf(route), ROUTE.indexOf('async (req, res)', ROUTE.indexOf(route)));
      expect(chain).toMatch(new RegExp(`'time slot'\\)\\.isLength\\(\\{ max: ${PROMO_CUSTOM_MAX} \\}\\)`));
      expect(chain).toMatch(new RegExp(`'days'\\)\\.isLength\\(\\{ max: ${PROMO_CUSTOM_MAX} \\}\\)`));
    }
  });
});

describe('the promotion editor', () => {
  test('a named time slot reads as guests will read it', () => {
    render(<PromoModal editing={null} onSave={() => {}} onCancel={() => {}} colors={colors} />);
    const options = [...screen.getByLabelText('Time Slot').options].filter((o) => o.value !== PROMO_CUSTOM);
    expect(options.map((o) => o.value)).toEqual(['Happy Hour', 'Late Night', 'Weekend Brunch', 'All Day']);
    expect(options.map((o) => o.textContent)).toEqual(options.map((o) => o.value));
  });

  test('Custom opens a box, an empty box does not save, and the words are what is saved', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(<PromoModal editing={null} onSave={onSave} onCancel={() => {}} colors={colors} />);
    fireEvent.change(screen.getByLabelText('Deal title'), { target: { value: 'Half-price wings' } });
    expect(screen.queryByLabelText('Custom time slot')).toBeNull();

    fireEvent.change(screen.getByLabelText('Time Slot'), { target: { value: PROMO_CUSTOM } });
    const box = screen.getByLabelText('Custom time slot');
    expect(box).toHaveAttribute('maxLength', String(PROMO_CUSTOM_MAX));
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();

    fireEvent.change(box, { target: { value: '  5 to 7pm  ' } });
    fireEvent.change(screen.getByLabelText('Days Active'), { target: { value: PROMO_CUSTOM } });
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Custom days'), { target: { value: 'Tuesday to Thursday' } });

    const create = screen.getByRole('button', { name: 'Create' });
    expect(create).not.toBeDisabled();
    await act(async () => { fireEvent.click(create); });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ title: 'Half-price wings', time: '5 to 7pm', days: 'Tuesday to Thursday' });
  });

  test('a named choice saves as itself, whatever was typed in a Custom box before', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(<PromoModal editing={null} onSave={onSave} onCancel={() => {}} colors={colors} />);
    fireEvent.change(screen.getByLabelText('Deal title'), { target: { value: 'Brunch' } });
    fireEvent.change(screen.getByLabelText('Time Slot'), { target: { value: PROMO_CUSTOM } });
    fireEvent.change(screen.getByLabelText('Custom time slot'), { target: { value: 'Sunday mornings' } });
    fireEvent.change(screen.getByLabelText('Time Slot'), { target: { value: 'Weekend Brunch' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });
    expect(onSave.mock.calls[0][0]).toMatchObject({ time: 'Weekend Brunch', days: 'Daily' });
  });

  test('a stored deal with no slot opens on All Day, so saving it does not make it a drink deal', () => {
    render(
      <PromoModal
        editing={{ id: 3, title: 'Wings', description: null, time_slot: null, days: null }}
        onSave={jest.fn()}
        onCancel={() => {}}
        colors={colors}
      />
    );
    expect(screen.getByLabelText('Time Slot').value).toBe('All Day');
    expect(screen.getByLabelText('Days Active').value).toBe('Daily');
  });
});

describe('the Post a deal card', () => {
  const card = DASH.slice(DASH.indexOf('Post a deal</h3>'), DASH.indexOf('Post Deal\n'));
  const Box = ({ initialValue, onCommit, ...rest }) => <input {...rest} defaultValue={initialValue} onChange={(e) => onCommit?.(e.target.value)} />;

  test('has a Custom chip that opens a box for when the deal runs, capped at the server limit', () => {
    const props = dashboardProps({ venueTab: 'analytics', SearchInputLocal: Box });
    const { rerender } = render(<VenueDashboard {...props} />);
    expect(screen.queryByLabelText('When the deal runs')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    expect(props.setDealTimeSlot).toHaveBeenCalledWith(PROMO_CUSTOM);

    rerender(<VenueDashboard {...props} dealTimeSlot={PROMO_CUSTOM} dealCustomTime="5 to 7pm" />);
    const box = screen.getByLabelText('When the deal runs');
    expect(box).toHaveValue('5 to 7pm');
    expect(box).toHaveAttribute('maxLength', String(PROMO_CUSTOM_MAX));
    fireEvent.change(box, { target: { value: '5 to 8pm' } });
    expect(props.setDealCustomTime).toHaveBeenCalledWith('5 to 8pm');
  });

  test('the chips wrap, so the last one fits a 320px screen', () => {
    render(<VenueDashboard {...dashboardProps({ venueTab: 'analytics' })} />);
    const row = screen.getByRole('button', { name: 'Custom' }).parentElement;
    expect([...row.children].map((chip) => chip.textContent.trim())).toEqual(['Happy Hour', 'Late Night', 'All Day', 'Custom']);
    expect(row.style.flexWrap).toBe('wrap');
  });

  test('Post Deal waits for words in an open Custom box, like it waits for the deal itself', () => {
    expect(card).toMatch(/disabled=\{!dealDescription\.trim\(\) \|\| !quickDealTimeSlot\(dealTimeSlot, dealCustomTime\)\}/);
    expect(quickDealTimeSlot('Late Night', 'ignored')).toBe('Late Night');
    expect(quickDealTimeSlot(PROMO_CUSTOM, ' 5 to 7pm ')).toBe('5 to 7pm');
    expect(quickDealTimeSlot(PROMO_CUSTOM, '')).toBe('');
  });

  test('its example is a food deal, not a drink deal most people would not be shown', () => {
    expect(card).toMatch(/placeholder=\{words\.quickDeal\}/);
    expect(venueWords('Bar / Nightclub').quickDeal).toBe('e.g., Half-price wings until 8pm');
    expect(venueWords('Cafe / Coffee').quickDeal).toBe('e.g., 10% off for groups of four');
    for (const kind of ['Bar / Nightclub', 'Cafe / Coffee']) expect(venueWords(kind).quickDeal).not.toMatch(/drink/i);
  });
});
