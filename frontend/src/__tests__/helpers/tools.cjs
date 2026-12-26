const React = require('react');
const fs = require('fs');
const path = require('path');

const COMPONENTS = new Set(['DialogBehavior', 'ListSkeleton', 'SearchInputLocal', 'Toggle', 'BottomNav', 'SafetyButton']);
const ARRAYS = new Set(['blockedUsers', 'flocks', 'pendingRequests', 'trustedContacts', 'userInterests', 'suggestedInterests']);

const paramsOf = (screen) => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'screens', `${screen}.js`), 'utf8').replace(/\r\n/g, '\n');
  const start = src.indexOf(`export default function ${screen}({`);
  const block = src.slice(start, src.indexOf('}) {', start));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
};

const profileParams = () => paramsOf('ProfileSettings');

function profileProps(over = {}) {
  const p = {};
  for (const name of profileParams()) {
    if (COMPONENTS.has(name)) p[name] = () => null;
    else if (ARRAYS.has(name)) p[name] = [];
    else if (name === 'showToast' || /^(set|handle|load|on[A-Z]|toggle|switch|confirm|open|needs|session|answer)/.test(name)) p[name] = jest.fn();
    else p[name] = undefined;
  }
  return {
    ...p,
    authUser: { id: 42, name: 'Jay' },
    colors: {},
    styles: { card: {}, input: {}, gradientButton: {} },
    entitlements: {},
    PROFILE_SUBSCREEN_TITLES: {},
    deleteAlertRef: React.createRef(),
    newContact: {},
    profileScreen: 'main',
    profileName: 'Jay',
    sessionEndCopy: (reason) => `ended: ${reason}`,
    needsEmailVerification: () => false,
    flocksError: '',
    ...over,
  };
}

const profileApi = {
  deleteAccount: () => Promise.resolve(),
  trackNotificationPermission: () => {},
  updatePaymentMethods: () => Promise.resolve(),
  logoutAll: () => Promise.resolve(),
  getCurrentUser: () => Promise.resolve({}),
  clearLocalSession: () => {},
  getProStatus: () => Promise.resolve({}),
  openProPortal: () => Promise.resolve(),
  cancelProSubscription: () => Promise.resolve(),
  resumeProSubscription: () => Promise.resolve(),
  appleLogin: () => Promise.resolve(),
  googleLogin: () => Promise.resolve(),
  googleLoginWithToken: () => Promise.resolve(),
  getAnalyticsChoice: () => Promise.resolve({ optOut: false }),
  setAnalyticsChoice: () => Promise.resolve(),
  knownAnalyticsChoice: () => null,
  currentAccount: () => null,
};

const dashboardApi = () => ({
  getVenueBillingStatus: jest.fn(() => Promise.resolve(null)),
  startVenueCheckout: jest.fn(),
  openVenuePortal: jest.fn(),
  deleteVenuePromotion: jest.fn(),
  deleteVenueEvent: jest.fn(),
  replyToReview: jest.fn(),
  createVenuePromotion: jest.fn(),
  updateVenuePromotion: jest.fn(),
  createVenueEvent: jest.fn(),
  updateVenueEvent: jest.fn(),
  updateVenueProfile: jest.fn(),
  updateSensorTableSettings: jest.fn(),
  userMessage: jest.requireActual('../../services/api').userMessage,
});

const birdStub = () => {
  const Stub = () => null;
  const BirdNote = ({ body, action }) => React.createElement('div', null, body, action || null);
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote, WARM_BIRD: {}, BIRDIE: {} };
};

const DASHBOARD_STUBS = new Set(['DialogBehavior', 'EventModal', 'MapLibreMapView', 'ModerationHiddenNotice', 'PromoModal', 'SearchInputLocal']);
const DASHBOARD_FUNCTIONS = /^(set|handle|load|open|render|retry|cancel|switch|calc|get|crowd|is|member)[A-Za-z]/;

const dashboardParams = () => paramsOf('VenueDashboard');

const dashboardStubs = () => ({
  ...Object.fromEntries(dashboardParams().map((name) => [
    name, DASHBOARD_STUBS.has(name) ? () => null : DASHBOARD_FUNCTIONS.test(name) ? jest.fn() : undefined,
  ])),
  showToast: jest.fn(),
  onLogout: jest.fn(),
});

const DASHBOARD = {
  colors: new Proxy({}, { get: () => '#2d5a87' }),
  HOUR_BAR_WELL_PX: 50,
  venueTab: 'promotions',
  venueTier: 'pro',
  venueTierKnown: true,
  venueBillingOn: true,
  venueProfile: { business_name: 'Hoppers', verification_status: 'verified', google_place_id: 'place_1' },
  venueInfo: { name: 'Hoppers', address: '', phone: '' },
  venueOnboardingData: {},
  venueListErrors: {},
  venueListLoaded: { promotions: true, events: true, incomingFlocks: true },
  venueReviewsData: { reviews: [], stats: null, loaded: true },
  realIncomingFlocks: [],
  promotions: [],
  venueEventsList: [],
  operatingHours: [],
  dealDescription: '',
  dealTimeSlot: 'Happy Hour',
  dealCustomTime: '',
  ownerSensorHistory: [],
  showUpgradeModal: false,
  venuePlanPriceLabel: () => null,
  venueProfileToIntake: () => {},
  ownerTablesSeen: false,
};

const dashboardProps = (over = {}) => ({ ...dashboardStubs(), ...DASHBOARD, ...over });

function skipInert(source, i) {
  const ch = source[i];
  const next = source[i + 1];
  if (ch === '/' && next === '/') {
    const end = source.indexOf('\n', i);
    return end === -1 ? source.length : end;
  }
  if (ch === '/' && next === '*') {
    const end = source.indexOf('*/', i + 2);
    return end === -1 ? source.length : end + 2;
  }
  if (ch === "'" || ch === '"' || ch === '`') {
    let j = i + 1;
    while (j < source.length) {
      if (source[j] === '\\') { j += 2; continue; }
      if (source[j] === ch) return j + 1;
      j += 1;
    }
    return source.length;
  }
  return i;
}

function liftFrom(source, start) {
  let i = source.indexOf('=', start) + 1;
  let depth = 0;
  while (i < source.length) {
    const skipped = skipInert(source, i);
    if (skipped !== i) { i = skipped; continue; }
    const ch = source[i];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ';' && depth === 0) return source.slice(start, i + 1);
    i += 1;
  }
  throw new Error('liftFrom: unterminated declaration');
}

function liftConst(source, name) {
  const at = source.search(new RegExp(`^const ${name} = `, 'm'));
  if (at === -1) throw new Error(`liftConst: no module-scope const ${name}`);
  return liftFrom(source, at);
}

function blockFrom(source, from) {
  if (from === -1) throw new Error('blockFrom: the block moved');
  const open = source.indexOf('{', from);
  let i = open;
  let depth = 0;
  while (i < source.length) {
    const skipped = skipInert(source, i);
    if (skipped !== i) { i = skipped; continue; }
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
    i += 1;
  }
  throw new Error('blockFrom: unterminated block');
}

module.exports = {
  profileApi, profileParams, profileProps,
  birdStub, dashboardApi, dashboardParams, dashboardStubs, dashboardProps,
  skipInert, liftFrom, liftConst, blockFrom,
};
