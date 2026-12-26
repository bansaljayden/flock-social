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
