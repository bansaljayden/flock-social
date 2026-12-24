// Birdie's chat: the panel and the full-screen view.
import { liftNestField, dropNestField } from '../../lib/nestKeyboard';
import React, { useEffect, useRef } from 'react';
import Icons from '../ui/Icons';
import BirdieBird, { BirdieStill, WARM_BIRD } from '../ui/BirdieBird';
import { BASE_URL } from '../../services/api';
import { onVenuePhotoError } from '../../lib/venuePhoto';
import { GoogleMapsMark } from '../ui/GoogleCredit';
import { birdieBackText } from '../../lib/meterResets';
import { venuesByMention } from '../../lib/birdieCardOrder';
import { landingTop, awayFromEnd } from '../../lib/threadLanding';
// A venue's deal on its card, the line a vote option draws too.
import VenueDealLine from '../venue/VenueDealLine';
import { eventWhenLine } from '../../lib/venueEvents';
import { nightIcon } from '../../lib/nightsNear';
// How busy a place usually is on the later day an answer is about.
import UsualNightStrip from '../venue/UsualNightStrip';
// What the card's open pill says: right now, later today, or that day.
import { cardOpenPill } from '../../lib/cardOpenPill';
import { isLaterDay } from '../../lib/usualNight';
import { venueCardFor } from '../../lib/planAsDm';
import { initialOf } from '../../lib/initialOf';
import { voteClosedIn } from '../../lib/voteClosed';

// The consent question's two answers, drawn the same: neither is the filled one (the
// consent block, below, says why).
const consentChoice = {
  flex: 1,
  minHeight: '44px',
  padding: '10px',
  borderRadius: 'var(--r-sm)',
  border: 'none',
  background: 'var(--bg-tertiary)',
  color: 'var(--text-primary)',
  fontSize: 'var(--t-meta)',
  fontWeight: '600',
};

// When today's free messages come back, in the reader's own clock
// (lib/meterResets.js, shared with the Pro sheet so the two never disagree).
function chirpsBackText(aiResetsAt) {
  return birdieBackText(aiResetsAt);
}

// The thread's own top padding: an answer that lands at the top keeps the gap
// the first message has.
const THREAD_TOP_GAP_PX = 12;

// Read off the laid-out rows, so the answer's venue cards count toward its height.
function answerTopOf(box, last, index) {
  if (!last || last.role === 'user') return null;
  return landingTop(box, box.querySelector(`[data-birdie-turn="${index}"]`), THREAD_TOP_GAP_PX);
}

function glideTo(box, top) {
  let still = false;
  try { still = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { still = false; }
  if (typeof box.scrollTo === 'function') box.scrollTo({ top, behavior: still ? 'auto' : 'smooth' });
  else box.scrollTop = top;
}

export default function BirdiePanel({
  AI_CHAT_MAX_MESSAGES,
  AI_CHAT_MAX_MESSAGE_CHARS,
  DialogBehavior,
  aiChatEndRef,
  aiInputHasTextRef,
  aiInputRef,
  aiInputValueRef,
  aiMemoryCut,
  aiMessages,
  aiMsgCountRef,
  aiRemaining,
  aiResetsAt,
  aiShareVenue,
  aiSuggestedQuestions,
  aiTyping,
  answerBirdieConsent,
  birdieActionBusy,
  birdieConsentBusy,
  birdieConsentError,
  birdieConsented,
  birdieCorner,
  canSendAi,
  closeAiChat,
  colors,
  confirmBirdieDraft,
  confirmBirdieVoteStage,
  directMessages,
  dmBlocked,
  dmNotConnected,
  entitlements,
  fabDockBottom,
  fillAiInput,
  flocks,
  formatEventTime,
  getPageScroller,
  isAiFullscreen,
  isAiPanel,
  isDark,
  isPro,
  loadTrustedContacts,
  memberCountLabel,
  openExternal,
  openVenueDetail,
  outOfChirps,
  presentation,
  sendAiMessage,
  setAiInputHasText,
  setAiShareVenue,
  setCurrentScreen,
  setCurrentTab,
  setPaywallTrigger,
  setProfileScreen,
  setSelectedDmId,
  setSelectedFlockId,
  setSelectedVenueForCreate,
  startNewAiChat,
  toggleAiFullscreen,
  transmitDm,
  transmitFlockMessage,
}) {
  // Inline is a section of the Nest's page, not a sheet over it.
  const isInline = presentation === 'inline';
  // How wide a venue card may run.
  const venueCardMax = isInline ? 'none' : '280px';
  // And in the page they are flat, the Nest's own card: no border, no shadow, its 12px
  // radius.
  const venueCardSurface = isInline ? { borderRadius: 'var(--r-md)', border: 'none', boxShadow: 'none' } : null;
  // Inline shows the latest exchange: the reader's last question and what
  // came after it. Older turns are a tap away in the full screen.
  let inlineFrom = 0;
  for (let k = aiMessages.length - 1; k >= 0; k -= 1) {
    if (aiMessages[k].role === 'user') { inlineFrom = k; break; }
  }
  const threadRef = useRef(null);
  const readerAwayRef = useRef(false);
  const threadAutoTopRef = useRef(null);
  const threadModeRef = useRef(null);
  const consentRef = useRef(null);
  const consentAnswersRef = useRef(null);
  useEffect(() => {
    if (!isInline || birdieConsented) return;
    const el = consentRef.current;
    if (!el || typeof document === 'undefined') return;
    const active = document.activeElement;
    if (!active || active === document.body || active.isConnected === false) el.focus({ preventScroll: true });
    // The question is taller than the field it replaces, and its answers opened under the page's edge.
    const box = getPageScroller ? getPageScroller() : null;
    if (!box || !consentAnswersRef.current) return;
    const under = consentAnswersRef.current.getBoundingClientRect().bottom + 24 - box.getBoundingClientRect().bottom;
    if (under > 0) glideTo(box, box.scrollTop + under);
  }, [isInline, birdieConsented]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus the input only when there is already a conversation to continue.
  useEffect(() => {
    if (!isInline && aiMessages.length > 0
        && aiInputRef.current) {
      setTimeout(() => aiInputRef.current?.focus(), 200);
    }
  }, [isAiPanel, isAiFullscreen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Now: your own question pins to the end, with Birdie's typing dots under it.
  useEffect(() => {
    if (!isInline) return;
    const seen = aiMsgCountRef.current;
    const count = aiMessages.length;
    aiMsgCountRef.current = count;
    const last = count > 0 ? aiMessages[count - 1] : null;
    if (!(count > seen && last?.role === 'user')) return;
    requestAnimationFrame(() => {
      const box = getPageScroller ? getPageScroller() : null;
      const turn = box && box.querySelector(`[data-birdie-turn="${count - 1}"]`);
      if (!box || !turn) return;
      const boxTop = box.getBoundingClientRect().top;
      let top = box.scrollTop + (turn.getBoundingClientRect().top - boxTop) - 12;
      const keep = box.querySelector('[data-nest-keep]');
      if (keep) top = Math.min(top, box.scrollTop + (keep.getBoundingClientRect().top - boxTop) - 12);
      glideTo(box, Math.max(0, top));
    });
  }, [aiMessages, isInline]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isInline || !aiChatEndRef.current) return;
    const seen = aiMsgCountRef.current;
    const count = aiMessages.length;
    aiMsgCountRef.current = count;
    const mode = isAiFullscreen ? 'fullscreen' : 'panel';
    const reopened = threadModeRef.current !== mode;
    threadModeRef.current = mode;
    const last = count > 0 ? aiMessages[count - 1] : null;
    const asked = count > seen && last?.role === 'user';
    const answered = count > seen && !!last && last.role !== 'user';
    if (asked) readerAwayRef.current = false;
    if (!asked && !answered && !reopened && !aiTyping && count >= seen) return;
    requestAnimationFrame(() => {
      const box = threadRef.current;
      const end = aiChatEndRef.current;
      if (!box || !end) return;
      if (!asked && readerAwayRef.current) return;
      const top = asked || aiTyping ? null : answerTopOf(box, last, count - 1);
      if (top != null) {
        threadAutoTopRef.current = top;
        box.scrollTop = top;
      } else {
        threadAutoTopRef.current = null;
        end.scrollIntoView({ behavior: 'auto' });
      }
    });
  }, [aiMessages, aiTyping, isAiPanel, isAiFullscreen, isInline, aiChatEndRef, aiMsgCountRef]);

  // The reader's own scrolling: away from the end on purpose, or back at it.
  const onThreadScroll = (e) => {
    const box = e.currentTarget;
    const auto = threadAutoTopRef.current;
    if (auto != null && Math.abs(box.scrollTop - auto) <= 2) return;
    threadAutoTopRef.current = null;
    readerAwayRef.current = awayFromEnd(box);
  };

  return (
      <div data-birdie-inline={isInline ? '' : undefined} onClick={isInline ? undefined : (e) => { if (e.target === e.currentTarget) closeAiChat(); }} style={isInline ? undefined : {
        /* The panel keeps pointerEvents 'none' on the backdrop so the screen underneath
           is still usable while it is open. */
        position: 'absolute',
        inset: 0,
        backgroundColor: isAiFullscreen ? 'rgba(0,0,0,0.8)' : 'transparent',
        display: 'flex',
        alignItems: isAiFullscreen ? 'flex-end' : 'flex-end',
        justifyContent: isAiPanel ? 'flex-start' : 'stretch',
        zIndex: 50,
        pointerEvents: isAiPanel ? 'none' : 'auto',
        /* The same curve as `.kb-lift`, written out because this element has its own
           transition. */
        paddingBottom: isAiFullscreen ? 'var(--kb-inset, 0px)' : undefined,
        transition: 'background-color 0.3s ease, padding-bottom 250ms cubic-bezier(0.38, 0.7, 0.125, 1)',
      }}>
        <div style={isInline ? undefined : {
          backgroundColor: 'var(--bg-card-solid)',
          borderRadius: isAiFullscreen ? 'var(--r-xl) var(--r-xl) 0 0' : 'var(--r-xl)',
          width: isAiFullscreen ? '100%' : 'calc(100% - 24px)',
          maxWidth: isAiPanel ? '360px' : '100%',
          height: isAiFullscreen ? '85%' : '55%',
          /* The docked panel is absolutely positioned, which a backdrop's padding cannot
             move, so it takes the keyboard directly. */
          minHeight: isAiPanel ? 'min(380px, calc(100% - var(--kb-height, 0px) - 72px))' : undefined,
          maxHeight: isAiPanel ? 'min(520px, calc(100% - var(--kb-height, 0px) - 72px))' : undefined,
          display: 'flex',
          flexDirection: 'column',
          position: isAiPanel ? 'absolute' : 'relative',
          bottom: isAiPanel ? (birdieCorner.startsWith('bottom') ? `max(${fabDockBottom}, calc(var(--kb-height, 0px) + 12px))` : undefined) : 0,
          top: isAiPanel ? (birdieCorner.startsWith('top') ? '60px' : undefined) : undefined,
          left: isAiPanel ? (birdieCorner.includes('left') ? '12px' : undefined) : undefined,
          right: isAiPanel ? (birdieCorner.includes('right') ? '12px' : undefined) : undefined,
          boxShadow: isAiPanel ? '0 12px 48px rgba(0,0,0,0.25), 0 4px 16px rgba(0,0,0,0.12)' : 'none',
          border: isAiPanel ? '1px solid var(--border-subtle)' : 'none',
          pointerEvents: 'auto',
          /* Size and place only, on the keyboard's own curve (.kb-lift in index.css), so
             the docked panel rides the keys and a switch to full screen moves with them. */
          transition: 'width 0.25s cubic-bezier(0.38, 0.7, 0.125, 1), height 0.25s cubic-bezier(0.38, 0.7, 0.125, 1), border-radius 0.25s cubic-bezier(0.38, 0.7, 0.125, 1), bottom 0.25s cubic-bezier(0.38, 0.7, 0.125, 1)',
          animation: 'birdieExpand 0.25s var(--ease-out)',
          overflow: 'hidden',
        }}>
          {!isInline && <DialogBehavior modal={isAiFullscreen} onClose={closeAiChat} label="Birdie" />}
          {/* Header, on the card's own surface with a hairline under it. The controls are painted
              at 32px, 8px apart, so their 44px hit boxes (.hit44) do not overlap. Not drawn inline,
              where the Nest's section carries its own heading. */}
          {!isInline && (
          <div style={{ padding: isAiPanel ? '10px 12px' : '12px', borderBottom: '1px solid var(--divider)', background: 'var(--bg-card-solid)', borderRadius: isAiFullscreen ? 'var(--r-xl) var(--r-xl) 0 0' : 'var(--r-xl) var(--r-xl) 0 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexShrink: 0 }}>
            {/* minWidth 0 and a one-line subtitle. The header gained a third
                button, and without these the title block refuses to shrink: at
                320px the tagline wrapped to three lines and pushed the header
                down into a panel that is only 55% of the screen tall. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
              {/* No green "online" dot: Birdie is software, always there, and
                  a presence light is a person's cue. */}
              <div style={{ width: isAiPanel ? '34px' : '40px', height: isAiPanel ? '34px' : '40px', borderRadius: '50%', background: isDark ? '#162046' : '#e8eaf0', overflow: 'hidden', flexShrink: 0 }}>
                <img src={isDark ? "/birdie-avatar.png" : "/birdie-avatar-light.png"} alt="Birdie" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              </div>
              <div style={{ minWidth: 0 }}>
                <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.01em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: 0, lineHeight: 1.2 }}>Birdie</h2>
                <p style={{ fontSize: 'var(--t-label)', fontWeight: '500', color: 'var(--text-secondary)', margin: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>AI help with places and plans</p>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
              {aiMessages.length > 0 && (
                <button
                  className="hit44"
                  aria-label="Start a new chat"
                  title="New chat"
                  onClick={startNewAiChat}
                  disabled={aiTyping}
                  style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-inset)', border: 'none', color: 'var(--text-primary)', cursor: aiTyping ? 'default' : 'pointer', opacity: aiTyping ? 0.45 : 1, display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'opacity 0.2s ease' }}
                >
                  {Icons.plus('var(--text-primary)', 14)}
                </button>
              )}
              {/* Expand/Collapse toggle */}
              <button aria-label="Toggle full screen" className="hit44" onClick={toggleAiFullscreen} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-inset)', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {(isAiFullscreen ? Icons.minimize : Icons.maximize)('currentColor', 14)}
              </button>
              {/* Close */}
              <button aria-label="Close" className="hit44" onClick={closeAiChat} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-inset)', border: 'none', color: 'var(--text-primary)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x('var(--text-primary)', 14)}</button>
            </div>
          </div>
          )}

          {/* Asked once, before the first message. App Store Guideline 5.1.2(i): personal data goes
              to a third-party AI only with the person's permission. It names the provider and every
              kind of data a turn can carry, as the privacy policy does, and nothing reaches Gemini
              until Allow has landed on the server. The thread, the chips and the box are not
              mounted while it shows (the words typed wait in aiInputValueRef). Not now closes
              Birdie, and the question comes back the next time. */}
          {!birdieConsented ? (
            <div className={isInline ? undefined : 'birdie-bg'} style={isInline ? { backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '16px' } : { flex: 1, minHeight: 0, padding: '12px', display: 'flex', flexDirection: 'column', position: 'relative' }}>
              {/* The sheets keep their centred card. In them the words scroll and the two answers
                  stay on screen. */}
              <div ref={consentRef} tabIndex={-1} role="group" aria-labelledby="birdie-consent-title" style={{ position: 'relative', zIndex: 2, display: 'flex', flexDirection: 'column', alignItems: isInline ? 'flex-start' : 'center', gap: '10px', maxWidth: isInline ? 'none' : '320px', minHeight: 0, margin: '0 auto', padding: '4px 4px 8px', textAlign: isInline ? 'left' : 'center', outline: 'none' }}>
                <div data-birdie-consent-words="" style={isInline ? { display: 'contents' } : { flex: '0 1 auto', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
                <BirdieStill size={isAiPanel || isInline ? 64 : 96} eager />
                <p id="birdie-consent-title" style={{ fontSize: isAiPanel ? 'var(--t-label)' : 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)', margin: 0 }}>Before Birdie answers</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>Birdie runs on Google's Gemini. To answer you, it sends Google your messages to Birdie, your first name, your age range if your account has one, your time zone with the date and time it is there, and what you have open in Flock. If location is on, your area goes too, rounded to about a kilometer. If you ask about your plans or friends, your plans and your friends' names go as well.</p>
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>Your email, your exact location and your chats with friends are not sent. Answers are generated and can be wrong. You can turn this off later in You, under Safety and privacy.</p>
                <button type="button" className="hit44" onClick={() => openExternal('https://www.flockcorp.com/privacy#ai')} style={{ background: 'none', border: 'none', padding: isInline ? '2px 0' : '2px 4px', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', textDecoration: 'underline', cursor: 'pointer' }}>What Birdie sends, in full</button>
                </div>
                {birdieConsentError && (
                  <p role="alert" style={{ fontSize: 'var(--t-meta)', color: 'var(--accent-red-text)', fontWeight: '600', margin: 0, lineHeight: 1.4 }}>{birdieConsentError}</p>
                )}
                <div ref={consentAnswersRef} style={{ display: 'flex', gap: '8px', width: '100%', flexShrink: 0 }}>
                  <button type="button" className="hit44" onClick={closeAiChat} disabled={birdieConsentBusy} style={{ ...consentChoice, cursor: birdieConsentBusy ? 'default' : 'pointer' }}>Not now</button>
                  <button type="button" className="hit44" onClick={() => answerBirdieConsent(true)} disabled={birdieConsentBusy} style={{ ...consentChoice, cursor: birdieConsentBusy ? 'wait' : 'pointer', opacity: birdieConsentBusy ? 0.6 : 1 }}>{birdieConsentBusy ? 'Saving…' : 'Allow'}</button>
                </div>
              </div>
            </div>
          ) : (<>
          {/* Messages */}
          <div ref={threadRef} onScroll={isInline ? undefined : onThreadScroll} data-birdie-thread="" className={isInline ? undefined : 'birdie-bg'} style={isInline ? undefined : { flex: 1, padding: '12px', overflowY: 'auto', position: 'relative' }}>
            {/* Inline, older turns are one tap away in the full screen. */}
            {isInline && inlineFrom > 0 && (
              <button type="button" onClick={toggleAiFullscreen} style={{ display: 'block', minHeight: '44px', padding: 0, margin: '-8px 0 4px', border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>
                Earlier in this chat ({inlineFrom})
              </button>
            )}
            {/* Once the chat starts he steps aside: a whisper behind the
                thread rather than a second thing to read. */}
            {!isInline && aiMessages.length > 0 && (
              <div style={{ position: 'absolute', inset: 0, zIndex: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: isDark ? 0.12 : 0.07, pointerEvents: 'none' }}>
                <BirdieBird size={isAiPanel ? 148 : 200} />
              </div>
            )}

            {/* Empty state: Birdie, then the greeting, then the chips — one stack in
                normal flow so nothing overlaps him. */}
            {!isInline && aiMessages.length === 0 && (
              <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '10px', padding: '0 16px 12px', pointerEvents: 'none', zIndex: 1 }}>
                <BirdieBird size={isAiPanel ? 120 : 168} style={{ marginBottom: '2px' }} />
                <p style={{ fontSize: isAiPanel ? 'var(--t-label)' : 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)', margin: 0, textAlign: 'center' }}>Hi, I'm Birdie.</p>
                {/* This is the one screen a first-time user reads before typing, so it
                    says it here, in the same words as the Terms so the two cannot drift. */}
                <p style={{ fontSize: isAiPanel ? 'var(--t-micro)' : 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, textAlign: 'center', maxWidth: '280px', lineHeight: 1.5 }}>Ask where to go and how busy it gets. Birdie is an assistant built on Google's Gemini. Its answers are generated and can be wrong.</p>
                {/* No chips while the day's messages are spent: each one sends,
                    and a send that cannot go through is a dead button. */}
                {!outOfChirps && (
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center', pointerEvents: 'auto' }}>
                  {aiSuggestedQuestions.slice(0, isAiPanel ? 2 : 4).map((q, i) => (
                    <button className="hit44" key={i} onClick={() => fillAiInput(q.text, { send: true })} style={{ padding: '7px 12px', borderRadius: 'var(--r-lg)', border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: 'var(--t-meta)', color: colors.navy, fontWeight: '600', display: 'flex', alignItems: 'center', gap: '5px' }}>
                      {q.icon(colors.navy, 12)}
                      {q.text}
                    </button>
                  ))}
                </div>
                )}
              </div>
            )}

            {aiMessages.map((msg, i) => (isInline && i < inlineFrom ? null : (
              <React.Fragment key={i}>
              {/* The server takes the last 24 messages and this client sends exactly
                  that, so past 24 the oldest of the thread stop being read. */}
              {/* aiMemoryCutIndex marks the oldest message that survives the NEXT send,
                  so at exactly 24 messages the line appears while all 24 are still being
                  read. */}
              {aiMemoryCut > 0 && i === aiMemoryCut && (
                <div style={{ position: 'relative', zIndex: 2, margin: '2px 0 12px', paddingTop: '8px', borderTop: '1px solid var(--divider)' }}>
                  <p style={{ margin: 0, fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', textAlign: 'center', lineHeight: 1.45 }}>
                    Birdie reads the last {AI_CHAT_MAX_MESSAGES} messages. Everything above this line drops out of view on your next question.
                  </p>
                </div>
              )}
              <div data-birdie-turn={i} style={{ display: 'flex', gap: isInline ? '6px' : '8px', marginBottom: isInline ? '14px' : '12px', flexDirection: msg.role === 'user' ? 'row-reverse' : (isInline ? 'column' : 'row'), position: 'relative', zIndex: 2 }}>
                {isInline && msg.role !== 'user' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <img src={isDark ? "/birdie-avatar.png" : "/birdie-avatar-light.png"} alt="" style={{ width: '22px', height: '22px', borderRadius: 'var(--r-pill)', objectFit: 'cover', background: isDark ? '#162046' : '#e8eaf0' }} />
                    <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)' }}>Birdie</span>
                  </div>
                )}
                {!isInline && (
                <div style={{ width: '30px', height: '30px', borderRadius: 'var(--r-pill)', background: msg.role === 'user' ? colors.navyBg : isDark ? '#162046' : '#e8eaf0', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, boxShadow: '0 2px 8px rgba(0,0,0,0.1)', overflow: 'hidden', border: msg.role === 'user' ? 'none' : '1.5px solid rgba(45,90,135,0.4)' }}>
                  {msg.role === 'user' ? Icons.user('white', 14) : <img src={isDark ? "/birdie-avatar.png" : "/birdie-avatar-light.png"} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                </div>
                )}
                <div style={{ maxWidth: isInline ? (msg.role === 'user' ? '85%' : '100%') : '78%' }}>
                  <div className="selectable" style={isInline ? (msg.role === 'user'
                    ? { borderRadius: 'var(--r-lg) var(--r-lg) 4px var(--r-lg)', padding: '10px 14px', fontSize: 'var(--t-body)', lineHeight: '22px', backgroundColor: isDark ? '#1e3a5c' : '#1e293b', color: isDark ? '#f1ede0' : '#ffffff', whiteSpace: 'pre-wrap' }
                    : { fontSize: 'var(--t-body)', fontWeight: '400', lineHeight: '22px', color: 'var(--text-primary)', whiteSpace: 'pre-wrap' })
                    : { borderRadius: 'var(--r-lg)', padding: '10px 12px', fontSize: 'var(--t-label)', backgroundColor: msg.role === 'user' ? colors.navyBg : 'var(--bg-tertiary)', color: msg.role === 'user' ? 'white' : colors.navy, borderTopRightRadius: msg.role === 'user' ? '4px' : '16px', borderTopLeftRadius: msg.role === 'user' ? '16px' : '4px', whiteSpace: 'pre-wrap' }}>
                    {msg.text}
                  </div>
                  {isInline && msg.role !== 'user' && i === aiMessages.length - 1 && (
                    <p data-birdie-disclosure-inline="" style={{ margin: '6px 0 0', fontSize: 'var(--t-label)', fontWeight: '500', color: 'var(--text-secondary)' }}>Answers are generated and can be wrong.</p>
                  )}
                  {/* Venue Cards from AI */}
                  {/* Navigation button from AI */}
                  {msg.navigate && (
                    <button className="hit44" onClick={() => {
                      const nav = msg.navigate;
                      // 'profile' is the same class of drift as the 'chats' clamp below,
                      // and the server allowlist still admits it (routes/ai.js
                      // pick(toolInput.screen, [...'profile'])).
                      if (nav.screen === 'profile') {
                        setCurrentTab('profile');
                        setCurrentScreen('main');
                      } else if (nav.screen) setCurrentScreen(nav.screen);
                      else setCurrentScreen('main');
                      // The server strings are fixed; this clamp keeps an already-cached
                      // model answer working too.
                      if (nav.tab) setCurrentTab(nav.tab === 'chats' ? 'chat' : nav.tab);
                      if (nav.profile_section === 'safety') { setProfileScreen('safety'); loadTrustedContacts(); }
                      else if (nav.profile_section === 'payment') setProfileScreen('payment');
                      else if (nav.profile_section === 'edit') setProfileScreen('edit');
                      closeAiChat();
                    }} style={{ marginTop: '8px', padding: '10px 16px', borderRadius: 'var(--r-md)', border: 'none', background: '#1e293b', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', boxShadow: '0 2px 8px rgba(30,58,92,0.25)' }}>
                      {Icons.arrowRight('white', 14)} Take me there
                    </button>
                  )}
                  {msg.flockDraft && (
                    <div style={{ marginTop: '8px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', padding: '12px 14px' }}>
                      <p style={{ margin: 0, fontSize: 'var(--t-label)', fontWeight: '700', color: colors.navy }}>{msg.flockDraft.name}</p>
                      <p style={{ margin: '3px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>
                        {msg.flockDraft.event_time ? formatEventTime(msg.flockDraft.event_time) : 'Time still open'}
                        {msg.flockDraft.venue ? ` \u00b7 ${msg.flockDraft.venue.name}` : ''}
                      </p>
                      {/* Once it has started its plan the card opens that plan. */}
                      {msg.flockDraft.startedFlockId ? (
                        <button className="hit44" onClick={() => { setSelectedFlockId(msg.flockDraft.startedFlockId); setCurrentScreen('chatDetail'); closeAiChat(); }} style={{ marginTop: '10px', width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-default)', background: 'transparent', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>
                          Started. Open it
                        </button>
                      ) : (
                        <button className="hit44" disabled={birdieActionBusy} onClick={() => confirmBirdieDraft(msg.flockDraft)} style={{ marginTop: '10px', width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: 'none', background: '#1e293b', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: birdieActionBusy ? 'wait' : 'pointer', opacity: birdieActionBusy ? 0.6 : 1 }}>
                          {birdieActionBusy ? 'Starting\u2026' : 'Start this flock'}
                        </button>
                      )}
                    </div>
                  )}
                  {msg.voteStage && (
                    <div style={{ marginTop: '8px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', background: 'var(--bg-card-solid)', padding: '12px 14px' }}>
                      <p style={{ margin: 0, fontSize: 'var(--t-label)', fontWeight: '700', color: colors.navy }}>{msg.voteStage.venue.name}</p>
                      {(msg.voteStage.closed || voteClosedIn(flocks, msg.voteStage.flock_id)) ? (
                        <p style={{ margin: '3px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>Voting in {msg.voteStage.flock_name} has closed.</p>
                      ) : (
                        <>
                          <p style={{ margin: '3px 0 0', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>Your vote in {msg.voteStage.flock_name} goes to this spot. One vote each, so it replaces any vote you already cast there.</p>
                          <button className="hit44" disabled={birdieActionBusy} onClick={() => confirmBirdieVoteStage(msg.voteStage)} style={{ marginTop: '10px', width: '100%', padding: '10px', borderRadius: 'var(--r-sm)', border: 'none', background: '#1e293b', color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: birdieActionBusy ? 'wait' : 'pointer', opacity: birdieActionBusy ? 0.6 : 1 }}>
                            {birdieActionBusy ? 'Voting\u2026' : 'Vote for it'}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  {msg.venues && msg.venues.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '8px' }}>
                      {venuesByMention(msg.venues, msg.text).map((v, vi) => {
                        // When Birdie hasn't checked this venue, the card simply has no
                        // crowd row; a number derived from the venue's name is a lie, not
                        // a design.
                        const crowd = typeof v.crowd === 'number' ? v.crowd : null;
                        const crowdColor = crowd == null ? null : crowd > 84 ? 'var(--accent-red-text)' : crowd > 39 ? 'var(--accent-amber-text)' : 'var(--accent-green-text)';
                        const crowdBar = crowd == null ? null : crowd > 84 ? '#EF4444' : crowd > 39 ? '#F59E0B' : '#22C55E';
                        // photo_url is a proxy ref path from the backend — the
                        // old place-id URL never resolved (proxy takes ?ref=).
                        const photoUrl = v.photo_url ? `${BASE_URL}${v.photo_url}` : null;
                        // "Open", "Opens 5 PM", "Closed", nothing about now
                        // on a card about another day (lib/cardOpenPill.js).
                        const pill = cardOpenPill(v);
                        const pillBg = pill && (pill.tone === 'open' ? 'var(--accent-green-bg)' : pill.tone === 'later' ? 'var(--accent-amber-bg)' : 'var(--accent-red-bg)');
                        const pillInk = pill && (pill.tone === 'open' ? 'var(--accent-green-text)' : pill.tone === 'later' ? 'var(--accent-amber-text)' : 'var(--accent-red-text)');
                        return (
                        <div key={vi} style={{ borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', overflow: 'hidden', boxShadow: 'var(--card-shadow-sm, 0 1px 3px rgba(0,0,0,0.05))', maxWidth: venueCardMax, animation: `fadeSlideIn 0.35s ease-out ${vi * 0.08}s both`, ...venueCardSurface }}>
                          {photoUrl && (
                            <img src={photoUrl} alt="" loading="lazy" style={{ width: '100%', height: '120px', objectFit: 'cover', display: 'block' }} onError={onVenuePhotoError} />
                          )}

                          <div style={{ padding: '12px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                              <h4 style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: 'var(--text-primary)', margin: 0, lineHeight: 1.25, minWidth: 0, overflowWrap: 'anywhere' }}>{v.name}</h4>
                              {pill && (
                                <span data-open-pill={pill.tone} style={{ fontSize: 'var(--t-meta)', fontWeight: '500', padding: '2px 7px', borderRadius: 'var(--r-pill)', backgroundColor: pillBg, color: pillInk, flexShrink: 0, whiteSpace: 'nowrap' }}>{pill.text}</span>
                              )}
                            </div>

                            {/* One meta line: price · rating · street */}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px', minWidth: 0 }}>
                              {v.price_level > 0 && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '500', flexShrink: 0 }}>{'$'.repeat(v.price_level)}</span>}
                              {v.rating && (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '500', flexShrink: 0 }}>
                                  {Icons.starFilled('#d97706', 12)}{v.rating}
                                </span>
                              )}
                              {v.address && (
                                <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.address.split(',')[0]}</span>
                              )}
                            </div>

                            {/* The venue's deal, the one its page leads with for this
                                person (the server's choice, per person), drawn the way a
                                vote option draws it. */}
                            {v.deal && <VenueDealLine deal={v.deal} iconColor={colors.steel} style={{ marginTop: '6px' }} />}

                            {/* What is on there, when the answer is about that. */}
                            {v.on && (
                              <p data-night-line="" style={{ margin: '6px 0 0', fontSize: 'var(--t-meta)', lineHeight: 1.3, color: 'var(--text-tertiary)', overflowWrap: 'anywhere' }}>
                                <span aria-hidden="true" style={{ display: 'inline-flex', verticalAlign: '-2px', marginRight: '4px' }}>{Icons[nightIcon(v.on.title)](colors.steel, 12)}</span>
                                <span style={{ fontWeight: 500, color: 'var(--text-primary)' }}>{v.on.title}</span>
                                {`\u00a0· ${eventWhenLine(v.on.date, v.on.time)}`}
                              </p>
                            )}

                            {/* A live number, when there is one, keeps its row. */}
                            {crowd == null && v.usual && <UsualNightStrip usual={v.usual} style={{ marginTop: '10px' }} />}

                            {/* Crowd row — only when Birdie actually checked */}
                            {crowd != null && (
                              <div style={{ marginTop: '10px' }}>
                                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '4px' }}>
                                  <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '500' }}>{isLaterDay(v.for_date) ? (v.crowd_label ? `Right now · ${v.crowd_label}` : 'Crowd right now') : (v.crowd_label || 'Crowd right now')}</span>
                                  <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: crowdColor }}>{crowd}%</span>
                                </div>
                                <div style={{ width: '100%', height: '4px', backgroundColor: 'var(--bg-tertiary)', borderRadius: '2px', overflow: 'hidden' }}>
                                  <div style={{ height: '100%', width: `${crowd}%`, backgroundColor: crowdBar, borderRadius: '2px', transition: 'width 0.5s cubic-bezier(0.22,1,0.36,1)' }} />
                                </div>
                              </div>
                            )}

                            <div style={{ display: 'flex', gap: '6px', marginTop: '12px' }}>
                              {v.place_id && (
                                <button className="hit44 fab-press" onClick={() => {
                                  openVenueDetail(v.place_id, { name: v.name, formatted_address: v.address, place_id: v.place_id, rating: v.rating, ...(v.usual ? { planDay: { date: v.usual.date, usual: v.usual } } : {}) });
                                }} style={{ flex: 1, padding: '9px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px' }}>
                                  Details
                                </button>
                              )}
                              <button className="hit44 fab-press" onClick={() => setAiShareVenue(v)} style={{ flex: 1, padding: '9px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px' }}>
                                {Icons.send('white', 12)} Share
                              </button>
                            </div>
                          </div>
                        </div>
                        );
                      })}
                      {/* A searched place is Google Maps data, so a set with one ends on
                          Google's attribution (components/ui/GoogleCredit.js); a place that
                          only has something on is not, and carries no types.
                          No per-photo credit: the cards' photos are thumbnails
                          and Details opens the venue sheet, which credits its
                          photo in full. The credit is also kept out of what
                          Birdie's model reads, since a display name is anybody's
                          text. */}
                      {msg.venues.some((v) => v.types || !v.on) && (
                        <div style={{ display: 'flex', justifyContent: 'flex-end', maxWidth: venueCardMax }}>
                          <GoogleMapsMark />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              </React.Fragment>
            )))}

            {/* The still bird and what is happening, in words. */}
            {aiTyping && (
              <div data-birdie-working="" role="status" aria-live="polite" style={{ display: 'flex', alignItems: 'center', gap: '8px', position: 'relative', zIndex: 1 }}>
                <BirdieStill size={40} eager />
                <span style={{ fontSize: 'var(--t-label)', fontWeight: '500', color: 'var(--text-secondary)' }}>Working on your answer</span>
              </div>
            )}
            <div ref={aiChatEndRef} />
          </div>

          {/* Suggested Questions — mid-conversation only; the empty state
              carries its own chips under the bird. With the keys up on a small phone these give
              way, and scroll, so the box being typed in stays on screen. */}
          {!isInline && !aiTyping && aiMessages.length > 0 && !outOfChirps && (
            <div data-birdie-suggestions="" style={{ padding: isAiPanel ? '6px 10px' : '8px 12px', borderTop: '1px solid var(--divider)', backgroundColor: 'var(--bg-tertiary)', minHeight: 0, overflowY: 'auto' }}>
              {isAiFullscreen && <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', margin: '0 0 6px' }}>Try asking</p>}
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {(isAiPanel ? aiSuggestedQuestions.slice(0, 2) : aiSuggestedQuestions).map((q, i) => (
                  <button className="hit44" key={i} onClick={() => fillAiInput(q.text, { send: true })} style={{ padding: isAiPanel ? '5px 8px' : '6px 10px', borderRadius: 'var(--r-lg)', border: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', fontSize: isAiPanel ? 'var(--t-micro)' : 'var(--t-micro)', color: colors.navy, fontWeight: '500', display: 'flex', alignItems: 'center', gap: '4px' }}>
                    {q.icon(colors.navy, isAiPanel ? 10 : 12)}
                    {q.text}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div data-nest-birdie-field={isInline ? '' : undefined} style={isInline ? { marginTop: '10px' } : { flexShrink: 0, padding: isAiFullscreen ? '8px 12px calc(10px + var(--safe-bottom))' : '8px 12px 10px', backgroundColor: 'var(--bg-card-solid)' }}>
            {/* The field sets no outline; the box draws its keyboard ring
                on its own edge (index.css .birdie-compose-box). */}
            <div className="birdie-compose-box" style={isInline ? { borderRadius: 'var(--r-md)', backgroundColor: 'var(--bg-card-solid)', padding: '4px 4px 4px 6px' } : { borderRadius: 'var(--r-xl)', backgroundColor: 'var(--bg-tertiary)', padding: '6px' }}>
              {/* Text input row */}
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: '0', padding: '0 2px 0 10px' }}>
                {/* maxLength is the server's own per-message ceiling. */}
                {/* defaultValue off the ref, not a literal empty string. */}
                <input aria-label="Ask Birdie" enterKeyHint="send" ref={aiInputRef} onFocus={isInline ? liftNestField : undefined} onBlur={isInline ? dropNestField : undefined} type="text" defaultValue={aiInputValueRef.current || ''} maxLength={AI_CHAT_MAX_MESSAGE_CHARS} onInput={(e) => { aiInputValueRef.current = e.target.value; const has = !!e.target.value; if (has !== aiInputHasTextRef.current) { aiInputHasTextRef.current = has; setAiInputHasText(has); } }} onKeyDown={(e) => e.key === 'Enter' && sendAiMessage()} placeholder={isInline ? 'Ask a follow-up' : 'Ask about a place or a night out'} style={{ flex: 1, padding: '11px 0', backgroundColor: 'transparent', color: 'var(--text-primary)', border: 'none', fontSize: 'var(--t-body)', outline: 'none', fontWeight: '500', lineHeight: '1.4' }} autoComplete="off" />
                <button aria-label="Send" className="hit44" onClick={sendAiMessage} disabled={!canSendAi} style={{ width: '34px', height: '34px', minWidth: '34px', borderRadius: 'var(--r-pill)', border: 'none', background: canSendAi ? '#1e293b' : 'transparent', color: 'white', cursor: canSendAi ? 'pointer' : 'default', display: 'flex', alignItems: 'center', justifyContent: 'center', transition: 'background-color 0.15s ease, opacity 0.15s ease', opacity: canSendAi ? 1 : 0.4 }}>
                  {Icons.send('currentColor', 16)}
                </button>
              </div>
              {/* Say so, say when they come back, and offer the one thing that lifts it. */}
              {outOfChirps ? (
                <div role="status" style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 4px 2px 10px', borderTop: '1px solid var(--border-subtle)', marginTop: '4px' }}>
                  <p style={{ flex: 1, minWidth: 0, margin: 0, fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                    {Number.isFinite(entitlements?.birdie?.limit) ? `You've used today's ${entitlements.birdie.limit} messages.` : "You've used today's messages."} They come back {chirpsBackText(aiResetsAt)}.
                  </p>
                  {(process.env.REACT_APP_PURCHASES !== 'off') && <button type="button" className="hit44 glass-btn glass-primary" onClick={() => setPaywallTrigger('birdie')} style={{ padding: '8px 12px', borderRadius: 'var(--r-md)', fontSize: 'var(--t-meta)', fontWeight: '700', whiteSpace: 'nowrap', flexShrink: 0 }}>
                    Get Flock Pro
                  </button>}
                </div>
              ) : isInline ? null : (
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '2px', padding: '2px 4px 0', borderTop: '1px solid var(--border-subtle)', marginTop: '4px', paddingTop: '6px' }}>
                {[
                  { icon: Icons.search, label: 'Search', prefix: 'Find me ', color: 'var(--accent-steel, #2d5a87)' },
                  { icon: Icons.mapPin, label: 'Crowds', prefix: 'How busy is ', color: 'var(--accent-steel, #2d5a87)' },
                  { icon: Icons.users, label: 'My Flocks', prefix: 'What are my upcoming plans?', color: 'var(--accent-steel, #2d5a87)' },
                ].map((action, i) => (
                  <button key={i} className="hit44 fab-press" onClick={() => fillAiInput(action.prefix, { send: action.prefix.endsWith('?') })} style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 10px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', transition: 'all 0.25s ease', fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}
                  onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'rgba(45,90,135,0.08)'; e.currentTarget.style.color = action.color; }}
                  onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = 'var(--text-tertiary)'; }}
                  >
                    {action.icon('currentColor', 13)}
                    <span>{action.label}</span>
                  </button>
                ))}
                <div style={{ flex: 1 }} />
                {/* Free-tier meter surfaces only when it's about to matter. */}
                {entitlements?.paywallEnabled && !isPro && aiRemaining != null && aiRemaining <= 5 ? (
                  <span style={{ flexBasis: '100%', padding: '2px 10px 0', fontSize: 'var(--t-meta)', color: aiRemaining === 0 ? 'var(--accent-red-text)' : 'var(--text-tertiary)', fontWeight: '500' }}>
                    {aiRemaining === 0 ? (aiResetsAt ? `Out of chirps until ${new Date(aiResetsAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}` : 'Out of chirps today') : `${aiRemaining} chirp${aiRemaining === 1 ? '' : 's'} left today`}
                  </span>
                ) : aiMessages.length > 0 ? (
                  /* Before one, the empty state's own sentence says it in the Terms'
                     words, and this line under it said it a second time on one screen. */
                  <span data-birdie-disclosure="" style={{ flexBasis: '100%', padding: '2px 10px 0', fontSize: 'var(--t-label)', color: 'var(--text-secondary)', fontWeight: '500' }}>Answers are generated and can be wrong.</span>
                ) : null}
              </div>
              )}
            </div>
          </div>
          {isInline && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '20px', marginTop: '4px' }}>
              <button type="button" className="hit44" onClick={toggleAiFullscreen} style={{ minHeight: '44px', padding: 0, border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Open the full chat</button>
              <button type="button" className="hit44" onClick={closeAiChat} style={{ minHeight: '44px', padding: 0, border: 'none', background: 'none', color: 'var(--accent-purple-text)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Done</button>
            </div>
          )}
          </>)}

          {/* It sizes itself, up to the panel's height less a strip of the dimmed answer above,
              with its own scroll. Held to 60% it cut off "Start a flock here" on a 380px panel. */}
          {aiShareVenue && (() => {
            const card = venueCardFor({ ...aiShareVenue, photo_url: aiShareVenue.photo_url ? `${BASE_URL}${aiShareVenue.photo_url}` : null });
            // The people this account already messages, newest first as the Messages tab
            // lists them, at most five.
            const refused = (map, id) => Boolean(map && (map[String(id)] || map[id]));
            const shareFriends = aiShareVenue._shareToDm ? [] : (Array.isArray(directMessages) ? directMessages : [])
              .filter((d) => d && d.userId != null && typeof d.name === 'string' && d.name.trim())
              .filter((d) => !refused(dmBlocked, d.userId) && !refused(dmNotConnected, d.userId))
              .slice(0, 5);
            return (
            <div onClick={(e) => { if (e.target === e.currentTarget) setAiShareVenue(null); }} style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-end', zIndex: 60, borderRadius: isInline ? 0 : 'var(--r-xl) var(--r-xl) 0 0' }}>
              <DialogBehavior onClose={() => setAiShareVenue(null)} label="Share this venue" />
              <div data-share-sheet className={isInline ? 'sheet-rise' : undefined} style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', width: '100%', maxHeight: isInline ? 'calc(100% - var(--safe-top) - 24px)' : 'calc(100% - 16px)', minHeight: 0, display: 'flex', flexDirection: 'column', paddingBottom: isInline ? 'var(--safe-bottom)' : undefined }}>
                {isInline && <div aria-hidden="true" style={{ width: '36px', height: '5px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--border-mid)', margin: '8px auto 0', flexShrink: 0 }} />}
                <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--divider)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h3 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: 'var(--text-primary)', margin: 0 }}>
                    Send {aiShareVenue.name}
                  </h3>
                  <button aria-label="Close" className="hit44" onClick={() => setAiShareVenue(null)} style={{ width: '28px', height: '28px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--bg-hover)', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.x('var(--text-secondary)', 14)}</button>
                </div>
                <div style={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', padding: '8px' }}>
                  {aiShareVenue._shareToDm ? (
                    /* DM — navigate to DM tab with venue in clipboard */
                    <div style={{ padding: '20px', textAlign: 'center' }}>
                      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', marginBottom: '12px' }}>Open your DMs to share <strong>{aiShareVenue.name}</strong></p>
                      <button className="hit44" onClick={() => {
                        setAiShareVenue(null);
                        closeAiChat();
                        setCurrentTab('chat');
                        setCurrentScreen('main');
                      }} style={{ padding: '10px 24px', borderRadius: 'var(--r-md)', border: 'none', background: '#1e293b', color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>
                        Go to DMs
                      </button>
                    </div>
                  ) : (
                    (() => {
                      const shareable = flocks.filter(f => f.status !== 'completed' && f.status !== 'cancelled');
                      return shareable.length > 0 ? shareable.map(f => (
                      <button className="hit44" key={f.id} onClick={() => {
                        transmitFlockMessage(f.id, `Check out ${card.name}!`, { message_type: 'venue_card', venue_data: card });
                        setAiShareVenue(null);
                        closeAiChat();
                        setSelectedFlockId(f.id);
                        setCurrentScreen('chatDetail');
                      }} style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '10px', textAlign: 'left' }}>
                        <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', backgroundColor: colors.navyBg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          {Icons.users('white', 16)}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', display: 'block' }}>{f.title || f.name}</span>
                          <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>{memberCountLabel(f)}{f.time && f.time !== 'TBD' ? ` · ${f.time}` : ''}</span>
                        </div>
                      </button>
                      )) : (
                        <div data-share-empty style={{ padding: '14px 16px 12px', textAlign: 'center' }}>
                          <BirdieStill bird={WARM_BIRD} size={56} style={{ margin: '0 auto 8px' }} />
                          <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 12px' }}>No flocks to send this to yet</p>
                          <button className="hit44" onClick={() => { setAiShareVenue(null); closeAiChat(); setSelectedVenueForCreate(card); setCurrentScreen('create'); }} style={{ padding: '10px 20px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>
                            Start a flock here
                          </button>
                        </div>
                      );
                    })()
                  )}
                  {!aiShareVenue._shareToDm && (() => {
                    const friends = shareFriends;
                    if (!friends.length) return null;
                    return (
                      <div data-share-friends style={{ borderTop: '1px solid var(--divider)', marginTop: '4px', paddingTop: '6px' }}>
                        <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-secondary)', margin: '4px 12px 2px' }}>Or send it to a friend</p>
                        {friends.map((d) => (
                          <button className="hit44" key={`dm-${d.userId}`} onClick={() => {
                            transmitDm(d.userId, { text: `Check out ${card.name}!`, message_type: 'venue_card', venue_data: card, image_url: null, reply_to_id: null, reply_to: null });
                            setAiShareVenue(null);
                            closeAiChat();
                            setSelectedDmId(d.userId);
                            setCurrentScreen('dmDetail');
                          }} style={{ width: '100%', padding: '8px 12px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '10px', textAlign: 'left' }}>
                            {/* Their photo, as the Messages tab draws it, over the
                                initial, which shows when there is none or it will not
                                load. */}
                            <div aria-hidden="true" style={{ position: 'relative', width: '32px', height: '32px', borderRadius: 'var(--r-pill)', overflow: 'hidden', backgroundColor: 'var(--bg-hover)', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-label)', fontWeight: '700', flexShrink: 0 }}>
                              {initialOf(d.name)}
                              {typeof d.image === 'string' && d.image && (
                                <img data-share-friend-photo src={d.image} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }} />
                              )}
                            </div>
                            <span style={{ flex: 1, minWidth: 0, fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</span>
                            {Icons.send('var(--text-tertiary)', 14)}
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
            );
          })()}
        </div>
      </div>
  );
}
