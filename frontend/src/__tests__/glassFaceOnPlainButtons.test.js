/**
 * A glass face (index.css) paints its own fill and border over a button's inline style and
 * rounds no corner, so a button written as plain text or as a list row drew as a square box.
 */
const fs = require('fs');
const path = require('path');
const React = require('react');
const babel = require('@babel/core');
const { renderToStaticMarkup } = require('react-dom/server');
const { render, screen, within } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
  isOffline: () => false,
  BASE_URL: 'http://test.invalid',
  leaveFlock: jest.fn(),
  createBillSplit: jest.fn(),
  createFlockInviteLink: jest.fn(),
  getBillSplit: jest.fn(),
  getFlockMessageImage: jest.fn(),
  getPaymentLinks: jest.fn(),
  ghostCommit: jest.fn(),
  lockBudget: jest.fn(),
  sendBudgetReminder: jest.fn(),
  settleShare: jest.fn(),
  submitBudget: jest.fn(),
  trackNotificationPermission: jest.fn(),
  unsettleShare: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));
jest.mock('../services/socket', () => ({
  leaveFlock: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(() => 'granted'),
  requestNotificationPermission: jest.fn(),
}));

const ChatDetail = require('../screens/ChatDetail').default;
const Icons = require('../components/ui/Icons').default;
const { chatDefaults } = require('./helpers/screenProps.cjs');
const { liftConst } = require('./helpers/tools.cjs');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', name), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const RULES = [...read('index.css').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selectors, body]) => ({ selectors: selectors.split(',').map((s) => s.trim()), body }));

// The glass classes whose own rule forces a background or a border.
const FACES = [...new Set(RULES
  .filter(({ body }) => /(?:^|;)\s*(?:background|border)[a-z-]*:[^;]*!important/.test(body))
  .flatMap(({ selectors }) => selectors.map((s) => (/\.(glass-[a-z-]+)$/.exec(s) || [])[1]).filter(Boolean)))];

// A face with no radius of its own is a box with square corners, whatever its style says.
const squareBoxes = (buttons) => buttons
  .filter((b) => FACES.some((face) => b.classList.contains(face)) && !b.style.borderRadius)
  .map((b) => b.textContent.trim());

// The app's own palette and styles, in light mode.
// eslint-disable-next-line no-new-func
const { colors, styles } = new Function(
  `${liftConst(APP, 'colorsLight')}\n${liftConst(APP, 'makeStyles')}\nreturn { colors: colorsLight, styles: makeStyles(colorsLight, false, true) };`
)();

test('a glass face forces its fill or border over the inline style and rounds no corner', () => {
  expect(FACES).toEqual(['glass-primary', 'glass-secondary', 'glass-danger', 'glass-navy']);
  const glass = RULES.filter(({ selectors }) => selectors.some((s) => s.includes('.glass-')));
  expect(glass.length).toBeGreaterThan(FACES.length);
  expect(glass.filter(({ body }) => body.includes('border-radius'))).toEqual([]);
});

describe('under the primary button on the money sheet', () => {
  const ME = { id: 9, name: 'Jay' };
  const FLOCK = { id: 1, name: 'Friday', creatorId: 1, status: 'confirmed', members: [], messages: [], memberCount: 3 };
  const OPEN = {
    budgetEnabled: true, budgetLocked: false, ceiling: null, isReady: false, skipCount: null,
    submissionCount: 1, totalMembers: 4, memberCount: 4, userSubmitted: false, userAmount: null, userSkipped: false,
  };
  const share = (userId, name, over) => ({ userId, name, amount: 50, paidAmount: 0, outstanding: 50, committed: false, settled: false, settledAt: null, ...over });
  // Ava (1) paid; `mine` is the viewer's own row.
  const bill = (mine) => ({
    id: 7, flockId: 1, totalAmount: 100, tipPercent: 0, totalWithTip: 100, splitType: 'equal', hasPayer: true,
    paidBy: { id: 1, name: 'Ava' }, fullySettled: false, settledCount: 1, shareCount: 2, createdAt: 'now',
    shares: [share(1, 'Ava', { settled: true, outstanding: 0 }), share(9, 'Jay', mine)],
  });

  test.each([
    ['Skip, any budget works', { getSelectedFlock: () => ({ ...FLOCK, budgetEnabled: true }), budgetStatus: OPEN }],
    ['Mark as Paid (cash or other)', { billSplit: bill() }],
    ['That was a mistake, I have not paid', { billSplit: bill({ settled: true, outstanding: 0, settledAt: 'now' }) }],
  ])('"%s" has the corners of the primary button', (name, state) => {
    render(React.createElement(ChatDetail, {
      ...chatDefaults(), authUser: ME, getSelectedFlock: () => FLOCK, showChatPool: true, styles, ...state,
    }));
    expect(screen.getByRole('button', { name }).style.borderRadius).toBe(styles.gradientButton.borderRadius);
    expect(squareBoxes(screen.getAllByRole('button'))).toEqual([]);
  });
});

describe('in App.js', () => {
  const between = (from, to) => {
    const start = APP.indexOf(from);
    const end = APP.indexOf(to, start);
    if (start === -1 || end === -1) throw new Error(`not in App.js: ${start === -1 ? from : to}`);
    return APP.slice(start, end);
  };
  const MENU = between('const ProfilePicModal = () => showPicModal && (', 'const CropModal = () =>');
  const CARD = `const card = (${between('{userProfileTarget && (', '{paywallTrigger && (').trim().slice(1, -1)});`;
  const noop = () => {};

  // Drawn through react-dom/server: jsdom drops a colour or a border given as a token.
  let host;
  const draw = (source, result, scope) => {
    const { code } = babel.transformSync(source, { presets: ['@babel/preset-react'], babelrc: false, configFile: false });
    // eslint-disable-next-line no-new-func
    const element = new Function('React', ...Object.keys(scope), `${code}\nreturn ${result};`)(React, ...Object.values(scope));
    host = document.body.appendChild(document.createElement('div'));
    host.innerHTML = renderToStaticMarkup(element);
    return host;
  };
  afterEach(() => { if (host) host.remove(); host = null; });
  const styleOf = (el) => Object.fromEntries((el.getAttribute('style') || '')
    .split(';').map((d) => d.trim()).filter(Boolean)
    .map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; }));

  test('Cancel on the Profile Picture menu is plain text under the boxed buttons', () => {
    const menu = draw(MENU, 'ProfilePicModal()', {
      showPicModal: true, DialogBehavior: () => null, styles, colors, Icons, profilePic: 'me.jpg',
      handlePhotoUpload: noop, generateAIAvatar: noop, removePhoto: noop, setShowPicModal: noop,
    });
    expect(squareBoxes(within(menu).getAllByRole('button'))).toEqual([]);
    const cancel = within(menu).getByRole('button', { name: 'Cancel' });
    expect(FACES.filter((face) => cancel.classList.contains(face))).toEqual([]);
    expect(styleOf(cancel)).toMatchObject({ background: 'none', border: 'none' });
  });

  test("Block on a person's card is the same row as Report above it, but for its red words", () => {
    const card = draw(CARD, 'card', {
      userProfileTarget: { id: 2, name: 'Bo' }, userProfileCard: {}, friendStatuses: { 2: 'accepted' },
      profileBlockStep: false, profileRemoveStep: null, profileBlocking: false, profileSheetBusy: false,
      personSheetDrag: { handleProps: {} }, DialogBehavior: () => null, colors, Icons, initialOf: () => 'B',
      closeUserProfile: noop, setProfileBlockStep: noop, setProfileRemoveStep: noop, confirmProfileBlock: noop,
      confirmProfileRemove: noop, setUserProfileTarget: noop, setModerationTarget: noop,
    });
    expect(squareBoxes(within(card).getAllByRole('button'))).toEqual([]);
    const [report, block] = ['Report Bo', 'Block Bo'].map((name) => within(card).getByRole('button', { name }));
    expect(block.className).toBe(report.className);
    expect(styleOf(block)).toEqual({ ...styleOf(report), color: 'var(--accent-red-text)' });
  });
});
