/** The place card under a Birdie answer: the crowd dial, the closed tag, and the lines beside them. */
const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, within } = require('@testing-library/react');

jest.mock('../services/api', () => ({ __esModule: true, BASE_URL: 'http://test.invalid' }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, WARM_BIRD: {} };
});

const BirdiePanel = require('../components/birdie/BirdiePanel').default;
const AnimatedDial = require('../components/venue/AnimatedDial').default;
const { crowdDialFor, crowdLabelFor } = require('../lib/crowd');
const { birdiePanelDefaults } = require('./helpers/screenProps.cjs');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const card = (over) => ({
  place_id: 'ChIJcard', name: 'Juniper Tacos', address: '1109 Walnut St, Easton, PA', rating: 4.7, price_level: 1,
  types: ['restaurant'], is_open: true, photo_url: null, crowd: 34, crowd_label: 'Not Busy', ...over,
});
const show = (over, props) => render(
  <BirdiePanel
    {...birdiePanelDefaults()}
    aiChatEndRef={React.createRef()}
    aiInputRef={React.createRef()}
    aiSuggestedQuestions={[]}
    aiMessages={[{ role: 'assistant', text: 'Juniper Tacos.', venues: [card(over)] }]}
    {...props}
  />,
);

describe('the dial', () => {
  test('a place open now: the word and the figure on one dial, said once, and no Open tag', () => {
    const { container } = show();
    const dial = screen.getByRole('img', { name: 'Not Busy. 34% of capacity.' });
    expect(within(dial).getByText('Not Busy')).toBeInTheDocument();
    expect(within(dial).getByText('34%')).toBeInTheDocument();
    expect(screen.getAllByText('34%')).toHaveLength(1);
    expect(container.querySelector('[data-open-pill]')).toBeNull();
    expect(screen.queryByText('Open')).toBeNull();
  });

  test('an empty room is still a reading', () => {
    show({ crowd: 0, crowd_label: 'Quiet' });
    expect(screen.getByRole('img', { name: 'Quiet. 0% of capacity.' })).toBeInTheDocument();
  });

  test('a number with no word takes the word for its score', () => {
    show({ crowd: 91, crowd_label: null });
    expect(screen.getByRole('img', { name: 'Packed. 91% of capacity.' })).toBeInTheDocument();
  });

  test('no number, no dial', () => {
    const { container } = show({ crowd: null, crowd_label: null });
    expect(container.querySelector('[data-crowd-dial]')).toBeNull();
    expect(container.textContent).not.toMatch(/%/);
  });

  test('a closed place shows its tag and no number for an empty room', () => {
    const { container } = show({ is_open: false, crowd: 0, crowd_label: 'Quiet' });
    expect(container.querySelector('[data-open-pill]').textContent).toBe('Closed');
    expect(container.querySelector('[data-crowd-dial]')).toBeNull();
    expect(container.textContent).not.toMatch(/0%|Quiet/);
  });

  test('beside the word in the page, over it in the 280px card', () => {
    const inPage = show({}, { presentation: 'inline', isAiPanel: false, getPageScroller: () => null });
    expect(inPage.container.querySelector('[data-crowd-dial]')).toHaveClass('birdie-crowd', 'birdie-crowd-page');
    inPage.unmount();
    const { container } = show();
    expect(container.querySelector('[data-crowd-dial]')).not.toHaveClass('birdie-crowd-page');
    const css = read('index.css');
    expect(css).toMatch(/\.birdie-crowd \{[^}]*flex-direction: column-reverse;/);
    expect(css).toMatch(/@media \(min-width: 350px\) \{\s*\.birdie-crowd-page \{\s*flex-direction: row;/);
  });

  test('its colors change where the word does, at the scores the rest of the app uses', () => {
    const band = new Function(`${read('App.js').match(/const crowdBandFor = \(score\) => \{[\s\S]*?\n\};/)[0]}\nreturn crowdBandFor;`)();
    const ring = { red: '#EF4444', amber: '#F59E0B', green: '#22C55E' };
    for (let s = 0; s <= 100; s += 1) {
      expect([s, crowdDialFor(s)]).toEqual([s, { color: ring[band(s)], ink: `var(--accent-${band(s)}-text)` }]);
      if (s && crowdDialFor(s).color !== crowdDialFor(s - 1).color) expect(crowdLabelFor(s)).not.toBe(crowdLabelFor(s - 1));
    }
  });
});

describe('the drawing', () => {
  const ratio = window.devicePixelRatio;
  let arcs;
  let getContext;
  beforeEach(() => {
    arcs = [];
    getContext = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ clearRect() {}, beginPath() {}, arc: (...a) => arcs.push(a), stroke() {} }));
    window.matchMedia = jest.fn(() => ({ matches: true }));
  });
  afterEach(() => { getContext.mockRestore(); delete window.matchMedia; window.devicePixelRatio = ratio; });

  test.each([[1, 60], [2, 120], [3, 180], [4, 180]])('at %sx the canvas is %spx across', (dpr, px) => {
    window.devicePixelRatio = dpr;
    const { container } = render(<AnimatedDial score={34} color="#22C55E" />);
    const canvas = container.querySelector('canvas');
    expect([canvas.width, canvas.height]).toEqual([px, px]);
    const [x, y, radius, from, to] = arcs[arcs.length - 1];
    expect([x, y]).toEqual([px / 2, px / 2]);
    expect(radius).toBe(26 * Math.min(dpr, 3));
    expect((to - from) / (2 * Math.PI)).toBeCloseTo(0.34, 5);
  });

  test('the track is a border in the theme\'s own color, so it changes with the theme', () => {
    expect(read('components', 'venue', 'AnimatedDial.js')).toContain('border: `${RING}px solid var(--border-default)`');
  });
});

describe('the lines beside it', () => {
  test('a rating keeps its decimal, so 4 does not run into the street number', () => {
    show({ rating: 4, address: '3 Elm St, Easton, PA' });
    expect(screen.getByText('4.0')).toBeInTheDocument();
  });

  test('a place with no rating shows no star', () => {
    const { container } = show({ rating: null, crowd: null });
    expect(container.textContent).not.toMatch(/NaN|0\.0/);
  });

  test('a long street takes more lines and is never cut', () => {
    show();
    const street = screen.getByText('1109 Walnut St');
    expect(street.parentElement.style.flexWrap).toBe('wrap');
    expect(street.style.whiteSpace).toBe('');
    expect(street.style.textOverflow).toBe('');
  });

  test('a deal line keeps its hours together', () => {
    const { container } = show({ deal: { title: 'Free churros', time_slot: '5 to 7pm', days: 'Tue' } });
    expect(container.querySelector('[data-deal-line]').textContent).toBe('Free churros\u00a0· 5\u00a0to\u00a07pm\u00a0· Tue');
  });

  test('a night line never leaves PM alone on a line', () => {
    const { container } = show({ on: { title: 'Open mic', date: null, time: '6:30 PM' } });
    expect(container.querySelector('[data-night-line]').textContent).toBe('Open mic\u00a0· 6:30\u00a0PM');
  });
});
