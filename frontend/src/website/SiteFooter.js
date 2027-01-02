import React from 'react';
import { dayAhead, eveAhead, winterOn } from './tonightNow';

// The one footer for the public pages.

const CONTACT_EMAIL = 'social@flockcorp.com';
const YOUTUBE_URL = 'https://www.youtube.com/@flock-social2026';

const LEGAL_LINKS = [
  { href: '/privacy', label: 'Privacy Policy' },
  { href: '/terms', label: 'Terms of Service' },
  { href: '/guidelines', label: 'Community Guidelines' },
  { href: '/delete-account', label: 'Delete your account' },
];

export default function SiteFooter({
  variant = 'legal',
  className,
  linkStyle,
  // A page's own credit for photos it shows that are not Flock's (landing
  // variant). /how-it-works passes one for its video (see below).
  photoCredit,
  children,
  ...rest
}) {
  const year = new Date().getFullYear();

  if (variant === 'landing') {
    /* The landing footer, used by the landing page and the other pages built on its
       stylesheet (/how-it-works, /ai, /flux, /about, /research). */
    return (
      <footer className={className} {...rest}>
        <div className="lp-wrap">
          <div className="lp-footer-top">
            <a className="lp-brand" href="/">
              <img src="/marks/logo-64.png?v=2" width="24" height="24" alt="" aria-hidden="true" loading="lazy" style={{ borderRadius: '50%', display: 'block' }} />
              Flock
            </a>
            <p className="lp-footer-blurb">
              Flock Social LLC, a Pennsylvania company. Made by Jayden Bansal.
            </p>
          </div>
          <ul className="lp-footer-links">
            <li><a href="/how-it-works">How it works</a></li>
            <li><a href="/this-weekend">This weekend near you</a></li>
            <li><a href="/things-to-do">Things to do near you</a></li>
            <li><a href="/tonight">Trivia nights near you</a></li>
            {eveAhead() ? <li><a href="/new-years-eve">New Year&apos;s Eve near you</a></li> : null}
            {dayAhead() ? <li><a href="/new-years-day">New Year&apos;s Day near you</a></li> : null}
            {winterOn() ? <li><a href="/winter">Winter festivals and shows</a></li> : null}
            <li><a href="/venues">For restaurants, bars and venues</a></li>
            <li><a href="/ai">How the AI works</a></li>
            <li><a href="/flux">Flux</a></li>
            <li><a href="/research">Research</a></li>
            <li><a href="/survey">Survey</a></li>
            <li><a href="/about">About</a></li>
            <li><a href="/support">Support</a></li>
            <li><a href="/app">Sign in</a></li>
            <li><a href={YOUTUBE_URL} target="_blank" rel="noopener noreferrer">YouTube</a></li>
            {LEGAL_LINKS.map((l) => (
              <li key={l.href}><a href={l.href}>{l.label}</a></li>
            ))}
            <li><a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a></li>
          </ul>
          <div className="lp-footer-base">
            <span>&copy; {year} Flock Social LLC.</span>
            {photoCredit ? <span>{photoCredit}</span> : null}
            {/* Apple's credit lines, which its marketing guidelines ask for once, where a
                site gives its legal notices, whenever the App Store badge is used
                (AppStoreBadge.js). */}
            <span className="lp-footer-tm">
              Apple, the Apple logo and iPhone are trademarks of Apple Inc., registered in the U.S. and other
              countries. App Store is a service mark of Apple Inc., registered in the U.S. and other countries.
            </span>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <footer className={className}>
      {children}
      <span>&copy; {year} Flock Social LLC.</span>
      <span>
        {LEGAL_LINKS.map((l, i) => (
          <React.Fragment key={l.href}>
            {i > 0 ? <> &middot; </> : null}
            <a href={l.href} style={linkStyle}>{l.label}</a>
          </React.Fragment>
        ))}
        <> &middot; </>
        <a href={`mailto:${CONTACT_EMAIL}`} style={linkStyle}>{CONTACT_EMAIL}</a>
      </span>
    </footer>
  );
}
