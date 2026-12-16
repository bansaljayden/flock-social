/**
 * START A FLOCK, THE CREATE SCREEN
 *
 * The screen behind the Nest's primary call to action: name the plan, pick
 * an optional venue, choose the day and the hour, invite people, and turn
 * the anonymous group budget on. It was 446 lines of App.js, declared as an
 * arrow function inside FlockAppInner and called rather than mounted. It
 * moved out on 2026-09-01, the ninth screen of the sweep that began with the
 * venue owner dashboard, for the reason every one of the eight before it
 * moved: a single file holding every screen in the product is a file nobody
 * can review.
 *
 * WHY THIS ONE IS A STATIC IMPORT
 *
 * The same call the flock chat, the DM thread and the flock plan detail
 * screen made. This is the first screen of the core loop and one of the two
 * calls to action a brand new account is given on an empty Nest, so
 * React.lazy would move it off the boot chunk and charge a round trip, plus
 * an empty Suspense fallback on a congested network, in front of a screen the
 * person opened deliberately. The flock chat header priced that exact trade
 * with three production builds and it came out negative for a screen users
 * open immediately. No fresh byte number was measured here, for the reason
 * DmDetail.js gives: the reasoning decides it, and inventing a number would
 * be worse than citing the sibling that measured one.
 *
 * WHY EVERYTHING ARRIVES AS A PROP
 *
 * The old arrow function closed over 61 names. Forty-one are declared in
 * FlockAppInner: the form state, the setters behind it, the invite search
 * handler, the shared style objects and the Toggle control. Thirteen more
 * are module-level helpers, constants and components that App.js declares
 * once, so they stay declared there and arrive here. Those 54 are the
 * parameters below, built at the call site with object shorthand so the name
 * there and the parameter here cannot drift apart. The remaining seven are
 * module imports App.js already pulls in from '../services/api',
 * '../services/haptics', '../components/ui/BirdieBird' and
 * '../components/ui/Icons', so this file imports them straight from the
 * source rather than taking them as props (createFlockInviteLink became the
 * eighth on 2026-09-16, for the made step at the bottom of this header; it
 * is the same kind of import). The names were not read off the
 * page. They came from a Babel scope walk of the block, every referenced
 * identifier whose binding resolves outside it, and the parameter list below
 * and the props object at the call site were both generated from that one
 * array, so they cannot drift apart.
 *
 * The state and the effects behind these props deliberately did NOT move.
 * They live in FlockAppInner, which does not unmount when the user leaves
 * this screen, so a half-typed plan name, the friends already picked and the
 * chosen day and hour all survive a trip elsewhere exactly as they did
 * before. selectedVenueForCreate is the one that matters most: Browse venues
 * navigates to the Discover tab and comes back, so the picked venue has to
 * outlive a screen change or the control would lose the answer it just
 * collected.
 *
 * Toggle arrives as a prop rather than an import because it is still
 * declared inside FlockAppInner, and that is neither new nor an oversight.
 * This screen was called rather than mounted before the move, so Toggle was
 * already rebuilt on every render of the shell; moving the screen out does
 * not change that, because this is a move and not a fix. What did change is
 * who can see it: remountedSurfaces.test.js used to reach Toggle by walking
 * FlockAppInner's own JSX, and the mount is in this file now, so that suite
 * was widened in the same change to sweep the components FlockAppInner
 * declares and hands to a screen.
 *
 * The move on 2026-09-01 carried the old block across verbatim. Later the
 * same day the RENDER half was rebuilt after a TestFlight report, to be more
 * detailed and better looking, to follow the design standard, and to carry
 * one or two of the bird graphics, so the JSX below is
 * no longer a character-for-character copy of the deleted lines. handleCreate,
 * StarRating, priceLabel and dmTarget are untouched, every control is still
 * wired to exactly the prop it was wired to, and every string a test or the
 * Maestro flow reads is still here: the h1 "Start a flock", the "Create
 * Flock" submit, the "Movie night, dinner, party..." placeholder, the "Search
 * by name..." invite field and every aria-label.
 *
 * WHAT THE REBUILD CHANGED, AND WHY
 *
 * The screen read as a settings form: four containers of equal weight, each
 * under an uppercase micro eyebrow, with one small mascot at the top and the
 * commit button under the budget toggle. Now:
 *
 *   - The warm bird opens the screen at a size that reads as a brand moment,
 *     beside the one sentence a first-time user needs. Warm, not cobalt: in
 *     this app cobalt Birdie is the AI (ChatDetail.js records the rule), and
 *     starting a flock is a thing people do, not a thing Birdie does.
 *   - Group labels sit outside their containers at the section-label size
 *     (DESIGN-STANDARD section S, rule 4). index.css caps micro eyebrows at two per
 *     screen and there are four groups here, so the eyebrow label FormGroup
 *     draws is not used; GroupLabel below is the same shape the You tab uses.
 *     The label row also carries the group's current answer on the right,
 *     the way a settings row shows its value inline (section S, rule 2).
 *   - The venue and budget controls are rows in the shape every other list
 *     row in the app has: a 32px icon box, a title, and the control at the
 *     right edge.
 *   - The roster row shows the second bird while the plan is just you, the
 *     exact composition FlockDetail uses for the same fact, and the bird
 *     leaves the moment a person is added.
 *   - The footer reads the whole plan back, name included, before it asks
 *     for the tap.
 *
 * Nothing on the screen claims a feature that does not ship. The small grey
 * explainer lines under the controls went on 2026-11-28 (no fine print
 * anywhere in the app); each row says what it is and nothing more.
 *
 * THE LAST STEP OF CREATE IS THE LINK (2026-09-16)
 *
 * Production told the story: three real flocks, and every one of them had
 * exactly one member. The room a person landed in after Create Flock was
 * empty, and the way to fill it, the guest invite link, sat two taps deep
 * behind Invite friends in that empty room, an afterthought after the moment
 * that made them want it. So the form no longer ends in the chat. A
 * successful create does everything it did before, except navigate: the
 * flock row, the selection and the skip-history ref are all set, and the
 * screen swaps the form for one step that says the plan is made and asks
 * for the one thing that makes it a group, sending the link where the
 * friends already are. The invite link is minted the moment the flock
 * exists, into a ref, so the tap on Send the link does not wait on a round
 * trip it could have started earlier; if that early mint failed, the tap
 * mints on the spot and says so if it fails again. The share itself is the
 * ladder the chat's invite sheet already uses (Web Share, a decline is not
 * an error, clipboard when there is no sheet), and every exit from the step,
 * including the one that declines, lands in the chat. The chat is now the
 * SECOND thing the creator sees, and the first thing they did was send the
 * link.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ChoiceChip, FLOCK_DAY_CHOICES, FLOCK_HOUR_CHOICES, FormGroup, FormRow } from '../components/ui/FormBits';
import { createFlock as apiCreateFlock, createFlockInviteLink, sendMessage as apiSendMessage } from '../services/api';
import { hapticSuccess } from '../services/haptics';
import useScrollBoxKeyboard from '../hooks/useScrollBoxKeyboard';
import { BirdieStill, BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import { GoogleMapsMark, isPlacesPhotoUrl } from '../components/ui/GoogleCredit';

// The group signpost, outside the container. Section-label size in tertiary
// grey, with an optional right-aligned value so the label row answers "what
// is this set to" without the eye dropping into the card. Module scope on
// purpose: a component declared inside the screen body is a new type on
// every render and React remounts its subtree each time.
const GroupLabel = ({ children, aside }) => (
  <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '10px', margin: '0 4px 6px' }}>
    <h2 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-tertiary)', margin: 0 }}>{children}</h2>
    {aside && (
      <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-tertiary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{aside}</span>
    )}
  </div>
);

// The 32px icon box the You tab's rows lead with. One per row, never a grid
// of them, which is the difference between a list row and the tile grid A14
// bans.
const IconBox = ({ children }) => (
  <div aria-hidden="true" style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{children}</div>
);

export default function CreateScreen({
  // Module-level helpers, constants and components that live in App.js and
  // are shared with screens other than this one, or are simply declared once
  // there, so they stay declared there and arrive here.
  DialogBehavior,
  ListSkeleton,
  SearchInputLocal,
  formatEventTime,
  isServerId,
  onVenuePhotoError,
  persistFailedFlockMessage,
  resolveEventTime,
  // Everything else is declared in FlockAppInner and stays declared there.
  Toggle,
  authUser,
  colors,
  // The confirm-your-email line App.js draws on the Nest, or null for a
  // confirmed account. Built there, once, so the two screens say the same
  // thing; see components/EmailConfirmLine.js.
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
  needsEmailVerification,
  newlyCreatedFlockRef,
  // The venue sheet, for the picked venue's photo and name.
  openVenueDetail,
  selectedVenueForCreate,
  // The plan, said in the direct message a one-person plan becomes.
  sendPlanToDm,
  setCurrentScreen,
  setCurrentTab,
  setFlockBudgetContext,
  setFlockCashPool,
  setFlockDate,
  setFlockFriends,
  setFlockGhostMode,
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
  showToast,
  startNewDmWithUser,
  styles,
  suggestedUsers,
}) {
    const priceLabel = (level) => {
      if (!level) return '';
      return '$'.repeat(level);
    };

    // System stars, not a local drawing. The hand-rolled version predated the
    // icon system, reused id="halfStar" on every instance (duplicate DOM ids),
    // and was five silent glyphs. Rounding replaces the half-star gradient:
    // every other star row in the app rounds, and the exact figure is carried
    // by the label and the number printed beside the row.
    const StarRating = ({ rating }) => {
      if (!rating) return null;
      return (
        <div role="img" aria-label={`${rating} out of 5 stars`} style={{ display: 'flex', gap: '1px' }}>
          {[1, 2, 3, 4, 5].map(s => <React.Fragment key={s}>{s <= Math.round(rating) ? Icons.starFilled(colors.amber, 12) : Icons.star('var(--star-empty)', 12)}</React.Fragment>)}
        </div>
      );
    };

    // Exactly one person picked, and that person is a real account. The whole
    // footer changes shape around this: what the button does, what it says, and
    // what the read-back line above it claims is about to happen.
    const dmTarget = flockFriends.length === 1 && flockFriends[0]?.id ? flockFriends[0] : null;
    const dmFirstName = dmTarget ? String(dmTarget.name || '').split(' ')[0] : '';
    // A direct message needs no name, so the "give the flock a name" line from
    // an earlier tap goes the moment one person is picked. It stayed up, red
    // and announced as invalid, under a button that now read Message.
    useEffect(() => {
      if (dmTarget && flockNameError) setFlockNameError('');
    }, [dmTarget, flockNameError, setFlockNameError]);
    // Did the person pick the day or the hour? Tonight at 9 PM is where the
    // form starts (App.js flockDate and flockTime), so only a move off it is a
    // choice. A direct message with no name and no venue still says a time
    // that was picked, and says nothing for one that was not.
    const whenChosen = flockDate !== 'Tonight' || flockTime !== '9 PM';

    // THE MADE STEP'S STATE, and it is local on purpose. `made` holds the
    // flock row the create just returned, and it is null for the life of
    // the form; App.js unmounts this screen the moment currentScreen moves,
    // so the step cannot outlive its flock or greet the next plan. The
    // invite link lives in a ref rather than state because nothing renders
    // it: it is minted the moment the flock exists and read once, by the tap
    // that sends it. `sending` is what the primary button reads while the
    // link is fetched and the share sheet is up.
    const [made, setMade] = useState(null);
    const [sending, setSending] = useState(false);
    const inviteLinkRef = useRef(null);
    const madeHeadingRef = useRef(null);
    // The form's fields stay above the keyboard. Friends are searched for low
    // on this screen, and on an iPhone the box and everybody it found sat
    // under the keys with no scroll left to bring them up.
    const formRef = useRef(null);
    const kbSpacerRef = useRef(null);
    useScrollBoxKeyboard(formRef, kbSpacerRef);
    useEffect(() => {
      if (!made) return;
      // Focus lands on the heading so a screen reader announces the swap
      // from the form to the made step, the same reason the name input takes
      // focus on a validation miss. A detached node throws and does not
      // matter.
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
      // ONE PERSON MEANS A DIRECT MESSAGE, AND THE SCREEN SAYS SO FIRST.
      //
      // Two people is a conversation, not a plan with a roster, so this path
      // stays. What it used to do is the defect: it fired silently from a
      // button labelled Create Flock, under a footer reading "You and 1 more",
      // and then wiped the name, the venue, the date, the time and the budget
      // on the way out, with no toast and no undo. The footer and the button
      // now name the DM and the person before the tap (see dmTarget below), and
      // NOTHING is cleared here.
      //
      // AND THE PLAN GOES WITH IT (2026-12-15). The thread this opened was
      // empty: the name, the day and hour and the venue all stayed behind on
      // this form, so the plan had to be typed a second time into the chat.
      // It is now said there, by the DM's own send path: the name and the
      // time as one line, then the venue as the card every other "share a
      // place" door posts (lib/planAsDm.js). App.js clears the form once the
      // server has stored the plan, the way a made flock clears it. Until
      // then everything typed is still here, which is where it stays while a
      // send is refused (somebody who has not accepted a friend request yet):
      // come back, add a second person, and it is a flock.
      const invitedFriends = flockFriends.filter(f => f.id);
      if (invitedFriends.length === 1) {
        const friend = invitedFriends[0];
        startNewDmWithUser({ id: friend.id, name: friend.name, profile_image_url: friend.profile_image_url || null });
        sendPlanToDm(friend.id, { name: flockName.trim(), when: whenLong, venue: selectedVenueForCreate, whenChosen });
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
      // The day and the hour go back to where the form starts them too. They
      // used to stay, and `whenChosen` above reads a day or hour that is
      // anywhere else as one the person picked: the next person messaged from
      // an otherwise empty form was sent this flock's time.
      const capturedDate = flockDate;
      const capturedTime = flockTime;
      setFlockDate('Tonight'); setFlockTime('9 PM');

      try {
        const data = await apiCreateFlock({ name: capturedName, venue_name: venueName, venue_address: venueAddr, venue_id: venueId, venue_latitude: venueLat || undefined, venue_longitude: venueLng || undefined, venue_rating: venueRating || undefined, venue_photo_url: venuePhoto || undefined, event_time: capturedEventTime, invited_user_ids: invitedIds.length > 0 ? invitedIds : undefined, budget_enabled: capturedBudget || undefined, budget_context: capturedBudget ? capturedBudgetCtx : undefined, ghost_mode_enabled: capturedBudget ? capturedGhostMode : undefined });
        const f = data.flock;
        const initialMessages = [];
        if (venueName) {
          const venueCardData = { name: venueName, addr: venueAddr, place_id: venueId, photo_url: venuePhoto, rating: venueRating, stars: venueRating, price: venuePriceLevel ? '$'.repeat(venuePriceLevel) : null, price_level: venuePriceLevel, type: capturedVenue?.type || (capturedVenue?.types?.[0] ? capturedVenue.types[0].replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Place'), category: capturedVenue?.category || null, crowd: (typeof capturedVenue?.crowd === 'number' ? capturedVenue.crowd : null), lat: venueLat, lng: venueLng };
          const venueCardTempId = Date.now();
          initialMessages.push({
            id: venueCardTempId,
            sender: 'You',
            senderId: authUser?.id,
            time: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
            text: `Check out ${venueName}!`,
            reactions: [],
            message_type: 'venue_card',
            venue_data: venueCardData,
            pending: true,
          });
          // THE CARD THAT STARTS THE PLAN, and it used to be fire and forget.
          //
          // This is the first thing everyone invited sees, and the whole
          // reason it is posted as a message rather than held on the flock
          // row. The old `.catch(() => {})` meant a refused write left the
          // card sitting in the creator's chat and nowhere else: they had
          // shared the venue, nobody else had it, and nothing on either
          // screen said so. It now rides the same pending / failed contract
          // as every other chat message, so a miss shows "Didn't send. Tap
          // to retry" on the card itself and retryFailedMessage resends it.
          apiSendMessage(f.id, `Check out ${venueName}!`, { message_type: 'venue_card', venue_data: venueCardData })
            .then((sent) => {
              // isServerId for the same reason transmitFlockMessage uses it:
              // adopting anything the server did not issue puts a settled
              // bubble into mergeHistory's id comparison forever.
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
              persistFailedFlockMessage(f.id, { id: venueCardTempId, sender: 'You', senderId: authUser?.id, time: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), text: `Check out ${venueName}!`, reactions: [], message_type: 'venue_card', venue_data: venueCardData, failed: true });
              if (err?.sessionExpired) return;
              const lead = "The flock is created, but the venue card didn't reach the chat.";
              showToast(err?.message ? `${lead} ${err.message}` : `${lead} Tap it to retry.`, 'error');
            });
        }
        const invitedNames = capturedFriends.map(fr => fr.name);
        // The server drops invitees it could not seat (a blocked pair, the
        // hourly budget, someone who takes plan invites from friends only) and
        // echoes the ids it kept; the chat header used to count everyone asked
        // for. The echo sits beside the flock in the answer, which is
        // { flock, invited_user_ids }, not on the flock row: from 2026-09-04
        // to 2026-11-02 this read the list off `f`, which never has it, so
        // the count always fell back to everyone asked for and the toast
        // never showed. An answer without the list still falls back that way,
        // rather than claiming anyone was left out.
        const acceptedInvites = Array.isArray(data.invited_user_ids) ? data.invited_user_ids.length : invitedIds.length;
        if (invitedIds.length > 0 && acceptedInvites < invitedIds.length) {
          showToast(`Invited ${acceptedInvites} of ${invitedIds.length}. The rest can join from the invite link.`);
        }
        const newFlock = { id: f.id, name: f.name, host: authUser?.name || 'You', creatorId: f.creator_id, members: [], invited: invitedNames, memberCount: 1, time: formatEventTime(f.event_time || capturedEventTime), eventTime: f.event_time || capturedEventTime, status: 'voting', venue: f.venue_name || 'TBD', venueAddress: venueAddr, venueId: venueId, venuePhoto: venuePhoto, venueRating: venueRating, venuePriceLevel: venuePriceLevel, venueLat: venueLat, venueLng: venueLng, cashPool: null, budgetEnabled: f.budget_enabled || capturedBudget, budgetContext: f.budget_context || capturedBudgetCtx, budgetLocked: false, budgetCeiling: null, ghostModeEnabled: f.ghost_mode_enabled || capturedGhostMode, votes: [], messages: initialMessages };

        // Everything the chat will need is in place before anyone sees it:
        // the ref that tells the chat's mount effect to skip the history
        // fetch (App.js consumes it only when currentScreen becomes
        // 'chatDetail', so it keeps for as long as the made step is up), the
        // flock row, and the selection. What no longer happens here is the
        // navigation. The last step of create is the link (see the header),
        // so the screen swaps to the made step instead, and the invite link
        // starts minting now, into a ref, so the tap that sends it does not
        // pay for a round trip that could already be over. The promise never
        // rejects: it settles to { url } or { error }, and inviteUrlFor is
        // the one place that reads it, so a refused mint is neither an
        // unhandled rejection nor a swallowed one. It is retried on the tap.
        hapticSuccess();
        newlyCreatedFlockRef.current = f.id;
        setFlocks(prev => [...prev, newFlock]);
        setSelectedFlockId(f.id);
        // `settled` and `result` are read by the tap: a link already in hand
        // is shared on that tap, a link still minting is waited for and
        // shared on the next one (see sendLink for why).
        const held = { flockId: f.id, settled: false, result: null, promise: null };
        held.promise = createFlockInviteLink(f.id)
          .then((r) => ({ url: r?.url || null }), (err) => ({ error: err }))
          .then((r) => { held.settled = true; held.result = r; return r; });
        inviteLinkRef.current = held;
        setMade(newFlock);
        setIsLoading(false);
      } catch (err) {
        if (!needsEmailVerification(err, 'start a flock')) showToast(err.message || "That flock didn't get created. Try again.", 'error');
        // The form is wiped before the request goes out so the screen feels
        // instant. That is fine when it works, and cruel when it does not: a
        // failed create used to leave the user staring at an empty form with
        // the name, the friends, the venue and the budget setting all gone.
        // Put every captured value back so the retry is one tap.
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

    // Read-backs the labels and the footer share. All of it is state the user
    // set on this screen; nothing here is computed from anything else.
    // A flock started from an event is for the event's own instant, not for
    // Tonight at 9: the chips used to win and the plan landed on the wrong day.
    const fixedEventIso = selectedVenueForCreate?.event_datetime_utc
      || (selectedVenueForCreate?.event_date && selectedVenueForCreate?.event_time ? `${selectedVenueForCreate.event_date}T${selectedVenueForCreate.event_time}` : null);
    const fixedEventAt = fixedEventIso && !Number.isNaN(new Date(fixedEventIso).getTime()) ? new Date(fixedEventIso) : null;
    const eventAt = fixedEventAt || resolveEventTime(flockDate, flockTime);
    // The event's name is the obvious name for the plan; seeded once into an
    // empty box, never over something typed.
    const eventName = selectedVenueForCreate?.event_name || '';
    useEffect(() => {
      if (eventName && !flockName) setFlockName(eventName);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [eventName]);
    const whenShort = eventAt.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    const whenLong = eventAt.toLocaleString([], { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const trimmedName = flockName.trim();
    const suggestedToShow = suggestedUsers.filter(u => !flockFriends.some(f => f.id === u.id));
    const openVenuePicker = () => { setPickingVenueForCreate(true); setCurrentTab('explore'); setCurrentScreen('main'); };
    /* LEAVING IS NOT DISCARDING. This used to clear the name, the invited
       friends, the search box and the chosen venue on the way out, which
       made the header comment above this file untrue: it promises that a
       half-typed plan survives a trip elsewhere, and the back arrow was
       quietly deleting it. There is no confirmation prompt either, so one
       mis-tap threw away a name, four invitations and a venue.

       The state lives in FlockAppInner, not here, so simply not clearing it
       is the whole fix. The successful-create path already resets
       everything, and openVenuePicker deliberately never cleared, which is
       why browsing for a venue and coming back has always worked. Only the
       inline error is dropped, because a stale validation message about a
       field you have since left is noise. */
    const leave = () => { setCurrentScreen('main'); setFlockNameError(''); };

    /* THE MADE STEP. Every door out of it leads to the chat, because the
       flock exists and the chat is where it lives; a step that could strand
       a person on a screen for a plan that is already made would be worse
       than the empty room it replaces. selectedFlockId was set on the way in,
       so the chat opens on this flock. */
    const goToChat = () => { setCurrentScreen('chatDetail'); };

    // The link for the flock just made. The early mint is awaited first; if
    // it came back without a url (refused, or a shape this build does not
    // know) the mint runs again right here, and its error is the one the
    // person is told about. A link the server hands back a second time is
    // the same link: the route returns the existing one unless regenerate is
    // asked for, and nothing here asks.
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
      if (!made || sending) return;
      // THE SHARE SHEET SPENDS THE TAP. navigator.share only opens inside the
      // tap's own activation, and an await on the network uses it up, so a
      // link that is not already in hand is fetched on THIS tap and shared on
      // the NEXT one: the toast says the link is ready and the button is still
      // there. On the usual path the mint that started with the create has
      // long settled, and the first tap shares.
      const held = inviteLinkRef.current;
      const ready = held && held.flockId === made.id && held.settled && held.result?.url ? held.result.url : null;
      if (!ready) {
        setSending(true);
        try {
          await inviteUrlFor(made);
        } catch (err) {
          // The step stays up: the plan is made, the link is not, and the
          // button is still the way to try again.
          setSending(false);
          showToast(err?.message || "Couldn't make an invite link. Try again.", 'error');
          return;
        }
        setSending(false);
        showToast('Link ready. Tap Send the link again.');
        return;
      }
      setSending(true);
      const url = ready;
      // What the share sheet carries: the plan, when it is if a time was set
      // (formatEventTime answers 'TBD' when the server has none, the same
      // rule the chat header reads), and what tapping the link gets you. One
      // line, because that is what a group chat shows of it.
      const when = made.time && made.time !== 'TBD' ? made.time : '';
      const text = `${made.name}${when ? `, ${when}` : ''}. Say if you're in, no app needed.`;
      // Web Share where it exists (mobile Safari, Chrome on Android, which is
      // where a texted invite is sent from). Backing out of the sheet is an
      // AbortError, and it is the person's answer, not a failure: they still
      // go to the chat, where Invite friends holds the same link. Any other
      // refusal falls through to the clipboard.
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: made.name, text, url });
          goToChat();
          return;
        } catch (e) {
          if (e?.name === 'AbortError') { goToChat(); return; }
          // fall through to the clipboard
        }
      }
      // Copying can fail on an insecure origin or a denied permission. The
      // chat's Invite friends sheet shows the link as text for exactly that
      // case, so the person is sent there and told where it is.
      try {
        await navigator.clipboard.writeText(url);
        showToast('Invite link copied');
      } catch {
        showToast("Couldn't copy the link. It's under Invite friends in the chat.", 'error');
      }
      goToChat();
    };

    if (made) {
      return (
        <div key="create-screen-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-card-solid)' }}>
          <DialogBehavior modal={false} onClose={goToChat} />
          {/* The same bar as the form, back arrow included. Back from a plan
              that is already made cannot un-make it, so it goes where every
              door here goes, the plan's chat, as Escape and the system back
              do. A bar with no way out read as a dead end. */}
          <div style={{ padding: '12px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--divider)', backgroundColor: 'var(--bg-card-solid)', flexShrink: 0 }}>
            <button aria-label="Go to the chat" className="hit44" onClick={goToChat} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft(colors.navy, 20)}</button>
            <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0 }}>Start a flock</h1>
          </div>

          <div style={{ flex: 1, padding: '24px 16px 16px', overflowY: 'auto', backgroundColor: 'var(--bg-primary)' }}>
            {/* Stacked, not the opener's side-by-side: a plan name is up to
                255 characters and at 320px a heading beside a 92px bird has
                about 190px to wrap in. The bird is the warm one for the reason
                the opener gives, and eager because it is the first paint of
                this step. overflowWrap because a name with no spaces must
                still break rather than run off the edge. */}
            <BirdieStill bird={WARM_BIRD} size={92} eager />
            <h2 ref={madeHeadingRef} tabIndex={-1} style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.01em', fontSize: 'var(--t-display)', fontWeight: '600', color: colors.navy, margin: '14px 0 6px', lineHeight: 1.2, overflowWrap: 'anywhere' }}>{made.name} is made.</h2>
            <p style={{ fontSize: 'var(--t-body)', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.5 }}>Now put it where your friends already are.</p>

          {/* The commit, in the shape the Create button has: same class, same
              padding, same radius, same busy state. Not now is the quiet
              second door VerifyEmailSheet draws under its primary, and it is
              never disabled: a mint that hangs must not hold the person on
              this screen. Both sit right under the line they answer, where
              they were pinned to the foot of the screen under about 60% of
              empty cream. */}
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

          {/* An unconfirmed address is said before the form, not after it.
              POST /api/flocks refuses an unconfirmed account, and the only
              place that used to say so was the sheet the refusal raised,
              after the name, the time and the invites were all filled in.
              The form stays usable: everything typed here survives leaving
              the screen, so somebody can fill it in, confirm, and come back. */}
          {emailConfirmLine && <div style={{ marginBottom: '16px' }}>{emailConfirmLine}</div>}

          {/* THE OPENER. The warm bird, feet on the same line as the words,
              at a size that reads as the brand rather than an icon. Eager,
              because this is the first paint of the screen and a lazy photo
              here pops in after the form. One sentence of orientation for
              the person who has never made a flock; nothing to scroll past
              for the person who has. */}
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
              <SearchInputLocal aria-invalid={flockNameError ? 'true' : undefined} aria-describedby={flockNameError ? 'flock-name-error' : undefined} key="flock-name-input" id="flock-name-input" maxLength={255} enterKeyHint="done" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} type="text" initialValue={flockName} onCommit={(v) => { setFlockName(v); if (v.trim()) setFlockNameError(''); }} placeholder="Movie night, dinner, party..." style={flockNameError ? { ...styles.input, borderColor: colors.red } : styles.input} autoComplete="off" />
              {flockNameError && (
                <p id="flock-name-error" role="alert" style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.redText, margin: '6px 0 0' }}>{flockNameError}</p>
              )}
            </FormRow>

            {/* VENUE. A list row, not a dashed button: icon box, what it is,
                and a chevron because it goes to Discover and comes back. Once a venue is picked the same row
                holds the photo and the facts instead, with Change at the edge. */}
            {selectedVenueForCreate ? (
              <FormRow divided>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px', marginBottom: '8px' }}>
                  <span style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>Venue</span>
                  <span style={{ fontSize: 'var(--t-micro)', color: 'var(--text-tertiary)', fontWeight: '600' }}>Optional</span>
                </div>
                {(() => {
                  /* A Google place's photo and name open its venue sheet,
                     which credits the photo in full, so the 48px photo goes
                     uncredited here as a thumbnail (components/ui/GoogleCredit.js).
                     An event's own image is not Google's and opens nothing. A
                     Google photo with no place id has no sheet behind it, so
                     it is not drawn. */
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
                {/* Plain hit44, not glass-secondary: that class paints its own
                    background and border with !important, which would put a
                    box inside the card. A row is flat; the hairline above it
                    is the frame. */}
                <button className="hit44" onClick={openVenuePicker} style={{ width: '100%', padding: '12px', border: 'none', backgroundColor: 'transparent', cursor: 'pointer', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '12px', borderBottomLeftRadius: '13px', borderBottomRightRadius: '13px' }}>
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
                  <ChoiceChip key={d} selected={flockDate === d} onClick={() => setFlockDate(d)}>{d}</ChoiceChip>
                ))}
              </div>
            </FormRow>
            <FormRow divided>
              <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: '0 0 8px' }}>What time?</p>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {FLOCK_HOUR_CHOICES.map(t => (
                  <ChoiceChip key={t} selected={flockTime === t} onClick={() => setFlockTime(t)} style={{ flex: '1 1 auto', padding: '9px 10px', fontSize: 'var(--t-meta)' }}>{t}</ChoiceChip>
                ))}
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
              {/* THE ROSTER. Picked people as chips. While it is just you, the
                  second bird sits here beside the fact, the same composition
                  FlockDetail uses for a plan with one accepted member, and it
                  leaves the moment someone is added. */}
              {flockFriends.length > 0 ? (
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
                  {flockFriends.map(f => (
                    <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 8px 4px 4px', borderRadius: 'var(--r-xl)', backgroundColor: colors.navyBg, color: 'white' }}>
                      <div style={{ width: '22px', height: '22px', borderRadius: 'var(--r-pill)', backgroundColor: 'rgba(255,255,255,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 'var(--t-meta)', fontWeight: '500' }}>
                        {f.profile_image_url ? <img src={f.profile_image_url} alt="" style={{ width: '22px', height: '22px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : f.name[0]?.toUpperCase()}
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
                          {user.profile_image_url ? <img src={user.profile_image_url} alt="" style={{ width: '24px', height: '24px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : user.name[0]?.toUpperCase()}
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
                        {user.profile_image_url ? <img src={user.profile_image_url} alt="" style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', objectFit: 'cover' }} /> : user.name[0]?.toUpperCase()}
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
              {/* A search that hit a network or server error, not an empty
                  result. Its own line, so "Nobody by that name" never stands in
                  for "the search did not run". */}
              {!inviteSearching && inviteSearchError && (
                <p role="status" style={{ fontSize: 'var(--t-label)', color: 'var(--accent-red-text, #b91c1c)', textAlign: 'center', padding: '16px 8px', margin: '10px 0 0', lineHeight: 1.5 }}>{inviteSearchError}</p>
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
                <Toggle label="Shared cash pool" on={flockCashPool} onChange={() => setFlockCashPool(!flockCashPool)} />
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

        {/* THE READ-BACK, then the commit. Every fact on these lines is state
            the screen already holds; nothing here is computed from anything
            the user did not choose. The name leads when there is one, because
            it is the thing the invite will say. */}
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
              {dmTarget ? `Just ${dmTarget.name}` : flockFriends.length === 0 ? 'Just you so far' : `You and ${flockFriends.length} more`}
              {/* The venue is read back for a direct message too: it goes
                  into that thread as a card now, so leaving it off said less
                  than the tap does. */}
              {selectedVenueForCreate ? ` at ${selectedVenueForCreate.name}` : ''}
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
