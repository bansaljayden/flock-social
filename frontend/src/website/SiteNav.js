import React, { useEffect, useRef, useState } from 'react';

const NAV_LINKS = [
  { href: '/how-it-works', label: 'How it works' },
  { href: '/ai', label: 'How the AI works' },
  { href: '/flux', label: 'Flux' },
  { href: '#try', label: 'Try the demo' },
  { href: '#venues', label: 'For venues' },
  { href: '#pricing', label: 'Pricing' },
  { href: '/research', label: 'Research' },
  { href: '/about', label: 'About' },
];

/* The menu panel opens on Home, then every section. The bar leaves Home out
   because the logo beside it already goes there. */
const MENU_LINKS = [{ href: '/', label: 'Home' }, ...NAV_LINKS];

export function useSiteMenu() {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);
  const menuBtnRef = useRef(null);
  const wasMenuOpen = useRef(false);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const panel = menuRef.current;
    const btn = menuBtnRef.current;
    if (!panel) return undefined;

    const root = document.documentElement;
    const bar = window.innerWidth - root.clientWidth;
    const prevOverflow = root.style.overflow;
    const prevPad = document.body.style.paddingRight;
    root.style.overflow = 'hidden';
    if (bar > 0) {
      document.body.style.paddingRight = `${bar}px`;
      document.body.style.setProperty('--lp-scrollbar', `${bar}px`);
    }

    const first = panel.querySelector('a[href]');
    if (first) first.focus();

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const items = [btn, ...panel.querySelectorAll('a[href]')].filter(Boolean);
      if (!items.length) return;
      const i = items.indexOf(document.activeElement);
      const next = e.shiftKey
        ? items[(i <= 0 ? items.length : i) - 1]
        : items[i === -1 || i === items.length - 1 ? 0 : i + 1];
      e.preventDefault();
      next.focus();
    };

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      root.style.overflow = prevOverflow;
      document.body.style.paddingRight = prevPad;
      document.body.style.removeProperty('--lp-scrollbar');
    };
  }, [menuOpen]);

  // Closing hands focus back to the button that opened it.
  useEffect(() => {
    if (wasMenuOpen.current && !menuOpen && menuBtnRef.current) {
      menuBtnRef.current.focus();
    }
    wasMenuOpen.current = menuOpen;
  }, [menuOpen]);

  return { menuOpen, setMenuOpen, menuRef, menuBtnRef };
}

/* The bar and the panel. `current` is this page's path, so its own link is marked aria-current. Off
   the landing page its sections become /#section links. */
export default function SiteNav({ menu, current }) {
  const { menuOpen, setMenuOpen, menuRef, menuBtnRef } = menu;
  const close = () => setMenuOpen(false);
  const offPage = (l) => ({ ...l, href: current !== '/' && l.href.startsWith('#') ? `/${l.href}` : l.href });
  const links = NAV_LINKS.map(offPage);
  const menuLinks = MENU_LINKS.map(offPage);

  return (
    <>
      <header className={`lp-nav${menuOpen ? ' is-menu-open' : ''}`}>
        <div className="lp-wrap lp-nav-in">
          <a className="lp-brand" href="/">
            <img
              src="/marks/logo-64.png?v=2"
              width="32"
              height="32"
              alt=""
              aria-hidden="true"
              style={{ borderRadius: '50%', display: 'block' }}
            />
            Flock
          </a>
          <nav className="lp-nav-links" aria-label="Sections">
            {links.map((l) => (
              <a key={l.href} href={l.href} aria-current={l.href === current ? 'page' : undefined}>
                {l.label}
              </a>
            ))}
          </nav>
          <a className="lp-btn lp-btn-cream lp-nav-open" href="/app">Open Flock</a>
          <button
            type="button"
            ref={menuBtnRef}
            className={`lp-menu-btn${menuOpen ? ' is-open' : ''}`}
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            aria-controls="lp-menu"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span className="lp-menu-bars" aria-hidden="true">
              <span className="lp-menu-bar" />
              <span className="lp-menu-bar" />
            </span>
          </button>
        </div>
      </header>
      {/* The bar is position: fixed (see .lp-nav); this holds its place. */}
      <div className="lp-nav-space" aria-hidden="true" />

      <div id="lp-menu" ref={menuRef} className={`lp-menu${menuOpen ? ' is-open' : ''}`}>
        <nav className="lp-menu-in" aria-label="Site menu">
          {menuLinks.map((l) => (
            <a
              key={l.href}
              className="lp-menu-link"
              href={l.href}
              aria-current={l.href === current ? 'page' : undefined}
              onClick={close}
            >
              {l.label}
            </a>
          ))}
          <a className="lp-btn lp-btn-cream lp-btn-lg lp-menu-cta" href="/app" onClick={close}>
            Open Flock
          </a>
        </nav>
      </div>
    </>
  );
}
