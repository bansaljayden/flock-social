import React from 'react';
import fs from 'fs';
import path from 'path';
import { render, screen, fireEvent, within, act } from '@testing-library/react';

import SystemRow, { formatMoney, CardShell, MemberAvatar } from '../components/chat/cards/SystemRow';
import NudgeRow from '../components/chat/cards/NudgeRow';
import BillCard, { billTally } from '../components/chat/cards/BillCard';
import { isEstimateBill, isQuarantinedBill, shellEstimate } from '../lib/billShares';
import PollCard from '../components/chat/cards/PollCard';
import VenueCardRow from '../components/chat/cards/VenueCardRow';
import LocationCard, { remainingLabel, distanceLabel } from '../components/chat/cards/LocationCard';
import WhoIsHereCard from '../components/chat/cards/WhoIsHereCard';

const CARDS_DIR = path.join(__dirname, '..', 'components', 'chat', 'cards');
const readCard = (file) => fs.readFileSync(path.join(CARDS_DIR, file), 'utf8');
const CARD_JS = fs.readdirSync(CARDS_DIR).filter((f) => f.endsWith('.js'));

// A MouseEvent carries clientX and takes any type name, and React reads clientX off the
// native event either way.
const pointer = (el, type, clientX) => {
  fireEvent(el, new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX }));
};

const textOf = (el) => (el.textContent || '');

describe('formatMoney', () => {
  test('prints cents when there are cents and drops a bare .00', () => {
    expect(formatMoney(84.5)).toBe('$84.50');
    expect(formatMoney(16.9)).toBe('$16.90');
    expect(formatMoney(40)).toBe('$40');
    expect(formatMoney(0)).toBe('$0');
  });

  test('a value that is not a finite number is not a figure', () => {
    expect(formatMoney(null)).toBeNull();
    expect(formatMoney(undefined)).toBeNull();
    expect(formatMoney(Number.NaN)).toBeNull();
    expect(formatMoney(Infinity)).toBeNull();
    // A numeric STRING is not a number.
    expect(formatMoney('40')).toBeNull();
  });

  test('a negative figure keeps its sign in front of the dollar', () => {
    expect(formatMoney(-12.5)).toBe('-$12.50');
  });
});

describe('SystemRow', () => {
  test('draws the parts it was given and accents the value that changed', () => {
    const { container } = render(
      <SystemRow
        kind="venue_set"
        parts={[{ text: 'Maya set the venue: ' }, { text: 'Kome', accent: true }]}
      />
    );
    const row = container.querySelector('[data-system-kind="venue_set"]');
    expect(row).not.toBeNull();
    expect(textOf(row)).toBe('Maya set the venue: Kome');

    const accented = row.querySelectorAll('[data-accent="true"]');
    expect(accented).toHaveLength(1);
    expect(textOf(accented[0])).toBe('Kome');
  });

  test('the vocabulary the plan asks for, each as parts and not as prose', () => {
    const rows = [
      [{ text: 'Time moved to ' }, { text: '8:30', accent: true }],
      [{ text: 'Sam joined' }],
      [{ text: 'You unsent a message' }],
      [{ text: "Ava says they're OK" }],
    ];
    rows.forEach((parts) => {
      const { container, unmount } = render(<SystemRow kind="event" parts={parts} />);
      expect(textOf(container)).toBe(parts.map((p) => p.text).join(''));
      unmount();
    });
  });

  test('a money part is formatted here, never by the caller', () => {
    const { container } = render(
      <SystemRow kind="budget_locked" parts={[{ text: 'Budget locked at ' }, { money: 40, accent: true }]} />
    );
    expect(textOf(container)).toBe('Budget locked at $40');
  });

  test('a withheld money part is dropped, so no row prints a bare dollar sign', () => {
    const { container } = render(
      <SystemRow kind="budget_locked" parts={[{ text: 'Budget locked' }, { money: null, accent: true }]} />
    );
    expect(textOf(container)).toBe('Budget locked');
    expect(textOf(container)).not.toContain('$');
    expect(textOf(container)).not.toContain('null');
    expect(textOf(container)).not.toContain('undefined');
  });

  test('no parts means no row, not an empty grey line', () => {
    const { container: a } = render(<SystemRow kind="event" parts={[]} />);
    expect(a.firstChild).toBeNull();
    const { container: b } = render(<SystemRow kind="event" />);
    expect(b.firstChild).toBeNull();
    const { container: c } = render(<SystemRow kind="event" parts={[{ text: '' }]} />);
    expect(c.firstChild).toBeNull();
  });

  test('a tappable row is a real button with a label and a 44px hit box', () => {
    const onTap = jest.fn();
    render(
      <SystemRow
        kind="pin"
        parts={[{ text: 'Pinned: ' }, { text: 'Kome', accent: true }]}
        onTap={onTap}
        ariaLabel="Jump to the pinned message"
      />
    );
    const btn = screen.getByRole('button', { name: 'Jump to the pinned message' });
    expect(btn.className).toContain('hit44');
    // A REAL box, not only the overlay.
    expect(btn.style.minHeight).toBe('44px');
    fireEvent.click(btn);
    expect(onTap).toHaveBeenCalledTimes(1);
  });

  test('a notice is drawn at the measured notice type, not at a size of its own', () => {
    // The check is a source read because jsdom drops a var() off an inline style.
    const src = readCard('SystemRow.js');
    [
      'var(--chat-notice-size)',
      'var(--chat-notice-line)',
      'var(--chat-notice)',
      "textTransform: 'uppercase'",
      "letterSpacing: '0.7px'",
    ].forEach((needle) => {
      expect({ needle, found: src.includes(needle) }).toEqual({ needle, found: true });
    });
    // The 12px it used to draw at is gone from the component altogether, so
    // it cannot come back on the tappable branch alone the way it had.
    expect({ twelve: src.includes("fontSize: '12px'") }).toEqual({ twelve: false });
  });
});

describe('CardShell and MemberAvatar', () => {
  test('a card with an onOpen is the whole tap target, by mouse and by keyboard', () => {
    const onOpen = jest.fn();
    render(<CardShell onOpen={onOpen} ariaLabel="Open the bill">body</CardShell>);
    const card = screen.getByRole('button', { name: 'Open the bill' });
    fireEvent.click(card);
    fireEvent.keyDown(card, { key: 'Enter' });
    fireEvent.keyDown(card, { key: ' ' });
    expect(onOpen).toHaveBeenCalledTimes(3);
  });

  test('a card with nothing to open is not announced as a button', () => {
    render(<CardShell>body</CardShell>);
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a key pressed on a control inside the card belongs to that control', () => {
    // Every card in this folder puts real buttons inside the shell, and their keydown
    // bubbles to it.
    const onOpen = jest.fn();
    render(
      <CardShell onOpen={onOpen} ariaLabel="Open the bill">
        <button type="button">Settle up</button>
      </CardShell>
    );
    const inner = screen.getByRole('button', { name: 'Settle up' });
    fireEvent.keyDown(inner, { key: 'Enter' });
    fireEvent.keyDown(inner, { key: ' ' });
    expect(onOpen).not.toHaveBeenCalled();

    // The shell itself still opens on both keys.
    fireEvent.keyDown(screen.getByRole('button', { name: 'Open the bill' }), { key: 'Enter' });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  test('the SOS card gets a tone of its own, and an unknown tone still paints', () => {
    const { container, unmount } = render(<CardShell tone="alert">Ava pressed SOS</CardShell>);
    expect(container.querySelector('[data-card-tone="alert"]')).not.toBeNull();
    unmount();

    const { container: b } = render(<CardShell tone="nonsense">body</CardShell>);
    expect(textOf(b)).toBe('body');
  });

  test('an avatar carries its badge in its name, not only in its colour', () => {
    render(
      <div>
        <MemberAvatar name="Maya" badge="settled" />
        <MemberAvatar name="Sam" badge="committed" />
        <MemberAvatar name="Ava" />
      </div>
    );
    expect(screen.getByRole('img', { name: 'Maya, settled' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Sam, pre-committed' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Ava' })).toBeTruthy();
  });
});

describe('NudgeRow', () => {
  const base = {
    text: 'Nobody has voted yet',
    actionLabel: 'Open the vote',
    onAction: () => {},
    onDismiss: () => {},
  };

  test('one line, one chip, and a dismiss that is always reachable', () => {
    const onAction = jest.fn();
    const onDismiss = jest.fn();
    render(<NudgeRow {...base} onAction={onAction} onDismiss={onDismiss} />);

    fireEvent.click(screen.getByRole('button', { name: 'Open the vote' }));
    expect(onAction).toHaveBeenCalledTimes(1);

    const x = screen.getByRole('button', { name: 'Dismiss' });
    expect(x.className).toContain('hit44');
    fireEvent.click(x);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  test('a label with no handler behind it draws no chip', () => {
    render(<NudgeRow text="Nobody has voted yet" actionLabel="Open the vote" onDismiss={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Open the vote' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy();
  });

  test('a swipe past the threshold dismisses it', () => {
    const onDismiss = jest.fn();
    const { container } = render(<NudgeRow {...base} onDismiss={onDismiss} />);
    const row = container.querySelector('[data-nudge-row="true"]');

    pointer(row, 'pointerdown', 200);
    pointer(row, 'pointermove', 120);
    pointer(row, 'pointerup', 120);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  test('a short drag settles back and dismisses nothing', () => {
    const onDismiss = jest.fn();
    const { container } = render(<NudgeRow {...base} onDismiss={onDismiss} />);
    const row = container.querySelector('[data-nudge-row="true"]');

    pointer(row, 'pointerdown', 200);
    pointer(row, 'pointermove', 182);
    pointer(row, 'pointerup', 182);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(row.className).toContain('chat-nudge-settling');
  });

  test('a press that starts on a control never becomes a drag', () => {
    // The row takes pointer capture on every pointerdown, including ones that start on
    // the chip or the X.
    const onDismiss = jest.fn();
    const { container } = render(<NudgeRow {...base} onDismiss={onDismiss} />);
    const row = container.querySelector('[data-nudge-row="true"]');
    const chip = screen.getByRole('button', { name: 'Open the vote' });

    pointer(chip, 'pointerdown', 200);
    pointer(row, 'pointermove', 120);
    pointer(row, 'pointerup', 120);

    expect(onDismiss).not.toHaveBeenCalled();
    expect(row.className).not.toContain('chat-nudge-settling');
    expect(row.className).not.toContain('chat-nudge-leaving');
  });

  test('a dismissed row leaves the accessibility tree with the fade', () => {
    const { container } = render(<NudgeRow {...base} onDismiss={() => {}} />);
    const row = container.querySelector('[data-nudge-row="true"]');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(row.className).toContain('chat-nudge-leaving');
    expect(row.getAttribute('aria-hidden')).toBe('true');
  });

  test('the fading row takes both controls out of the tab order, and dismisses once', () => {
    const onDismiss = jest.fn();
    const { container } = render(<NudgeRow {...base} onDismiss={onDismiss} />);
    const row = container.querySelector('[data-nudge-row="true"]');
    const chip = screen.getByRole('button', { name: 'Open the vote' });
    const x = screen.getByRole('button', { name: 'Dismiss' });

    expect(chip.getAttribute('tabindex')).toBeNull();
    expect(x.getAttribute('tabindex')).toBeNull();

    fireEvent.click(x);
    expect(row.getAttribute('aria-hidden')).toBe('true');
    expect(chip.getAttribute('tabindex')).toBe('-1');
    expect(x.getAttribute('tabindex')).toBe('-1');

    fireEvent.click(x);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  test('a swipe on a row that is already leaving dismisses nothing more', () => {
    const onDismiss = jest.fn();
    const { container } = render(<NudgeRow {...base} onDismiss={onDismiss} />);
    const row = container.querySelector('[data-nudge-row="true"]');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    pointer(row, 'pointerdown', 200);
    pointer(row, 'pointermove', 120);
    pointer(row, 'pointerup', 120);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  test('a row nobody is listening to offers no dismiss, and never fades in place', () => {
    const { container } = render(
      <NudgeRow text="Nobody has voted yet" actionLabel="Open the vote" onAction={() => {}} />
    );
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();

    const row = container.querySelector('[data-nudge-row="true"]');
    pointer(row, 'pointerdown', 200);
    pointer(row, 'pointermove', 120);
    pointer(row, 'pointerup', 120);
    expect(row.className).not.toContain('chat-nudge-leaving');
    expect(row.className).toContain('chat-nudge-settling');
    expect(row.getAttribute('aria-hidden')).toBeNull();
  });

  test('a nudge with nothing to say does not render', () => {
    const { container } = render(<NudgeRow text="   " actionLabel="Do it" onAction={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
});

const realBill = (over = {}) => ({
  id: 7,
  flockId: 3,
  hasPayer: true,
  totalAmount: 84.5,
  tipPercent: 0,
  totalWithTip: 84.5,
  paidBy: { id: 1, name: 'Maya' },
  fullySettled: false,
  settledCount: 2,
  shareCount: 5,
  shares: [
    { userId: 1, name: 'Maya', amount: 16.9, paidAmount: 0, outstanding: 16.9, committed: true, settled: true },
    { userId: 2, name: 'Ben', amount: 16.9, paidAmount: 0, outstanding: 16.9, committed: true, settled: true },
    { userId: 3, name: 'Ava', amount: 16.9, paidAmount: 0, outstanding: 16.9, committed: false, settled: false },
    { userId: 4, name: 'Sam', amount: 16.9, paidAmount: 0, outstanding: 16.9, committed: true, settled: false },
    { userId: 5, name: 'Joy', amount: 16.9, paidAmount: 0, outstanding: 16.9, committed: false, settled: false },
  ],
  ...over,
});

describe('BillCard, the posted bill', () => {
  test('title, payer and the footer count', () => {
    const { container } = render(<BillCard bill={realBill()} viewerId={3} onSettle={() => {}} />);
    expect(screen.getByText('Bill $84.50')).toBeTruthy();
    expect(screen.getByText('Paid by Maya')).toBeTruthy();
    expect(screen.getByText('2 of 5 settled')).toBeTruthy();
    expect(container.querySelector('[data-card-tone="settled"]')).toBeNull();
  });

  test('the viewer who owes gets one action, at 44 and carrying the outstanding figure', () => {
    const onSettle = jest.fn();
    render(<BillCard bill={realBill()} viewerId={3} onSettle={onSettle} />);
    const btn = screen.getByRole('button', { name: 'Settle up $16.90' });
    expect(btn.style.minHeight).toBe('44px');
    fireEvent.click(btn);
    expect(onSettle).toHaveBeenCalledTimes(1);
  });

  test('with no payment route on file the only honest label is Mark as paid', () => {
    render(<BillCard bill={realBill()} viewerId={3} canPayOnline={false} onSettle={() => {}} />);
    expect(screen.getByRole('button', { name: 'Mark as paid' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Settle up/ })).toBeNull();
  });

  test('a settled viewer reads Paid and can take it back', () => {
    const onUndo = jest.fn();
    render(<BillCard bill={realBill()} viewerId={2} onSettle={() => {}} onUndo={onUndo} />);
    expect(screen.getByText('Paid')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  test('a share covered by credit says so and offers no Undo the route would refuse', () => {
    const bill = realBill();
    bill.shares[1] = { ...bill.shares[1], paidAmount: 30, amount: 16.9, outstanding: 0, settled: true };
    render(<BillCard bill={bill} viewerId={2} onSettle={() => {}} onUndo={() => {}} />);
    expect(screen.getByText("You're settled")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('the payer has no action, only a count of who has not paid them back', () => {
    render(<BillCard bill={realBill()} viewerId={1} onSettle={() => {}} onUndo={() => {}} />);
    expect(screen.getByText('Waiting on 3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Settle up/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark as paid' })).toBeNull();
  });

  test('everything settled turns the ground green and the footer to All settled up', () => {
    const bill = realBill({
      fullySettled: true,
      settledCount: 5,
      shares: realBill().shares.map((s) => ({ ...s, settled: true })),
    });
    const { container } = render(<BillCard bill={bill} viewerId={3} onSettle={() => {}} />);
    expect(screen.getByText('All settled up')).toBeTruthy();
    expect(container.querySelector('[data-card-tone="settled"]')).not.toBeNull();
    expect(screen.queryByText(/of 5 settled/)).toBeNull();
  });

  test('a blocked member is missing from the array and NOT from the count', () => {
    // Four visible rows, all settled. The server says there are five shares
    // and four settled, so a fifth person the viewer has blocked still owes.
    const bill = realBill({
      fullySettled: false,
      settledCount: 4,
      shareCount: 5,
      shares: realBill().shares.slice(0, 4).map((s) => ({ ...s, settled: true })),
    });
    render(<BillCard bill={bill} viewerId={3} onSettle={() => {}} />);
    expect(screen.getByText('4 of 5 settled')).toBeTruthy();
    expect(screen.queryByText('All settled up')).toBeNull();
    expect(billTally(bill)).toEqual({ settled: 4, total: 5, all: false });
  });

  test('an optimistic local settle is ahead of the server count and still shows', () => {
    const bill = realBill({ settledCount: 2, shareCount: 5 });
    bill.shares[2] = { ...bill.shares[2], settled: true };
    render(<BillCard bill={bill} viewerId={3} onSettle={() => {}} />);
    expect(screen.getByText('3 of 5 settled')).toBeTruthy();
  });

  test('a failed action says what happened and offers the way forward', () => {
    const onRetry = jest.fn();
    render(
      <BillCard
        bill={realBill()}
        viewerId={3}
        error="That did not go through. Nothing was recorded."
        onRetry={onRetry}
        onSettle={() => {}}
      />
    );
    const alert = screen.getByRole('alert');
    expect(textOf(alert)).toContain('That did not go through. Nothing was recorded.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('BillCard while one of its actions is on the wire', () => {
  test('the pressed action says what it is doing and takes no second tap', () => {
    const onSettle = jest.fn();
    render(<BillCard bill={realBill()} viewerId={3} onSettle={onSettle} pendingAction="settle" />);
    const btn = screen.getByRole('button', { name: 'Settling' });
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(onSettle).not.toHaveBeenCalled();
  });

  test('a promise on the wire reads Saving', () => {
    const shell = { id: 9, hasPayer: false, totalAmount: 200, totalWithTip: 200, tipPercent: 0, paidBy: { id: null, name: null }, fullySettled: false, settledCount: 0, shareCount: 1, shares: [] };
    render(<BillCard bill={shell} viewerId={3} estimatedShare={40} onCommit={() => {}} pendingAction="commit" />);
    expect(screen.getByRole('button', { name: 'Saving' })).toBeDisabled();
  });

  test('whatever is on the wire holds the control that stands in its place', () => {
    const onUndo = jest.fn();
    render(<BillCard bill={realBill()} viewerId={2} onSettle={() => {}} onUndo={onUndo} pendingAction="paid" />);
    const undo = screen.getByRole('button', { name: 'Undo' });
    expect(undo).toBeDisabled();
    fireEvent.click(undo);
    expect(onUndo).not.toHaveBeenCalled();
  });

  test('with nothing on the wire every control takes its tap', () => {
    render(<BillCard bill={realBill()} viewerId={3} onSettle={() => {}} pendingAction={null} />);
    expect(screen.getByRole('button', { name: 'Settle up $16.90' })).not.toBeDisabled();
  });
});

describe('BillCard, the ghost state before a payer exists', () => {
  const shell = (over = {}) => ({
    id: 9,
    hasPayer: false,
    totalAmount: 200,
    totalWithTip: 200,
    tipPercent: 0,
    paidBy: { id: null, name: null },
    fullySettled: false,
    settledCount: 0,
    shareCount: 1,
    shares: [],
    ...over,
  });

  test('the same component, reading Estimated share with a Commit', () => {
    const onCommit = jest.fn();
    const { container } = render(
      <BillCard bill={shell()} viewerId={3} estimatedShare={40} onCommit={onCommit} />
    );
    expect(container.querySelector('[data-bill-shell="true"]')).not.toBeNull();
    expect(screen.getByText('Estimated share $40')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Promise to pay $40' }));
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  test('the estimate is the settled number the budget shows, even over an older committed row', () => {
    const bill = shell({
      shares: [{ userId: 3, name: 'Ava', amount: 40, paidAmount: 0, outstanding: 40, committed: true, settled: false }],
    });
    render(<BillCard bill={bill} viewerId={3} estimatedShare={30} onCommit={() => {}} />);
    expect(screen.getByText('Estimated share $30')).toBeTruthy();
    expect(screen.queryByText('Estimated share $40')).toBeNull();
  });

  test('somebody who has already promised reads Promised and gets no second chip', () => {
    const bill = shell({
      shares: [{ userId: 3, name: 'Ava', amount: 40, paidAmount: 0, outstanding: 40, committed: true, settled: false }],
    });
    render(<BillCard bill={bill} viewerId={3} onCommit={() => {}} />);
    expect(screen.getByText('Promised')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Promise to pay/ })).toBeNull();
  });

  test('a shell never offers a way to pay a payer who is not there', () => {
    render(
      <BillCard bill={shell()} viewerId={3} estimatedShare={40} onSettle={() => {}} onUndo={() => {}} onCommit={() => {}} />
    );
    expect(screen.queryByRole('button', { name: /Settle up/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark as paid' })).toBeNull();
  });

  test('WITHHELD FIGURES PRINT NOTHING, and no commit chip is offered over a number nobody can see', () => {
    // What routes/billing.js actually sends when the flock has fallen under
    // three non-skipped budget submissions: every money field is null.
    const bill = shell({ totalAmount: null, totalWithTip: null, shares: [] });
    const { container } = render(<BillCard bill={bill} viewerId={3} onCommit={() => {}} />);
    const all = textOf(container);
    expect(all).not.toMatch(/\$/);
    expect(all).not.toMatch(/\d/);
    expect(all).not.toContain('null');
    expect(all).not.toContain('undefined');
    expect(all).not.toContain('NaN');
    expect(screen.queryByRole('button', { name: /Commit/ })).toBeNull();
    expect(screen.getByText('Nobody has paid yet')).toBeTruthy();
  });

  test('a bill with a withheld total prints the word and not a broken figure', () => {
    const bill = realBill({ totalAmount: null, totalWithTip: null });
    const { container } = render(<BillCard bill={bill} viewerId={3} onSettle={() => {}} />);
    expect(screen.getByText('Bill')).toBeTruthy();
    expect(textOf(container)).not.toContain('$null');
    expect(textOf(container)).not.toContain('$undefined');
  });

  test('no bill at all renders nothing', () => {
    const { container } = render(<BillCard bill={null} viewerId={3} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('BillCard, a posted bill whose payer deleted their account', () => {
  // paid_by is ON DELETE SET NULL, so GET /api/billing/:flockId serves this bill with
  // hasPayer false, like a shell, and with estimate false, which a shell never has.
  const payerGone = (over = {}) => realBill({
    hasPayer: false,
    estimate: false,
    paidBy: { id: null, name: null },
    totalAmount: 180,
    totalWithTip: 180,
    fullySettled: false,
    settledCount: 1,
    shareCount: 3,
    shares: [
      { userId: 2, name: 'Ben', amount: 45, paidAmount: 0, outstanding: 0, committed: true, settled: true },
      { userId: 3, name: 'Ava', amount: 45, paidAmount: 0, outstanding: 45, committed: true, settled: false },
      { userId: 4, name: 'Sam', amount: 45, paidAmount: 0, outstanding: 45, committed: true, settled: false },
    ],
    ...over,
  });

  test('it is a bill with its total and its count, not an estimate off the budget', () => {
    const { container } = render(
      <BillCard bill={payerGone()} viewerId={3} estimatedShare={40} onCommit={() => {}} onSettle={() => {}} />
    );
    expect(screen.getByText('Bill $180')).toBeTruthy();
    expect(screen.getByText('Paid by someone who has deleted their account')).toBeTruthy();
    expect(screen.getByText('1 of 3 settled')).toBeTruthy();
    expect(container.querySelector('[data-bill-shell="false"]')).not.toBeNull();
    const all = textOf(container);
    expect(all).not.toMatch(/Estimated share|Nobody has paid yet/);
    expect(all).not.toContain('$40');
    expect(screen.queryByRole('button', { name: /Commit/ })).toBeNull();
  });

  test('nobody is offered a way to pay a payer who is not there, whatever the parent hands in', () => {
    render(<BillCard bill={payerGone()} viewerId={3} onSettle={() => {}} onUndo={() => {}} />);
    expect(screen.queryByRole('button', { name: /Settle up/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark as paid' })).toBeNull();
  });

  test('somebody who paid before the payer left reads Paid, with no Undo that could never be redone', () => {
    // POST /settle refuses a bill with no payer, so an Undo here would be a
    // payment taken back for good.
    render(<BillCard bill={payerGone()} viewerId={2} onSettle={() => {}} onUndo={() => {}} />);
    expect(screen.getByText('Paid')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('an older server that sends no estimate field still gets the shell it always drew', () => {
    const bill = payerGone({ estimate: undefined, totalAmount: 160, totalWithTip: 160, shares: [] });
    const { container } = render(<BillCard bill={bill} viewerId={3} estimatedShare={40} onCommit={() => {}} />);
    expect(container.querySelector('[data-bill-shell="true"]')).not.toBeNull();
    expect(screen.getByText('Estimated share $40')).toBeTruthy();
  });
});

describe('BillCard, a quarantined bill from before August 27', () => {
  // routes/billing.js quarantines a bill from before August 27 (migration 089), when an
  // early pre-commit could copy one person's budget answer into it.
  const frozen = (over = {}) => ({
    id: 7,
    flockId: 3,
    quarantined: true,
    hasPayer: true,
    estimate: false,
    totalAmount: null,
    tipPercent: null,
    totalWithTip: null,
    splitType: null,
    paidBy: { id: 1, name: 'Maya' },
    fullySettled: null,
    settledCount: null,
    shareCount: null,
    shares: [1, 2, 3].map((userId) => ({
      userId,
      name: ['Maya', 'Ben', 'Ava'][userId - 1],
      amount: null,
      paidAmount: null,
      outstanding: null,
      committed: null,
      settled: null,
      settledAt: null,
    })),
    ...over,
  });

  test('its members under the title, and not a figure, a count or a badge', () => {
    const { container } = render(
      <BillCard bill={frozen()} viewerId={3} estimatedShare={40} onSettle={() => {}} onUndo={() => {}} onCommit={() => {}} />
    );
    expect(container.querySelector('[data-bill-quarantined="true"]')).not.toBeNull();
    expect(container.querySelector('[data-bill-shell="false"]')).not.toBeNull();
    expect(screen.getByText('Bill')).toBeTruthy();
    // No digit anywhere, no figure, and no payer line over withheld amounts.
    expect(textOf(container)).not.toMatch(/\d|\$|settled|Waiting on|Paid|Promised|Estimated share/);
    // An avatar carries its badge in its name ("Maya, settled"), so a badge
    // drawn off a withheld flag would show here.
    expect(screen.getAllByRole('img').map((el) => el.getAttribute('aria-label'))).toEqual(['Maya', 'Ben', 'Ava']);
  });

  test('nothing to settle, undo or commit, for the payer, a member or a payerless copy', () => {
    for (const [bill, viewerId] of [[frozen(), 3], [frozen(), 1], [frozen({ hasPayer: false, paidBy: { id: null, name: null } }), 3]]) {
      const { container, unmount } = render(
        <BillCard bill={bill} viewerId={viewerId} estimatedShare={40} onSettle={() => {}} onUndo={() => {}} onCommit={() => {}} />
      );
      expect(container.querySelectorAll('button').length).toBe(0);
      expect(textOf(container)).not.toMatch(/Settle up|Mark as paid|Undo|Commit|Nobody has paid yet|deleted their account/);
      unmount();
    }
  });
});

describe('isEstimateBill and shellEstimate', () => {
  test('only a payerless bill nobody posted is an estimate', () => {
    expect(isEstimateBill({ hasPayer: false })).toBe(true);
    expect(isEstimateBill({ hasPayer: false, estimate: true })).toBe(true);
    expect(isEstimateBill({ hasPayer: false, estimate: false })).toBe(false);
    expect(isEstimateBill({ hasPayer: true, estimate: false })).toBe(false);
    expect(isEstimateBill({})).toBe(false);
    expect(isEstimateBill(null)).toBe(false);
  });

  test('a quarantined bill is never an estimate and has no per-person figure', () => {
    // A quarantined shell is payerless and nobody posted it, so without the
    // flag it would read as an estimate and offer a Commit the server refuses.
    expect(isEstimateBill({ hasPayer: false, quarantined: true })).toBe(false);
    expect(isEstimateBill({ hasPayer: false, estimate: true, quarantined: true })).toBe(false);
    expect(isQuarantinedBill({ hasPayer: false, quarantined: true })).toBe(true);
    expect(isQuarantinedBill({ hasPayer: true, quarantined: false })).toBe(false);
    expect(isQuarantinedBill({ hasPayer: true })).toBe(false);
    expect(isQuarantinedBill(null)).toBe(false);
    expect(shellEstimate({ hasPayer: false, quarantined: true, shares: [{ userId: 3, amount: 45 }] }, 3, 40)).toBeNull();
  });

  test('a posted bill has no per-person estimate, whatever the budget says', () => {
    const mine = [{ userId: 3, amount: 45 }];
    expect(shellEstimate({ hasPayer: false, estimate: false, shares: mine }, 3, 40)).toBeNull();
    expect(shellEstimate({ hasPayer: true, estimate: false, shares: mine }, 3, 40)).toBeNull();
    expect(shellEstimate({ hasPayer: false, shares: mine }, 3, 40)).toBe(40);
    expect(shellEstimate({ hasPayer: false, shares: mine }, 3, null)).toBe(45);
  });
});

const pollOptions = () => ([
  { id: 'a', name: 'Kome', rating: 4.5, voteCount: 3, voted: false },
  { id: 'b', name: 'Bolete', rating: null, voteCount: 2, voted: false },
  { id: 'c', name: 'Tap House', rating: 4.1, voteCount: 0, voted: false },
]);

describe('PollCard', () => {
  test('open: a title, the rows, and the footer count', () => {
    const { container } = render(
      <PollCard title="Where are we going?" options={pollOptions()} votedCount={5} memberCount={8} />
    );
    expect(container.querySelector('[data-poll-state="open"]')).not.toBeNull();
    expect(screen.getByText('Where are we going?')).toBeTruthy();
    expect(screen.getByText('5 of 8 voted')).toBeTruthy();
    expect(screen.getByText('Kome')).toBeTruthy();
    expect(screen.getByText('4.5')).toBeTruthy();
  });

  test('a row without a rating draws no star figure', () => {
    render(<PollCard options={pollOptions()} votedCount={5} memberCount={8} />);
    const row = screen.getByText('Bolete').closest('[class*="chat-card-row"]');
    expect(textOf(row)).toBe('Bolete2');
  });

  test('tapping a row votes, and the row says whether it is yours', () => {
    const onVote = jest.fn();
    const opts = pollOptions();
    opts[0].voted = true;
    const { container } = render(<PollCard options={opts} votedCount={5} memberCount={8} onVote={onVote} />);
    expect(container.querySelector('[data-poll-state="voted"]')).not.toBeNull();

    const row = screen.getByText('Bolete').closest('[role="button"]');
    fireEvent.click(row);
    expect(onVote).toHaveBeenCalledWith(expect.objectContaining({ name: 'Bolete' }));

    const mine = screen.getByText('Kome').closest('[role="button"]');
    expect(mine.getAttribute('aria-pressed')).toBe('true');
  });

  test('a tie is called a tie, and the host can break it from either leader', () => {
    const onLock = jest.fn();
    const opts = pollOptions();
    opts[1].voteCount = 3;
    const { container } = render(
      <PollCard options={opts} votedCount={6} memberCount={8} isHost onLock={onLock} />
    );
    expect(container.querySelector('[data-poll-state="tie"]')).not.toBeNull();
    expect(screen.getAllByText('Tied')).toHaveLength(2);

    const locks = screen.getAllByRole('button', { name: 'Lock it in' });
    expect(locks).toHaveLength(2);
    fireEvent.click(locks[0]);
    expect(onLock).toHaveBeenCalledWith(expect.objectContaining({ name: 'Kome' }));
  });

  test('a member who is not the host is never offered Lock it in', () => {
    render(<PollCard options={pollOptions()} votedCount={5} memberCount={8} onLock={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Lock it in' })).toBeNull();
  });

  test('locked: the header says which place, and the rows stop taking votes', () => {
    const onVote = jest.fn();
    const { container } = render(
      <PollCard options={pollOptions()} votedCount={8} memberCount={8} lockedName="Kome" isHost onVote={onVote} onLock={() => {}} />
    );
    expect(container.querySelector('[data-poll-state="locked"]')).not.toBeNull();
    expect(screen.getByText('Locked: Kome')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lock it in' })).toBeNull();

    fireEvent.click(screen.getByText('Bolete'));
    expect(onVote).not.toHaveBeenCalled();
  });

  test('the footer count is not invented from the rows', () => {
    const { container } = render(<PollCard options={pollOptions()} />);
    expect(textOf(container)).not.toMatch(/voted/);
  });

  test('a deadline draws only when there is a real one', () => {
    const soon = new Date(Date.now() + 90 * 60 * 1000).toISOString();
    render(<PollCard options={pollOptions()} votedCount={5} memberCount={8} deadlineAt={soon} />);
    expect(screen.getByText(/^Closes /)).toBeTruthy();

    const { container } = render(<PollCard options={pollOptions()} votedCount={5} memberCount={8} deadlineAt="not a date" />);
    expect(textOf(container)).not.toContain('Closes');
  });

  test('Enter on Lock it in never casts a vote for the row it sits in', () => {
    // A tie is exactly when both controls share a row.
    const onVote = jest.fn();
    const onLock = jest.fn();
    render(
      <PollCard options={pollOptions()} votedCount={5} memberCount={8} isHost onVote={onVote} onLock={onLock} />
    );
    const lock = screen.getByRole('button', { name: 'Lock it in' });
    fireEvent.keyDown(lock, { key: 'Enter' });
    fireEvent.keyDown(lock, { key: ' ' });
    expect(onVote).not.toHaveBeenCalled();

    // The row itself still votes on both keys.
    fireEvent.keyDown(screen.getByText('Bolete').closest('[role="button"]'), { key: 'Enter' });
    expect(onVote).toHaveBeenCalledTimes(1);
  });

  test('a tally the parent has not loaded is not a tally', () => {
    const { container, unmount } = render(
      <PollCard options={pollOptions()} votedCount={null} memberCount={8} />
    );
    expect(textOf(container)).not.toMatch(/voted/);
    unmount();

    const { container: b } = render(
      <PollCard options={pollOptions()} votedCount={5} memberCount={null} />
    );
    expect(textOf(b)).not.toMatch(/voted/);
  });

  test('once the deadline has passed the rows stop taking votes', () => {
    const onVote = jest.fn();
    const past = new Date(Date.now() - 60 * 1000).toISOString();
    render(
      <PollCard options={pollOptions()} votedCount={5} memberCount={8} deadlineAt={past} onVote={onVote} />
    );
    expect(screen.getByText('Voting closed')).toBeTruthy();

    const row = screen.getByText('Bolete').closest('[class*="chat-card-row"]');
    expect(row.getAttribute('role')).toBeNull();
    fireEvent.click(row);
    expect(onVote).not.toHaveBeenCalled();
  });

  test('a poll with nothing to vote on does not render', () => {
    const { container } = render(<PollCard title="Where?" options={[]} votedCount={0} memberCount={8} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('PollCard, sitting on screen as its deadline passes', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test('the card closes itself at the deadline, on one timeout and not a tick', () => {
    const onVote = jest.fn();
    const soon = new Date(Date.now() + 60 * 1000).toISOString();
    render(
      <PollCard options={pollOptions()} votedCount={5} memberCount={8} deadlineAt={soon} onVote={onVote} />
    );
    expect(screen.getByText(/^Closes /)).toBeTruthy();
    expect(screen.getByText('Bolete').closest('[class*="chat-card-row"]').getAttribute('role')).toBe('button');
    // One timer for the whole card, armed for the deadline itself.
    expect(jest.getTimerCount()).toBe(1);

    act(() => { jest.advanceTimersByTime(61 * 1000); });

    expect(screen.getByText('Voting closed')).toBeTruthy();
    const row = screen.getByText('Bolete').closest('[class*="chat-card-row"]');
    expect(row.getAttribute('role')).toBeNull();
    fireEvent.click(row);
    expect(onVote).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('the timeout is cleared when the card leaves the stream', () => {
    const later = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const { unmount } = render(
      <PollCard options={pollOptions()} votedCount={5} memberCount={8} deadlineAt={later} onVote={() => {}} />
    );
    expect(jest.getTimerCount()).toBe(1);
    unmount();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('a deadline that has already gone, or none at all, arms no timer', () => {
    const past = new Date(Date.now() - 60 * 1000).toISOString();
    const { unmount } = render(<PollCard options={pollOptions()} deadlineAt={past} onVote={() => {}} />);
    expect(jest.getTimerCount()).toBe(0);
    unmount();

    render(<PollCard options={pollOptions()} onVote={() => {}} />);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('VenueCardRow', () => {
  const venue = { name: 'Kome', addr: '17 W Broad St', photo_url: null, place_id: 'p1' };

  test('the card is one message tall, not one screen tall', () => {
    // On a 390pt phone the card is 358pt wide after the gutters, and the visible stream
    // with the keyboard up is about 327pt.
    const css = fs.readFileSync(
      path.join(__dirname, '..', 'components', 'chat', 'cards', 'cards.css'), 'utf8'
    ).replace(/\r\n/g, '\n');
    const thumb = css.slice(css.indexOf('.chat-venue-thumb {'));
    const rule = thumb.slice(0, thumb.indexOf('}'));
    expect(rule).toMatch(/width: 88px;/);
    expect(rule).toMatch(/height: 88px;/);
    // No ratio anywhere near it, which is what this replaced: a ratio grows
    // the card with the phone, and the constraint is the stream's height.
    expect(css).not.toMatch(/aspect-ratio/);
    // And no full-bleed hero left to grow back into.
    expect(css).not.toMatch(/chat-venue-hero/);
  });

  test('a flock gets Vote, a DM gets Pin, and neither gets View', () => {
    const { unmount } = render(<VenueCardRow venue={venue} surface="flock" onAction={() => {}} onOpen={() => {}} />);
    expect(screen.getByRole('button', { name: 'Vote' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^View/ })).toBeNull();
    unmount();

    render(<VenueCardRow venue={venue} surface="dm" onAction={() => {}} onOpen={() => {}} />);
    expect(screen.getByRole('button', { name: 'Pin' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^View/ })).toBeNull();
  });

  test('exactly one action, and the whole card opens the place', () => {
    const onOpen = jest.fn();
    const onAction = jest.fn();
    const { container } = render(<VenueCardRow venue={venue} onOpen={onOpen} onAction={onAction} />);

    expect(screen.getAllByRole('button')).toHaveLength(2); // the card, and the one action
    fireEvent.click(screen.getByRole('button', { name: /^Kome/ }));
    expect(onOpen).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    // The action does not also open the card underneath it.
    expect(onOpen).toHaveBeenCalledTimes(1);

    // It is an icon at the trailing edge, not a footer and not a worded pill.
    const action = screen.getByRole('button', { name: 'Vote' });
    expect(action.className).toContain('chat-venue-action');
    // A sibling of the picture and the words, not inside either.
    expect(container.querySelector('.chat-venue-thumb').contains(action)).toBe(false);
    expect(container.querySelector('.chat-venue-text').contains(action)).toBe(false);
    // The word is still spoken even though it is not drawn.
    expect(textOf(action)).toBe('');
  });

  test('an active action says what it already is', () => {
    render(<VenueCardRow venue={venue} surface="dm" actionActive onAction={() => {}} />);
    const btn = screen.getByRole('button', { name: 'Pinned' });
    expect(btn.getAttribute('aria-pressed')).toBe('true');
  });

  test('a count draws only when a count was supplied', () => {
    // The count is a fact about the place now, in the same line as the rating
    // and the price, because the action is an icon with no room for it.
    const { container, unmount } = render(<VenueCardRow venue={venue} onAction={() => {}} />);
    expect(textOf(container)).not.toMatch(/vote/i);
    unmount();

    const one = render(<VenueCardRow venue={venue} count={1} onAction={() => {}} />);
    expect(one.container.textContent).toContain('1 vote');
    expect(one.container.textContent).not.toContain('1 votes');
    one.unmount();

    render(<VenueCardRow venue={venue} count={4} onAction={() => {}} />);
    expect(screen.getByText(/4 votes/)).toBeTruthy();
  });

  test('the address is not drawn at all, and survives in the accessible name', () => {
    const { container } = render(
      <VenueCardRow venue={venue} onOpen={() => {}} onAction={() => {}} />
    );
    expect(textOf(container)).not.toContain('17 W Broad St');
    // But a screen reader user still hears which place it is before opening.
    expect(screen.getByRole('button', { name: 'Kome, 17 W Broad St. Open the place.' })).toBeTruthy();
  });

  test('a card with nothing but a name draws the name and nothing else', () => {
    // The action is an icon, so it contributes no text at all.
    const { container } = render(<VenueCardRow venue={{ name: 'Kome' }} onAction={() => {}} />);
    expect(textOf(container)).toBe('Kome');
  });

  test('a venue with no name is not a card', () => {
    const { container } = render(<VenueCardRow venue={{ addr: '17 W Broad St' }} onAction={() => {}} />);
    expect(container.firstChild).toBeNull();
  });

  test('a relative photo path goes through the resolver the screen hands in', () => {
    /* A venue photo often arrives as an api path that only resolves against the API host. */
    const { container } = render(
      <VenueCardRow
        venue={{ ...venue, photo_url: '/api/places/photo?ref=abc' }}
        resolvePhoto={(u) => `https://api.test${u}`}
        onAction={() => {}}
      />
    );
    expect(container.querySelector('img').getAttribute('src'))
      .toBe('https://api.test/api/places/photo?ref=abc');
  });

  test('a photo that fails to load shows the placeholder rather than a broken box', () => {
    const { container } = render(
      <VenueCardRow
        venue={{ ...venue, photo_url: 'https://cdn.test/kome.jpg' }}
        placeholder="/marks/venue-placeholder.jpg"
        onAction={() => {}}
      />
    );
    const img = container.querySelector('img');
    expect(img.getAttribute('src')).toBe('https://cdn.test/kome.jpg');
    fireEvent.error(img);
    expect(container.querySelector('img').getAttribute('src')).toBe('/marks/venue-placeholder.jpg');
  });

  test('the picture is a square flush to the card edge, clipped by the card', () => {
    // The card is a row and the picture is its leading edge, so the shell
    // carries no padding of its own and clips the square with its corners.
    const { container } = render(
      <VenueCardRow venue={venue} placeholder="/marks/venue-placeholder.jpg" onAction={() => {}} />
    );
    const img = container.querySelector('img');
    // No photo on the venue, so the placeholder stands in rather than nothing.
    expect(img.getAttribute('src')).toBe('/marks/venue-placeholder.jpg');
    const thumb = img.parentElement;
    expect(thumb.className).toContain('chat-venue-thumb');
    expect(thumb.className).not.toContain('chat-venue-thumb--empty');
    const shell = container.querySelector('.chat-card');
    expect(shell.style.padding).toBe('0px');
    expect(shell.style.overflow).toBe('hidden');
    expect(shell.style.display).toBe('flex');
  });

  test('with no picture the square stays, so the row keeps its height', () => {
    // Losing it would sit this card at a different height from every other one in the
    // thread, which reads as a rendering fault rather than a card with no photo.
    const { container } = render(<VenueCardRow venue={venue} onAction={() => {}} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.chat-venue-thumb--empty')).toBeTruthy();
  });

  test('with no photo, no resolver and no placeholder it draws no image at all', () => {
    const { container } = render(<VenueCardRow venue={venue} onAction={() => {}} />);
    expect(container.querySelector('img')).toBeNull();
  });

  test('the rating, the price band and the crowd reading draw when they are supplied', () => {
    render(<VenueCardRow venue={venue} rating={4.5} price="$$" crowd={62} onAction={() => {}} />);
    expect(screen.getByText('4.5')).toBeTruthy();
    expect(screen.getByText('$$')).toBeTruthy();
    expect(screen.getByText('62')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Steady. 62% of capacity.' })).toBeTruthy();
  });

  test('the dial fills to the score and names it off the server ladder', () => {
    const cases = [[10, 'Quiet'], [30, 'Not Busy'], [62, 'Steady'], [80, 'Busy'], [95, 'Packed']];
    cases.forEach(([score, word]) => {
      const { container, unmount } = render(
        <VenueCardRow venue={venue} crowd={score} onAction={() => {}} />
      );
      expect(screen.getByRole('img', { name: `${word}. ${score}% of capacity.` })).toBeTruthy();
      // The filled arc really is the score's share of the circumference, so a
      // dial that reads 95 cannot be drawn a quarter full.
      const arc = container.querySelectorAll('.chat-venue-dial circle')[1];
      const [on] = arc.getAttribute('stroke-dasharray').split(' ').map(Number);
      const circumference = 2 * Math.PI * 11;
      expect(on / circumference).toBeCloseTo(score / 100, 2);
      unmount();
    });
  });

  test('no crowd reading means no dial at all', () => {
    const { container } = render(<VenueCardRow venue={venue} onAction={() => {}} />);
    expect(container.querySelector('.chat-venue-dial')).toBeNull();
  });

  test('a shared venue carrying its own figures draws those', () => {
    // venue_data holds stars, price and crowd as the sender shared them, which
    // is where the old card read all three from.
    render(<VenueCardRow venue={{ ...venue, stars: 4.2, price: '$$$', crowd: 30 }} onAction={() => {}} />);
    expect(screen.getByText('4.2')).toBeTruthy();
    expect(screen.getByText('$$$')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Not Busy. 30% of capacity.' })).toBeTruthy();
  });

  test('a price_level with no price string still draws its band', () => {
    // Birdie's share path writes price_level and no price.
    render(<VenueCardRow venue={{ ...venue, price_level: 2 }} onAction={() => {}} />);
    expect(screen.getByText('$$')).toBeTruthy();
  });

  test('a price_level outside 1 to 4 draws nothing rather than an empty band', () => {
    [0, 5, null, 'free'].forEach((level) => {
      const { container, unmount } = render(
        <VenueCardRow venue={{ ...venue, price_level: level }} onAction={() => {}} />
      );
      expect(container.textContent).not.toContain('$');
      unmount();
    });
  });

  test('the review count and the category draw beside the rating when they arrive', () => {
    render(
      <VenueCardRow
        venue={{ ...venue, rating: 4.6, user_ratings_total: 1284, category: 'sushi_restaurant' }}
        onAction={() => {}}
      />
    );
    expect(screen.getByText('4.6')).toBeTruthy();
    expect(screen.getByText('(1,284)')).toBeTruthy();
    // Underscores opened up and sentence cased, so a raw Places type never
    // reaches a reader as night_club.
    expect(screen.getByText('Sushi restaurant')).toBeTruthy();
  });

  test('the votes come straight after the rating, so a narrow card drops the price or the category first', () => {
    const { container } = render(
      <VenueCardRow
        venue={{ ...venue, rating: 4.6, user_ratings_total: 12840, price_level: 4, category: 'bar' }}
        count={12}
        onAction={() => {}}
      />
    );
    expect([...container.querySelectorAll('.chat-venue-fact')].map(textOf))
      .toEqual(['4.6(12,840)', '·12 votes', '·$$$$', '·Bar']);
    expect(readCard('cards.css')).toMatch(/@media \(max-width: 359px\) \{\s*\.chat-venue-reviews \{\s*display: none;/);
  });

  test('a category that is a LIST becomes its first item, not a cut word', () => {
    /* Most venues reach this from categorizeVenue, which answers from a short closed set
       and always fitted. */
    for (const [raw, expected] of [
      ['Bar & grill', 'Bar'],
      ['Bar/Restaurant', 'Bar'],
      ['Pizza, pasta, wine', 'Pizza'],
      ['Bar | Lounge', 'Bar'],
    ]) {
      const { unmount } = render(
        <VenueCardRow venue={{ ...venue, category: raw }} onAction={() => {}} />
      );
      expect(screen.getByText(expected)).toBeTruthy();
      unmount();
    }
  });

  test('a single concept that happens to be long is left whole', () => {
    render(<VenueCardRow venue={{ ...venue, category: 'coffee shop' }} onAction={() => {}} />);
    expect(screen.getByText('Coffee shop')).toBeTruthy();
  });

  test('and none of the three when the data does not carry them', () => {
    const { container } = render(<VenueCardRow venue={venue} onAction={() => {}} />);
    expect(textOf(container)).toBe('KomeGoogle Maps');
  });

  test('a table line is drawn under the facts and said in the card\'s name', () => {
    const tables = {
      open: 3, total: 10, party: 5, fits_now: false, wait_minutes: null, busy_hours: [],
      timeZone: 'America/New_York', updated_at: '2026-09-25T20:00:00Z', stale: false,
    };
    const { container } = render(
      <VenueCardRow venue={venue} tables={tables} tableParty={5} onOpen={() => {}} onAction={() => {}} />
    );
    // The compact line, verdict first, so a cut row keeps it.
    const line = container.querySelector('p[data-table-line="compact"]');
    expect(line.textContent).toBe('None seats 5, 3 open');
    expect(line.className).toContain('chat-truncate');
    expect(line.getAttribute('aria-hidden')).toBeNull();
    // The card is an aria-labelled button, which hides its content from a
    // screen reader, so the line is in the name too.
    expect(screen.getByRole('button', { name: 'Kome, 17 W Broad St. None seats 5, 3 open. Open the place.' })).toBeTruthy();
  });

  test('a venue with nothing to open is not announced as a button', () => {
    /* A card with no place_id has no page behind it. */
    const onOpen = jest.fn();
    const { container } = render(
      <VenueCardRow venue={{ name: 'Kome', addr: '17 W Broad St' }} onOpen={onOpen} onAction={() => {}} />
    );
    const shell = container.querySelector('.chat-card');
    expect(shell.getAttribute('role')).toBeNull();
    expect(shell.getAttribute('tabindex')).toBeNull();
    expect(shell.className).not.toContain('chat-card-tappable');
    // The footer action is the only control on the card.
    expect(screen.getAllByRole('button')).toHaveLength(1);
    fireEvent.click(shell);
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('LocationCard', () => {
  test('the countdown helper says minutes then hours', () => {
    const now = 1700000000000;
    expect(remainingLabel(new Date(now + 47 * 60000).toISOString(), now)).toBe('47 min left');
    expect(remainingLabel(new Date(now + 60 * 60000).toISOString(), now)).toBe('1 hr left');
    expect(remainingLabel(new Date(now + 72 * 60000).toISOString(), now)).toBe('1 hr 12 min left');
    expect(remainingLabel(new Date(now - 1000).toISOString(), now)).toBeNull();
    expect(remainingLabel(null, now)).toBeNull();
    expect(remainingLabel('not a date', now)).toBeNull();
  });

  test('the distance helper never rounds a real position away to zero', () => {
    expect(distanceLabel(0.4)).toBe('0.4 mi away');
    expect(distanceLabel(0.04)).toBe('less than 0.1 mi away');
    expect(distanceLabel(12.3)).toBe('12 mi away');
    expect(distanceLabel(null)).toBeNull();
    expect(distanceLabel(undefined)).toBeNull();
    // A numeric string is not a number either, for the same reason formatMoney refuses
    // one.
    expect(distanceLabel('')).toBeNull();
    expect(distanceLabel('0.4')).toBeNull();
    expect(distanceLabel(Number.NaN)).toBeNull();
  });

  // Miles on every phone, where every other distance follows the region.
  test("the distance is in the reader's unit, with the same floor for someone a few steps off", () => {
    expect(distanceLabel(0.4, { locale: 'en-US' })).toBe('0.4 mi away');
    expect(distanceLabel(9.97, { locale: 'en-US' })).toBe('10 mi away');
    expect(distanceLabel(0.4, { locale: 'fr-FR' })).toBe('640 m away');
    expect(distanceLabel(3, { locale: 'fr-FR' })).toBe('4.8 km away');
    expect(distanceLabel(0.04, { locale: 'fr-FR' })).toBe('less than 100 m away');
  });

  test('own: the sentence, the countdown and one Stop', () => {
    const onStop = jest.fn();
    const endsAt = new Date(Date.now() + 47 * 60000 - 1000).toISOString();
    render(<LocationCard mode="own" endsAt={endsAt} onStop={onStop} />);

    expect(screen.getByText('Sharing live location')).toBeTruthy();
    expect(screen.getByText('47 min left')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  test('own with no end time carries no countdown at all', () => {
    const { container } = render(<LocationCard mode="own" onStop={() => {}} />);
    expect(screen.getByText('Sharing live location')).toBeTruthy();
    expect(textOf(container)).not.toMatch(/\d/);
  });

  test('peer: who is sharing, how far, and a tap into the map', () => {
    const onOpenMap = jest.fn();
    render(<LocationCard mode="peer" peerName="Ava" distanceMiles={0.4} onOpenMap={onOpenMap} />);
    expect(screen.getByText('Ava is sharing')).toBeTruthy();
    expect(screen.getByText('0.4 mi away')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Ava is sharing. Open the map.' }));
    expect(onOpenMap).toHaveBeenCalledTimes(1);
  });

  test('peer with no position carries no distance', () => {
    const { container } = render(<LocationCard mode="peer" peerName="Ava" />);
    expect(screen.getByText('Ava is sharing')).toBeTruthy();
    expect(textOf(container)).not.toMatch(/mi away/);
    expect(textOf(container)).not.toMatch(/\d/);
  });

  test('an expired countdown tells the parent instead of drawing an ended card', () => {
    const onExpire = jest.fn();
    const { container } = render(
      <LocationCard mode="own" endsAt={new Date(Date.now() - 60000).toISOString()} onStop={() => {}} onExpire={onExpire} />
    );
    expect(onExpire).toHaveBeenCalledTimes(1);
    expect(textOf(container)).not.toMatch(/left/);
    // It is still the live card until the parent swaps it for a system row.
    expect(screen.getByText('Sharing live location')).toBeTruthy();
  });

  test('a share that is extended gets its own expiry, not the first one', () => {
    const onExpire = jest.fn();
    const { rerender } = render(
      <LocationCard mode="own" endsAt={new Date(Date.now() - 60000).toISOString()} onExpire={onExpire} />
    );
    expect(onExpire).toHaveBeenCalledTimes(1);

    rerender(
      <LocationCard mode="own" endsAt={new Date(Date.now() - 30000).toISOString()} onExpire={onExpire} />
    );
    expect(onExpire).toHaveBeenCalledTimes(2);
  });

  test('a peer card with nobody on it does not render', () => {
    const { container } = render(<LocationCard mode="peer" distanceMiles={0.4} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('WhoIsHereCard', () => {
  const members = [
    { id: 1, name: 'Maya', status: 'near' },
    { id: 2, name: 'Ben', status: 'near' },
    { id: 3, name: 'Ava', status: 'near' },
    { id: 4, name: 'Sam', status: 'onTheWay' },
    { id: 5, name: 'Joy', status: 'onTheWay' },
  ];

  test('the sentence is built from counts and the venue name', () => {
    render(<WhoIsHereCard venueName="Kome" nearCount={3} onTheWayCount={2} members={members} onOpenMap={() => {}} />);
    expect(screen.getByText('3 near Kome, 2 on the way')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Maya, nearby' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Sam, on the way' })).toBeTruthy();
  });

  test('a zero clause is not drawn', () => {
    const { unmount } = render(<WhoIsHereCard venueName="Kome" nearCount={5} onTheWayCount={0} />);
    expect(screen.getByText('5 near Kome')).toBeTruthy();
    unmount();

    render(<WhoIsHereCard venueName="Kome" nearCount={0} onTheWayCount={2} />);
    expect(screen.getByText('2 on the way')).toBeTruthy();
  });

  test('no venue is picked yet, so nobody is near a name the group has not chosen', () => {
    render(<WhoIsHereCard nearCount={3} onTheWayCount={2} />);
    expect(screen.getByText('3 nearby, 2 on the way')).toBeTruthy();
  });

  test('nothing to report means no card', () => {
    const { container } = render(<WhoIsHereCard venueName="Kome" nearCount={0} onTheWayCount={0} members={[]} />);
    expect(container.firstChild).toBeNull();
  });

  test('the card opens the map, and it is the whole card that does it', () => {
    const onOpenMap = jest.fn();
    render(<WhoIsHereCard venueName="Kome" nearCount={3} onTheWayCount={2} onOpenMap={onOpenMap} />);
    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    expect(onOpenMap).toHaveBeenCalledTimes(1);
  });
});

describe('the folder as a whole', () => {
  test('the six components and the stylesheet are all there and nothing else is', () => {
    expect(fs.readdirSync(CARDS_DIR).sort()).toEqual([
      'BillCard.js',
      'LocationCard.js',
      'NudgeRow.js',
      'PollCard.js',
      'SystemRow.js',
      'VenueCardRow.js',
      'WhoIsHereCard.js',
      'cards.css',
    ]);
  });

  test('not one em dash or en dash anywhere in the module', () => {
    ['cards.css', ...CARD_JS].forEach((file) => {
      const src = readCard(file);
      // Written as escapes so this file is itself clean, and so a reader does
      // not have to tell an em dash from an en dash by eye.
      expect({ file, emDash: src.includes('\u2014') }).toEqual({ file, emDash: false });
      expect({ file, enDash: src.includes('\u2013') }).toEqual({ file, enDash: false });
      expect({ file, curlyQuote: src.includes('\u2019') }).toEqual({ file, curlyQuote: false });
    });
  });

  test('colour comes from tokens, so no component hardcodes a hex', () => {
    CARD_JS.forEach((file) => {
      const hits = readCard(file).match(/['"`]#[0-9a-fA-F]{3,8}/g) || [];
      expect({ file, hits }).toEqual({ file, hits: [] });
    });
  });

  test('every new token is defined in BOTH themes', () => {
    const css = readCard('cards.css');
    const light = css.slice(css.indexOf(':root {'), css.indexOf('[data-theme="dark"]'));
    const dark = css.slice(css.indexOf('[data-theme="dark"]'));
    const tokens = [
      '--chat-card-bg',
      '--chat-card-border',
      '--chat-card-settled-bg',
      '--chat-card-settled-border',
      '--chat-card-alert-bg',
      '--chat-card-alert-border',
      '--chat-accent',
      '--chat-vote-track',
      '--chat-vote-fill',
      '--chat-on-fill',
    ];
    tokens.forEach((t) => {
      expect({ t, light: light.includes(`${t}:`) }).toEqual({ t, light: true });
      expect({ t, dark: dark.includes(`${t}:`) }).toEqual({ t, dark: true });
    });
  });

  test('every token the components read is one this file defines or index.css already had', () => {
    const css = readCard('cards.css');
    const known = new Set([
      ...(css.match(/--[a-z0-9-]+(?=:)/g) || []),
      '--text-primary', '--text-secondary', '--text-tertiary',
      '--bg-tertiary', '--focus-ring',
      // Declared on :root in the module's own chat.css, which is bundled with every chat
      // surface these cards render inside.
      '--chat-notice-size', '--chat-notice-line', '--chat-notice',
      '--accent-green-text', '--accent-amber-text', '--accent-red-text',
      '--t-body', '--t-label', '--t-meta', '--t-micro', '--t-title', '--t-display',
      // The radius scale, on :root in index.css.
      '--r-xs', '--r-sm', '--r-md', '--r-lg', '--r-xl', '--r-pill',
      // The poll's Lock it in is the app's one primary fill, the same pair
      // .glass-primary paints, so it reads the index.css tokens for it.
      '--btn-primary-bg', '--btn-primary-fg',
    ]);
    CARD_JS.forEach((file) => {
      const used = readCard(file).match(/var\((--[a-z0-9-]+)\)/g) || [];
      used.forEach((raw) => {
        const token = raw.slice(4, -1);
        expect({ file, token, known: known.has(token) }).toEqual({ file, token, known: true });
      });
    });
  });

  test('the light vote bar is a tint of the accent, and the words on it clear 4.5:1', () => {
    const css = readCard('cards.css');
    const light = css.slice(css.indexOf(':root {'), css.indexOf('[data-theme="dark"]'));
    const index = fs.readFileSync(path.join(CARDS_DIR, '../../../index.css'), 'utf8');
    const rootBlock = index.slice(index.indexOf(':root {'), index.indexOf('[data-theme="dark"]'));
    const hexOf = (block, token) => (block.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})\\b`)) || [])[1];
    const lum = (hex) => {
      const ch = (i) => {
        const v = parseInt(hex.substr(i, 2), 16) / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
    };
    const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

    const fill = hexOf(light, '--chat-vote-fill');
    expect(fill).toBeTruthy();
    // Bluer than it is red: a grey bar read as a switched-off row.
    expect(parseInt(fill.substr(5, 2), 16) - parseInt(fill.substr(1, 2), 16)).toBeGreaterThanOrEqual(12);
    [
      hexOf(light, '--chat-accent'),
      hexOf(rootBlock, '--text-secondary'),
      hexOf(rootBlock, '--text-primary'),
    ].forEach((fg) => {
      expect(fg).toBeTruthy();
      expect({ fg, ok: ratio(fg, fill) >= 4.5 }).toEqual({ fg, ok: true });
    });
  });

  test('the leaving nudge gives up its pointer events, under either motion setting', () => {
    // The dismiss is a fade, and a fade leaves the box exactly where it was.
    // Without this the row was invisible and still interactive.
    const css = readCard('cards.css');
    const first = css.indexOf('.chat-nudge-leaving {');
    const second = css.indexOf('.chat-nudge-leaving {', first + 1);
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    expect(css.slice(first, css.indexOf('}', first))).toContain('pointer-events: none');
    expect(css.slice(second, css.indexOf('}', second))).toContain('pointer-events: none');
    // The second one is the reduced-motion override.
    expect(second).toBeGreaterThan(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  });

  test('the cards are presentational: no fetch, no socket, no context, no storage', () => {
    CARD_JS.forEach((file) => {
      const src = readCard(file);
      [
        'services/api', 'services/socket', 'useContext', 'localStorage',
        'sessionStorage', 'fetch(', 'axios',
      ].forEach((banned) => {
        expect({ file, banned, found: src.includes(banned) }).toEqual({ file, banned, found: false });
      });
    });
  });

  test('money becomes a string in exactly one place', () => {
    // formatMoney in SystemRow.js is the only place allowed to write an AMOUNT.
    CARD_JS.forEach((file) => {
      const code = readCard(file)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((l) => !l.trim().startsWith('//'))
        .join('\n');
      const bare = (code.match(/\$(?!\{)/g) || []).length;
      const allowed = { 'SystemRow.js': 1, 'VenueCardRow.js': 1 };
      expect({ file, bare }).toEqual({ file, bare: allowed[file] || 0 });
    });
  });
});
