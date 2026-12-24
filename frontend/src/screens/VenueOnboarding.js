/** It is what a venue-mode login lands on the first time, before the dashboard exists. */
import React, { useEffect, useRef, useState } from 'react';
import { checkVenueClaim, createVenueProfile, getVenueDetails, requestVenueVerification, searchVenues, userMessage } from '../services/api';
import { forgetVenueFind, forgetVenueIntent, venueFind } from '../services/venueIntent';
import { lsSet } from '../lib/storage';
import { clearVenueDraft } from '../lib/venueOnboardingDraft';
import { venueClosingAsks, venueTimesReadable } from '../lib/venueTime';
import { venueWords, venueGoalLabel, listingCategory } from '../lib/venueWords';
import { queueSync } from '../services/userSettings';
import { listenForKeyboard } from '../hooks/useKeyboardInset';
import { isTextField, keyboardHeightNow, KEYS_GAP } from '../hooks/useScrollBoxKeyboard';
import { KEYBOARD_SHOW_MS } from '../lib/keyboardMotion';
import { BirdieStill, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
// The support address in a sentence, as a link and text that copies.
import { withSupportAddress } from '../components/ui/SupportAddress';

// How long finishing waits for the ownership check before it opens the dashboard anyway.
const VERIFY_WAIT_MS = 8000;

export default function VenueOnboarding({
  // App.js's own input component, shared with screens that are not this one,
  // so it stays there and comes in here the way the field renderers do.
  SearchInputLocal,
  VENUE_MAX_ANCHORS,
  parseGoogleHours,
  renderVenueChips,
  renderVenueField,
  renderVenueNumber,
  renderVenueTime,
  setCurrentScreen,
  setCurrentTab,
  setOperatingHours,
  setShowVenueOnboarding,
  setShowModeSelection,
  setUserMode,
  onUserPatch,
  setVenueInfo,
  setVenueOnboardingData,
  setVenueOnboardingError,
  setVenueOnboardingStep,
  setVenueSearchError,
  setVenueSearchQuery,
  setVenueSearchResults,
  setVenueSearchState,
  needsEmailVerification,
  userLocation,
  venueAgePolicies,
  venueAnchorTypes,
  venueCategories,
  venueGoals,
  venueOnboardingData,
  venueOnboardingError,
  venueOnboardingStep,
  venueReservationPolicies,
  venueSearchError,
  venueSearchQuery,
  venueSearchResults,
  venueSearchState,
  venueSearchTimer,
  venueServiceStyles,
  venueWeekdays,
}) {

    // The ref stops it at once, before a render could disable the button; the state draws
    // the pending label and keeps the button disabled.
    const launchingRef = useRef(false);
    const [launching, setLaunching] = useState(false);

    // The footer rises over the keys and the step shrinks to what is left, which put the
    // field being typed in under the footer. It is kept in view while the footer moves.
    const stepBoxRef = useRef(null);
    useEffect(() => {
      if (typeof window === 'undefined' || typeof document === 'undefined') return undefined;
      let frame = 0;
      let timer = null;
      const reveal = () => {
        const box = stepBoxRef.current;
        const field = document.activeElement;
        if (!box || !isTextField(field) || !box.contains(field)) return;
        const boxRect = box.getBoundingClientRect();
        const rect = field.getBoundingClientRect();
        const under = rect.bottom - (boxRect.bottom - KEYS_GAP);
        const headroom = rect.top - (boxRect.top + KEYS_GAP);
        if (under > 0 && headroom > 0) box.scrollTop += Math.min(under, headroom);
      };
      const stop = () => {
        if (frame) window.cancelAnimationFrame(frame);
        frame = 0;
        clearTimeout(timer);
      };
      const follow = () => {
        stop();
        timer = setTimeout(reveal, KEYBOARD_SHOW_MS + 50);
        if (typeof window.requestAnimationFrame !== 'function') return;
        let start = null;
        const step = (now) => {
          if (start === null) start = now;
          reveal();
          frame = now - start < KEYBOARD_SHOW_MS ? window.requestAnimationFrame(step) : 0;
        };
        frame = window.requestAnimationFrame(step);
      };
      const stopListening = listenForKeyboard((height) => { if (height) follow(); }, stop);
      const onFocusIn = () => { if (keyboardHeightNow() > 0) follow(); };
      document.addEventListener('focusin', onFocusIn);
      return () => {
        stopListening();
        document.removeEventListener('focusin', onFocusIn);
        stop();
      };
    }, []);

    // The backend caches each distinct query for five minutes, so backspacing costs nothing.
    const searchFor = (val, wait) => {
      setVenueSearchQuery(val);
      setVenueOnboardingData(d => ({ ...d, businessName: val }));
      if (venueSearchTimer.current) clearTimeout(venueSearchTimer.current);
      if (val.length < 2) { setVenueSearchResults([]); setVenueSearchState('idle'); setVenueSearchError(''); return; }
      setVenueSearchState('searching');
      setVenueSearchError('');
      venueSearchTimer.current = setTimeout(async () => {
        try {
          const loc = userLocation ? `${userLocation.lat},${userLocation.lng}` : null;
          const data = await searchVenues(val, loc);
          const found = (data.venues || []).slice(0, 5);
          setVenueSearchResults(found);
          setVenueSearchState(found.length > 0 ? 'idle' : 'none');
        } catch (e) {
          // A throttle or an outage is not "your venue does not exist",
          // and it is not nothing either. Say which it was.
          setVenueSearchResults([]);
          setVenueSearchState('idle');
          setVenueSearchError(userMessage(e, 'Search is not responding. Try again in a moment.'));
        }
      }, wait);
    };

    // A set-up link that named the venue arrives at its results already.
    useEffect(() => {
      if (venueOnboardingStep !== 1 || venueOnboardingData.googlePlaceId || venueSearchQuery) return;
      const named = venueFind();
      if (named) searchFor(named, 0);
    }, [venueOnboardingStep]); // eslint-disable-line react-hooks/exhaustive-deps

    const words = venueWords(venueOnboardingData.category);

    // Every step starts at the top, under the progress bar.
    const steps = [
      // Step 0: Welcome
      () => (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '24px', textAlign: 'center' }}>
          <img src="/flock-logo.png" alt="Flock" style={{ width: '120px', height: '120px', borderRadius: '50%', objectFit: 'cover', marginBottom: '24px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)' }} />
          <h1 style={{ fontSize: 'var(--t-display)', fontWeight: '600', color: '#f0ead8', margin: '0 0 8px' }}>Welcome to Flock for Venues</h1>
          {/* This says what the next twelve steps actually are. */}
          <p style={{ fontSize: 'var(--t-body)', color: 'rgba(148,163,184,0.85)', lineHeight: 1.5, maxWidth: '300px' }}>A few questions about your venue. The first few set up your listing. The rest are details about the room that only you know, and you can skip any of them.</p>
        </div>
      ),
      // Step 1: pick the venue out of Google Places.
      () => (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 6px' }}>Find your venue</h2>
          <p style={{ fontSize: 'var(--t-label)', color: 'rgba(148,163,184,0.85)', margin: '0 0 24px' }}>Pick it from the list.</p>
          {venueOnboardingData.googlePlaceId ? (
            <div style={{ borderRadius: 'var(--r-md)', border: '1.5px solid rgba(240,234,216,0.35)', backgroundColor: 'rgba(240,234,216,0.08)', padding: '16px' }}>
              <div style={{ fontSize: 'var(--t-body)', fontWeight: '700', color: '#f0ead8' }}>{venueOnboardingData.businessName}</div>
              <div style={{ fontSize: 'var(--t-meta)', color: 'rgba(148,163,184,0.85)', marginTop: '2px' }}>{venueOnboardingData.location}</div>
              <button className="hit44" type="button" onClick={() => {
                setVenueOnboardingData(d => ({ ...d, googlePlaceId: '', location: '' }));
                setVenueSearchQuery('');
                setVenueSearchResults([]);
                setVenueSearchState('idle');
                setVenueSearchError('');
              }} style={{ background: 'none', border: 'none', padding: '8px 0 0', color: 'rgba(148,163,184,0.85)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', textDecoration: 'underline' }}>Not this one</button>
              {/* The claim check answers after the pick, and the pick swaps the search
                  box for this card. */}
              {venueSearchError && (
                <p role="alert" style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#fca5a5', margin: '10px 0 0', lineHeight: 1.5 }}>{withSupportAddress(venueSearchError)}</p>
              )}
            </div>
          ) : (
          <div style={{ position: 'relative' }}>
            <input aria-label="Venue name" maxLength={255} value={venueSearchQuery} onChange={(e) => {
              forgetVenueFind();
              searchFor(e.target.value, 300);
            }}
            placeholder="e.g. The Blue Heron, Easton"
            autoComplete="off" data-lpignore="true" data-form-type="other"
            style={{ width: '100%', padding: '14px 16px', borderRadius: 'var(--r-md)', border: '1.5px solid rgba(148,163,184,0.15)', fontSize: 'var(--t-body)', fontWeight: '500', outline: 'none', boxSizing: 'border-box', backgroundColor: 'rgba(255,255,255,0.06)', color: 'white' }} autoFocus />
            {venueSearchResults.length > 0 && (
              /* The 95% face carries this on its own. */
              <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: '4px', borderRadius: 'var(--r-md)', overflow: 'hidden', border: '1px solid rgba(148,163,184,0.15)', backgroundColor: 'rgba(15,23,42,0.95)', zIndex: 10 }}>
                {venueSearchResults.map((v, i) => (
                  <button className="hit44" key={v.place_id || i} onClick={() => {
                    forgetVenueFind();
                    const matchedCat = listingCategory(v.types);
                    setVenueOnboardingData(d => ({
                      ...d,
                      businessName: v.name,
                      location: v.formatted_address || v.vicinity || d.location,
                      category: matchedCat || d.category,
                      googlePlaceId: v.place_id,
                    }));
                    setVenueSearchQuery(v.name);
                    setVenueSearchResults([]);
                    // Already claimed by a verified owner? Said here, under the
                    // pick, rather than after eleven more screens.
                    if (v.place_id) {
                      checkVenueClaim(v.place_id)
                        .then((r) => { if (r?.claimedByAnother) setVenueSearchError(r.message || 'That business is already claimed by a verified owner. If it is yours, email social@flockcorp.com.'); })
                        .catch(() => {});
                    }
                    // Fetch phone + hours from Google Places
                    if (v.place_id) {
                      getVenueDetails(v.place_id).then(data => {
                        const venue = data.venue || data;
                        if (venue.formatted_phone_number) {
                          setVenueInfo(prev => ({ ...prev, name: v.name, address: v.formatted_address || v.vicinity || prev.address, phone: venue.formatted_phone_number }));
                        }
                        if (venue.opening_hours?.weekdayDescriptions) {
                          const parsed = parseGoogleHours(venue.opening_hours.weekdayDescriptions);
                          if (parsed.length > 0) setOperatingHours(parsed);
                        }
                      }).catch(() => {});
                    }
                  }} style={{
                    width: '100%', padding: '12px 16px', border: 'none', borderBottom: i < venueSearchResults.length - 1 ? '1px solid rgba(148,163,184,0.08)' : 'none',
                    background: 'transparent', cursor: 'pointer', textAlign: 'left', display: 'flex', flexDirection: 'column', gap: '2px',
                  }}>
                    <span style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: '#f0ead8' }}>{v.name}</span>
                    <span style={{ fontSize: 'var(--t-meta)', color: 'rgba(148,163,184,0.85)' }}>{v.formatted_address || v.vicinity || ''}</span>
                  </button>
                ))}
              </div>
            )}
            {venueSearchError && (
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: '10px', margin: '10px 0 0' }}>
                <BirdieStill size={56} style={{ flexShrink: 0 }} />
                <p role="alert" style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#fca5a5', margin: 0, lineHeight: 1.5, flex: 1, minWidth: 0 }}>{withSupportAddress(venueSearchError)}</p>
              </div>
            )}
            {venueSearchState === 'searching' && (
              /* The words are for a screen reader; the shapes say it to the eye. */
              <div role="status" style={{ margin: '10px 0 0', display: 'grid', gap: '8px' }}>
                <span className="sr-only">Searching for your venue</span>
                {[0, 1].map((i) => (
                  <div key={i} aria-hidden="true" style={{ padding: '12px 16px', borderRadius: 'var(--r-md)', border: '1px solid rgba(148,163,184,0.08)' }}>
                    <div className="skeleton skeleton-dark" style={{ width: '55%', height: '14px', borderRadius: '4px', marginBottom: '8px' }} />
                    <div className="skeleton skeleton-dark" style={{ width: '80%', height: '11px', borderRadius: '4px' }} />
                  </div>
                ))}
              </div>
            )}
            {venueSearchState === 'none' && !venueSearchError && (
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: '10px', margin: '10px 0 0' }}>
              <BirdieStill bird={WARM_BIRD} size={64} style={{ flexShrink: 0 }} />
              <p role="status" style={{ fontSize: 'var(--t-meta)', color: 'rgba(148,163,184,0.85)', margin: 0, lineHeight: 1.5, flex: 1, minWidth: 0 }}>
                No match. Try adding your town. Flock links a venue to its Google Maps listing, so use the name as it appears there. If your business has no listing yet, create one first, then come back. Stuck? <a href="mailto:social@flockcorp.com" style={{ color: '#f0ead8' }}>social@flockcorp.com</a>
              </p>
              </div>
            )}
          </div>
          )}
        </div>
      ),
      // Step 2: Category
      () => (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>What type of venue?</h2>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {venueCategories.map(cat => (
              <button className="hit44" key={cat} onClick={() => setVenueOnboardingData(d => ({ ...d, category: cat }))} style={{ padding: '10px 16px', borderRadius: 'var(--r-xl)', border: venueOnboardingData.category === cat ? '1.5px solid #f0ead8' : '1.5px solid rgba(148,163,184,0.15)', boxShadow: venueOnboardingData.category === cat ? 'inset 0 0 0 0.5px #f0ead8' : 'none', backgroundColor: venueOnboardingData.category === cat ? 'rgba(240,234,216,0.12)' : 'rgba(255,255,255,0.04)', color: venueOnboardingData.category === cat ? '#f0ead8' : 'rgba(148,163,184,0.85)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer', transition: 'all 0.15s' }}>
                {cat}
              </button>
            ))}
          </div>
        </div>
      ),
      // Step 3: Location
      () => (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>Where are you located?</h2>
          {/* maxLength mirrors the server's bounds (venueProfile.js: location 255,
              description 2000). */}
          {/* Continue reads the draft on the tap, and the box publishes anything pending
              on pointerdown, before the click lands. */}
          <SearchInputLocal aria-label="Venue address" maxLength={255} initialValue={venueOnboardingData.location} onCommit={(v) => setVenueOnboardingData(d => ({ ...d, location: v }))} placeholder="e.g. Austin, TX or 123 Main St" autoComplete="off" data-lpignore="true" data-form-type="other" style={{ width: '100%', padding: '14px 16px', borderRadius: 'var(--r-md)', border: '1.5px solid rgba(148,163,184,0.15)', fontSize: 'var(--t-body)', fontWeight: '500', outline: 'none', boxSizing: 'border-box', backgroundColor: 'rgba(255,255,255,0.06)', color: 'white' }} autoFocus />
        </div>
      ),
      // Step 4: Goals
      () => (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>What are your goals? Pick at least one.</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {venueGoals.map(goal => {
              const selected = venueOnboardingData.goals.includes(goal);
              return (
                <button className="hit44" key={goal} onClick={() => setVenueOnboardingData(d => ({ ...d, goals: selected ? d.goals.filter(g => g !== goal) : [...d.goals, goal] }))} style={{ padding: '12px 16px', borderRadius: 'var(--r-md)', border: selected ? '1.5px solid #f0ead8' : '1.5px solid rgba(148,163,184,0.15)', boxShadow: selected ? 'inset 0 0 0 0.5px #f0ead8' : 'none', backgroundColor: selected ? 'rgba(240,234,216,0.1)' : 'rgba(255,255,255,0.04)', color: selected ? '#f0ead8' : 'rgba(148,163,184,0.85)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '10px', transition: 'all 0.15s' }}>
                  <div style={{ width: '20px', height: '20px', borderRadius: 'var(--r-xs)', border: selected ? '2px solid #f0ead8' : '2px solid rgba(148,163,184,0.2)', backgroundColor: selected ? '#f0ead8' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    {selected && Icons.check('#0f172a', 14)}
                  </div>
                  {venueGoalLabel(goal, venueOnboardingData.category)}
                </button>
              );
            })}
          </div>
        </div>
      ),
      // Step 5: Quick description
      () => (
        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>Describe your venue in a line</h2>
          <SearchInputLocal as="textarea" aria-label="Venue description" maxLength={2000} initialValue={venueOnboardingData.description} onCommit={(v) => setVenueOnboardingData(d => ({ ...d, description: v }))} placeholder={words.description} rows={3} autoComplete="off" data-lpignore="true" data-form-type="other" style={{ width: '100%', padding: '14px 16px', borderRadius: 'var(--r-md)', border: '1.5px solid rgba(148,163,184,0.15)', fontSize: 'var(--t-body)', fontWeight: '500', outline: 'none', boxSizing: 'border-box', backgroundColor: 'rgba(255,255,255,0.06)', color: 'white', resize: 'none', fontFamily: 'inherit' }} autoFocus />
        </div>
      ),
      // Everything below is context that no dataset holds and that turns a category-level
      // number into a sentence about THIS room.

      // Step 6: the room
      () => (
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>How big is the room?</h2>
          {renderVenueField({
            label: 'How many people fit comfortably',
            children: renderVenueNumber({ value: venueOnboardingData.capacity, onChange: (v) => setVenueOnboardingData(d => ({ ...d, capacity: v })), min: 1, max: 20000, placeholder: 'e.g. 220', ariaLabel: 'Capacity', suffix: 'people' }),
          })}
          {renderVenueField({
            label: 'How people are served',
            children: renderVenueChips({ label: 'Service style', options: venueServiceStyles, value: venueOnboardingData.serviceStyle, onChange: (v) => setVenueOnboardingData(d => ({ ...d, serviceStyle: v })) }),
          })}
          {renderVenueField({
            label: 'Outdoor seating',
            children: renderVenueChips({
              label: 'Outdoor seating',
              options: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }],
              value: venueOnboardingData.hasOutdoorSeating === true ? 'yes' : venueOnboardingData.hasOutdoorSeating === false ? 'no' : '',
              onChange: (v) => setVenueOnboardingData(d => ({ ...d, hasOutdoorSeating: v === 'yes' ? true : v === 'no' ? false : null })),
            }),
          })}
        </div>
      ),
      // Step 7: groups, which is the only thing this app plans
      () => (
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>What happens when a group shows up?</h2>
          {renderVenueField({
            label: 'Bookings',
            children: renderVenueChips({ label: 'Reservation policy', options: venueReservationPolicies, value: venueOnboardingData.reservationPolicy, onChange: (v) => setVenueOnboardingData(d => ({ ...d, reservationPolicy: v })) }),
          })}
          {renderVenueField({
            label: 'Biggest group you will take without a booking',
            children: renderVenueNumber({ value: venueOnboardingData.largestWalkinGroup, onChange: (v) => setVenueOnboardingData(d => ({ ...d, largestWalkinGroup: v })), min: 1, max: 200, placeholder: 'e.g. 6', ariaLabel: 'Largest walk-in group', suffix: 'people' }),
          })}
          {renderVenueField({
            label: 'How long a group usually stays',
            children: renderVenueNumber({ value: venueOnboardingData.typicalDwellMinutes, onChange: (v) => setVenueOnboardingData(d => ({ ...d, typicalDwellMinutes: v })), min: 10, max: 600, placeholder: 'e.g. 90', ariaLabel: 'Typical visit length in minutes', suffix: 'minutes' }),
          })}
          {renderVenueField({
            label: 'Typical spend per person',
            children: renderVenueNumber({ value: venueOnboardingData.typicalSpendPerPerson, onChange: (v) => setVenueOnboardingData(d => ({ ...d, typicalSpendPerPerson: v })), min: 1, max: 1000, placeholder: 'e.g. 35', ariaLabel: 'Typical spend per person in dollars', suffix: 'dollars' }),
          })}
        </div>
      ),
      // Step 8: the clock the front door does not show, asked only where it fits the venue type
      () => { const asks = venueClosingAsks(venueOnboardingData); return (
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>{asks.heading}</h2>
          {asks.kitchen && renderVenueField({
            label: 'Kitchen stops taking orders at',
            children: renderVenueTime({ value: venueOnboardingData.kitchenLastOrder, onChange: (v) => setVenueOnboardingData(d => ({ ...d, kitchenLastOrder: v })), ariaLabel: 'Kitchen last order' }),
          })}
          {asks.lastCall && renderVenueField({
            label: 'Last call at',
            children: renderVenueTime({ value: venueOnboardingData.lastCall, onChange: (v) => setVenueOnboardingData(d => ({ ...d, lastCall: v })), ariaLabel: 'Last call' }),
          })}
          {renderVenueField({
            label: 'Ages you allow',
            children: renderVenueChips({ label: 'Age policy', options: venueAgePolicies, value: venueOnboardingData.agePolicy, onChange: (v) => setVenueOnboardingData(d => ({ ...d, agePolicy: v, ageRestrictedAfter: v === 'all_ages' ? '' : d.ageRestrictedAfter })) }),
          })}
          {asks.ageTime && renderVenueField({
            label: 'From what time',
            children: renderVenueTime({ value: venueOnboardingData.ageRestrictedAfter, onChange: (v) => setVenueOnboardingData(d => ({ ...d, ageRestrictedAfter: v })), ariaLabel: 'Age restriction start time' }),
          })}
        </div>
      ); },
      // Step 9: the week
      () => (
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>How does your week go?</h2>
          {renderVenueField({
            label: words.eventDays,
            children: renderVenueChips({ label: words.eventDaysShort, options: venueWeekdays, value: venueOnboardingData.eventNights, onChange: (v) => setVenueOnboardingData(d => ({ ...d, eventNights: v })), multi: true }),
          })}
          {renderVenueField({
            label: words.eventNote,
            children: (
              <SearchInputLocal aria-label={words.eventNote} maxLength={120} initialValue={venueOnboardingData.eventNote}
                onCommit={(v) => setVenueOnboardingData(d => ({ ...d, eventNote: v }))}
                placeholder={words.eventNoteExampleLong}
                autoComplete="off" data-lpignore="true" data-form-type="other"
                style={{ width: '100%', padding: '12px 14px', borderRadius: 'var(--r-md)', border: '1.5px solid rgba(148,163,184,0.15)', fontSize: 'var(--t-body)', fontWeight: '500', outline: 'none', boxSizing: 'border-box', backgroundColor: 'rgba(255,255,255,0.06)', color: 'white' }} />
            ),
          })}
          {renderVenueField({
            label: words.busyDays,
            children: renderVenueChips({ label: words.busyDaysShort, options: venueWeekdays, value: venueOnboardingData.ownerBusyNights, onChange: (v) => setVenueOnboardingData(d => ({ ...d, ownerBusyNights: v })), multi: true }),
          })}
          {renderVenueField({
            label: words.targetDay,
            children: renderVenueChips({ label: words.targetDayShort, options: venueWeekdays, value: venueOnboardingData.targetNight, onChange: (v) => setVenueOnboardingData(d => ({ ...d, targetNight: v })) }),
          })}
        </div>
      ),
      // Step 10: the street
      () => (
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>What is near you?</h2>
          {renderVenueField({
            label: `Within a short walk (pick up to ${VENUE_MAX_ANCHORS})`,
            children: renderVenueChips({ label: 'Nearby anchors', options: venueAnchorTypes, value: venueOnboardingData.anchorTypes, onChange: (v) => setVenueOnboardingData(d => ({ ...d, anchorTypes: v })), multi: true, max: VENUE_MAX_ANCHORS }),
          })}
          {venueOnboardingData.anchorTypes.length > 0 && renderVenueField({
            label: 'Name it',
            children: (
              <SearchInputLocal aria-label="Nearby anchor detail" maxLength={200} initialValue={venueOnboardingData.anchorNote}
                onCommit={(v) => setVenueOnboardingData(d => ({ ...d, anchorNote: v }))}
                placeholder="e.g. Across from Lincoln Financial Field"
                autoComplete="off" data-lpignore="true" data-form-type="other"
                style={{ width: '100%', padding: '12px 14px', borderRadius: 'var(--r-md)', border: '1.5px solid rgba(148,163,184,0.15)', fontSize: 'var(--t-body)', fontWeight: '500', outline: 'none', boxSizing: 'border-box', backgroundColor: 'rgba(255,255,255,0.06)', color: 'white' }} />
            ),
          })}
        </div>
      ),
      // Step 11: the catch-all, which is where the best answers come from
      () => (
        <div style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
          <h2 style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: '#f0ead8', margin: '0 0 24px' }}>Anything a stranger would not guess?</h2>
          {/* The last box in the flow, and the one Launch Dashboard is tapped straight
              after. */}
          <SearchInputLocal as="textarea" aria-label="What a stranger would not guess" maxLength={1000} rows={6}
            initialValue={venueOnboardingData.quirks}
            onCommit={(v) => setVenueOnboardingData(d => ({ ...d, quirks: v }))}
            placeholder="e.g. The patio holds 40 more but we close it when it drops below 55."
            autoComplete="off" data-lpignore="true" data-form-type="other"
            style={{ width: '100%', padding: '14px 16px', borderRadius: 'var(--r-md)', border: '1.5px solid rgba(148,163,184,0.15)', fontSize: 'var(--t-body)', fontWeight: '500', outline: 'none', boxSizing: 'border-box', backgroundColor: 'rgba(255,255,255,0.06)', color: 'white', resize: 'none', fontFamily: 'inherit' }} autoFocus />
          <p style={{ fontSize: 'var(--t-meta)', color: 'rgba(148,163,184,0.85)', margin: '8px 0 0', textAlign: 'right' }}>{venueOnboardingData.quirks.length} / 1000</p>
        </div>
      ),
    ];

    // Steps whose answers are optional.
    const skippableSteps = new Set([5, 6, 7, 8, 9, 10, 11]);

    const canAdvance = () => {
      if (venueOnboardingStep === 0) return true;
      // The place id, not the typed name.
      if (venueOnboardingStep === 1) return !!venueOnboardingData.googlePlaceId && !venueSearchError;
      if (venueOnboardingStep === 2) return venueOnboardingData.category !== '';
      if (venueOnboardingStep === 3) return venueOnboardingData.location.trim().length > 0;
      if (venueOnboardingStep === 4) return venueOnboardingData.goals.length > 0;
      if (venueOnboardingStep === 8) return venueTimesReadable(venueOnboardingData);
      return true;
    };

    // The pick brought the address with it, so that step is only for a listing without one.
    const ADDRESS_STEP = 3;
    const stepFrom = (s, by) => (s + by === ADDRESS_STEP && venueOnboardingData.location.trim() ? s + 2 * by : s + by);

    const handleNext = async (finish = false) => {
      // A stale rejection must not follow the owner around the flow.
      if (venueOnboardingError) setVenueOnboardingError('');
      if (!finish && venueOnboardingStep < steps.length - 1) {
        setVenueOnboardingStep(s => stepFrom(s, 1));
      } else {
        // Complete onboarding — save to backend.
        if (launchingRef.current) return;
        launchingRef.current = true;
        setLaunching(true);
        let created = null;
        try {
          created = await createVenueProfile(venueOnboardingData);
        } catch (err) {
          console.error('Failed to save venue profile:', err);
          // An unverified email is not a detail to check: say what to do.
          const unconfirmed = needsEmailVerification(err, 'launch your dashboard');
          setVenueOnboardingError(unconfirmed
            ? 'Confirm your email first, then finish this step. Every answer here is kept.'
            : userMessage(err, "That didn't save. Check your details and try again."));
          // Refused, so the button is the owner's again.
          launchingRef.current = false;
          setLaunching(false);
          return; // stay on this step with every answer still filled in
        }
        // Finishing asks for the ownership check too: a venue nobody asked about is never confirmed.
        // The dashboard has the same button, so a request that fails here is not lost.
        let waited = null;
        await Promise.race([
          Promise.resolve(requestVenueVerification()).catch(() => {}),
          new Promise((resolve) => { waited = setTimeout(resolve, VERIFY_WAIT_MS); }),
        ]);
        clearTimeout(waited);
        setVenueOnboardingError('');
        // The claim is already saved on the server by this line.
        lsSet('flockVenueOnboardingComplete', 'true');
        forgetVenueIntent();
        // Saved on the server, so the device's copy of the answers
        // (lib/venueOnboardingDraft.js) has done its job.
        clearVenueDraft();
        // The server just made this account an owner and says so in its answer.
        if (created?.role && typeof onUserPatch === 'function') onUserPatch({ role: created.role });
        setUserMode('venue');
        try { localStorage.setItem('flockUserMode', 'venue'); } catch (e) { /* storage blocked */ }
        // And the account's copy, or the next settings pull puts its older
        // mode back (rememberMode in App.js says why).
        queueSync({ userMode: 'venue' });
        if (typeof setShowModeSelection === 'function') setShowModeSelection(false);
        setShowVenueOnboarding(false);
        setCurrentScreen('venueDashboard');
      }
    };

    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: '#0f172a' }}>
        {/* Progress bar */}
        <div style={{ padding: '16px 24px 0', flexShrink: 0 }}>
          <div style={{ display: 'flex', gap: '4px' }}>
            {steps.map((_, i) => (
              <div key={i} style={{ flex: 1, height: '3px', borderRadius: '2px', backgroundColor: i <= venueOnboardingStep ? '#f0ead8' : 'rgba(148,163,184,0.15)', transition: 'background-color 0.3s' }} />
            ))}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            {venueOnboardingStep > 0 ? (
              <button className="hit44" onClick={() => setVenueOnboardingStep(s => stepFrom(s, -1))} style={{ background: 'none', border: 'none', color: 'rgba(148,163,184,0.85)', fontSize: 'var(--t-label)', cursor: 'pointer', padding: '8px 0', fontWeight: '500' }}>Back</button>
            ) : (
              <button className="hit44" onClick={() => { forgetVenueIntent(); setShowVenueOnboarding(false); setUserMode('user'); try { localStorage.setItem('flockUserMode', 'user'); } catch { /* mode still flips for this session */ } queueSync({ userMode: 'user' }); setCurrentTab('home'); setCurrentScreen('main'); }} style={{ background: 'none', border: 'none', color: 'rgba(148,163,184,0.85)', fontSize: 'var(--t-label)', cursor: 'pointer', padding: '8px 0', fontWeight: '500' }}>Not a venue? Back to Flock</button>
            )}
            {/* Visible skip on every optional step. */}
            {skippableSteps.has(venueOnboardingStep) && venueOnboardingStep < steps.length - 1 && (
              <div style={{ display: 'flex', gap: '20px' }}>
                {venueOnboardingStep < steps.length - 2 && (
                  <button className="hit44" onClick={() => handleNext(true)} disabled={launching} style={{ background: 'none', border: 'none', color: 'rgba(148,163,184,0.85)', fontSize: 'var(--t-label)', cursor: 'pointer', padding: '8px 0', fontWeight: '500' }}>Skip the rest</button>
                )}
                <button className="hit44" onClick={() => setVenueOnboardingStep(s => s + 1)} disabled={launching} style={{ background: 'none', border: 'none', color: 'rgba(148,163,184,0.85)', fontSize: 'var(--t-label)', cursor: 'pointer', padding: '8px 0', fontWeight: '500' }}>Skip</button>
              </div>
            )}
          </div>
        </div>

        {/* Step content */}
        {React.cloneElement(steps[venueOnboardingStep](), { ref: stepBoxRef })}

        {/* Adding var(--safe-bottom) keeps the same visual gap on every device and
            collapses to the original 24px on the web (SAFE-AREA CONTRACT, index.css). */}
        <div style={{ padding: '16px 24px calc(24px + var(--safe-bottom) + var(--kb-inset, 0px))', flexShrink: 0, transition: 'padding-bottom 250ms cubic-bezier(0.38, 0.7, 0.125, 1)' }}>
          {venueOnboardingError && (
            <p role="alert" style={{ fontSize: 'var(--t-label)', fontWeight: '500', color: '#fca5a5', margin: '0 0 10px', lineHeight: 1.5 }}>{venueOnboardingError}</p>
          )}
          <button className="hit44" onClick={() => handleNext()} disabled={!canAdvance() || launching} aria-busy={launching || undefined} style={{
            width: '100%', padding: '14px', borderRadius: 'var(--r-md)', border: 'none',
            background: canAdvance() ? '#f0ead8' : 'rgba(148,163,184,0.1)',
            color: canAdvance() ? '#1a2744' : 'rgba(148,163,184,0.3)',
            fontSize: 'var(--t-body)', fontWeight: '600', cursor: launching ? 'progress' : canAdvance() ? 'pointer' : 'not-allowed',
            boxShadow: canAdvance() ? '0 4px 16px rgba(240,234,216,0.15)' : 'none',
            opacity: launching ? 0.7 : 1,
            transition: 'all 0.2s', letterSpacing: '0.3px',
          }}>
            {launching ? 'Launching…' : venueOnboardingStep === steps.length - 1 ? 'Launch Dashboard' : venueOnboardingStep === 0 ? "Let's Go" : 'Continue'}
          </button>
        </div>
      </div>
    );
}
