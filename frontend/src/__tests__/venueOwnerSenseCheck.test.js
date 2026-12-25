const React = require('react');
const { render } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  trackAuthScreen: jest.fn(),
  login: jest.fn(),
  signup: jest.fn(),
  resendVerificationEmail: jest.fn(),
  getCurrentUser: jest.fn(),
  googleLogin: jest.fn(),
  googleLoginWithToken: jest.fn(),
  appleLogin: jest.fn(),
  RESET_DONE_KEY: 'flock_reset_done',
}));

jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => jest.fn(),
  GoogleOAuthProvider: ({ children }) => children,
}));

jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: jest.fn() },
}));

const mockSocialLogin = { initialize: jest.fn(), login: jest.fn() };
jest.mock('@capgo/capacitor-social-login', () => ({
  get SocialLogin() { return mockSocialLogin; },
}));

jest.mock('../components/auth/PasswordReset', () => ({
  ForgotPasswordScreen: () => null,
  ResetPasswordScreen: () => null,
  isPasswordResetRoute: () => false,
}));

jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

process.env.REACT_APP_GOOGLE_CLIENT_ID = process.env.REACT_APP_GOOGLE_CLIENT_ID || 'web-client.apps.googleusercontent.com';
process.env.REACT_APP_GOOGLE_IOS_CLIENT_ID = process.env.REACT_APP_GOOGLE_IOS_CLIENT_ID || 'ios-client.apps.googleusercontent.com';

const LoginScreen = require('../components/auth/LoginScreen').default;
const VenueLoginScreen = require('../components/auth/VenueLoginScreen').default;
const VenueDashboard = require('../screens/VenueDashboard').default;
const { dashboardProps } = require('./helpers/tools.cjs');

const WEB_HINT = 'Signed up with Google? Use that button.';
const IOS_HINT = 'Signed up with Google or Apple? Use that button.';

const asNativeIos = () => {
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
};

afterEach(() => {
  jest.clearAllMocks();
  delete window.Capacitor;
});

const mountLogin = () => render(React.createElement(LoginScreen, {
  onLoginSuccess: jest.fn(), onSwitchToSignup: jest.fn(), onSwitchToVenueLogin: jest.fn(),
}));
const mountVenueLogin = () => render(React.createElement(VenueLoginScreen, {
  onLoginSuccess: jest.fn(), onSwitchToUserLogin: jest.fn(),
}));

describe('the sign-in screens name no button they do not have', () => {
  test('a page without the Apple button names no Apple, and no app', () => {
    for (const mount of [mountLogin, mountVenueLogin]) {
      const { container, unmount } = mount();
      expect(container.textContent).not.toContain(WEB_HINT);
      expect(container.textContent).not.toContain(IOS_HINT);
      expect(container.textContent).not.toMatch(/Google or Apple/);
      expect(container.textContent).not.toMatch(/iPhone app/);
      unmount();
    }
  });

  test('the iPhone app: both buttons are there, and no hint line under them', () => {
    asNativeIos();
    for (const mount of [mountLogin, mountVenueLogin]) {
      const { container, unmount } = mount();
      expect(container.textContent).not.toContain(IOS_HINT);
      expect(container.textContent).not.toContain(WEB_HINT);
      unmount();
    }
  });
});

describe('the dashboard says what its words mean', () => {
  const dashboard = (over) => render(React.createElement(VenueDashboard, dashboardProps(over)));
  const profile = (over) => ({ business_name: 'Hoppers', verification_status: 'verified', ...over });

  test('the Events tab opens on the list with something in it, flocks first when both have', () => {
    const first = (over) => {
      const text = dashboard({ venueTab: 'events', ...over }).container.textContent;
      return text.indexOf('Your events (') < text.indexOf('Flocks with you in their vote') ? 'events' : 'flocks';
    };
    const venueEventsList = [{ id: 5, title: 'Quiz night', date: '2027-01-08', time: '19:00' }];
    expect(first({ venueEventsList })).toBe('events');
    expect(first({ venueEventsList, realIncomingFlocks: [{ id: 7, title: 'Friday crew', status: 'voting' }] })).toBe('flocks');
    expect(first({})).toBe('flocks');
  });

  test('the Events tab says who sees an event, and still no cheer', () => {
    const page = (status) => dashboard({ venueTab: 'events', venueProfile: profile({ verification_status: status }) }).container.textContent;
    const note = 'Your events show on your venue page in Flock once your venue is verified.';
    expect(page('pending')).toContain(note);
    const verified = page('verified');
    expect(verified).not.toContain(note);
    expect(verified).toContain('No events yet.');
    expect(verified).not.toContain('Create your first one!');
  });

  test('the check-in count is labelled, with no line explaining the tag', () => {
    const { container, getByText } = dashboard({ venueTab: 'analytics', ownerSensorData: { sensor_data: null, recent_checkins: 4 } });
    expect(getByText('Last hour check-ins').nextElementSibling.textContent).toBe('4');
    expect(container.textContent).not.toMatch(/People who (tapped|checked in)/);
  });

  test('the logo tile skips a leading "The"', () => {
    const { getByTestId } = dashboard({ venueTab: 'events', venueProfile: profile({ business_name: 'The Copper Finch' }) });
    expect(getByTestId('venue-dashboard-title').parentElement.previousElementSibling.textContent).toBe('C');
  });
});
