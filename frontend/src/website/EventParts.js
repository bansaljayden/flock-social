// What the page of one event shares with the others (NewYearsEveDrop.js, WinterEvent.js).
import React, { useEffect, useState } from 'react';
import { holdConsentBar } from '../lib/consentBarHold';
import { copyText } from '../lib/copyText';
import { mapsChoices } from '../lib/mapsLinks';

export const ORIGIN = 'https://www.flockcorp.com';
export const siteOf = (url) => new URL(url).hostname.replace(/^www\./, '').toLowerCase();

/** The page-view question would lie over the hour, the place and the button to plan, so it waits until `top` has left the window. */
export function useQuietTop(top) {
  useEffect(() => {
    if (!top.current || typeof IntersectionObserver !== 'function') {
      holdConsentBar(false);
      return undefined;
    }
    holdConsentBar(true);
    const watch = new IntersectionObserver((entries) => holdConsentBar(entries[entries.length - 1].isIntersecting));
    watch.observe(top.current);
    return () => {
      watch.disconnect();
      holdConsentBar(false);
    };
  }, [top]);
}

/** `find` is what a map looks for. */
export const MapLinks = ({ find }) => (
  <span className="ed-maps">
    {mapsChoices({
      place: { name: find },
      googleUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(find)}`,
    }).map(({ app, label, url }) => <a key={app} href={url} target="_blank" rel="noopener noreferrer">{label}</a>)}
  </span>
);

export function ShareButton({ title, path }) {
  const [said, setSaid] = useState('');
  const share = async () => {
    const url = ORIGIN + path;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    try {
      await copyText(url);
      setSaid('Link copied.');
    } catch {
      setSaid('That did not copy. Try it in your own browser.');
    }
  };
  return (
    <>
      <button type="button" className="ed-btn" onClick={share}>Share this page</button>
      <p className="ed-said" role="status">{said}</p>
    </>
  );
}
