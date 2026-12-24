/** A card for a place with something on: its line, and Google's name only where there is Google data. */
const React = require('react');
const { render, screen } = require('@testing-library/react');

jest.mock('../services/api', () => ({ __esModule: true, BASE_URL: 'http://test.invalid' }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, WARM_BIRD: {} };
});

const BirdiePanel = require('../components/birdie/BirdiePanel').default;
const { localDayString } = require('../lib/venueEvents');

const DAY = 24 * 60 * 60 * 1000;
const plusDays = (n) => localDayString(new Date(Date.now() + n * DAY));
const night = (over) => ({ place_id: 'ChIJlanes', name: 'Juniper Lanes', address: 'Bethlehem', on: { title: 'Trivia night', date: plusDays(0), time: '7 PM' }, ...over });
const searched = { place_id: 'ChIJbell', name: 'Hearth & Bell', address: '12 Mill Rd, Bethlehem, PA', rating: 4.7, types: ['restaurant'], is_open: true };

const noop = () => {};
const show = (venues) => render(
  <BirdiePanel
    AI_CHAT_MAX_MESSAGES={24} AI_CHAT_MAX_MESSAGE_CHARS={4000} DialogBehavior={() => null}
    aiChatEndRef={React.createRef()} aiInputHasTextRef={{ current: false }} aiInputRef={React.createRef()} aiInputValueRef={{ current: '' }}
    aiMessages={[{ role: 'assistant', text: 'Juniper Lanes. Trivia at 7.', venues }]} aiMsgCountRef={{ current: 0 }} aiSuggestedQuestions={[]}
    birdieConsented birdieCorner="bottom-right" canSendAi colors={{ navy: '#0d2847', navyBg: '#0d2847', navyMidBg: '#1e3a5c', steel: '#2d5a87' }}
    entitlements={{}} fabDockBottom="90px" fillAiInput={noop} flocks={[]} formatEventTime={String} isAiPanel memberCountLabel={() => ''}
    openVenueDetail={noop} setAiShareVenue={noop} closeAiChat={noop} startNewAiChat={noop} toggleAiFullscreen={noop} setAiInputHasText={noop} sendAiMessage={noop}
  />,
);
const line = () => document.querySelector('[data-night-line]').textContent.replace(/\u00a0/g, ' ');

test('the card says what is on and when', () => {
  show([night()]);
  expect(line()).toBe('Trivia night · Today · 7 PM');
  expect(screen.getByText('Bethlehem')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument();
});

test('another day is named', () => {
  show([night({ on: { title: 'Glow bowling', date: plusDays(1), time: '8 PM' } })]);
  expect(line()).toBe('Glow bowling · Tomorrow · 8 PM');
});

test('Google is credited for the places it gave, and only for those', () => {
  const { unmount } = show([night()]);
  expect(screen.queryByTestId('google-maps-attribution')).not.toBeInTheDocument();
  unmount();
  show([night(), searched]);
  expect(screen.getByTestId('google-maps-attribution')).toBeInTheDocument();
});
