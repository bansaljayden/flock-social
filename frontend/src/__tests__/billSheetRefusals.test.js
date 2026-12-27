/** The bill sheet offers what POST /api/billing/:flockId/create will take, and nothing else. */
const React = require('react');
const { render, screen, fireEvent, waitFor, within } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
  isOffline: () => false,
  BASE_URL: 'http://test.invalid',
  createBillSplit: jest.fn(),
  getBillSplit: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));

const api = require('../services/api');
const ChatDetail = require('../screens/ChatDetail').default;
const { chatDefaults } = require('./helpers/screenProps.cjs');

const JAY = { id: 9, name: 'Jay' };
const AVA = { id: 1, name: 'Ava' };
const MEMBERS = [{ ...AVA, status: 'accepted' }, { ...JAY, status: 'accepted' }, { id: 3, name: 'Cy', status: 'accepted' }];
const FLOCK = {
  id: 1, name: 'Friday', creatorId: 1, status: 'confirmed', members: MEMBERS, messages: [], memberCount: 3, billableCount: 3,
};
const share = (userId, name, amount, over = {}) => ({
  userId, name, amount, paidAmount: 0, outstanding: amount, committed: false, settled: false, settledAt: null, ...over,
});
const bill = (over = {}) => ({
  id: 7, flockId: 1, totalAmount: 240, tipPercent: 20, totalWithTip: 288, splitType: 'equal',
  hasPayer: true, estimate: false, paidBy: AVA, fullySettled: false, settledCount: 1, shareCount: 3,
  shares: [share(1, 'Ava', 96, { settled: true, outstanding: 0 }), share(9, 'Jay', 96), share(3, 'Cy', 96)],
  createdAt: 'now', ...over,
});
const estimate = () => bill({
  hasPayer: false, estimate: true, paidBy: { id: null, name: null }, totalAmount: null, tipPercent: 0, totalWithTip: null,
  settledCount: 0, shares: [share(3, 'Cy', 40, { committed: true })], shareCount: 1,
});

const Box = ({ initialValue, onCommit, ...rest }) => React.createElement('input', { ...rest, defaultValue: initialValue, onChange: (e) => onCommit(e.target.value) });

// App.js holds the sheet's state; this holds it the same way.
function Sheet({ start = {}, ...over }) {
  const [billSplit, setBillSplit] = React.useState(start.billSplit ?? null);
  const [showChatPool, setShowChatPool] = React.useState(start.showChatPool ?? true);
  const [showCreateBill, setShowCreateBill] = React.useState(false);
  const [billTotal, setBillTotal] = React.useState('');
  const [billTip, setBillTip] = React.useState(18);
  const [billPaidBy, setBillPaidBy] = React.useState(null);
  return React.createElement(ChatDetail, {
    ...chatDefaults(),
    authUser: JAY,
    getSelectedFlock: () => FLOCK,
    chatStillOn: () => true,
    SearchInputLocal: Box,
    billSplit, setBillSplit, showChatPool, setShowChatPool, showCreateBill, setShowCreateBill,
    billTotal, setBillTotal, billTip, setBillTip, billPaidBy, setBillPaidBy,
    ...over,
  });
}
const mount = (start, over = {}) => render(React.createElement(Sheet, { start, ...over }));
const payers = () => within(screen.getByText('Who paid?').parentElement).getAllByRole('button').map((b) => b.textContent);
const open = (name) => fireEvent.click(screen.getByRole('button', { name }));
const type = (value) => fireEvent.change(screen.getByLabelText('Bill before tip'), { target: { value } });

beforeEach(() => { api.createBillSplit.mockReset(); api.getBillSplit.mockReset(); });

describe('who can be named as the payer once somebody has promised', () => {
  test('a member who did not make the plan is offered only themselves', () => {
    mount({ billSplit: estimate() });
    open('Split the bill');
    expect(payers()).toEqual(['Me']);
  });

  test('the person who made the plan is offered everybody', () => {
    mount({ billSplit: estimate() }, { authUser: AVA });
    open('Split the bill');
    expect(payers()).toEqual(['Me', 'Jay', 'Cy']);
  });

  test('a refusal over a bill still without a payer leaves the form as it was typed', async () => {
    api.createBillSplit.mockRejectedValue(Object.assign(new Error('Not now.'), { status: 403, userFacing: true }));
    api.getBillSplit.mockResolvedValue({ bill: estimate() });
    const showToast = jest.fn();
    mount({ billSplit: estimate() }, { showToast });
    open('Split the bill');
    type('60');
    open('Create split');
    await waitFor(() => expect(showToast).toHaveBeenCalled());
    expect(screen.getByLabelText('Bill before tip').value).toBe('60');
  });

  test('a refusal because somebody else posted the bill shows that bill', async () => {
    api.createBillSplit.mockRejectedValue(Object.assign(new Error('Not now.'), { status: 403, userFacing: true }));
    api.getBillSplit.mockResolvedValue({ bill: bill() });
    mount({ billSplit: estimate() });
    open('Split the bill');
    type('60');
    open('Create split');
    expect(await screen.findByText('Total: $288.00')).toBeTruthy();
    expect(screen.queryByText('Who paid?')).toBeNull();
  });
});

describe('a posted bill with a wrong figure on it', () => {
  test('the payer opens it filled in and sends the corrected one', async () => {
    api.createBillSplit.mockResolvedValue({ bill: bill({ totalAmount: 24, tipPercent: 0, totalWithTip: 24 }) });
    const showToast = jest.fn();
    mount({ billSplit: bill({ paidBy: JAY }) }, { showToast });
    open('Change the bill');
    expect(screen.getByLabelText('Bill before tip').value).toBe('240');
    expect(screen.getByRole('button', { name: '20%' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('Total: $288.00')).toBeNull();
    type('24');
    open('None');
    open('Save the bill');
    expect(await screen.findByText('Total: $24.00')).toBeTruthy();
    expect(api.createBillSplit).toHaveBeenCalledWith(1, { totalAmount: 24, tipPercent: 0, splitType: 'equal', paidBy: 9 });
    expect(showToast).toHaveBeenCalledWith('Bill changed');
    expect(screen.queryByText('Who paid?')).toBeNull();
  });

  test('the payer can say somebody else paid until somebody has paid them back', () => {
    const shares = [share(1, 'Ava', 96), share(9, 'Jay', 96, { settled: true, outstanding: 0 }), share(3, 'Cy', 96)];
    const { unmount } = mount({ billSplit: bill({ paidBy: JAY, shares }) });
    open('Change the bill');
    expect(payers()).toEqual(['Me', 'Ava', 'Cy']);
    unmount();
    shares[0] = share(1, 'Ava', 96, { settled: true, outstanding: 0 });
    mount({ billSplit: bill({ paidBy: JAY, shares }) });
    open('Change the bill');
    expect(payers()).toEqual(['Me']);
  });

  test('the host corrects it with the payer left as it was', async () => {
    api.createBillSplit.mockResolvedValue({ bill: bill({ paidBy: { id: 3, name: 'Cy' } }) });
    mount({ billSplit: bill({ paidBy: { id: 3, name: 'Cy' } }) }, { authUser: AVA });
    open('Change the bill');
    expect(payers()).toEqual(['Cy']);
    open('Save the bill');
    await waitFor(() => expect(api.createBillSplit).toHaveBeenCalledWith(1, { totalAmount: 240, tipPercent: 20, splitType: 'equal', paidBy: 3 }));
    expect(await screen.findByText('Total: $288.00')).toBeTruthy();
  });

  test('nobody else is offered it, and nobody on a bill from before August 27', () => {
    const { unmount } = mount({ billSplit: bill() });
    expect(screen.queryByRole('button', { name: 'Change the bill' })).toBeNull();
    unmount();
    mount({ billSplit: bill({ quarantined: true }) }, { authUser: AVA });
    expect(screen.queryByRole('button', { name: 'Change the bill' })).toBeNull();
  });
});

describe('a bill whose payer has deleted their account', () => {
  const gone = (lockedByPayments) => bill({ hasPayer: false, paidBy: { id: null, name: null }, lockedByPayments });

  test.each([[false, 'confirmed'], [true, 'completed']])('is not offered to a new payer once somebody has paid (budget %s)', (budgetEnabled, status) => {
    const over = { getSelectedFlock: () => ({ ...FLOCK, budgetEnabled, status }) };
    const { unmount } = mount({ billSplit: gone(true) }, over);
    expect(screen.queryByRole('button', { name: 'Split the bill' })).toBeNull();
    expect(screen.getByText(/nobody else can take this bill over/)).toBeTruthy();
    unmount();
    mount({ billSplit: gone(false) }, over);
    expect(screen.getByRole('button', { name: 'Split the bill' })).toBeTruthy();
    expect(screen.queryByText(/take this bill over/)).toBeNull();
  });
});

describe('what the form says a share is', () => {
  const line = (over) => {
    const { unmount } = mount({}, { getSelectedFlock: () => ({ ...FLOCK, ...over }) });
    open('Split the bill');
    type('180');
    open('None');
    const text = screen.getByText(/~\$/).textContent;
    unmount();
    return text;
  };
  const guest = (id, status) => ({ id: `g${id}`, name: 'Cleo', status, isGuest: true });

  test('it is the plain sentence with no guest in', () => {
    expect(line({})).toBe('Equal split \u00b7 ~$60.00 each');
    expect(line({ guests: [] })).toBe('Equal split \u00b7 ~$60.00 each');
    expect(line({ guests: [guest(1, 'declined')] })).toBe('Equal split \u00b7 ~$60.00 each');
  });

  test('it says who is covered once a guest is in', () => {
    const guests = [guest(1, 'accepted'), guest(2, 'declined')];
    expect(line({ guests, memberCount: 4 })).toBe('Split between the 3 people in the app \u00b7 ~$60.00 each');
    expect(line({ guests, memberCount: 2, billableCount: 1, members: [{ ...JAY, status: 'accepted' }] }))
      .toBe('You are the only one in the app \u00b7 ~$180.00 for you');
  });
});
