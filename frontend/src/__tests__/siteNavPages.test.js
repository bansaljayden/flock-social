const React = require('react');
const { render } = require('@testing-library/react');
const SiteNav = require('../website/SiteNav').default;

const PAGES = ['/how-it-works', '/ai', '/flux', '/venues', '/research', '/about'];

function Nav({ current }) {
  const menu = { menuOpen: false, setMenuOpen: () => {}, menuRef: React.useRef(null), menuBtnRef: React.useRef(null) };
  return <SiteNav menu={menu} current={current} />;
}

test.each(['/', '/venues'])('on %s the bar and the menu list pages, never a section of one', (current) => {
  const { container } = render(<Nav current={current} />);
  const hrefs = (sel) => Array.from(container.querySelectorAll(sel)).map((a) => a.getAttribute('href'));
  expect(hrefs('.lp-nav-links a')).toEqual(PAGES);
  expect(hrefs('a.lp-menu-link')).toEqual(['/', ...PAGES]);
});

test('the venues page marks its own link as the current one', () => {
  const { container } = render(<Nav current="/venues" />);
  expect(container.querySelector('.lp-nav-links a[aria-current="page"]').textContent).toBe('For venues');
});
