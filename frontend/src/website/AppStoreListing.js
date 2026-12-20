import React from 'react';
import { APP_STORE_URL } from './AppStoreBadge';

/* Flock's listing on the App Store, as a picture: the top of Apple's own page for the
   app, linked to it. */
// The listing changes (ratings, the developer once the account moves), so
// the alt text dates what the picture shows: the day it was taken.
export const LISTING_ALT = 'Flock Social App on the App Store, as of November 5, 2026';
export const LISTING_ID = 'listing';

export default function AppStoreListing() {
  return (
    <figure className="lp-listing" id={LISTING_ID}>
      <a className="lp-listing-link" href={APP_STORE_URL} target="_blank" rel="noopener noreferrer">
        {/* width and height on every source: the two layouts have different
            shapes, so each holds its own box before its file arrives. */}
        <picture>
          <source
            media="(max-width: 599px)"
            type="image/webp"
            srcSet="/marks/app-store-listing-phone-390.webp 390w, /marks/app-store-listing-phone-780.webp 780w"
            sizes="calc(100vw - 40px)"
            width="390" height="195"
          />
          <source media="(max-width: 599px)" srcSet="/marks/app-store-listing-phone-780.png 2x" width="390" height="195" />
          <source
            type="image/webp"
            srcSet="/marks/app-store-listing-desktop-613.webp 613w, /marks/app-store-listing-desktop-1226.webp 1226w"
            sizes="(min-width: 1100px) 33rem, min(613px, 90vw)"
            width="613" height="284"
          />
          <img
            src="/marks/app-store-listing-desktop-1226.png"
            width="613" height="284"
            alt={LISTING_ALT}
            loading="lazy" decoding="async"
          />
        </picture>
      </a>
    </figure>
  );
}
