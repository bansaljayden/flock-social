/** Three rules every caller keeps. */
import React from 'react';
import { isNativeShell } from '../../lib/nativeShell';

const px = (v) => (typeof v === 'number' ? `${v}px` : v);

/** A bar: a line of text, a pill, a button. Every other part is one of these. */
export function SkeletonBar({ width = '100%', height = 12, radius = 4, dark = false, style }) {
  // A span drawn as a block, so a bar is valid inside a heading or a button as
  // well as inside a div.
  return (
    <span
      aria-hidden="true"
      className={dark ? 'skeleton skeleton-dark' : 'skeleton'}
      style={{
        display: 'block',
        boxSizing: 'border-box',
        flexShrink: 0,
        width: px(width),
        height: px(height),
        borderRadius: px(radius),
        ...style,
      }}
    />
  );
}

/** A face, or a round control. */
export function SkeletonCircle({ size = 40, dark = false, style }) {
  return <SkeletonBar width={size} height={size} radius="50%" dark={dark} style={style} />;
}

/** A card-sized area: a photo, a control strip, a whole button. */
export function SkeletonBlock({ width = '100%', height = 64, radius = 'var(--r-md)', dark = false, style }) {
  return <SkeletonBar width={width} height={height} radius={radius} dark={dark} style={style} />;
}

/** A list row: an optional thumbnail, its lines of text, optional pills at the end. */
export function SkeletonRow({
  thumb = 44,
  round = false,
  thumbRadius = 'var(--r-sm)',
  lines = ['60%', '40%'],
  trailing = [],
  bare = false,
  divider = false,
  padding = bare ? '10px 8px' : '12px',
  gap = 12,
  radius = 'var(--r-md)',
  marginBottom = bare ? 4 : 10,
  dark = false,
  style,
}) {
  return (
    <div
      aria-hidden="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: px(gap),
        padding,
        marginBottom: px(marginBottom),
        borderRadius: px(radius),
        boxSizing: 'border-box',
        ...(bare ? null : { border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)' }),
        ...(divider ? { borderBottom: '1px solid var(--border-light)' } : null),
        ...style,
      }}
    >
      {thumb ? <SkeletonBar width={thumb} height={thumb} radius={round ? '50%' : thumbRadius} dark={dark} /> : null}
      <div style={{ flex: 1, minWidth: 0 }}>
        {lines.map((width, i) => (
          <SkeletonBar key={i} width={width} height={i === 0 ? 14 : 11} dark={dark} style={i === 0 ? null : { marginTop: '7px' }} />
        ))}
      </div>
      {trailing.map((t, i) => (
        <SkeletonBar key={i} width={t.width} height={t.height ?? 28} radius={t.radius ?? 'var(--r-pill)'} dark={dark} />
      ))}
    </div>
  );
}

/** The spoken half of a skeleton. */
export function SkeletonStatus({ label = 'Loading', children, style }) {
  return (
    <>
      <span className="sr-only" role="status">{label}</span>
      <div aria-busy="true" style={style}>{children}</div>
    </>
  );
}

/**
 * One plan card on the Nest's Coming up list (components/nest/NestComingUp.js), or with
 * `past` one row of Past flocks (screens/PastFlocksScreen.js).
 */
export function FlockCardSkeleton({ past = false }) {
  if (!past) {
    return (
      <div aria-hidden="true" style={{ padding: '14px 16px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-card-solid)', overflow: 'hidden', boxSizing: 'border-box' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
          {/* The name, a --t-title line in the display face. */}
          <SkeletonBar width="55%" height={19} radius="var(--r-xs)" style={{ margin: '2px 0' }} />
          <SkeletonBar width={72} height={24} radius="var(--r-pill)" />
        </div>
        {/* When and where, a --t-label line. */}
        <SkeletonBar width="50%" height={13} style={{ margin: '6px 0 0' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '14px' }}>
          <div style={{ display: 'flex', flexShrink: 0 }}>
            {[0, 1, 2].map((j) => (
              <SkeletonCircle key={j} size={28} style={{ boxShadow: '0 0 0 2px var(--bg-card-solid)', marginLeft: j > 0 ? '-8px' : 0 }} />
            ))}
          </div>
          <SkeletonBar width={52} height={13} />
        </div>
      </div>
    );
  }
  return (
    <div aria-hidden="true" style={{ padding: '14px 16px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', boxShadow: 'var(--card-shadow-sm)', overflow: 'hidden', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', marginBottom: '8px' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {/* The name, a --t-title line (19px on 1.2). */}
          <SkeletonBar width="55%" height={18} radius="var(--r-xs)" style={{ margin: '2px 0 3px' }} />
          {/* The venue, a --t-meta line 3px under it. */}
          <SkeletonBar width="40%" height={12} style={{ margin: '5px 0 2px' }} />
        </div>
        <SkeletonBar width={84} height={20} radius="var(--r-pill)" />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
          <div style={{ display: 'flex', flexShrink: 0 }}>
            {[0, 1, 2].map((j) => (
              <SkeletonCircle key={j} size={24} style={{ border: '2px solid var(--bg-card-solid)', marginLeft: j > 0 ? '-6px' : 0 }} />
            ))}
          </div>
          <SkeletonBar width={52} height={20} radius="var(--r-pill)" />
        </div>
        <SkeletonBar width={92} height={32} radius="var(--r-sm)" />
      </div>
    </div>
  );
}

/** In dark mode the tone is the one the hero already stepped up from. */
const NEST_HERO_SKELETON = { background: 'var(--nest-hero-skel)' };

function NestRowSkeleton({ first }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minHeight: '60px', padding: '0 14px 0 16px', boxSizing: 'border-box', boxShadow: first ? 'none' : 'inset 46px 1px 0 var(--bg-card-solid), inset 0 1px 0 var(--divider)' }}>
      <SkeletonBar width={18} height={18} radius="var(--r-xs)" />
      <div style={{ flex: 1, minWidth: 0 }}>
        <SkeletonBar width="62%" height={15} />
        <SkeletonBar width="38%" height={12} style={{ marginTop: '6px' }} />
      </div>
    </div>
  );
}

export function NestHeroSkeleton({ label = 'Loading your flocks' }) {
  return (
    <SkeletonStatus label={label} style={{ marginBottom: '28px' }}>
      <SkeletonBlock height={196} radius="var(--r-lg)" style={NEST_HERO_SKELETON} />
      <div aria-hidden="true" style={{ marginTop: '8px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
        <NestRowSkeleton first />
        <NestRowSkeleton />
      </div>
    </SkeletonStatus>
  );
}

/** Flock cards in their list's own column, 10px apart, under one status. */
export function FlockListSkeleton({ count = 3, past = false, label }) {
  return (
    <SkeletonStatus label={label} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {Array.from({ length: count }, (_, i) => <FlockCardSkeleton key={i} past={past} />)}
    </SkeletonStatus>
  );
}

/**
 * The plan screen's Going row (screens/FlockDetail.js, the roster map): a 44px face over
 * a first name, 54px wide and 12px apart.
 */
export function RosterSkeleton({ count = 4, label = 'Loading who is going' }) {
  return (
    <SkeletonStatus label={label} style={{ display: 'flex', gap: '12px', paddingBottom: '4px', overflow: 'hidden' }}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '5px', minWidth: '54px', flexShrink: 0 }}>
          <SkeletonCircle size={44} />
          <SkeletonBar width={36} height={10} radius={3} style={{ margin: '3px 0' }} />
        </div>
      ))}
    </SkeletonStatus>
  );
}

export function EventCardSkeleton() {
  return (
    <div aria-hidden="true" style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', border: '1px solid var(--border-default)', marginBottom: '10px', overflow: 'hidden', boxShadow: '0 2px 10px rgba(0,0,0,0.04)' }}>
      <SkeletonBlock height={132} radius={0} />
      <div style={{ padding: '12px 14px' }}>
        <SkeletonBar width="70%" height={18} radius="var(--r-xs)" style={{ margin: '3px 0 7px' }} />
        <SkeletonBar width="45%" height={12} style={{ margin: '2px 0 8px' }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <SkeletonBar width={64} height={14} />
          <SkeletonBar width={56} height={18} radius="var(--r-sm)" />
          <SkeletonBar width={44} height={14} />
        </div>
        <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
          <SkeletonBar width="auto" height={34} radius="var(--r-sm)" style={{ flexGrow: 1 }} />
          <SkeletonBar width={84} height={34} radius="var(--r-sm)" />
        </div>
      </div>
    </div>
  );
}

// The app's own answer to "is this a phone" (App.js isFullBleedNow): inside the native
// shell, or a window no wider than one.
const phoneSized = () => {
  try {
    if (isNativeShell()) return true;
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 500px)').matches;
  } catch {
    return true;
  }
};

const themeIsDark = () => {
  try { return document.documentElement.getAttribute('data-theme') === 'dark'; } catch { return false; }
};

/** WHERE a cold start's first screen sits, for NestSkeleton and VenueBootSkeleton. */
function BootFrame({ mark, label, top, children }) {
  const fullBleed = phoneSized();
  const named = { [`data-${mark}-skeleton`]: fullBleed ? 'phone' : 'frame' };
  if (fullBleed) {
    return (
      <div {...named} style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', backgroundColor: 'var(--bg-primary)' }}>
        <p className="sr-only" role="status">{label}</p>
        {/* The screen's column, one level down so it can carry aria-busy
            without the line: it fills the root as the screen's parts did. */}
        <div aria-busy="true" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <div style={{ height: 'var(--safe-top)', backgroundColor: top, flexShrink: 0 }} />
          {children}
        </div>
      </div>
    );
  }
  return (
    <div {...named} style={{ position: 'fixed', inset: 0, overflow: 'auto', backgroundColor: '#1a1a2e', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'calc(20px + var(--notice-h, 0px)) 20px 20px', boxSizing: 'border-box' }}>
      <p className="sr-only" role="status">{label}</p>
      {/* The window less the padding, as App.js sizes its frame (makeStyles,
          phoneContainer), so the frame fits and does not move when the app arrives. */}
      <div aria-busy="true" style={{
        width: '375px',
        maxWidth: '375px',
        height: 'calc(100vh - 40px - var(--notice-h, 0px))',
        maxHeight: '812px',
        margin: '0 auto',
        boxSizing: 'border-box',
        flexShrink: 0,
        borderRadius: 'var(--r-frame)',
        border: '6px solid #1e293b',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--bg-card-solid)',
        boxShadow: themeIsDark()
          ? '0 25px 80px -12px rgba(0,0,0,0.7), 0 10px 30px rgba(0,0,0,0.4)'
          : '0 25px 80px -12px rgba(0, 0, 0, 0.4), 0 10px 30px rgba(13,40,71,0.10), inset 0 1px 0 rgba(255,255,255,0.1)',
      }}>
        <div style={{ height: '28px', backgroundColor: '#1e293b', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <div style={{ width: '120px', height: '24px', backgroundColor: 'black', borderRadius: 'var(--r-pill)' }} />
        </div>
        {children}
      </div>
    </div>
  );
}

export function NestSkeleton({ label = 'Loading Flock.' }) {
  return (
    <BootFrame mark="nest" label={label} top="var(--bg-primary)">
      <div aria-hidden="true" style={{ flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', backgroundColor: 'var(--bg-primary)', padding: '0 16px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', padding: '14px 0 18px', flexShrink: 0 }}>
          <div>
            {/* The day line at --t-label, then the title at --t-title. */}
            <SkeletonBar width={104} height={13} style={{ margin: '2px 0' }} />
            <SkeletonBar width={128} height={19} radius="var(--r-xs)" style={{ marginTop: '6px' }} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <SkeletonBar width={92} height={13} />
            <SkeletonCircle size={36} />
          </div>
        </div>
        <SkeletonBlock height={196} radius="var(--r-lg)" style={NEST_HERO_SKELETON} />
        <div style={{ marginTop: '8px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', overflow: 'hidden' }}>
          <NestRowSkeleton first />
          <NestRowSkeleton />
        </div>
        <SkeletonBar width={84} height={15} style={{ margin: '28px 0 10px' }} />
        <FlockCardSkeleton />
      </div>
      {/* The tab bar: styles.bottomNav's padding and inset, and each tab's
          24px icon over its label, with no dot under it (App.js BottomNav). */}
      <div aria-hidden="true" style={{ display: 'flex', justifyContent: 'space-around', padding: '10px 8px calc(12px + var(--safe-bottom))', backgroundColor: 'var(--bg-nav)', borderTop: 'var(--nav-border)', boxShadow: 'var(--nav-shadow)', flexShrink: 0 }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '8px 14px' }}>
            <SkeletonBar width={24} height={24} radius="var(--r-xs)" />
            <SkeletonBar width={30} height={9} radius={3} style={{ margin: '6px 0 0' }} />
          </div>
        ))}
      </div>
    </BootFrame>
  );
}

// The navy the venue dashboard's header paints, per theme: colorsLight.navyBg and
// colorsDark.navyBg in App.js (skeletonScreens.test.js holds the copies together).
const HEADER_NAVY = { light: '#1e293b', dark: '#1e3a5c' };
const headerNavy = () => (themeIsDark() ? HEADER_NAVY.dark : HEADER_NAVY.light);

/** No numbers, because it has none. */
function VenueDashboardShapes({ navyBg }) {
  return (
    <>
      <div aria-hidden="true" style={{ padding: '16px', background: navyBg, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(255,255,255,0.2)' }} />
          <div style={{ width: '96px', height: '24px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(255,255,255,0.2)' }} />
        </div>
        <div style={{ marginTop: '12px', display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{ width: '48px', height: '48px', borderRadius: 'var(--r-md)', backgroundColor: 'rgba(255,255,255,0.2)', flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ width: '60%', height: '16px', borderRadius: '4px', backgroundColor: 'rgba(255,255,255,0.2)', marginBottom: '8px' }} />
            <div style={{ width: '40%', height: '11px', borderRadius: '4px', backgroundColor: 'rgba(255,255,255,0.14)' }} />
          </div>
        </div>
      </div>
      <div aria-hidden="true" style={{ display: 'flex', gap: '8px', padding: '10px 16px', flexShrink: 0, borderBottom: '1px solid var(--border-default)' }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="skeleton" style={{ flex: 1, height: '28px', borderRadius: 'var(--r-sm)' }} />
        ))}
      </div>
      <div aria-hidden="true" style={{ flex: 1, minWidth: 0, overflow: 'hidden', padding: '16px' }}>
        {[0, 1, 2].map((i) => (
          <div key={i} className="skeleton" style={{ width: '100%', height: '104px', borderRadius: 'var(--r-lg)', marginBottom: '12px' }} />
        ))}
      </div>
    </>
  );
}

/** `colors` is the app's live palette, so the header follows the theme. */
export function VenueDashboardSkeleton({ colors, label = 'Loading your dashboard.' }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
      <p className="sr-only" role="status">{label}</p>
      <div aria-busy="true" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <VenueDashboardShapes navyBg={(colors && colors.navyBg) || headerNavy()} />
      </div>
    </div>
  );
}

/**
 * In BootFrame like NestSkeleton, with the safe-top strip in the header's navy, as the
 * app paints it over the dashboard.
 */
export function VenueBootSkeleton({ label = 'Loading your dashboard.' }) {
  const navyBg = headerNavy();
  return (
    <BootFrame mark="venue" label={label} top={navyBg}>
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', backgroundColor: 'var(--bg-primary)' }}>
        <VenueDashboardShapes navyBg={navyBg} />
      </div>
    </BootFrame>
  );
}

/** No shapes, because none would be honest. */
export function BootGround({ label = 'Loading Flock.' }) {
  const fullBleed = phoneSized();
  return (
    <div data-boot-ground={fullBleed ? 'phone' : 'frame'} style={{ position: 'fixed', inset: 0, backgroundColor: fullBleed ? 'var(--bg-primary)' : '#1a1a2e' }}>
      <p className="sr-only" role="status">{label}</p>
    </div>
  );
}

/** /checkin/<id> NfcCheckinView, #0f172a edge to edge. */
export function SessionBootSkeleton({ pathname = '', search = '', savedMode = null }) {
  if (/^\/checkin\/[^/?#]+/.test(pathname)) {
    return (
      <div style={{ position: 'fixed', inset: 0, backgroundColor: '#0f172a' }}>
        <p className="sr-only" role="status">Loading Flock.</p>
      </div>
    );
  }
  let adminLink = false;
  try { adminLink = new URLSearchParams(search).get('admin') === 'true'; } catch { adminLink = false; }
  if (adminLink) return <BootGround label="Loading Flock." />;
  if (savedMode === 'venue') return <VenueBootSkeleton />;
  return <NestSkeleton label="Loading Flock." />;
}
