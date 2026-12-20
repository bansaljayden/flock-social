import React, { useRef, useState } from 'react';
import PhoneDevice from './PhoneDevice';

/* It is one strip drawn twice and moved by exactly one strip's width, so the loop has no
   seam; the second copy is hidden from screen readers. */

export const HOME_ALT = 'The Flock home screen: tonight’s trivia night at The Copper Finch, locked in for 9 PM, a budget and a vote that still need an answer, and two friends down for tonight.';

function Screen({ shot, first, copy }) {
  if (first) {
    return (
      <picture>
        <source type="image/avif" srcSet="/screenshots/home-reel-v4.avif" />
        <source type="image/webp" srcSet="/screenshots/nest-dark-v4@2x.webp" />
        <img
          className="lp-shot-hero"
          src="/screenshots/nest-dark-v4@2x.png"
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

/* The Flux screen sits in the sensor itself, in two photographs of the box: straight on,
   and turned to show its right side and top. */
const FLUX_SIZES = '(min-width: 600px) 380px, 320px';
// The photographs keep their names when they are remade, and /sensor/ is cached for a
// day, so the query sends every cache to the new ones.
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

/* The devices are solid in 3D. */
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
