import React, { useCallback, useEffect, useMemo } from 'react';
import { isNativeShell } from '../lib/nativeShell';
import AppStoreBadge from './AppStoreBadge';
import './TapPage.css';

/* The one URL that is printed into every physical NFC tag. */

/* Re-measure at 390px if you ever add a fifth. */
const APP_STORE_LIVE = true;

/* The github button Verify that the repository is accessible without
   authentication before enabling this link. */
const GITHUB_LIVE = true;
const GITHUB_URL = 'https://github.com/bansaljayden/flock-social';

const SITE_URL = 'https://www.flockcorp.com';

/* CRA does no server rendering, so public/index.html is the byte-for-byte response on
   this route too and its homepage description would otherwise be this page's. */
const TITLE = 'Flock';
const DESCRIPTION = 'Flock is a free app for deciding, as a group, where to go out. Everyone votes, and nobody says their budget out loud.';

/* Which tag was tapped ?s= is the only thing that tells the table stand apart from the
   cards, and it arrives from a URL, which means it arrives from anyone. */
const TAG_PARAMS = ['s', 'src'];
const UNKNOWN_TAG = 'unknown';

function readTag() {
  try {
    const params = new URLSearchParams(window.location.search);
    let raw = null;
    for (const name of TAG_PARAMS) {
      raw = params.get(name);
      if (raw) break;
    }
    if (!raw) return UNKNOWN_TAG;
    const cleaned = raw.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
    return cleaned || UNKNOWN_TAG;
  } catch (e) {
    return UNKNOWN_TAG;
  }
}

/* Analytics, off the critical path Two rules collide here and this is what satisfies
   both. */
let apiChunk = null;
function withApi(fn) {
  if (!apiChunk) apiChunk = import('../services/api').catch(() => null);
  apiChunk.then((api) => {
    if (!api) return;
    try { fn(api); } catch (e) { /* analytics is never load-bearing */ }
  });
}

/* Marks are inline because one <svg> is cheaper than a request, and because this page
   must not depend on an icon module it would otherwise pull in whole. */
const GitHubMark = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M12 2C6.48 2 2 6.58 2 12.23c0 4.51 2.87 8.34 6.84 9.69.5.09.68-.22.68-.5l-.01-1.72c-2.78.62-3.37-1.37-3.37-1.37-.45-1.19-1.11-1.5-1.11-1.5-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.37-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.28 2.75 1.05a9.3 9.3 0 0 1 2.5-.34c.85 0 1.71.12 2.5.34 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.93-2.35 4.8-4.58 5.05.36.32.68.94.68 1.9l-.01 2.82c0 .28.18.6.69.5A10.05 10.05 0 0 0 22 12.23C22 6.58 17.52 2 12 2z" />
  </svg>
);

/* Stroked, not filled, because a filled globe at 20px is a dark blob next to a mark that
   reads as a shape. */
const SiteMark = () => (
  <svg className="tap-stroke" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12 21 12" />
    <path d="M12 3A11 11 0 0 1 12 21A11 11 0 0 1 12 3Z" />
  </svg>
);

export default function TapPage() {
  const tag = useMemo(readTag, []);

  useEffect(() => {
    document.title = TITLE;
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);
    // One event per page load. StrictMode double-invokes effects in
    // development, so a dev run reports two; production builds do not.
    withApi((api) => api.trackNfcTap(tag));
  }, [tag]);

  // Landing is only half of what is worth knowing.
  const record = useCallback((action) => {
    withApi((api) => api.trackNfcAction(tag, action));
  }, [tag]);

  return (
    <main className="tap">
      {/* WCAG 2.4.1 is about bypassing repeated blocks of content, and this page has
          none: there is no nav, no header, no menu. */}
      <div className="tap-in">
        {/* logo192.png, not flock-logo.png, and they are the same artwork: the cream
            disc, the three birds, the FLOCK wordmark. */}
        <img
          className="tap-logo"
          src="/logo192.png"
          alt="Flock"
          width="84"
          height="84"
          decoding="async"
        />

        <h1>Flock is how a group decides where to go out.</h1>

        <p className="tap-lead">
          Everyone votes on the place, and nobody has to say their budget out
          loud. When the night is over, Flock splits the bill. It is free, in
          this browser and on the App Store.
        </p>

        <div className="tap-actions">
          {/* Order is what a judge wants next, not what Flock is proudest of: open the
              thing, then read about the thing, then read the code, then install it. */}
          <a
            className="tap-btn tap-btn-primary"
            href="/app"
            onClick={() => record('open_app')}
          >
            Open Flock
          </a>

          {/* This is a page on the site the judge is already on, so opening a second tab
              would be a new window for a navigation rather than an exit to somewhere
              else. */}
          <a
            className="tap-btn tap-btn-ghost"
            href={SITE_URL}
            onClick={() => record('site')}
          >
            <SiteMark />
            Visit flockcorp.com
          </a>

          {GITHUB_LIVE && (
            <a
              className="tap-btn tap-btn-ghost"
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => record('github')}
            >
              <GitHubMark />
              Read the source on GitHub
            </a>
          )}

          {APP_STORE_LIVE && !isNativeShell() && (
            <AppStoreBadge className="tap-appstore" onClick={() => record('app_store')} />
          )}
        </div>

        <p className="tap-more">
          <a href="/about" onClick={() => record('about')}>
            Who makes Flock
          </a>
        </p>
      </div>

      {/* Birdie, standing on the bottom edge of the screen off to one side. */}
      <div className="tap-perch" aria-hidden="true">
        <picture>
          <source type="image/webp" srcSet="/birdie/birdie-body-400.webp" />
          <img src="/birdie/birdie-body-400.png" alt="" draggable={false} decoding="async" loading="lazy" />
        </picture>
        <picture>
          <source type="image/webp" srcSet="/birdie/birdie-head-400.webp" />
          <img src="/birdie/birdie-head-400.png" alt="" draggable={false} decoding="async" loading="lazy" />
        </picture>
      </div>
    </main>
  );
}
