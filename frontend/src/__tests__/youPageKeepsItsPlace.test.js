/** Opening a settings page and going back left the You page at its top. */
const React = require('react');
const { render, screen, fireEvent, act } = require('@testing-library/react');
const { profileProps } = require('./helpers/tools.cjs');

// Plain functions: the suite resets jest.fn implementations before each test.
jest.mock('../services/api', () => ({
  ...require('./helpers/tools.cjs').profileApi,
  getPrivacySettings: () => Promise.resolve({ invitesFrom: 'everyone', showInSuggestions: true }),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: () => 'granted',
  requestNotificationPermission: () => Promise.resolve(),
}));
jest.mock('@react-oauth/google', () => ({
  useGoogleLogin: () => () => {},
  GoogleOAuthProvider: ({ children }) => children,
}));
jest.mock('@capacitor-community/apple-sign-in', () => ({
  SignInWithApple: { authorize: () => Promise.resolve({}) },
}));
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());

const ProfileSettings = require('../screens/ProfileSettings').default;

// Each row that opens a page inside the You tab, under the title the page carries.
const PAGES = {
  edit: 'Edit profile',
  interests: 'Interests',
  payment: 'Pay-back handles',
  safety: 'SOS and safety',
  blocked: 'Blocked accounts',
  invites: 'Invites and Quick Add',
  phonediscovery: 'Find me by phone',
  birdieai: 'Birdie and Google Gemini',
};

// App.js holds which page of the You tab is open, and the screen stays mounted through the change.
function YouTab(over) {
  const [profileScreen, setProfileScreen] = React.useState('main');
  const [props] = React.useState(() => profileProps({
    PROFILE_SUBSCREEN_TITLES: PAGES, profileBio: '', profilePhone: '', newInterest: '', ...over,
  }));
  return <ProfileSettings {...props} profileScreen={profileScreen} setProfileScreen={setProfileScreen} />;
}

const settle = () => act(async () => {});

const youList = () => {
  let box = screen.getByRole('heading', { name: 'Account' });
  while (box.style.overflowY !== 'auto') box = box.parentElement;
  return box;
};
// The box moves, then says so: what a drag does.
const scrollYouTo = (top) => fireEvent.scroll(youList(), { target: { scrollTop: top } });

const open = async (title) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${title}`) }));
  await settle();
  expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument();
};
const back = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await settle();
};

test.each(Object.values(PAGES))('back from %s, the You page is where it was left', async (title) => {
  render(<YouTab />);
  await settle();
  scrollYouTo(420);
  await open(title);
  await back();
  expect(youList().scrollTop).toBe(420);
});

test('it comes back to the last place it was scrolled to, the top included', async () => {
  render(<YouTab />);
  await settle();
  scrollYouTo(420);
  await open('Interests');
  await back();
  expect(youList().scrollTop).toBe(420);

  scrollYouTo(96);
  await open('Blocked accounts');
  await back();
  expect(youList().scrollTop).toBe(96);

  scrollYouTo(0);
  await open('SOS and safety');
  await back();
  expect(youList().scrollTop).toBe(0);
});

test('a page reached through another page goes back to the same place', async () => {
  render(<YouTab phoneDiscoverable={false} />);
  await settle();
  scrollYouTo(310);
  await open('Find me by phone');
  fireEvent.click(screen.getByRole('button', { name: 'Go to Edit profile' }));
  await settle();
  expect(screen.getByRole('heading', { level: 1, name: 'Edit profile' })).toBeInTheDocument();
  await back();
  expect(youList().scrollTop).toBe(310);
});
