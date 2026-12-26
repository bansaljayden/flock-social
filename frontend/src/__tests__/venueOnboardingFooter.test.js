/** screens/VenueOnboarding.js is twelve steps over one fixed footer. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, fireEvent, waitFor, act } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  checkVenueClaim: jest.fn(),
  createVenueProfile: jest.fn(),
  getVenueDetails: jest.fn(),
  requestVenueVerification: jest.fn(() => Promise.resolve({ verification_status: 'pending' })),
  searchVenues: jest.fn(),
  userMessage: jest.requireActual('../services/api').userMessage,
}));
jest.mock('../services/userSettings', () => ({ queueSync: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => ({ BirdieStill: () => null, WARM_BIRD: {} }));

const api = require('../services/api');
const VenueOnboarding = require('../screens/VenueOnboarding').default;

const LAST_STEP = 11;

const EMPTY_DATA = {
  businessName: '', category: '', location: '', description: '', goals: [],
  capacity: '', serviceStyle: '', hasOutdoorSeating: null,
  reservationPolicy: '', largestWalkinGroup: '', typicalDwellMinutes: '', typicalSpendPerPerson: '',
  kitchenLastOrder: '', lastCall: '', agePolicy: '', ageRestrictedAfter: '',
  eventNights: [], eventNote: '', ownerBusyNights: [], targetNight: '',
  anchorTypes: [], anchorNote: '',
  quirks: '',
};

// App.js's own input, reduced to what the steps use.
const SearchInputLocal = ({ as, initialValue, onCommit, ...rest }) => (as === 'textarea'
  ? <textarea defaultValue={initialValue} onChange={(e) => onCommit(e.target.value)} {...rest} />
  : <input defaultValue={initialValue} onChange={(e) => onCommit(e.target.value)} {...rest} />);

/** The state App.js holds for the screen, so it re-renders as it does there. */
function Harness({ initialStep = 0, initialSearchState = 'idle', initialData = {}, spies }) {
  const [step, setStep] = React.useState(initialStep);
  const [data, setData] = React.useState({ ...EMPTY_DATA, googlePlaceId: 'place-1', businessName: 'The Heron', category: 'Bar / Nightclub', location: 'Austin, TX', goals: ['More walk-ins'], ...initialData });
  const [error, setError] = React.useState('');
  const [searchQuery, setSearchQuery] = React.useState('');
  const [searchResults, setSearchResults] = React.useState([]);
  const [searchState, setSearchState] = React.useState(initialSearchState);
  const [searchError, setSearchError] = React.useState('');
  const timer = React.useRef(null);
  const ask = React.useRef(0);
  return (
    <VenueOnboarding
      SearchInputLocal={SearchInputLocal}
      VENUE_MAX_ANCHORS={3}
      parseGoogleHours={() => []}
      renderVenueChips={({ label }) => <div>{label}</div>}
      renderVenueField={({ label, children }) => <div><span>{label}</span>{children}</div>}
      renderVenueNumber={({ ariaLabel }) => <input aria-label={ariaLabel} />}
      renderVenueTime={({ ariaLabel }) => <input aria-label={ariaLabel} />}
      setCurrentScreen={spies.setCurrentScreen}
      setCurrentTab={spies.setCurrentTab}
      setOperatingHours={jest.fn()}
      setShowVenueOnboarding={spies.setShowVenueOnboarding}
      setShowModeSelection={jest.fn()}
      setUserMode={jest.fn()}
      onUserPatch={jest.fn()}
      setVenueInfo={jest.fn()}
      setVenueOnboardingData={setData}
      setVenueOnboardingError={setError}
      setVenueOnboardingStep={setStep}
      setVenueSearchError={setSearchError}
      setVenueSearchQuery={setSearchQuery}
      setVenueSearchResults={setSearchResults}
      setVenueSearchState={setSearchState}
      needsEmailVerification={spies.needsEmailVerification}
      userLocation={null}
      venueAgePolicies={[{ value: 'all_ages', label: 'All ages' }]}
      venueAnchorTypes={[{ value: 'stadium', label: 'Stadium' }]}
      venueCategories={['Bar / Nightclub', 'Restaurant']}
      venueGoals={['More walk-ins']}
      venueOnboardingData={data}
      venueOnboardingError={error}
      venueOnboardingStep={step}
      venueReservationPolicies={[{ value: 'walk_in', label: 'Walk-ins' }]}
      venueSearchError={searchError}
      venueSearchQuery={searchQuery}
      venueSearchResults={searchResults}
      venueSearchState={searchState}
      venueAskRef={ask}
      venueSearchTimer={timer}
      venueServiceStyles={[{ value: 'table', label: 'Table service' }]}
      venueWeekdays={[{ value: 'fri', label: 'Fri' }]}
    />
  );
}

const open = (props = {}) => {
  const spies = {
    setCurrentScreen: jest.fn(),
    setCurrentTab: jest.fn(),
    setShowVenueOnboarding: jest.fn(),
    // App.js's: it takes the refusal when it is the unconfirmed-email one.
    needsEmailVerification: jest.fn((err) => Boolean(err?.data?.emailVerificationRequired)),
  };
  const utils = render(<Harness spies={spies} {...props} />);
  return { ...utils, spies };
};

afterEach(() => {
  jest.clearAllMocks();
});

describe('Launch Dashboard sends one create', () => {
  it('a second tap before the screen re-renders is stopped, and the button says it is working', async () => {
    let answer;
    api.createVenueProfile.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const utils = open({ initialStep: LAST_STEP });
    const launch = utils.getByRole('button', { name: 'Launch Dashboard' });

    // Both taps land inside one act, so nothing re-renders between them and
    // the disabled attribute cannot be what stops the second: only the ref.
    act(() => { launch.click(); launch.click(); });
    expect(api.createVenueProfile).toHaveBeenCalledTimes(1);
    const pending = utils.getByRole('button', { name: 'Launching…' });
    expect(pending.disabled).toBe(true);
    expect(pending.getAttribute('aria-busy')).toBe('true');

    await act(async () => { answer({ role: 'owner' }); });
    expect(utils.spies.setShowVenueOnboarding).toHaveBeenCalledTimes(1);
    expect(utils.spies.setShowVenueOnboarding).toHaveBeenCalledWith(false);
    expect(utils.spies.setCurrentScreen).toHaveBeenCalledWith('venueDashboard');
  });

  it('a refusal gives the button back, with every answer kept, and the next tap sends again', async () => {
    // The screen logs the refusal it shows; that line is not this test's.
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    api.createVenueProfile.mockRejectedValueOnce(Object.assign(new Error('That business is already claimed by a verified owner.'), { status: 409, userFacing: true }));
    const utils = open({ initialStep: LAST_STEP });
    fireEvent.click(utils.getByRole('button', { name: 'Launch Dashboard' }));
    await waitFor(() => expect(utils.getByRole('alert').textContent).toBe('That business is already claimed by a verified owner.'));
    const launch = utils.getByRole('button', { name: 'Launch Dashboard' });
    expect(launch.disabled).toBe(false);
    expect(utils.spies.setShowVenueOnboarding).not.toHaveBeenCalled();

    api.createVenueProfile.mockResolvedValueOnce({ role: 'owner' });
    fireEvent.click(launch);
    await waitFor(() => expect(utils.spies.setCurrentScreen).toHaveBeenCalledWith('venueDashboard'));
    expect(api.createVenueProfile).toHaveBeenCalledTimes(2);
    quiet.mockRestore();
  });

  it('an unconfirmed email raises the sheet that can send the link, and claims no link was sent', async () => {
    // It said "Open the link we sent to your inbox", which this screen cannot
    // know, and offered no way to ask for one.
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    const refusal = Object.assign(new Error('Confirm your email first.'), { status: 403, data: { emailVerificationRequired: true } });
    api.createVenueProfile.mockRejectedValueOnce(refusal);
    const utils = open({ initialStep: LAST_STEP });
    fireEvent.click(utils.getByRole('button', { name: 'Launch Dashboard' }));
    await waitFor(() => expect(utils.getByRole('alert').textContent).toBe('Confirm your email first, then finish this step. Every answer here is kept.'));
    expect(utils.spies.needsEmailVerification).toHaveBeenCalledTimes(1);
    expect(utils.spies.needsEmailVerification).toHaveBeenCalledWith(refusal, 'launch your dashboard');
    expect(utils.getByRole('alert').textContent).not.toMatch(/we sent|in your inbox/i);
    expect(utils.getByRole('button', { name: 'Launch Dashboard' }).disabled).toBe(false);
    expect(utils.spies.setShowVenueOnboarding).not.toHaveBeenCalled();
    quiet.mockRestore();
  });
});

describe('finishing asks for the ownership check', () => {
  it('after the claim is saved and before the dashboard opens', async () => {
    let checked;
    api.createVenueProfile.mockResolvedValueOnce({ role: 'owner' });
    api.requestVenueVerification.mockImplementationOnce(() => new Promise((resolve) => { checked = resolve; }));
    const utils = open({ initialStep: LAST_STEP });
    fireEvent.click(utils.getByRole('button', { name: 'Launch Dashboard' }));
    await waitFor(() => expect(api.requestVenueVerification).toHaveBeenCalledTimes(1));
    expect(utils.spies.setCurrentScreen).not.toHaveBeenCalled();
    await act(async () => { checked({ verification_status: 'verified' }); });
    expect(utils.spies.setCurrentScreen).toHaveBeenCalledWith('venueDashboard');
  });

  it('is not asked for a claim that was refused, and a check that fails still opens the dashboard', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    api.createVenueProfile.mockRejectedValueOnce(Object.assign(new Error('No.'), { status: 409 }));
    const utils = open({ initialStep: LAST_STEP });
    fireEvent.click(utils.getByRole('button', { name: 'Launch Dashboard' }));
    await waitFor(() => expect(utils.getByRole('alert')).toBeTruthy());
    expect(api.requestVenueVerification).not.toHaveBeenCalled();
    api.createVenueProfile.mockResolvedValueOnce({ role: 'owner' });
    api.requestVenueVerification.mockRejectedValueOnce(new Error('down'));
    fireEvent.click(utils.getByRole('button', { name: 'Launch Dashboard' }));
    await waitFor(() => expect(utils.spies.setCurrentScreen).toHaveBeenCalledWith('venueDashboard'));
    quiet.mockRestore();
  });

  it('a check that never answers does not hold the owner there', async () => {
    jest.useFakeTimers();
    try {
      api.createVenueProfile.mockResolvedValueOnce({ role: 'owner' });
      api.requestVenueVerification.mockImplementationOnce(() => new Promise(() => {}));
      const utils = open({ initialStep: LAST_STEP });
      fireEvent.click(utils.getByRole('button', { name: 'Launch Dashboard' }));
      await act(async () => {});
      expect(utils.spies.setCurrentScreen).not.toHaveBeenCalled();
      await act(async () => { jest.advanceTimersByTime(8000); });
      expect(utils.spies.setCurrentScreen).toHaveBeenCalledWith('venueDashboard');
    } finally { jest.useRealTimers(); }
  });
});

describe('a set-up link that names the venue', () => {
  const { keepVenueFind, venueFind, forgetVenueIntent } = require('../services/venueIntent');
  const NONE = { googlePlaceId: '', businessName: '', category: '', location: '' };
  const HERON = { place_id: 'place-9', name: 'The Blue Heron', formatted_address: '1 Main St', types: ['bar'] };
  beforeEach(() => {
    window.localStorage.clear();
    api.checkVenueClaim.mockResolvedValue({});
    api.getVenueDetails.mockResolvedValue({ venue: {} });
  });

  it('searches for it when the step opens, and the pick puts the name away', async () => {
    api.searchVenues.mockResolvedValue({ venues: [HERON] });
    keepVenueFind('?venue=true&setup=1&find=The%20Blue%20Heron');
    const utils = open({ initialStep: 0, initialData: NONE });
    expect(api.searchVenues).not.toHaveBeenCalled();
    fireEvent.click(utils.getByRole('button', { name: "Let's Go" }));
    expect(utils.getByLabelText('Venue name').value).toBe('The Blue Heron');
    const row = await utils.findByRole('button', { name: /The Blue Heron/ });
    expect(api.searchVenues).toHaveBeenCalledTimes(1);
    expect(utils.getByRole('button', { name: 'Continue' }).disabled).toBe(true);
    fireEvent.click(row);
    expect(utils.getByRole('button', { name: 'Continue' }).disabled).toBe(false);
    expect(venueFind()).toBe('');
    await act(async () => {});
  });

  it('typing another name replaces it, and with no name nothing is searched', () => {
    api.searchVenues.mockResolvedValue({ venues: [] });
    const plain = open({ initialStep: 1, initialData: NONE });
    expect(plain.getByLabelText('Venue name').value).toBe('');
    expect(api.searchVenues).not.toHaveBeenCalled();
    plain.unmount();
    keepVenueFind('?venue=true&find=Heron');
    const named = open({ initialStep: 1, initialData: NONE });
    fireEvent.change(named.getByLabelText('Venue name'), { target: { value: 'Owl' } });
    expect(venueFind()).toBe('');
    named.unmount();
  });

  it('is kept only from a venue link, trimmed to a length, and goes with the intent', () => {
    keepVenueFind('?find=Heron');
    expect(venueFind()).toBe('');
    keepVenueFind('?venue=true&find=%20');
    expect(venueFind()).toBe('');
    keepVenueFind(`?venue=true&find=${'a'.repeat(200)}`);
    expect(venueFind()).toHaveLength(80);
    forgetVenueIntent();
    expect(venueFind()).toBe('');
  });
});

describe('an answer about an earlier search or pick', () => {
  const NONE = { googlePlaceId: '', businessName: '', category: '', location: '' };
  const place = (id, name) => ({ place_id: id, name, formatted_address: `${name} St`, types: ['bar'] });
  const later = () => { let land; const p = new Promise((resolve) => { land = resolve; }); p.land = (v) => act(async () => { land(v); }); return p; };
  const typed = (utils, value) => {
    fireEvent.change(utils.getByLabelText('Venue name'), { target: { value } });
    act(() => { jest.advanceTimersByTime(300); });
  };
  let searches;
  beforeEach(() => {
    window.localStorage.clear();
    jest.useFakeTimers();
    searches = {};
    api.searchVenues.mockImplementation((q) => { searches[q] = later(); return searches[q]; });
    api.getVenueDetails.mockResolvedValue({ venue: {} });
  });
  afterEach(() => jest.useRealTimers());

  it('does not open a list under an emptied box, or replace a newer search', async () => {
    const utils = open({ initialStep: 1, initialData: NONE });
    typed(utils, 'Heron');
    fireEvent.change(utils.getByLabelText('Venue name'), { target: { value: '' } });
    await searches.Heron.land({ venues: [place('p1', 'The Heron')] });
    expect(utils.queryByRole('button', { name: /The Heron/ })).toBeNull();

    typed(utils, 'Owl');
    typed(utils, 'Finch');
    await searches.Finch.land({ venues: [place('p2', 'The Finch')] });
    await searches.Owl.land({ venues: [place('p3', 'The Owl')] });
    expect(utils.getByRole('button', { name: /The Finch/ })).toBeTruthy();
    expect(utils.queryByRole('button', { name: /The Owl/ })).toBeNull();
  });

  it('does not call a free venue claimed', async () => {
    const claims = { held: later(), free: later() };
    api.checkVenueClaim.mockImplementation((id) => claims[id]);
    const utils = open({ initialStep: 1, initialData: NONE });
    typed(utils, 'Heron');
    await searches.Heron.land({ venues: [place('held', 'The Heron')] });
    fireEvent.click(utils.getByRole('button', { name: /The Heron/ }));
    fireEvent.click(utils.getByRole('button', { name: 'Not this one' }));
    typed(utils, 'Owl');
    await searches.Owl.land({ venues: [place('free', 'The Owl')] });
    fireEvent.click(utils.getByRole('button', { name: /The Owl/ }));
    await claims.held.land({ claimedByAnother: true, message: 'Already claimed.' });
    await claims.free.land({ claimedByAnother: false });
    expect(utils.queryByRole('alert')).toBeNull();
    expect(utils.getByRole('button', { name: 'Continue' }).disabled).toBe(false);
  });

  it('still says the picked venue is claimed', async () => {
    api.checkVenueClaim.mockResolvedValue({ claimedByAnother: true, message: 'Already claimed.' });
    const utils = open({ initialStep: 1, initialData: NONE });
    typed(utils, 'Heron');
    await searches.Heron.land({ venues: [place('held', 'The Heron')] });
    await act(async () => { fireEvent.click(utils.getByRole('button', { name: /The Heron/ })); });
    expect(utils.getByRole('alert').textContent).toBe('Already claimed.');
    expect(utils.getByRole('button', { name: 'Continue' }).disabled).toBe(true);
  });
});

describe('the optional steps', () => {
  it('Skip the rest saves and opens the dashboard, from every optional step but the last', async () => {
    for (let step = 0; step <= LAST_STEP; step += 1) {
      api.createVenueProfile.mockReset();
      api.createVenueProfile.mockResolvedValue({ role: 'owner' });
      const utils = open({ initialStep: step });
      const skipAll = utils.queryByRole('button', { name: 'Skip the rest' });
      expect([step, Boolean(skipAll)]).toEqual([step, step >= 5 && step <= 10]);
      expect(utils.queryByRole('button', { name: 'Skip' })).toBeNull();
      if (skipAll) {
        act(() => { skipAll.click(); skipAll.click(); });
        expect(utils.getByRole('button', { name: 'Launching…' }).disabled).toBe(true);
        await waitFor(() => expect(utils.spies.setCurrentScreen).toHaveBeenCalledWith('venueDashboard'));
        expect(api.createVenueProfile).toHaveBeenCalledTimes(1);
      }
      utils.unmount();
    }
  });

  it('Continue passes each of them with nothing filled in', () => {
    const utils = open({ initialStep: 5 });
    for (let step = 5; step < LAST_STEP; step += 1) fireEvent.click(utils.getByRole('button', { name: 'Continue' }));
    expect(utils.getByRole('button', { name: 'Launch Dashboard' })).toBeTruthy();
  });

  it('a refused skip stays where it was, with the reason, and can be tried again', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    api.createVenueProfile.mockReset();
    api.createVenueProfile.mockRejectedValueOnce(Object.assign(new Error('Confirm your email first.'), { status: 403, data: { emailVerificationRequired: true } }));
    const utils = open({ initialStep: 5 });
    fireEvent.click(utils.getByRole('button', { name: 'Skip the rest' }));
    await waitFor(() => expect(utils.getByRole('alert').textContent).toMatch(/^Confirm your email first/));
    expect(utils.getByRole('button', { name: 'Continue' }).disabled).toBe(false);
    api.createVenueProfile.mockResolvedValueOnce({ role: 'owner' });
    fireEvent.click(utils.getByRole('button', { name: 'Skip the rest' }));
    await waitFor(() => expect(utils.spies.setCurrentScreen).toHaveBeenCalledWith('venueDashboard'));
    quiet.mockRestore();
  });
});

describe('the address step', () => {
  it('is passed over both ways when the listing gave an address', () => {
    const utils = open({ initialStep: 2 });
    fireEvent.click(utils.getByRole('button', { name: 'Continue' }));
    expect(utils.getByText('What are your goals? Pick at least one.')).toBeTruthy();
    fireEvent.click(utils.getByRole('button', { name: 'Back' }));
    expect(utils.getByText('What type of venue?')).toBeTruthy();
  });

  it('Not this one takes the old address away with the pick', async () => {
    api.checkVenueClaim.mockResolvedValue({});
    api.getVenueDetails.mockResolvedValue({ venue: {} });
    api.searchVenues.mockResolvedValue({ venues: [{ place_id: 'place-2', name: 'The Owl', types: ['bar'] }] });
    const utils = open({ initialStep: 1 });
    fireEvent.click(utils.getByRole('button', { name: 'Not this one' }));
    fireEvent.change(utils.getByLabelText('Venue name'), { target: { value: 'The Owl' } });
    fireEvent.click(await utils.findByRole('button', { name: /The Owl/ }));
    fireEvent.click(utils.getByRole('button', { name: 'Continue' }));
    fireEvent.click(utils.getByRole('button', { name: 'Continue' }));
    expect(utils.getByLabelText('Venue address').value).toBe('');
  });

  it('is asked when the listing had none', () => {
    const utils = open({ initialStep: 2, initialData: { location: '' } });
    fireEvent.click(utils.getByRole('button', { name: 'Continue' }));
    expect(utils.getByLabelText('Venue address')).toBeTruthy();
    expect(utils.getByRole('button', { name: 'Continue' }).disabled).toBe(true);
  });
});

describe('every step starts at the top', () => {
  for (let step = 0; step <= LAST_STEP; step += 1) {
    it(`step ${step} is top-aligned and scrolls inside itself`, () => {
      const { container } = open({ initialStep: step });
      // The screen is three rows: the progress header, the step, the footer.
      const rows = container.firstChild.children;
      expect(rows).toHaveLength(3);
      const content = rows[1];
      expect(content.style.justifyContent).not.toBe('center');
      expect(content.style.overflowY).toBe('auto');
      expect(content.style.flex).toMatch(/^1/);
    });
  }
});

describe('the footer clears the keyboard', () => {
  // Read from the source: jsdom drops a padding it cannot resolve.
  it('pads by the keyboard inset on top of the home indicator gap', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'screens', 'VenueOnboarding.js'), 'utf8');
    expect(src).toContain("padding: '16px 24px calc(24px + var(--safe-bottom) + var(--kb-inset, 0px))'");
  });

  it('the footer is the last row, after the step, with Continue in it', () => {
    const { container, getByRole } = open({ initialStep: 3 });
    const rows = container.firstChild.children;
    expect(rows[2].contains(getByRole('button', { name: 'Continue' }))).toBe(true);
  });

  describe('and the field being typed in stays above it', () => {
    const keysUp = (height) => act(() => {
      const ev = document.createEvent('Events');
      ev.initEvent('keyboardWillShow', false, false);
      ev.keyboardHeight = height;
      window.dispatchEvent(ev);
    });

    /** Step 7 as it is once the footer has risen: 220 points of step, the field 108 under its line. */
    const shrunk = (label) => {
      const utils = open({ initialStep: 7 });
      const box = utils.container.firstChild.children[1];
      const field = utils.getByLabelText(label);
      let scrolled = 0;
      Object.defineProperty(box, 'scrollTop', { configurable: true, get: () => scrolled, set: (v) => { scrolled = Math.max(0, v); } });
      box.getBoundingClientRect = () => ({ top: 100, bottom: 320 });
      field.getBoundingClientRect = () => ({ top: 376 - scrolled, bottom: 416 - scrolled });
      return { ...utils, box, field };
    };

    let frames;
    let raf;
    beforeEach(() => {
      frames = [];
      raf = jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    });
    afterEach(() => {
      raf.mockRestore();
      document.documentElement.style.removeProperty('--kb-height');
    });

    it('a field the risen footer covers is scrolled to sit just over it, and no further on later frames', () => {
      const { box, field } = shrunk('Typical visit length in minutes');
      act(() => { field.focus(); });
      keysUp(336);
      expect(frames).toHaveLength(1);
      act(() => { frames[0](1000); });
      // 416 down to twelve points over the step's end at 320.
      expect(box.scrollTop).toBe(108);
      act(() => { frames[1](1100); });
      expect(box.scrollTop).toBe(108);
      // The frames end with the footer's own 250ms.
      act(() => { frames[2](1260); });
      expect(frames).toHaveLength(3);
    });

    it('a field already in view is left where it is', () => {
      const { box, field } = shrunk('Largest walk-in group');
      field.getBoundingClientRect = () => ({ top: 200, bottom: 240 });
      act(() => { field.focus(); });
      keysUp(336);
      act(() => { frames[0](1000); });
      expect(box.scrollTop).toBe(0);
    });

    it('the next field taken up with the keys already up is brought in too', () => {
      const { box, field } = shrunk('Typical spend per person in dollars');
      document.documentElement.style.setProperty('--kb-height', '336px');
      act(() => { field.focus(); });
      expect(frames).toHaveLength(1);
      act(() => { frames[0](1000); });
      expect(box.scrollTop).toBe(108);
    });

    it('nothing moves for a tap on the footer or with no keys up', () => {
      const { box, field, getByRole } = shrunk('Typical visit length in minutes');
      act(() => { field.focus(); });
      expect(frames).toHaveLength(0);
      act(() => { getByRole('button', { name: 'Continue' }).focus(); });
      keysUp(336);
      act(() => { frames[0](1000); });
      expect(box.scrollTop).toBe(0);
    });
  });
});

describe('the venue search, while it runs', () => {
  const spies = { setCurrentScreen: jest.fn(), setCurrentTab: jest.fn(), setShowVenueOnboarding: jest.fn() };

  it('draws two result rows in the dark skeleton tone in place of "Looking...", and says so to a screen reader', () => {
    const { container, getByRole } = render(<SearchStep searchState="searching" spies={spies} />);
    const bars = container.querySelectorAll('.skeleton.skeleton-dark');
    expect(bars).toHaveLength(4);
    bars.forEach((bar) => expect(bar.closest('[aria-hidden="true"]')).not.toBeNull());
    expect(getByRole('status').textContent).toBe('Searching for your venue');
    expect(container.textContent).not.toMatch(/Looking/);
  });

  it('draws none of it when no search is running', () => {
    const { container } = render(<SearchStep searchState="idle" spies={spies} />);
    expect(container.querySelector('.skeleton')).toBeNull();
  });
});

/** Step 1 before a venue is picked, which is when the search box is drawn. */
function SearchStep({ searchState, spies }) {
  const [data, setData] = React.useState({ ...EMPTY_DATA });
  const timer = React.useRef(null);
  return (
    <VenueOnboarding
      SearchInputLocal={SearchInputLocal}
      VENUE_MAX_ANCHORS={3}
      parseGoogleHours={() => []}
      renderVenueChips={() => null}
      renderVenueField={() => null}
      renderVenueNumber={() => null}
      renderVenueTime={() => null}
      setCurrentScreen={spies.setCurrentScreen}
      setCurrentTab={spies.setCurrentTab}
      setOperatingHours={jest.fn()}
      setShowVenueOnboarding={spies.setShowVenueOnboarding}
      setShowModeSelection={jest.fn()}
      setUserMode={jest.fn()}
      onUserPatch={jest.fn()}
      setVenueInfo={jest.fn()}
      setVenueOnboardingData={setData}
      setVenueOnboardingError={jest.fn()}
      setVenueOnboardingStep={jest.fn()}
      setVenueSearchError={jest.fn()}
      setVenueSearchQuery={jest.fn()}
      setVenueSearchResults={jest.fn()}
      setVenueSearchState={jest.fn()}
      userLocation={null}
      venueAgePolicies={[]}
      venueAnchorTypes={[]}
      venueCategories={[]}
      venueGoals={[]}
      venueOnboardingData={data}
      venueOnboardingError=""
      venueOnboardingStep={1}
      venueReservationPolicies={[]}
      venueSearchError=""
      venueSearchQuery="Her"
      venueSearchResults={[]}
      venueSearchState={searchState}
      venueSearchTimer={timer}
      venueServiceStyles={[]}
      venueWeekdays={[]}
    />
  );
}
