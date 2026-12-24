const React = require('react');
const { render } = require('@testing-library/react');

jest.mock('../website/LiveDemo', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/ui/BirdieBird', () => ({
  __esModule: true,
  default: () => null,
  WARM_BIRD: { body: '', head: '', flap: null, neck: '0 0' },
  BIRDIE: { body: '', head: '', flap: null, neck: '0 0' },
}));

const PAGES = [
  ['/', '../website/LandingPage'],
  ['/about', '../website/AboutPage'],
  ['/ai', '../website/AiPage'],
  ['/flux', '../website/FluxPage'],
  ['/how-it-works', '../website/HowItWorksPage'],
  ['/research', '../website/ResearchPage'],
];

test.each(PAGES)('%s: the spacer comes right after the bar, hidden from screen readers', (_route, mod) => {
  const Page = require(mod).default;
  const { container, unmount } = render(React.createElement(Page));
  const bars = container.querySelectorAll('header.lp-nav');
  expect(bars).toHaveLength(1);
  const next = bars[0].nextElementSibling;
  expect(next.className).toBe('lp-nav-space');
  expect(next.getAttribute('aria-hidden')).toBe('true');
  expect(next.childNodes).toHaveLength(0);
  expect(container.querySelectorAll('.lp-nav-space')).toHaveLength(1);
  unmount();
});
