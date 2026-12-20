/** The Back button from Stripe: every button works again, and the plan shown is read again. */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';

jest.mock('../context/ThemeContext', () => ({ useTheme: () => ({ isDark: false }) }));
jest.mock('../services/api', () => ({
  cancelProSubscription: jest.fn(),
  getProStatus: jest.fn(),
  getToken: jest.fn(),
  getVenueBillingStatus: jest.fn(),
  openProPortal: jest.fn(),
  openVenuePortal: jest.fn(),
  resumeProSubscription: jest.fn(),
  startProCheckout: jest.fn(),
  startVenueCheckout: jest.fn(),
  trackPaywallShown: jest.fn(),
  trackPurchaseCompleted: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));
jest.mock('../services/purchases', () => ({
  isPurchasesAvailable: jest.fn(() => false),
  getProOffering: jest.fn(),
  purchase: jest.fn(),
  restore: jest.fn(),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(),
  requestNotificationPermission: jest.fn(),
}));
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

import * as api from '../services/api';
import PaywallSheet from '../components/PaywallSheet';
import ProPage from '../website/ProPage';
import VenueBillingControl from '../components/venue/VenueBillingControl';
import { ProRow } from '../screens/ProfileSettings';
import { BusyButton } from '../screens/VenueDashboard';

const STRIPE = { url: 'https://billing.stripe.test/session' };
const MONTHLY = { id: 'monthly', unitAmount: 399, currency: 'USD', interval: 'month', label: '$3.99' };
const PRO = {
  isPremium: true, checkoutAvailable: true, plans: [MONTHLY], trialDays: 0, taxAdded: false,
  canManageWeb: true, hasWebSubscription: true, cancelAtPeriodEnd: false, periodEnd: '2027-01-15T12:00:00.000Z',
};
const ROOST = { checkoutAvailable: true, plans: [], trialDays: 0, taxAdded: false, verified: true, canManage: true, subscriptionStatus: 'active', currentPeriodEnd: '2027-01-15T12:00:00.000Z' };

const realLocation = window.location;
beforeEach(() => {
  delete window.location;
  window.location = { href: 'http://localhost/', pathname: '/', search: '', hash: '', protocol: 'http:', assign: jest.fn() };
  api.getToken.mockReturnValue('t');
});
afterEach(() => {
  window.location = realLocation;
  jest.clearAllMocks();
});

const press = async (name) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const pageshow = async (persisted) => {
  const event = new Event('pageshow');
  Object.defineProperty(event, 'persisted', { value: persisted });
  await act(async () => { window.dispatchEvent(event); });
};

test('Settings: the billing buttons come back, and a plan cancelled on Stripe says so', async () => {
  api.getProStatus.mockResolvedValue(PRO);
  api.openProPortal.mockResolvedValue(STRIPE);
  render(<ProRow isPro entitlements={{ paywallEnabled: true }} colors={{ navy: '#0d2847' }} setPaywallTrigger={() => {}} showToast={() => {}} />);
  await screen.findByRole('button', { name: 'Cancel subscription' });
  await press('Payment method and invoices');
  expect(window.location.assign).toHaveBeenCalledWith(STRIPE.url);
  expect(screen.getByRole('button', { name: 'Opening' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Cancel subscription' }).disabled).toBe(true);

  api.getProStatus.mockResolvedValue({ ...PRO, cancelAtPeriodEnd: true });
  await pageshow(true);
  expect(screen.getByRole('button', { name: 'Payment method and invoices' }).disabled).toBe(false);
  expect(screen.getByRole('button', { name: 'Keep Pro' }).disabled).toBe(false);
  expect(screen.getByText(/^Ends Jan/)).toBeTruthy();
});

test('Settings inside the app: coming back asks Stripe nothing', async () => {
  window.Capacitor = { isNativePlatform: () => true };
  try {
    render(<ProRow isPro={false} entitlements={{ paywallEnabled: true }} colors={{ navy: '#0d2847' }} setPaywallTrigger={() => {}} showToast={() => {}} />);
    await pageshow(true);
    expect(api.getProStatus).not.toHaveBeenCalled();
  } finally {
    delete window.Capacitor;
  }
});

test('the Pro page: the same', async () => {
  api.getProStatus.mockResolvedValue(PRO);
  api.openProPortal.mockResolvedValue(STRIPE);
  render(<ProPage />);
  await screen.findByRole('button', { name: 'Cancel subscription' });
  const billing = screen.getAllByRole('button').find((b) => b.textContent !== 'Cancel subscription').textContent;
  await press(billing);
  expect(window.location.assign).toHaveBeenCalledWith(STRIPE.url);
  expect(screen.queryByRole('button', { name: billing })).toBeNull();

  api.getProStatus.mockResolvedValue({ ...PRO, cancelAtPeriodEnd: true });
  await pageshow(true);
  expect(screen.getByRole('button', { name: billing }).disabled).toBe(false);
  expect(screen.getByRole('button', { name: 'Keep Pro' })).toBeTruthy();
});

test('the Pro sheet can be closed again', async () => {
  api.getProStatus.mockResolvedValue({ ...PRO, isPremium: false, canManageWeb: false, hasWebSubscription: false });
  api.startProCheckout.mockResolvedValue(STRIPE);
  const onClose = jest.fn();
  render(<PaywallSheet open trigger="settings" onClose={onClose} showToast={() => {}} />);
  await press(await screen.findByRole('button', { name: /\$3\.99/ }).then((b) => b.textContent));
  expect(window.location.assign).toHaveBeenCalledWith(STRIPE.url);
  expect(screen.getByRole('button', { name: 'Close' }).disabled).toBe(true);
  await pageshow(true);
  expect(screen.getByRole('button', { name: 'Close' }).disabled).toBe(false);
});

test('the venue plans: Manage billing comes back, and the date under it is read again', async () => {
  api.getVenueBillingStatus.mockResolvedValue(ROOST);
  api.openVenuePortal.mockResolvedValue(STRIPE);
  render(<VenueBillingControl current />);
  await press(await screen.findByRole('button', { name: 'Manage billing' }).then((b) => b.textContent));
  expect(screen.getByRole('button', { name: 'Opening billing…' }).disabled).toBe(true);
  expect(screen.getByText('Renews on January 15, 2027.')).toBeTruthy();

  api.getVenueBillingStatus.mockResolvedValue({ ...ROOST, cancelAt: '2027-01-15T12:00:00.000Z' });
  await pageshow(true);
  expect(screen.getByRole('button', { name: 'Manage billing' }).disabled).toBe(false);
  expect(screen.getByText('Ends on January 15, 2027. Nothing more is charged.')).toBeTruthy();
});

test('a read that fails on the way back keeps Manage billing on screen', async () => {
  api.getVenueBillingStatus.mockResolvedValue(ROOST);
  render(<VenueBillingControl current />);
  await screen.findByRole('button', { name: 'Manage billing' });
  api.getVenueBillingStatus.mockRejectedValue(new Error('offline'));
  await pageshow(true);
  expect(screen.getByRole('button', { name: 'Manage billing' }).disabled).toBe(false);
});

test("the venue dashboard's own plan button works again", async () => {
  const onPress = jest.fn(() => Promise.resolve(true));
  render(<BusyButton busyLabel="Opening billing…" onPress={onPress}>Change or cancel this plan</BusyButton>);
  await press('Change or cancel this plan');
  expect(screen.getByRole('button', { name: 'Opening billing…' }).disabled).toBe(true);
  await pageshow(true);
  await press('Change or cancel this plan');
  expect(onPress).toHaveBeenCalledTimes(2);
});

test('an ordinary page load changes nothing', async () => {
  const onPress = jest.fn(() => Promise.resolve(true));
  render(<BusyButton busyLabel="Opening billing…" onPress={onPress}>Change or cancel this plan</BusyButton>);
  await press('Change or cancel this plan');
  await pageshow(false);
  expect(screen.getByRole('button', { name: 'Opening billing…' }).disabled).toBe(true);
});
