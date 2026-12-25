/** With the keyboard up, the Add / Edit trusted contact sheet rose behind the clock. */
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { within } = require('@testing-library/react');
const { profileProps: props } = require('./helpers/tools.cjs');

// Plain functions: the suite resets jest.fn implementations before each test.
jest.mock('../services/api', () => require('./helpers/tools.cjs').profileApi);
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

const ProfileSettings = require('../screens/ProfileSettings').default;

const Field = ({ initialValue, onCommit, ...rest }) => React.createElement('input', { defaultValue: initialValue, ...rest });

// Drawn through react-dom/server: jsdom drops a padding written with var().
const drawn = (editingContact) => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(React.createElement(ProfileSettings, props({
    profileScreen: 'safety', showAddContact: true, editingContact, trustedContactsLoaded: true, SearchInputLocal: Field,
  })));
  return host;
};
const styleOf = (el) => Object.fromEntries((el.getAttribute('style') || '')
  .split(';').map((d) => d.trim()).filter(Boolean)
  .map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; }));

describe.each([
  ['Add trusted contact', null, 'Add contact'],
  ['Edit contact', { id: 7 }, 'Save changes'],
])('%s', (title, editingContact, save) => {
  const sheetOf = () => within(drawn(editingContact)).getByRole('heading', { name: title }).parentElement;

  test('the room its sheet is given runs from below the clock to the top of the keyboard', () => {
    // On an 844pt phone the lifted sheet ended 4pt from the top, inside the 47pt clock strip.
    const backdrop = styleOf(sheetOf().parentElement);
    expect(backdrop).toMatchObject({ position: 'fixed', top: '0', bottom: '0', display: 'flex', 'align-items': 'flex-end' });
    expect(backdrop['padding-top']).toBe('var(--safe-top)');
    expect(backdrop['padding-bottom']).toContain('var(--kb-inset, 0px)');
  });

  test('the sheet is no taller than that room, and the title, the fields and the buttons scroll inside it', () => {
    const sheet = sheetOf();
    expect(styleOf(sheet)).toMatchObject({ 'max-height': 'min(80vh, 100%)', 'overflow-y': 'auto' });
    const inside = within(sheet);
    ['Contact name', 'Phone number', 'Email address', 'Relationship (optional)'].forEach((label) => {
      expect(inside.getByLabelText(label)).toBeTruthy();
    });
    ['Cancel', save].forEach((name) => expect(inside.getByRole('button', { name })).toBeTruthy());
  });
});
