// Start a flock: the name, the place, the time and who to invite.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnotherTime, ChoiceChip, FLOCK_DAY_CHOICES, FormGroup, FormRow } from '../components/ui/FormBits';
import { hourChoicesWith } from '../lib/planTime';
import { EVENING_HOURS, hoursForVenue } from '../lib/planHours';
import { createFlock as apiCreateFlock, createFlockInviteLink, sendMessage as apiSendMessage, userMessage } from '../services/api';
import { hapticSuccess } from '../services/haptics';
import useScrollBoxKeyboard from '../hooks/useScrollBoxKeyboard';
import { BirdieStill, BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import { GoogleMapsMark, isPlacesPhotoUrl } from '../components/ui/GoogleCredit';
import { initialOf } from '../lib/initialOf';
import { searchRetryHelps } from '../lib/searchRetry';
import { planDmSends } from '../lib/planAsDm';
import { nameList } from '../components/chat/StatusLine';

// The days after tomorrow, a week's worth, by date: the word chips cannot say "Friday".
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const dateKeyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const laterDayKeys = (now = new Date()) => Array.from({ length: 6 }, (_, i) => dateKeyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2 + i)));
const dayKeyLabel = (key) => {
  const m = DATE_KEY_RE.exec(key);
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getDate()}`;
};
const longWhen = (at) => at.toLocaleString('en-US', { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const atHourOf = (label, day) => {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\s*$/i.exec(String(label || ''));
  const hour = m ? (parseInt(m[1], 10) % 12) + (/pm/i.test(m[3]) ? 12 : 0) : 21;
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, m && m[2] ? Number(m[2]) : 0, 0, 0);
};

// A new plan's link, asked for again when the connection drops the answer.
async function mintInviteLink(flockId, waits = [1500, 5000]) {
  try {
    return await createFlockInviteLink(flockId);
  } catch (err) {
    if (!err?.isNetworkError || !waits.length) throw err;
    await new Promise((resolve) => { setTimeout(resolve, waits[0]); });
    return mintInviteLink(flockId, waits.slice(1));
  }
}

// The group signpost, outside the container.
const GroupLabel = ({ children, aside }) => (
  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '10px', margin: '0 4px 6px' }}>
    <h2 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-tertiary)', margin: 0, flexShrink: 0 }}>{children}</h2>
    {aside && (
      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-tertiary)', minWidth: 0, textAlign: 'right', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{aside}</span>
    )}
  </div>
);

// The 32px icon box the You tab's rows lead with.
const IconBox = ({ children }) => (
  <div aria-hidden="true" style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{children}</div>
);

export default function CreateScreen({
  DialogBehavior,
  ListSkeleton,
  SearchInputLocal,
  formatEventTime,
  isServerId,
  onVenuePhotoError,
  persistFailedFlockMessage,
  resolveEventTime,
  resolveVenuePhoto,
  // Everything else is declared in FlockAppInner and stays declared there.
  Toggle,
  authUser,
  colors,
  // The confirm-your-email line App.js draws on the Nest, or null for a confirmed
  // account.
  emailConfirmLine,
  flockBudgetContext,
  flockCashPool,
  flockDate,
  flockFriends,
  flockGhostMode,
  flockName,
  flockNameError,
  flockTime,
  handleInviteSearch,
  inviteResults,
  inviteSearch,
  inviteSearchError,
  inviteSearching,
  isLoading,
  nameFromEventRef,
  needsEmailVerification,
  newlyCreatedFlockRef,
  // The venue sheet, for the picked venue's photo and name.
  openVenueDetail,
  planAutoWhenRef,
  selectedVenueForCreate,
  // The plan, said in the direct message a one-person plan becomes.
  sendPlanToDm,
  setCopiedInviteUrl,
  setCurrentScreen,
  setCurrentTab,
  setFlockBudgetContext,
  setFlockCashPool,
  setFlockDate,
  setFlockFriends,
  setFlockGhostMode,
  setFlockInviteSearch,
  setFlockInviteSelected,
  setFlockName,
  setFlockNameError,
  setFlockTime,
  setFlocks,
  setInviteResults,
  setInviteSearch,
  setIsLoading,
  setPickingVenueForCreate,
  setSelectedFlockId,
  setSelectedVenueForCreate,
  setShowFlockInviteModal,
  showToast,
  startNewDmWithUser,
  styles,
  suggestedUsers,
  waitingDmIds,
}) {
    const priceLabel = (level) => {
      if (!level) return '';
      return '$'.repeat(level);
    };

    // System stars, not a local drawing.
    const StarRating = ({ rating }) => {
      if (!rating) return null;
      return (
        <div role="img" aria-label={`${rating} out of 5 stars`} style={{ display: 'flex', gap: '1px' }}>
          {[1, 2, 3, 4, 5].map(s => <React.Fragment key={s}>{s <= Math.round(rating) ? Icons.starFilled(colors.amber, 12) : Icons.star('var(--star-empty)', 12)}</React.Fragment>)}
        </div>
      );
    };

    // Exactly one person picked, and that person is a real account.
    const dmTarget = flockFriends.length === 1 && flockFriends[0]?.id ? flockFriends[0] : null;
    const dmFirstName = dmTarget ? String(dmTarget.name || '').split(' ')[0] : '';
    // Their friend request already carries a message from here, and the server takes no
    // second one until they accept: the plan would only come back refused.
    const dmHeldBack = !!dmTarget && !!waitingDmIds && waitingDmIds.has(String(dmTarget.id));
    // A direct message needs no name, so the "give the flock a name" line from an earlier
    // tap goes the moment one person is picked.
    useEffect(() => {
      if (dmTarget && flockNameError) setFlockNameError('');
    }, [dmTarget, flockNameError, setFlockNameError]);
    // The clock is read again on each new minute and on coming back to the app, so an hour that has
    // just gone by stops showing as tonight's.
    const [, setClockTick] = useState(0);
    useEffect(() => {
      let timer = null;
      const tick = () => setClockTick((n) => n + 1);
      const arm = () => { timer = setTimeout(() => { tick(); arm(); }, 60050 - (Date.now() % 60000)); };
      arm();
      const back = () => { if (document.visibilityState === 'visible') tick(); };
      document.addEventListener('visibilitychange', back);
      return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
    }, []);
    const nowAt = new Date();
    const hourGone = (t) => atHourOf(t, nowAt) <= nowAt;
    const kindHours = hoursForVenue(selectedVenueForCreate);
    const tonightLeft = kindHours.choices.filter((t) => !hourGone(t));
    // A time picked from the clock rather than from a chip.
    // A time from the clock is the person's own even on a chip's hour, so an hour typed on the way
    // to its minutes is not moved on like a chip.
    const clockTimeRef = useRef(null);
    const ownTime = !kindHours.choices.includes(flockTime) || clockTimeRef.current === flockTime;
    const pickChipTime = (t) => { clockTimeRef.current = null; setFlockTime(t); };
    const pickClockTime = (t) => { clockTimeRef.current = t; setFlockTime(t); };
    // The day and hour the screen moved on to by itself, which the person did not pick. The app
    // holds it, so it is still known after a trip to another screen to change the place.
    const ownAutoWhenRef = useRef(null);
    const autoWhenRef = planAutoWhenRef || ownAutoWhenRef;
    // Tomorrow, when the rule below put it there and the person has not picked a day since.
    const movedDayRef = useRef(!!autoWhenRef.current && autoWhenRef.current.date === 'Tomorrow'
      && flockDate === 'Tomorrow' && autoWhenRef.current.time === flockTime);
    const pickDay = (d) => {
      movedDayRef.current = false;
      // Tonight is the person's word now, so a picked time that has gone gives way to the
      // next hour still ahead.
      if (d === 'Tonight' && ownTime && hourGone(flockTime) && tonightLeft.length > 0) pickChipTime(tonightLeft[0]);
      setFlockDate(d);
    };
    // Did the person pick the day or the hour?
    const whenChosen = !(flockDate === 'Tonight' && flockTime === '9 PM')
      && !(autoWhenRef.current && autoWhenRef.current.date === flockDate && autoWhenRef.current.time === flockTime);
    const todayKey = dateKeyOf(nowAt);
    const tomorrowKey = dateKeyOf(new Date(nowAt.getFullYear(), nowAt.getMonth(), nowAt.getDate() + 1));
    const yearOutKey = dateKeyOf(new Date(nowAt.getFullYear() + 1, nowAt.getMonth(), nowAt.getDate()));
    const laterDays = laterDayKeys(nowAt);
    const pickedDayKey = DATE_KEY_RE.test(String(flockDate || '')) ? flockDate : null;
    // A day picked earlier that has come round is Tonight, whose rule moves a passed hour on.
    useEffect(() => {
      if (pickedDayKey && pickedDayKey <= todayKey) setFlockDate('Tonight');
    }, [pickedDayKey, todayKey, setFlockDate]);
    const dayKeys = pickedDayKey && pickedDayKey > todayKey && !laterDays.includes(pickedDayKey)
      ? [...laterDays, pickedDayKey].sort()
      : laterDays;

    // The made step's state, and it is local on purpose.
    const [made, setMade] = useState(null);
    // Who the server took an invite for, so the made step names them.
    const [madeInvited, setMadeInvited] = useState([]);
    const [sending, setSending] = useState(false);
    // The send in flight: a second tap finds it set and starts nothing. A layout effect ends it,
    // so it also ends when this screen is only hidden while the next one loads.
    const sendRef = useRef(null);
    useLayoutEffect(() => () => { sendRef.current = null; setSending(false); }, [made]);
    const inviteLinkRef = useRef(null);
    // False once the person has left this screen: a plan that finishes being made after that
    // must not take the place of the one they have open. A layout effect, so it is also false
    // while this screen is only hidden behind the next one loading.
    const openRef = useRef(true);
    useLayoutEffect(() => { openRef.current = true; return () => { openRef.current = false; }; }, []);
    const madeHeadingRef = useRef(null);
    // The form's fields stay above the keyboard.
    const formRef = useRef(null);
    const kbSpacerRef = useRef(null);
    useScrollBoxKeyboard(formRef, kbSpacerRef);
    useEffect(() => {
      if (!made) return;
      // Focus lands on the heading so a screen reader announces the swap from the form to
      // the made step, the same reason the name input takes focus on a validation miss.
      try { madeHeadingRef.current?.focus(); } catch { /* detached */ }
    }, [made]);

    const handleCreate = async () => {
      // A name is what a flock's invite says, so a flock needs one. A direct
      // message does not: the button reads "Message Dana", and answering that
      // tap with "Name your flock first" asked for something the screen had
      // just said it was not making.
      if (!flockName.trim() && !dmTarget) {
        setFlockNameError('Give the flock a name so your friends know what they are saying yes to.');
        showToast('Name your flock first', 'error');
        const input = document.getElementById('flock-name-input');
        if (input) { try { input.focus(); } catch { /* detached */ } }
        return;
      }
      setFlockNameError('');
      // Two people is a conversation, not a plan with a roster, so this path stays.
      const invitedFriends = flockFriends.filter(f => f.id);
      if (invitedFriends.length === 1) {
        const friend = invitedFriends[0];
        // Worked out at the tap, as a flock's time is: a Tonight that has just gone by means tomorrow.
        const dmPlan = { name: flockName.trim(), when: longWhen(fixedEventAt || resolveEventTime(flockDate, flockTime)), venue: selectedVenueForCreate, whenChosen };
        // A form with nothing in it only opens their conversation.
        if (dmHeldBack && planDmSends(dmPlan).length > 0) {
          showToast(`${dmFirstName || friend.name} has not accepted your friend request yet. Plans can go to them once they do.`, 'info');
          return;
        }
        startNewDmWithUser({ id: friend.id, name: friend.name, profile_image_url: friend.profile_image_url || null });
        sendPlanToDm(friend.id, dmPlan);
        return;
      }
      setIsLoading(true);

      // Capture form values before clearing
      const capturedName = flockName;
      const capturedVenue = selectedVenueForCreate;
      const capturedFriends = [...flockFriends];
      const venueName = capturedVenue?.name || null;
      const venueAddr = capturedVenue?.addr || capturedVenue?.formatted_address || null;
      const venueId = capturedVenue?.place_id || null;
      const venuePhoto = capturedVenue?.photo_url || null;
      const venueRating = capturedVenue?.rating || capturedVenue?.stars || null;
      const venuePriceLevel = capturedVenue?.price_level || null;
      const venueLat = capturedVenue?.lat || capturedVenue?.location?.latitude || null;
      const venueLng = capturedVenue?.lng || capturedVenue?.location?.longitude || null;
      const invitedIds = capturedFriends.map(f => f.id).filter(Boolean);
      // The When/Time chips were being collected and then thrown away: the POST
      // body carried no event_time at all, so every flock was created "TBD".
      const capturedFixedIso = capturedVenue?.event_datetime_utc
        || (capturedVenue?.event_date && capturedVenue?.event_time ? `${capturedVenue.event_date}T${capturedVenue.event_time}` : null);
      const capturedFixedAt = capturedFixedIso && !Number.isNaN(new Date(capturedFixedIso).getTime()) ? new Date(capturedFixedIso) : null;
      const capturedEventTime = (capturedFixedAt || resolveEventTime(flockDate, flockTime)).toISOString();

      // Clear form immediately for snappy feel
      const capturedBudget = flockCashPool;
      const capturedBudgetCtx = flockBudgetContext;
      const capturedGhostMode = flockGhostMode;
      setFlockName(''); setFlockFriends([]); setInviteSearch(''); setInviteResults([]); setFlockCashPool(false); setFlockBudgetContext('dinner'); setFlockGhostMode(true); setSelectedVenueForCreate(null);
      // The day and the hour go back to where the form starts them too.
      const capturedDate = flockDate;
      const capturedTime = flockTime;
      setFlockDate('Tonight'); setFlockTime('9 PM');

      try {
        const data = await apiCreateFlock({ name: capturedName, venue_name: venueName, venue_address: venueAddr, venue_id: venueId, venue_latitude: venueLat || undefined, venue_longitude: venueLng || undefined, venue_rating: venueRating || undefined, venue_photo_url: venuePhoto || undefined, event_time: capturedEventTime, invited_user_ids: invitedIds.length > 0 ? invitedIds : undefined, budget_enabled: capturedBudget || undefined, budget_context: capturedBudget ? capturedBudgetCtx : undefined, ghost_mode_enabled: capturedBudget ? capturedGhostMode : undefined });
        const f = data.flock;
        // A pick known only by its name and id comes back with the rest, looked up by the server.
        const place = {
          addr: venueAddr || f.venue_address || null,
          photo: venuePhoto || resolveVenuePhoto(f.venue_photo_url) || null,
          rating: venueRating || f.venue_rating || null,
          lat: venueLat ?? f.venue_latitude ?? null,
          lng: venueLng ?? f.venue_longitude ?? null,
        };
        const initialMessages = [];
        if (venueName) {
          const venueCardData = { name: venueName, addr: place.addr, place_id: venueId, photo_url: place.photo, rating: place.rating, stars: place.rating, price: venuePriceLevel ? '$'.repeat(venuePriceLevel) : null, price_level: venuePriceLevel, type: capturedVenue?.type || (capturedVenue?.types?.[0] ? capturedVenue.types[0].replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Place'), category: capturedVenue?.category || null, crowd: (typeof capturedVenue?.crowd === 'number' ? capturedVenue.crowd : null), lat: place.lat, lng: place.lng };
          const venueCardTempId = Date.now();
          initialMessages.push({
            id: venueCardTempId,
            sender: 'You',
            senderId: authUser?.id,
            time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
            text: `Check out ${venueName}!`,
            reactions: [],
            message_type: 'venue_card',
            venue_data: venueCardData,
            pending: true,
          });
          // This is the first thing everyone invited sees, and the whole reason it is
          // posted as a message rather than held on the flock row.
          apiSendMessage(f.id, `Check out ${venueName}!`, { message_type: 'venue_card', venue_data: venueCardData })
            .then((sent) => {
              const savedId = sent?.message?.id;
              setFlocks(prev => prev.map(fl => (fl.id !== f.id ? fl : {
                ...fl,
                messages: (fl.messages || []).map(m => (m.id === venueCardTempId
                  ? { ...m, ...(isServerId(savedId) ? { id: savedId } : {}), pending: false }
                  : m)),
              })));
            })
            .catch((err) => {
              setFlocks(prev => prev.map(fl => (fl.id !== f.id ? fl : {
                ...fl,
                messages: (fl.messages || []).map(m => (m.id === venueCardTempId ? { ...m, pending: false, failed: true } : m)),
              })));
              persistFailedFlockMessage(f.id, { id: venueCardTempId, sender: 'You', senderId: authUser?.id, time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), text: `Check out ${venueName}!`, reactions: [], message_type: 'venue_card', venue_data: venueCardData, failed: true });
              if (err?.sessionExpired) return;
              const lead = "The flock is created, but the venue card didn't reach the chat.";
              showToast(`${lead} ${userMessage(err, 'Tap it to retry.')}`, 'error');
            });
        }
        const invitedNames = capturedFriends.map(fr => fr.name);
        const acceptedInvites = Array.isArray(data.invited_user_ids) ? data.invited_user_ids.length : invitedIds.length;
        const invitesShort = invitedIds.length > 0 && acceptedInvites < invitedIds.length;
        if (invitesShort) {
          showToast(`Invited ${acceptedInvites} of ${invitedIds.length}. The rest can join from the invite link.`);
        }
        const newFlock = { id: f.id, name: f.name, host: authUser?.name || 'You', creatorId: f.creator_id, members: [], invited: invitedNames, memberCount: 1, invitesOut: acceptedInvites > 0, time: formatEventTime(f.event_time || capturedEventTime), eventTime: f.event_time || capturedEventTime, status: 'voting', venue: f.venue_name || 'TBD', venueAddress: place.addr, venueId: venueId, venuePhoto: place.photo, venueRating: place.rating, venuePriceLevel: venuePriceLevel, venueLat: place.lat, venueLng: place.lng, cashPool: null, budgetEnabled: f.budget_enabled || capturedBudget, budgetContext: f.budget_context || capturedBudgetCtx, budgetLocked: false, budgetCeiling: null, ghostModeEnabled: f.ghost_mode_enabled || capturedGhostMode, votes: [], messages: initialMessages };

        hapticSuccess();
        newlyCreatedFlockRef.current = f.id;
        setFlocks(prev => [...prev, newFlock]);
        if (openRef.current) setSelectedFlockId(f.id);
        else if (!invitesShort) showToast(`${f.name} is in your plans.`);
        const held = { flockId: f.id, settled: false, result: null, promise: null };
        held.promise = mintInviteLink(f.id)
          .then((r) => ({ url: r?.url || null }), (err) => ({ error: err }))
          .then((r) => { held.settled = true; held.result = r; return r; });
        inviteLinkRef.current = held;
        setMadeInvited(Array.isArray(data.invited_user_ids)
          ? capturedFriends.filter((fr) => data.invited_user_ids.some((id) => String(id) === String(fr.id))).map((fr) => fr.name)
          : invitedNames);
        setMade(newFlock);
        setIsLoading(false);
      } catch (err) {
        if (!needsEmailVerification(err, 'start a flock')) showToast(userMessage(err, "That flock didn't get created. Try again."), 'error');
        // The form is wiped before the request goes out so the screen feels instant.
        setFlockName(capturedName);
        setFlockFriends(capturedFriends);
        setSelectedVenueForCreate(capturedVenue);
        setFlockCashPool(capturedBudget);
        setFlockBudgetContext(capturedBudgetCtx);
        setFlockGhostMode(capturedGhostMode);
        setFlockDate(capturedDate);
        setFlockTime(capturedTime);
        setIsLoading(false);
      }
    };

    // Read-backs the labels and the footer share.
    const fixedEventIso = selectedVenueForCreate?.event_datetime_utc
      || (selectedVenueForCreate?.event_date && selectedVenueForCreate?.event_time ? `${selectedVenueForCreate.event_date}T${selectedVenueForCreate.event_time}` : null);
    const fixedEventAt = fixedEventIso && !Number.isNaN(new Date(fixedEventIso).getTime()) ? new Date(fixedEventIso) : null;
    const eventAt = fixedEventAt || resolveEventTime(flockDate, flockTime);
    // Tonight at an hour already gone moves on to the next hour still ahead tonight, or to
    // tomorrow when none is left, so the chips never say tonight for tomorrow. A time picked
    // from the clock keeps its time and moves to tomorrow, and it is still the person's pick.
    // A day moved that way comes back to tonight when the time picked next is still ahead.
    useEffect(() => {
      if (fixedEventAt) return;
      // A time nobody picked follows the kind of place picked.
      if (!whenChosen && clockTimeRef.current !== flockTime && !kindHours.choices.includes(flockTime)) {
        autoWhenRef.current = { date: flockDate, time: kindHours.first };
        setFlockTime(kindHours.first);
        return;
      }
      if (flockDate !== 'Tomorrow') movedDayRef.current = false;
      else if (movedDayRef.current && !hourGone(flockTime)) {
        movedDayRef.current = false;
        const auto = autoWhenRef.current;
        if (auto && auto.date === 'Tomorrow' && auto.time === flockTime) autoWhenRef.current = { date: 'Tonight', time: flockTime };
        setFlockDate('Tonight');
        return;
      }
      if (flockDate !== 'Tonight' || !hourGone(flockTime)) return;
      const next = !ownTime && tonightLeft.length > 0 ? { date: 'Tonight', time: tonightLeft[0] } : { date: 'Tomorrow', time: flockTime };
      autoWhenRef.current = ownTime ? null : next;
      if (next.date !== flockDate) {
        movedDayRef.current = true;
        setFlockDate(next.date);
      }
      if (next.time !== flockTime) setFlockTime(next.time);
    });
    // The event's name is the plan's until the person types one: it changes and
    // goes with the event, never over something typed.
    const eventName = selectedVenueForCreate?.event_name || '';
    useEffect(() => {
      const before = nameFromEventRef.current;
      nameFromEventRef.current = eventName;
      if (flockName !== eventName && (!flockName || flockName === before)) setFlockName(eventName);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [eventName]);
    const whenShort = eventAt.toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    const whenLong = longWhen(eventAt);
    const trimmedName = flockName.trim();
    const suggestedToShow = suggestedUsers.filter(u => !flockFriends.some(f => f.id === u.id));
    const openVenuePicker = () => { setPickingVenueForCreate(true); setCurrentTab('explore'); setCurrentScreen('main'); };
    const browseRef = useRef(null);
    const removeVenue = () => {
      setSelectedVenueForCreate(null);
      requestAnimationFrame(() => browseRef.current?.focus({ preventScroll: true }));
    };
    /* The state lives in FlockAppInner, not here, so simply not clearing it is the whole
       fix. */
    const leave = () => { setCurrentScreen('main'); setFlockNameError(''); };

    const goToChat = () => { setCurrentScreen('chatDetail'); };

    // The link for the flock just made.
    const inviteUrlFor = async (flock) => {
      const held = inviteLinkRef.current;
      const early = held && held.flockId === flock.id ? await held.promise : null;
      if (early?.url) return early.url;
      const fresh = await createFlockInviteLink(flock.id);
      if (!fresh?.url) throw new Error("Couldn't make an invite link. Try again.");
      inviteLinkRef.current = { flockId: flock.id, settled: true, result: { url: fresh.url }, promise: Promise.resolve({ url: fresh.url }) };
      return fresh.url;
    };

    const sendLink = async () => {
      if (!made || sendRef.current) return;
      const send = {};
      sendRef.current = send;
      // True once this plan's made step has gone: an answer that comes back then does nothing.
      const late = () => sendRef.current !== send;
      // On the usual path the mint that started with the create has long settled, and the
      // first tap shares.
      const held = inviteLinkRef.current;
      const ready = held && held.flockId === made.id && held.settled && held.result?.url ? held.result.url : null;
      if (!ready) {
        setSending(true);
        try {
          await inviteUrlFor(made);
        } catch (err) {
          if (late()) return;
          // The step stays up: the plan is made, the link is not, and the
          // button is still the way to try again.
          sendRef.current = null;
          setSending(false);
          showToast(userMessage(err, "Couldn't make an invite link. Try again."), 'error');
          return;
        }
        if (late()) return;
        sendRef.current = null;
        setSending(false);
        showToast('Link ready. Tap Send the link again.');
        return;
      }
      setSending(true);
      const url = ready;
      const when = made.time && made.time !== 'TBD' ? made.time : '';
      const text = `${made.name}${when ? `, ${when}` : ''}. Say if you're in, no app needed.`;
      // Web Share where it exists (mobile Safari, Chrome on Android, which is where a
      // texted invite is sent from).
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: made.name, text, url });
          if (late()) return;
          goToChat();
          return;
        } catch (e) {
          if (late()) return;
          if (e?.name === 'AbortError') { goToChat(); return; }
          // fall through to the clipboard
        }
      }
      // Copying can fail on an insecure origin or a denied permission. The chat then
      // opens on its invite sheet with the link on show, to copy by hand.
      try {
        await navigator.clipboard.writeText(url);
        if (late()) return;
        showToast('Invite link copied');
      } catch {
        if (late()) return;
        setFlockInviteSelected([]);
        setFlockInviteSearch('');
        setCopiedInviteUrl(url);
        setShowFlockInviteModal(true);
        showToast("Couldn't copy the link. It's here to copy.", 'error');
      }
      goToChat();
    };

    if (made) {
      return (
        <div key="create-screen-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-card-solid)' }}>
          <DialogBehavior modal={false} onClose={goToChat} />
          {/* The same bar as the form, back arrow included. */}
          <div style={{ padding: '12px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--divider)', backgroundColor: 'var(--bg-card-solid)', flexShrink: 0 }}>
            <button aria-label="Go to the chat" className="hit44" onClick={goToChat} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft(colors.navy, 20)}</button>
            <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0 }}>Start a flock</h1>
          </div>

          <div style={{ flex: 1, padding: '24px 16px 16px', overflowY: 'auto', backgroundColor: 'var(--bg-primary)' }}>
            {/* Stacked, not the opener's side-by-side: a plan name is up to 255
                characters and at 320px a heading beside a 92px bird has about 190px to
                wrap in. */}
            <BirdieStill bird={WARM_BIRD} size={92} eager />
            <h2 ref={madeHeadingRef} tabIndex={-1} style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.01em', fontSize: 'var(--t-display)', fontWeight: '600', color: colors.navy, margin: '14px 0 6px', lineHeight: 1.2, overflowWrap: 'anywhere' }}>{made.name} is made.</h2>
            <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>{madeInvited.length > 0
              ? `${madeInvited.length > 3 ? `${madeInvited.slice(0, 3).join(', ')} and ${madeInvited.length - 3} more` : nameList(madeInvited)} ${madeInvited.length === 1 ? 'is' : 'are'} invited. Send the link to anyone else.`
              : 'Now put it where your friends already are.'}</p>

          {/* The commit, in the shape the Create button has: same class, same padding,
              same radius, same busy state. */}
          <div style={{ marginTop: '24px' }}>
            <button className="hit44 glass-btn glass-primary" onClick={sendLink} disabled={sending} style={{
              width: '100%', padding: '16px', borderRadius: 'var(--r-lg)', border: 'none',
              background: colors.navy,
              color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
              opacity: sending ? 0.6 : 1,
              boxShadow: '0 1px 2px rgba(30,41,59,0.10)',
            }}>
              {sending
                ? <><span aria-hidden="true" style={{ display: 'inline-block', width: '16px', height: '16px', boxSizing: 'border-box', border: '2px solid currentColor', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} /> Getting the link...</>
                : <>{Icons.share('currentColor', 18)} Send the link</>}
            </button>
            <button className="hit44" onClick={goToChat} style={{ width: '100%', height: '44px', marginTop: '8px', borderRadius: 'var(--r-md)', border: 'none', background: 'none', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Not now</button>
          </div>
          </div>
        </div>
      );
    }

    return (
      <div key="create-screen-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-card-solid)' }}>
        <DialogBehavior modal={false} onClose={leave} />
        <div style={{ padding: '12px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--divider)', backgroundColor: 'var(--bg-card-solid)', flexShrink: 0 }}>
          <button aria-label="Back" className="hit44" onClick={leave} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft(colors.navy, 20)}</button>
          <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0 }}>Start a flock</h1>
        </div>

        <div ref={formRef} data-kb-scroll="" style={{ flex: 1, padding: '16px 16px 8px', overflowY: 'auto', backgroundColor: 'var(--bg-primary)' }}>

          {/* An unconfirmed address is said before the form, not after it. */}
          {emailConfirmLine && <div style={{ marginBottom: '16px' }}>{emailConfirmLine}</div>}

          {/* The warm bird, feet on the same line as the words, at a size that reads as
              the brand rather than an icon. */}
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: '14px', padding: '0 2px 20px' }}>
            <BirdieStill bird={WARM_BIRD} size={92} eager style={{ flexShrink: 0 }} />
            <div style={{ flex: 1, minWidth: 0, paddingBottom: '8px' }}>
              <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: 0, lineHeight: 1.3 }}>Name it and say when.</p>
            </div>
          </div>

          <GroupLabel aside={selectedVenueForCreate ? selectedVenueForCreate.name : 'Venue optional'}>The plan</GroupLabel>
          <FormGroup>
            <FormRow>
              <label htmlFor="flock-name-input" style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px' }}>What's the plan?</label>
              <SearchInputLocal aria-invalid={flockNameError ? 'true' : undefined} aria-describedby={flockNameError ? 'flock-name-error' : undefined} key="flock-name-input" id="flock-name-input" maxLength={255} dir="auto" enterKeyHint="done" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} type="text" initialValue={flockName} onCommit={(v) => { setFlockName(v); if (v.trim()) setFlockNameError(''); }} placeholder="Movie night, dinner, party..." style={flockNameError ? { ...styles.input, borderColor: colors.red } : styles.input} autoComplete="off" />
              {flockNameError && (
                <p id="flock-name-error" role="alert" style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.redText, margin: '6px 0 0' }}>{flockNameError}</p>
              )}
            </FormRow>

            {/* A list row, not a dashed button: icon box, what it is, and a chevron
                because it goes to Discover and comes back. */}
            {selectedVenueForCreate ? (
              <FormRow divided>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' }}>
                  <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>Venue</span>
                  <button type="button" className="hit44" aria-label={`Remove ${selectedVenueForCreate.name}`} onClick={removeVenue} style={{ padding: 0, border: 'none', background: 'none', color: 'var(--text-secondary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>Remove</button>
                </div>
                {(() => {
                  /* An event's own image is not Google's and opens nothing. */
                  const v = selectedVenueForCreate;
                  const showPhoto = !!v.photo_url && (!!v.place_id || !isPlacesPhotoUrl(v.photo_url));
                  const photo = showPhoto ? (
                    <img src={v.photo_url} alt="" style={{ width: '48px', height: '48px', borderRadius: 'var(--r-sm)', objectFit: 'cover', flexShrink: 0 }} onError={onVenuePhotoError} />
                  ) : (
                    <div style={{ width: '48px', height: '48px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.mapPin(colors.navy, 20)}</div>
                  );
                  const facts = (
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <p style={{ fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.name}</p>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                        {v.rating && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy }}>{v.rating}</span>}
                        {v.rating && <StarRating rating={v.rating} />}
                        {/* > 0: a free place's level is 0, and React prints a 0. */}
                        {v.price_level > 0 && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '500' }}>{priceLabel(v.price_level)}</span>}
                      </div>
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.addr}</p>
                    </div>
                  );
                  return (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        {v.place_id ? (
                          <button
                            type="button"
                            className="hit44"
                            aria-label={`${v.name}${v.addr ? `, ${v.addr}` : ''}. Open the place.`}
                            onClick={() => openVenueDetail(v.place_id, { name: v.name, formatted_address: v.addr, place_id: v.place_id, rating: v.rating, price_level: v.price_level, photo_url: showPhoto ? v.photo_url : null, photo_attribution: v.photo_attribution || null, lat: v.lat, lng: v.lng })}
                            style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '10px', padding: 0, margin: 0, border: 'none', background: 'none', textAlign: 'left', cursor: 'pointer', color: 'inherit', font: 'inherit' }}
                          >
                            {photo}
                            {facts}
                          </button>
                        ) : (
                          <>
                            {photo}
                            {facts}
                          </>
                        )}
                        <button className="hit44 glass-btn glass-secondary" onClick={openVenuePicker} style={{ padding: '6px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--icon-bg)', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer', flexShrink: 0 }}>Change</button>
                      </div>
                      {/* A Google place's name, rating, address and photo are
                          Google Maps data off a Google map, so the row carries
                          Google's attribution. */}
                      {v.place_id && (
                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                          <GoogleMapsMark />
                        </div>
                      )}
                    </>
                  );
                })()}
              </FormRow>
            ) : (
              <FormRow divided style={{ padding: 0 }}>
                {/* Plain hit44, not glass-secondary: that class paints its own background
                    and border with !important, which would put a box inside the card. */}
                <button ref={browseRef} className="hit44" onClick={openVenuePicker} style={{ width: '100%', padding: '12px', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '12px', borderBottomLeftRadius: '13px', borderBottomRightRadius: '13px' }}>
                  <IconBox>{Icons.mapPin(colors.navy, 18)}</IconBox>
                  <span style={{ flex: 1, minWidth: 0, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>Browse venues</span>
                  <span style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', fontWeight: '600', flexShrink: 0 }}>Optional</span>
                  <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('var(--text-tertiary)', 16)}</span>
                </button>
              </FormRow>
            )}
          </FormGroup>

          <GroupLabel aside={whenShort}>When</GroupLabel>
          <FormGroup>
            {fixedEventAt ? (
            <FormRow>
              <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>When the event is</p>
              <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-secondary)', margin: 0 }}>{whenLong}</p>
            </FormRow>
            ) : (<>
            <FormRow>
              <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>Which day?</p>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                {FLOCK_DAY_CHOICES.map(d => (
                  <ChoiceChip key={d} selected={flockDate === d} disabled={d === 'Tonight' && tonightLeft.length === 0 && !(ownTime && !hourGone(flockTime))} onClick={() => pickDay(d)}>{d === 'Tonight' && kindHours !== EVENING_HOURS ? 'Today' : d}</ChoiceChip>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '6px', marginTop: '6px' }}>
                {dayKeys.map(k => (
                  <ChoiceChip key={k} selected={flockDate === k} onClick={() => pickDay(k)} style={{ padding: '9px 8px', fontSize: 'var(--t-meta)' }}>{dayKeyLabel(k)}</ChoiceChip>
                ))}
                {/* Any later day, up to a year out, from the phone's own date picker. */}
                <label className="hit44" style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '9px 8px', borderRadius: 'var(--r-sm)', border: '1.5px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)', fontWeight: '600', fontSize: 'var(--t-meta)', cursor: 'pointer' }}>
                  Another day
                  <input
                    type="date"
                    aria-label="Pick another day"
                    min={todayKey}
                    max={yearOutKey}
                    value={pickedDayKey || ''}
                    // Desktop browsers open a date input's calendar only from its own icon.
                    onClick={(e) => { try { if (e.currentTarget.showPicker) e.currentTarget.showPicker(); } catch { /* the field still takes a typed date */ } }}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (!DATE_KEY_RE.test(v)) return;
                      if (v < todayKey || v > yearOutKey) {
                        showToast(v < todayKey ? 'That day has passed' : 'Pick a day in the next year', 'error');
                        return;
                      }
                      pickDay(v === todayKey ? 'Tonight' : v === tomorrowKey ? 'Tomorrow' : v);
                    }}
                    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', margin: 0 }}
                  />
                </label>
              </div>
            </FormRow>
            <FormRow divided>
              <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>What time?</p>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {hourChoicesWith(kindHours.choices, flockTime).map(t => (
                  <ChoiceChip key={t} selected={flockTime === t} disabled={flockDate === 'Tonight' && hourGone(t)} onClick={() => pickChipTime(t)} style={{ flex: '1 1 auto', padding: '9px 10px', fontSize: 'var(--t-meta)' }}>{t}</ChoiceChip>
                ))}
                {/* Any other time, a morning included, from the phone's own clock picker. */}
                <AnotherTime value={flockTime} onPick={pickClockTime} style={{ flex: '1 1 auto' }} />
              </div>
            </FormRow>
            </>)}
            {/* The answer the two rows above add up to, on its own row and on
                the page background so it reads as a result, not a caption. */}
            <FormRow divided style={{ padding: '10px 12px', backgroundColor: 'var(--bg-primary)', borderBottomLeftRadius: '13px', borderBottomRightRadius: '13px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.calendar(colors.steel, 14)}</span>
              <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, fontWeight: '600' }}>{whenLong}</p>
            </FormRow>
          </FormGroup>

          {/* 25 is the server's ceiling for one create; more join from the chat. */}
          <GroupLabel aside={flockFriends.length >= 25 ? '25 invited, the most at once. Add more from the chat.' : flockFriends.length > 0 ? `${flockFriends.length} invited` : 'Just you'}>Who</GroupLabel>
          <FormGroup>
            <FormRow>
              {flockFriends.length > 0 ? (
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
                  {flockFriends.map(f => (
                    <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 8px 4px 4px', borderRadius: 'var(--r-xl)', backgroundColor: colors.navyBg, color: 'white' }}>
                      <div style={{ width: '22px', height: '22px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(255,255,255,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-meta)', fontWeight: '500' }}>
                        {f.profile_image_url ? <img src={f.profile_image_url} alt="" style={{ width: '22px', height: '22px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : initialOf(f.name)}
                      </div>
                      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500' }}>{f.name.split(' ')[0]}</span>
                      <button aria-label={`Remove ${f.name}`} className="hit44" onClick={() => setFlockFriends(prev => prev.filter(x => x.id !== f.id))} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '0 2px', display: 'flex', alignItems: 'center' }}>{Icons.x('rgba(255,255,255,0.7)', 12)}</button>
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px', minWidth: 0 }}>
                  <BirdieStill bird={WARM_BIRD} size={54} style={{ flexShrink: 0 }} />
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.45 }}>
                    {suggestedToShow.length > 0
                      ? 'Just you so far. Tap a name below or search for anyone on Flock.'
                      : 'Just you so far. Search for anyone on Flock, or make the flock now and invite people from the chat.'}
                  </p>
                </div>
              )}

              {/* Suggested friends, one tap to add. Meta size, not an eyebrow. */}
              {suggestedToShow.length > 0 && (
                <div style={{ marginBottom: '10px' }}>
                  <p style={{ fontSize: 'var(--t-meta)', fontWeight: '600', color: 'var(--text-tertiary)', margin: '0 0 6px' }}>Suggested</p>
                  <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', paddingBottom: '4px' }}>
                    {suggestedToShow.slice(0, 5).map(user => (
                      <button key={user.id} className="hit44 glass-btn glass-secondary" disabled={flockFriends.length >= 25} onClick={() => setFlockFriends(prev => (prev.length >= 25 ? prev : [...prev, user]))} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 10px', borderRadius: 'var(--r-xl)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', flexShrink: 0, transition: 'opacity 0.15s ease' }}>
                        <div style={{ width: '24px', height: '24px', borderRadius: 'var(--r-pill)', backgroundColor: colors.navyMidBg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', overflow: 'hidden', flexShrink: 0 }}>
                          {user.profile_image_url ? <img src={user.profile_image_url} alt="" style={{ width: '24px', height: '24px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : initialOf(user.name)}
                        </div>
                        <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, whiteSpace: 'nowrap' }}>{user.name.split(' ')[0]}</span>
                        <span style={{ fontSize: 'var(--t-meta)', color: colors.steel, fontWeight: '500' }}>+</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Search input. data-kb-keep="top": with the keys up it goes to
                  the top of the form, so the people it finds get the room. */}
              <div data-kb-keep="top" style={{ position: 'relative' }}>
                {/* Local state, committed on a debounce. See the flock-name
                    field above: the same reason, the same component. */}
                <SearchInputLocal aria-label="Search people by name"
                  type="text"
                  initialValue={inviteSearch}
                  onCommit={handleInviteSearch}
                  placeholder="Search by name..."
                  style={{ ...styles.input, paddingLeft: '36px', paddingRight: inviteSearch ? '36px' : '12px', fontSize: 'var(--t-meta)' }}
                  autoComplete="off"
                />
                <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}>{Icons.search(colors.textTertiary, 14)}</span>
                {inviteSearch && (
                  <button aria-label="Clear search" className="hit44" onClick={() => { setInviteSearch(''); setInviteResults([]); }} style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>{Icons.x(colors.textTertiary, 14)}</button>
                )}
              </div>

              {/* Search results */}
              {inviteSearching && (
                <div style={{ marginTop: '6px' }}>
                  <ListSkeleton count={3} thumb={32} thumbRadius="var(--r-pill)" label="Searching people" />
                </div>
              )}
              {!inviteSearching && inviteSearch.trim().length >= 1 && inviteResults.length > 0 && (
                <div style={{ maxHeight: '160px', overflowY: 'auto', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', marginTop: '6px' }}>
                  {inviteResults.filter(u => !flockFriends.some(f => f.id === u.id)).map((user, i, arr) => (
                    <button className="hit44" key={user.id} disabled={flockFriends.length >= 25} onClick={() => {
                      // 25 at most, as the Suggested row holds it: a 26th
                      // from search made the whole create fail.
                      setFlockFriends(prev => (prev.length >= 25 ? prev : [...prev, user]));
                      setInviteSearch('');
                      setInviteResults([]);
                    }} style={{ width: '100%', padding: '8px 10px', display: 'flex', alignItems: 'center', gap: '10px', border: 'none', borderBottom: i < arr.length - 1 ? `1px solid ${colors.creamDark}` : 'none', backgroundColor: 'var(--bg-card-solid)', cursor: 'pointer', textAlign: 'left' }}>
                      <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', backgroundColor: colors.navyMidBg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-meta)', fontWeight: '500', color: 'white', flexShrink: 0, overflow: 'hidden' }}>
                        {user.profile_image_url ? <img src={user.profile_image_url} alt="" style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : initialOf(user.name)}
                      </div>
                      {/* Name only: GET /api/users/search matches and returns
                          the name, never an address (routes/users.js). */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ fontWeight: '600', fontSize: 'var(--t-label)', color: colors.navy, margin: 0 }}>{user.name}</p>
                      </div>
                      <div style={{ padding: '4px 10px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', color: colors.steel, fontSize: 'var(--t-meta)', fontWeight: '500', flexShrink: 0 }}>Add</div>
                    </button>
                  ))}
                </div>
              )}
              {/* A search that hit a network or server error, not an empty result. */}
              {!inviteSearching && inviteSearchError && (
                <div style={{ textAlign: 'center', padding: '16px 8px', marginTop: '10px' }}>
                  <p role="status" style={{ fontSize: 'var(--t-label)', color: 'var(--accent-red-text, #b91c1c)', margin: 0, lineHeight: 1.5 }}>{inviteSearchError}</p>
                  {searchRetryHelps(inviteSearchError) && (
                    <button type="button" className="hit44" onClick={() => handleInviteSearch(inviteSearch)} style={{ marginTop: '10px', minHeight: '44px', padding: '8px 14px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', background: 'transparent', color: 'var(--text-primary)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
                  )}
                </div>
              )}
              {/* A search that found nobody. Warm bird, because this is about
                  the user's own people rather than a Flock-wide list. */}
              {!inviteSearching && !inviteSearchError && inviteSearch.trim().length >= 1 && inviteResults.length === 0 && (
                <BirdNote
                  layout="row"
                  size={48}
                  bird={WARM_BIRD}
                  title="Nobody by that name"
                  body="Search by the name they signed up with. Not on Flock yet? Make the flock and send them its link."
                  style={{ marginTop: '10px' }}
                />
              )}
            </FormRow>
          </FormGroup>

          <GroupLabel aside={flockCashPool ? `On, for ${flockBudgetContext}` : 'Off'}>Money</GroupLabel>
          <FormGroup>
            <FormRow>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <IconBox>{Icons.nestEgg(colors.navy, 18)}</IconBox>
                <span style={{ flex: 1, minWidth: 0, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>Group budget</span>
                <Toggle label="Group budget" on={flockCashPool} onChange={() => setFlockCashPool(!flockCashPool)} />
              </div>
            </FormRow>
            {flockCashPool && (
              <>
                <FormRow divided>
                  <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>What's this for?</p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {['dinner', 'drinks', 'movie', 'concert', 'activity'].map(ctx => (
                      <ChoiceChip key={ctx} selected={flockBudgetContext === ctx} onClick={() => setFlockBudgetContext(ctx)} style={{ padding: '7px 13px', fontSize: 'var(--t-meta)', textTransform: 'capitalize' }}>
                        {ctx}
                      </ChoiceChip>
                    ))}
                  </div>
                </FormRow>
                <FormRow divided>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <IconBox>{Icons.eyeOff(colors.navy, 18)}</IconBox>
                    <span style={{ flex: 1, minWidth: 0, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>Ghost mode</span>
                    <Toggle label="Ghost mode" on={flockGhostMode} onChange={() => setFlockGhostMode(!flockGhostMode)} />
                  </div>
                </FormRow>
              </>
            )}
          </FormGroup>
          {/* Room for the keyboard, sized by useScrollBoxKeyboard. Last, and
              never given a style here. */}
          <div ref={kbSpacerRef} aria-hidden="true" />
        </div>

        {/* The read-back, then the commit. */}
        <div style={{ padding: '10px 16px 16px', flexShrink: 0, backgroundColor: 'var(--bg-card-solid)', borderTop: '1px solid var(--divider)' }}>
          {trimmedName && (
            <p style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: '0 0 2px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{trimmedName}</p>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '0 0 10px', minWidth: 0 }}>
            <span style={{ fontSize: 'var(--t-meta)', fontWeight: '700', color: colors.navy, whiteSpace: 'nowrap', flexShrink: 0 }}>
              {whenShort}
            </span>
            <span aria-hidden="true" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', flexShrink: 0 }}>·</span>
            <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', fontWeight: '500', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
              {dmTarget ? (dmHeldBack ? `${dmFirstName || dmTarget.name} has not accepted yet` : `Just ${dmTarget.name}`) : flockFriends.length === 0 ? 'Just you so far' : `You and ${flockFriends.length} more`}
              {/* The venue is read back for a direct message too: it goes into that
                  thread as a card now, so leaving it off said less than the tap does. */}
              {selectedVenueForCreate && !dmHeldBack ? ` at ${selectedVenueForCreate.name}` : ''}
              {!selectedVenueForCreate && !dmTarget ? ', venue by vote' : ''}
            </span>
          </div>
          <button className="hit44 glass-btn glass-primary" onClick={handleCreate} disabled={isLoading} style={{
            width: '100%', padding: '16px', borderRadius: 'var(--r-lg)', border: 'none',
            background: colors.navy,
            color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer',
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px',
            opacity: isLoading ? 0.6 : 1,
            boxShadow: '0 1px 2px rgba(30,41,59,0.10)',
          }}>
            {isLoading
              ? <><span aria-hidden="true" style={{ display: 'inline-block', width: '16px', height: '16px', boxSizing: 'border-box', border: '2px solid currentColor', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} /> Creating...</>
              : dmTarget
                ? <>{Icons.chat('currentColor', 18)} Message {dmFirstName || dmTarget.name}</>
                : <>{Icons.startFlock('currentColor', 18)} Create flock</>}
          </button>
        </div>
      </div>
    );
}
