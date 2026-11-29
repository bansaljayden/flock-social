import React, { useRef, useState } from 'react';
import PhoneDevice from './PhoneDevice';

/* The hero's reel: real screens of the web app (and the Flux sensor's own
   screen) drifting past under the headline, the way you would flick through
   them on a phone (the maintainer, 2026-10-21: "a carousel of like 10 different apps
   screenshots and then when i hover over one it pops out").

   It is one strip drawn twice and moved by exactly one strip's width, so the
   loop has no seam; the second copy is hidden from screen readers. Hovering
   the strip stops it and lifts the screen under the pointer. Moving content
   that starts on its own needs a way to stop it (WCAG 2.2.2), so the Pause
   button does that for a keyboard or a finger; with "reduce motion" on nothing
   moves at all and the strip simply scrolls sideways.

   The first screen is the home screen, from the same files the / preload
   names, so the browser that took the preload paints it from cache; every
   other screen loads lazily, at the 480px cut, which is 2x at the strip's
   widest card. */

export const HOME_ALT = 'The Flock home screen: tonight’s trivia night at The Copper Finch, locked in for 9 PM, a budget and a vote that still need an answer, and two friends down for tonight.';

function Screen({ shot, first, copy }) {
  if (first) {
    return (
      <picture>
        <source type="image/avif" srcSet="/screenshots/home-reel-v3.avif" />
        <source type="image/webp" srcSet="/screenshots/nest-dark-v3@2x.webp" />
        <img
          className="lp-shot-hero"
          src="/screenshots/nest-dark-v3@2x.png"
          width="390" height="844"
          alt={copy ? '' : HOME_ALT}
          {...(copy ? { loading: 'lazy', decoding: 'async' } : {})}
        />
      </picture>
    );
  }
  return (
    <img
      className="lp-reel-shot"
      src={shot.src}
      srcSet={shot.srcSet}
      sizes={shot.landscape ? '(min-width: 600px) 315px, 265px' : '200px'}
      width={shot.width} height={shot.height}
      loading="lazy" decoding="async"
      alt={copy ? '' : shot.alt}
    />
  );
}

/* Each screen sits in a drawn device: a phone's frame and black glass, with
   the status row and the island above the capture, since the web app's
   captures carry no status bar of their own. Behind the front, the phone's
   outline is drawn again in ten slices through its depth (.lp-reel-rim), so a
   tilted phone shows one solid rounded rim, corners, top and bottom included,
   where two flat side faces left gaps.

   The Flux screen sits in the sensor itself, in two photographs of the box:
   straight on, and turned to show its right side and top. Both are generated
   from the CAD's own renders of the assembled box (fluxData.js BOX: 182.9
   wide, 175.2 tall, 74.4 deep, in mm), remade on 2026-10-29 for the case with
   the table camera, so every edge, the pill's two eyes (the heat camera's
   round lens and the table camera's square window) with the light between
   them, and the door counter's slot at the right sit where the CAD has them,
   in printed navy plastic with its layer lines, and the turned one has the rounded
   corners and bottom edge a box folded from flat photographs could not.
   Straight on, the Flock mark beside the wordmark is the logo file itself,
   laid over the badge, and the screen is the capture reelShots.js names, set
   into the photo's glass; the turned photograph carries the same capture,
   set into its glass in perspective when it was made. */
const FLUX_SIZES = '(min-width: 600px) 380px, 320px';
// The photographs keep their names when they are remade, and /sensor/ is
// cached for a day, so the query sends every cache to the new ones. 2: the
// case with the table camera, 2026-10-29.
const FLUX_PHOTO_Q = '?v=2';

function Device({ landscape, children }) {
  if (landscape) {
    return (
      <div className="lp-reel-device is-flux">
        <div className="lp-flux-view is-front">
          <img
            className="lp-flux-photo"
            src={`/sensor/flux-real-front.webp${FLUX_PHOTO_Q}`}
            srcSet={`/sensor/flux-real-front.webp${FLUX_PHOTO_Q} 440w, /sensor/flux-real-front@2x.webp${FLUX_PHOTO_Q} 880w`}
            sizes={FLUX_SIZES}
            width="440" height="421"
            alt="" loading="lazy" decoding="async"
          />
          <div className="lp-flux-screen">{children}</div>
        </div>
        <img
          className="lp-flux-view is-turned"
          src={`/sensor/flux-real-turned.webp${FLUX_PHOTO_Q}`}
          srcSet={`/sensor/flux-real-turned.webp${FLUX_PHOTO_Q} 440w, /sensor/flux-real-turned@2x.webp${FLUX_PHOTO_Q} 880w`}
          sizes={FLUX_SIZES}
          width="440" height="421"
          alt="" loading="lazy" decoding="async"
        />
      </div>
    );
  }
  return <PhoneDevice rim>{children}</PhoneDevice>;
}

/* The devices are solid in 3D. Under a mouse the phone you are over tilts
   toward the pointer, showing its edge; a click or a tap turns it to its
   side, and another turns it back. The tilt is written as two custom
   properties on the card, so nothing re-renders as the pointer moves. The
   Flux box turns to its second photograph instead (LandingPage.css).
   "Reduce motion" keeps the phones flat. */
const tilt = (e) => {
  if (e.pointerType !== 'mouse') return;
  const card = e.currentTarget;
  const r = card.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width - 0.5;
  const y = (e.clientY - r.top) / r.height - 0.5;
  card.style.setProperty('--ry', `${(x * 38).toFixed(1)}deg`);
  card.style.setProperty('--rx', `${(-y * 22).toFixed(1)}deg`);
};
const untilt = (e) => {
  e.currentTarget.style.removeProperty('--ry');
  e.currentTarget.style.removeProperty('--rx');
};
const turn = (e) => e.currentTarget.classList.toggle('is-turned');

/* THE ARROWS (2026-11-29, his ask: "add an arrow button so I can flip through
   all the screens"). A tap stops the drift where it is and slides the strip
   one screen, to the next card's left edge (or the previous one's); the strip
   is drawn twice, so stepping past either end moves to the same place in the
   other copy first, unseen, and the loop has no end either way. Play picks the
   drift up from wherever the arrows left it. With "reduce motion" on the strip
   already scrolls by hand, so the arrows scroll it one screen, no slide. */
const SLIDE = 'transform 0.45s cubic-bezier(0.2, 0.7, 0.2, 1)';

function currentX(track) {
  const t = getComputedStyle(track).transform;
  if (!t || t === 'none') return 0;
  const m = /matrix(?:3d)?\(([^)]+)\)/.exec(t);
  if (!m) return 0;
  const v = m[1].split(',').map(Number);
  return v.length === 16 ? v[12] : v[4];
}

export default function HeroReel({ shots }) {
  const [paused, setPaused] = useState(false);
  const reelRef = useRef(null);
  const trackRef = useRef(null);
  const offset = useRef(null);

  const step = (dir) => {
    const reel = reelRef.current;
    const track = trackRef.current;
    if (!reel || !track) return;
    const items = [...track.children];
    if (!items.length) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const w = items[0].getBoundingClientRect().width;
      reel.scrollBy({ left: dir * w, behavior: 'auto' });
      return;
    }
    const half = track.scrollWidth / 2;
    let x = offset.current === null ? currentX(track) : offset.current;
    // Stay inside one copy's width, so there is always a card on either side.
    if (dir > 0 && -x >= half - 1) x += half;
    if (dir < 0 && -x <= 1) x -= half;
    const edges = items.map((li) => li.offsetLeft);
    const at = -x;
    const target = dir > 0 ? edges.find((e) => e > at + 2) : [...edges].reverse().find((e) => e < at - 2);
    if (target === undefined) return;
    track.style.animation = 'none';
    track.style.transition = 'none';
    track.style.transform = `translateX(${x}px)`;
    void track.offsetWidth; // apply the jump before the slide starts
    track.style.transition = SLIDE;
    track.style.transform = `translateX(${-target}px)`;
    offset.current = -target;
    setPaused(true);
  };

  const togglePlay = () => {
    const track = trackRef.current;
    if (paused && track && offset.current !== null) {
      // Pick the drift up where the arrows left the strip.
      const half = track.scrollWidth / 2;
      const seconds = parseFloat(getComputedStyle(track).animationDuration) || 52;
      const from = ((-offset.current % half) + half) % half;
      track.style.transition = '';
      track.style.transform = '';
      track.style.animation = '';
      track.style.animationDelay = `-${((from / half) * seconds).toFixed(2)}s`;
      offset.current = null;
    }
    setPaused((p) => !p);
  };

  const strip = (copy) => shots.map((shot, i) => (
    <li
      key={`${copy ? 'b' : 'a'}-${shot.name}`}
      className={`lp-reel-item${shot.landscape ? ' is-wide' : ''}`}
      aria-hidden={copy ? 'true' : undefined}
      onPointerMove={tilt}
      onPointerLeave={untilt}
      onClick={turn}
    >
      <Device landscape={shot.landscape}>
        <Screen shot={shot} first={i === 0} copy={copy} />
      </Device>
    </li>
  ));
  return (
    <div className={`lp-reel${paused ? ' is-paused' : ''}`} ref={reelRef}>
      <ul className="lp-reel-track" aria-label="Screens from the app" ref={trackRef}>
        {strip(false)}
        {strip(true)}
      </ul>
      <button type="button" className="lp-reel-arrow is-prev" aria-label="Previous screen" onClick={() => step(-1)}>
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
          <path d="M12.5 4.5 7 10l5.5 5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button type="button" className="lp-reel-arrow is-next" aria-label="Next screen" onClick={() => step(1)}>
        <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
          <path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        type="button"
        className="lp-reel-pause"
        aria-pressed={paused}
        onClick={togglePlay}
      >
        {paused ? 'Play' : 'Pause'}
      </button>
    </div>
  );
}
