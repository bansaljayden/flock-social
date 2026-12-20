import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { PromoModal, EventModal } from '../App';
import { localDayString } from '../lib/venueEvents';

const colors = { creamDark: '#e5e0d8', navy: '#0d2847', navyBg: '#0d2847' };

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

const MODALS = [
  {
    name: 'PromoModal',
    Modal: PromoModal,
    fill: () => {
      fireEvent.change(screen.getByLabelText('Deal title'), { target: { value: 'Half-price apps' } });
      fireEvent.change(screen.getByLabelText('Deal description'), { target: { value: '50% off every appetizer' } });
    },
  },
  {
    name: 'EventModal',
    Modal: EventModal,
    fill: () => {
      fireEvent.change(screen.getByLabelText('Event title'), { target: { value: 'Live Jazz Night' } });
      // A new event needs its calendar date before Create works.
      const now = new Date();
      const day = localDayString(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3));
      fireEvent.change(screen.getByLabelText('Event date'), { target: { value: day } });
    },
  },
];

describe.each(MODALS)('$name', ({ Modal, fill }) => {
  test('a second tap while the first save is in flight does not save again', async () => {
    const pending = deferred();
    const onSave = jest.fn(() => pending.promise);
    render(<Modal editing={null} onSave={onSave} onCancel={() => {}} colors={colors} />);
    fill();

    const create = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(create);
    fireEvent.click(create);
    fireEvent.click(screen.getByRole('button', { name: /Saving/ }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Saving/ })).toBeDisabled();

    await act(async () => { pending.resolve(); await pending.promise; });
  });

  test('the save is told when its form has been cancelled', async () => {
    const pending = deferred();
    const onSave = jest.fn(() => pending.promise);
    const { unmount } = render(<Modal editing={null} onSave={onSave} onCancel={() => {}} colors={colors} />);
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    const stillOpen = onSave.mock.calls[0][1];
    expect(stillOpen()).toBe(true);
    unmount();
    expect(stillOpen()).toBe(false);
    await act(async () => { pending.resolve(); await pending.promise; });
  });

  test('a save that leaves the modal open gives the button back, with the form intact', async () => {
    // The dashboard answers a refusal (profanity screen, a taken-down row) with a toast
    // and keeps the modal open.
    const first = deferred();
    const onSave = jest.fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => Promise.resolve());
    render(<Modal editing={null} onSave={onSave} onCancel={() => {}} colors={colors} />);
    fill();

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await act(async () => { first.resolve(); await first.promise; });

    const again = screen.getByRole('button', { name: 'Create' });
    expect(again).not.toBeDisabled();
    await act(async () => { fireEvent.click(again); });
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(onSave.mock.calls[1][0]).toEqual(onSave.mock.calls[0][0]);
  });
});
