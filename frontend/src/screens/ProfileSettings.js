import React from 'react';
import { deleteAccount, trackNotificationPermission, updatePaymentMethods, logoutAll, currentAccount, getCurrentUser, clearLocalSession, getProStatus, openProPortal, cancelProSubscription, resumeProSubscription, getAnalyticsChoice, setAnalyticsChoice, knownAnalyticsChoice, getPrivacySettings, setPrivacySettings, userMessage } from '../services/api';
import { getNotificationStatus, pushSetupStatus, requestNotificationPermission } from '../services/firebase';
import { BirdieStill, BirdNote, WARM_BIRD } from '../components/ui/BirdieBird';
import Icons from '../components/ui/Icons';
import { canRecrop } from '../lib/avatarImage';
// The You tab's stat tiles and the trusted contacts list, while they load.
import { SkeletonBar, SkeletonRow, SkeletonStatus } from '../components/ui/Skeleton';
import EditProfileForm from '../components/EditProfileForm';
import OAuthReconfirm, { canReconfirmHere, PROVIDER_NAMES } from '../components/auth/OAuthReconfirm';
import { isNativeShell } from '../lib/nativeShell';
// The real version and build at the foot of the screen (lib/appVersion.js).
import { initialVersionLine, readVersionLine } from '../lib/appVersion';
import useEdgeSwipeBack from '../hooks/useEdgeSwipeBack';
import useScrollBoxKeyboard from '../hooks/useScrollBoxKeyboard';
// REACT_APP_PURCHASES=off (sells nothing): no Pro row, no Pro badge, and the
// subscription note on deletion is a plain App Store warning for an account
// that has Pro. lib/purchasesBuild.js has the rules. With purchases on, the
// note inside the app is the App Store half alone, never the website's, and
// the App Store build (iap) carries only that half: its Pro row is the App
// Store one, with no link to /pro and no Stripe billing buttons.

// A deletion refused over billing, said without naming a plan. The sentence
// from the server names a Flock Pro web subscription or Roost
// (backend/routes/users.js, DELETE /me), which the web shows as it is; a build
// that does not sell on the web (off, and iap, the App Store one) shows these
// instead, keyed by the code the server sends with it. Each keeps what the person needs
// to know: whether the account is gone, and whether a subscription is still
// running.
export const DELETE_BILLING_NEUTRAL = {
  SUBSCRIPTION_NOT_CANCELLED: 'Your account was not deleted. A subscription on it could not be cancelled just now and is still active. Try again in a minute.',
  SUBSCRIPTION_CANCELLED_ACCOUNT_KEPT: 'Your subscription was cancelled, but your account could not be deleted just now. Try again in a minute.',
  SUBSCRIPTION_PARTLY_CANCELLED: 'Your account was not deleted. Some of its billing was cancelled, and a subscription that could not be cancelled just now is still active. Try again in a minute.',
};

/** "share usage analytics", the account's own switch for product analytics. */
function UsageAnalyticsRow({ Toggle, colors }) {
  // The answer this page already read at sign-in, so the switch is drawn in the right
  // place the first time.
  const [optOut, setOptOut] = React.useState(() => {
    const known = knownAnalyticsChoice();
    return known ? known.optOut : null;
  });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const live = React.useRef(true);
  // Taps since this row mounted. A read that began before a tap answers for a
  // moment that has passed, so its value is not drawn over the tap's.
  const taps = React.useRef(0);
  React.useEffect(() => {
    live.current = true;
    const tapsAtRead = taps.current;
    // Read fresh on every visit: it may have been changed on another device.
    getAnalyticsChoice()
      .then((data) => { if (live.current && taps.current === tapsAtRead) setOptOut(data.optOut); })
      .catch(() => { /* keep what was known */ });
    return () => { live.current = false; };
  }, []);

  // The switch moves on the tap and the server's answer settles it.
  const flip = async () => {
    if (busy || optOut === null) return;
    taps.current += 1;
    const before = optOut;
    const turningOff = optOut === false;
    setOptOut(turningOff);
    setBusy(true);
    setError('');
    try {
      const data = await setAnalyticsChoice(turningOff);
      if (live.current) setOptOut(data.optOut);
    } catch (err) {
      if (!live.current) return;
      setOptOut(before);
      if (err?.sessionExpired) return;
      // Off already took effect on this page before the request went out, so
      // the sentence says so; the switch goes back to where the account is.
      setError(turningOff
        ? 'That did not save to your account. Nothing more is sent until you next open Flock, so try again to keep it off.'
        : userMessage(err, 'That did not save. Try again.'));
    } finally {
      if (live.current) setBusy(false);
    }
  };

  return (
    <div style={{ width: '100%', padding: '12px', backgroundColor: 'var(--bg-card-solid)', borderTop: '1px solid var(--border-light)', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.barChart(colors.navy, 18)}</div>
        <span style={{ flex: 1, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>Share usage analytics</span>
        <Toggle label="Share usage analytics" on={optOut === false} onChange={flip} />
      </div>
      {error && (
        <div role="alert" style={{ marginTop: '12px', padding: '10px 12px', borderRadius: 'var(--r-sm)', backgroundColor: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
          <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, fontWeight: '600', margin: 0, lineHeight: '1.4' }}>{error}</p>
        </div>
      )}
    </div>
  );
}

// The two switches on Invites and Quick Add.
export const INVITES_SWITCH = 'Only friends can invite me to flocks';
export const SUGGESTIONS_SWITCH = 'Show me in Quick Add';

// The server's answer in the one shape the switches draw, or null for an
// answer that is not that shape: a switch is never drawn from a guess.
function readPrivacy(data) {
  if (!data || (data.invitesFrom !== 'friends' && data.invitesFrom !== 'everyone')) return null;
  if (typeof data.showInSuggestions !== 'boolean') return null;
  return { invitesFrom: data.invitesFrom, showInSuggestions: data.showInSuggestions };
}

/**
 * "invites and quick add", who can put this account on a plan and whether Flock suggests
 * it to people who are not its friends.
 */
function InvitesAndSuggestions({ Toggle, colors, styles }) {
  const [settings, setSettings] = React.useState(null);
  const [loadError, setLoadError] = React.useState('');
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);
  const live = React.useRef(true);

  const load = React.useCallback(async () => {
    setLoadError('');
    try {
      const shown = readPrivacy(await getPrivacySettings());
      if (!live.current) return;
      if (shown) setSettings(shown);
      else setLoadError('These settings are not loading right now.');
    } catch (err) {
      if (live.current && !err?.sessionExpired) setLoadError(userMessage(err, 'These settings are not loading right now.'));
    }
  }, []);

  React.useEffect(() => {
    live.current = true;
    load();
    return () => { live.current = false; };
  }, [load]);

  // `patch` is both the request body and where the switch heads while it is
  // out: the server's field names are the ones the switches are drawn from.
  const change = async (patch) => {
    if (busyRef.current || !settings) return;
    busyRef.current = true;
    const before = settings;
    setSettings({ ...settings, ...patch });
    setBusy(true);
    setError('');
    try {
      const shown = readPrivacy(await setPrivacySettings(patch));
      if (live.current && shown) setSettings(shown);
    } catch (err) {
      if (!live.current) return;
      setSettings(before);
      if (!err?.sessionExpired) setError(userMessage(err, "That didn't save. Try again."));
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
  };

  const friendsOnly = settings ? settings.invitesFrom === 'friends' : false;
  const suggested = settings ? settings.showInSuggestions : false;
  const flipInvites = () => change({ invitesFrom: friendsOnly ? 'everyone' : 'friends' });
  const flipSuggestions = () => change({ showInSuggestions: !suggested });

  // Until the answer is in, the switch's own shape stands where it will be.
  const control = (label, on, onChange) => (settings
    ? <Toggle label={label} on={on} onChange={() => { if (!busy) onChange(); }} />
    : <SkeletonBar width={44} height={24} radius="var(--r-pill)" />);

  const row = (icon, label, on, onChange) => (
    <div style={styles.card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
        <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{icon(colors.navy, 18)}</div>
        <h2 style={{ flex: 1, minWidth: 0, fontWeight: '700', fontSize: 'var(--t-label)', color: colors.navy, margin: 0, lineHeight: 1.3 }}>{label}</h2>
        {control(label, on, onChange)}
      </div>
    </div>
  );

  return (
    <div>
      {!settings && !loadError && <span className="sr-only" role="status">Loading your settings</span>}
      {loadError && (
        <div style={styles.card}>
          <div role="alert" style={{ padding: '10px 12px', borderRadius: 'var(--r-sm)', backgroundColor: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
            <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, fontWeight: '600', margin: 0, lineHeight: '1.4' }}>{loadError}</p>
          </div>
          <button className="hit44 glass-btn glass-secondary" onClick={load} style={{ marginTop: '10px', padding: '10px 16px', borderRadius: 'var(--r-sm)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Try again</button>
        </div>
      )}
      {!loadError && (
        <>
          {row(Icons.userPlus, INVITES_SWITCH, friendsOnly, flipInvites)}
          {row(Icons.users, SUGGESTIONS_SWITCH, suggested, flipSuggestions)}
        </>
      )}
      {error && (
        <div role="alert" style={{ marginTop: '12px', padding: '10px 12px', borderRadius: 'var(--r-sm)', backgroundColor: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
          <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, fontWeight: '600', margin: 0, lineHeight: '1.4' }}>{error}</p>
        </div>
      )}
    </div>
  );
}

export default function ProfileSettings({
  // Module-level helpers, constants and components that live in App.js and are shared
  // with screens other than this one, so they stay declared there and arrive here.
  DialogBehavior,
  ListSkeleton,
  PROFILE_SUBSCREEN_TITLES,
  SearchInputLocal,
  openExternal,
  sessionEndCopy,
  // Everything else is declared in FlockAppInner and stays declared there.
  BottomNav,
  SafetyButton,
  Toggle,
  answerBirdieConsent,
  authUser,
  birdieConsentBusy,
  birdieConsentError,
  birdieConsented,
  blockedError,
  blockedLoading,
  blockedUsers,
  cashappCashtag,
  colors,
  confirmClick,
  crowdAlertsOn,
  deleteAlertRef,
  deleteConfirmText,
  deleteError,
  deleteNeedsReauth,
  deletePassword,
  deletingAccount,
  editingContact,
  entitlements,
  entitlementsUnknown,
  exportError,
  exportNeedsReauth,
  exportPassword,
  exportReady,
  exportingData,
  flocks,
  flocksError,
  flocksLoading,
  friendCount,
  handleDeleteContact,
  handleEditContact,
  handleExportData,
  handleSaveContact,
  handleTogglePhoneDiscovery,
  handleUnblock,
  isDark,
  isNightModeActive,
  isPro,
  loadBlockedUsers,
  loadPhoneDiscovery,
  loadTrustedContacts,
  locationEnabled,
  needsEmailVerification,
  newContact,
  newInterest,
  notifStatus,
  onLogout,
  openVenueDashboard,
  openAdminDashboard,
  onUserUpdated,
  paymentSaving,
  pendingRequests,
  phoneDiscoverable,
  phoneDiscoveryBusy,
  phoneDiscoveryError,
  phoneDiscoveryNeedsNumber,
  profileBio,
  profileName,
  profilePhone,
  profilePic,
  profileScreen,
  reliabilityScore,
  safetyLoading,
  safetyOn,
  setAutoMode,
  setCashappCashtag,
  setCropImageSrc,
  setCropOffset,
  setCropZoom,
  setCrowdAlertsEnabled,
  setCurrentScreen,
  setDeleteConfirmText,
  setDeleteError,
  setDeleteNeedsReauth,
  setDeletePassword,
  setDeletingAccount,
  setEditingContact,
  setExportError,
  setExportNeedsReauth,
  setExportPassword,
  setNewContact,
  setNewInterest,
  setNotifStatus,
  setPaymentSaving,
  setPaywallTrigger,
  setPhoneDiscoverable,
  setPhoneDiscoveryError,
  setPhoneDiscoveryNeedsNumber,
  setProfileBio,
  setProfileName,
  setProfilePhone,
  setProfileScreen,
  setSafetyEnabled,
  setShowAddContact,
  setShowDeleteAccount,
  setShowExportData,
  setShowPicModal,
  setUnblockTarget,
  setUserInterests,
  setVenmoUsername,
  setZelleIdentifier,
  showAddContact,
  showDeleteAccount,
  showExportData,
  showToast,
  streak,
  styles,
  suggestedInterests,
  switchMode,
  themeMode,
  toggleLocation,
  toggleTheme,
  trustedContacts,
  trustedContactsError,
  trustedContactsLoaded,
  unblockTarget,
  unblockingId,
  userInterests,
  userMode,
  userStatsLoaded,
  venmoUsername,
  zelleIdentifier,
}) {
    // Above the branch, because a hook has to run on every render; the ref is only
    // attached to the root of a page, so on the You tab itself there is nothing to swipe.
    const backToYou = () => setProfileScreen('main');
    const edgeBack = useEdgeSwipeBack(backToYou);
    // The Interests field, so Add with nothing typed can send the tap there.
    const interestInputRef = React.useRef(null);
    // A settings page's fields stay above the keyboard (Interests, the
    // pay-back handles, Edit profile).
    const pageRef = React.useRef(null);
    const kbSpacerRef = React.useRef(null);
    useScrollBoxKeyboard(pageRef, kbSpacerRef);
    // The same for the two boxes that ask for a password.
    const exportBoxRef = React.useRef(null);
    const exportRoomRef = React.useRef(null);
    useScrollBoxKeyboard(exportBoxRef, exportRoomRef);
    const deleteBoxRef = React.useRef(null);
    const deleteRoomRef = React.useRef(null);
    useScrollBoxKeyboard(deleteBoxRef, deleteRoomRef);
    // "Sign out everywhere" while the server is asked, so the row says so from
    // the tap instead of sitting still. The ref is the double-tap guard, read
    // first because two taps can land before a repaint. Above the branch with
    // the other hooks.
    const [signingOutEverywhere, setSigningOutEverywhere] = React.useState(false);
    const signOutAllRef = React.useRef(false);
    if (profileScreen !== 'main') {
      return (
        <div key={`profile-${profileScreen}-container`} ref={edgeBack} className="screen-enter" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
          <div style={{ padding: '12px', display: 'flex', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--divider)', backgroundColor: 'var(--bg-card-solid)', flexShrink: 0 }}>
            <button aria-label="Back" className="hit44" onClick={backToYou} style={{ width: '32px', height: '32px', borderRadius: 'var(--r-pill)', background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.arrowLeft(colors.navy, 20)}</button>
            <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: colors.navy, margin: 0 }}>{PROFILE_SUBSCREEN_TITLES[profileScreen] || ''}</h1>
          </div>
          <div ref={pageRef} data-kb-scroll="" style={{ flex: 1, padding: '16px', overflowY: 'auto' }}>
            {profileScreen === 'edit' && (() => {
              // Edit Profile lives in ./components/EditProfileForm.js now.
              const editProfileFormProps = {
                authUser,
                colors,
                // The shell's copy of the account is a prop that never refreshes, and
                // this form is the one screen that can move the ADDRESS on it.
                onUserUpdated,
                profileBio,
                profileName,
                profilePhone,
                profilePic,
                setCropImageSrc,
                setCropOffset,
                setCropZoom,
                setProfileBio,
                setProfileName,
                setProfilePhone,
                setPhoneDiscoverable,
                setShowPicModal,
                styles,
              };
              return <EditProfileForm {...editProfileFormProps} />;
            })()}
            {profileScreen === 'safety' && (
              <div>
                {/* Safety toggle */}
                <div style={styles.card}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                    <div>
                      <p style={{ fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy, margin: 0 }}>SOS button</p>
                      {/* Say the true thing, on the one screen where a wrong sentence
                          costs the most. */}
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>Turning this off hides the emergency SOS button everywhere in the app.</p>
                    </div>
                    <Toggle label="SOS button" on={safetyOn} onChange={() => setSafetyEnabled(!safetyOn)} />
                  </div>
                </div>

                {/* Info card */}
                <div style={{ ...styles.card, display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                  <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', background: 'var(--accent-red-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.shield(colors.red, 18)}</div>
                  <div>
                    {/* Titled for what it explains. */}
                    <p style={{ fontWeight: '600', fontSize: 'var(--t-label)', color: colors.navy, margin: '0 0 4px' }}>How SOS works</p>
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: '1.4' }}>Trusted contacts get an email when you press SOS. It includes your location if your phone has a fix at the time, and Flock keeps trying for one just after. People on a confirmed plan with you around now also get an alert in the app, with the same location.</p>
                  </div>
                </div>

                {/* Trusted contacts list */}
                <div style={styles.card}>
                  {/* A "(0)" over a list nobody could fetch is the same false claim as
                      the empty state underneath it. */}
                  <h2 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontWeight: '600', fontSize: 'var(--t-title)', color: colors.navy, margin: '0 0 12px' }}>Trusted contacts{trustedContactsLoaded ? ` (${trustedContacts.length})` : ''}</h2>

                  {/* The rows that are coming, in the row's shape: the 40px initial, the
                      name and number lines, Edit and Remove, ruled like the list. */}
                  {safetyLoading && trustedContacts.length === 0 && (
                    <SkeletonStatus label="Loading your trusted contacts">
                      {['42%', '34%'].map((w) => (
                        <SkeletonRow key={w} bare divider thumb={40} round lines={[w, '30%']} trailing={[{ width: 24, height: 12, radius: 4 }, { width: 44, height: 12, radius: 4 }]} padding="10px 0" gap={10} radius={0} marginBottom={0} />
                      ))}
                    </SkeletonStatus>
                  )}

                  {/* A failed read, said out loud, with the retry beside it. */}
                  {!safetyLoading && trustedContactsError && (
                    <BirdNote
                      layout="row"
                      bird={WARM_BIRD}
                      size={56}
                      role="alert"
                      title={trustedContactsError}
                      body="Nothing has been lost. Anyone you have added is still on your account."
                      style={{ padding: '14px 0' }}
                      action={<button className="hit44 glass-btn glass-navy" onClick={loadTrustedContacts} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>Try again</button>}
                    />
                  )}

                  {!safetyLoading && !trustedContactsError && trustedContactsLoaded && trustedContacts.length === 0 && (
                    <div style={{ textAlign: 'center', padding: '20px 0' }}>
                      <BirdieStill size={64} style={{ margin: '0 auto 8px' }} />
                      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: 0 }}>No trusted contacts yet</p>
                    </div>
                  )}

                  {trustedContacts.map(c => (
                    <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 0', borderBottom: '1px solid var(--border-light)' }}>
                      <div style={{ width: '40px', height: '40px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy, flexShrink: 0 }}>{c.contact_name?.[0]?.toUpperCase() || '?'}</div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy, margin: 0 }}>{c.contact_name}</p>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '2px 0 0' }}>{c.contact_phone}</p>
                        {c.contact_email && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '1px 0 0' }}>{c.contact_email}</p>}
                        {/* Email is the only channel an SOS has. */}
                        {c.contact_email && c.email_deliverable === false && (
                          <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, fontWeight: '600', margin: '3px 0 0' }}>
                            Mail to this address has been failing. Check it with them and update it, or alerts may not arrive.
                          </p>
                        )}
                        {c.relationship && <span style={{ display: 'inline-block', marginTop: '3px', padding: '1px 8px', background: 'var(--icon-bg)', borderRadius: 'var(--r-sm)', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', textTransform: 'capitalize' }}>{c.relationship}</span>}
                      </div>
                      <button className="hit44" onClick={() => handleEditContact(c)} style={{ background: 'none', border: 'none', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Edit</button>
                      <button className="hit44" onClick={() => handleDeleteContact(c.id)} style={{ background: 'none', border: 'none', color: colors.redText, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Remove</button>
                    </div>
                  ))}

                  {/* Add contact button */}
                  <button className="hit44 glass-btn glass-secondary" onClick={() => setShowAddContact(true)} style={{ width: '100%', padding: '12px', borderRadius: 'var(--r-sm)', border: `2px dashed ${colors.creamDark}`, backgroundColor: 'transparent', color: colors.navy, fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', marginTop: '12px' }}>
                    {Icons.plus(colors.navy, 14)} Add trusted contact
                  </button>
                </div>

                {/* Add Contact Modal */}
                {showAddContact && (
                  /* Four fields and Save at the bottom, and with the WebView's resize off
                     the keyboard covered the lower two and the button. */
                  <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.7)', display: 'flex', alignItems: 'flex-end', zIndex: 1000, paddingBottom: 'max(var(--cb-height, 0px), var(--kb-inset, 0px))', transition: 'padding-bottom 250ms cubic-bezier(0.38, 0.7, 0.125, 1)', boxSizing: 'border-box' }}>
                    {/* A four-field form sheet over the safety settings, and until now it
                        moved no focus, answered no Escape and let Tab walk out into the
                        settings list behind it. */}
                    <DialogBehavior
                      onClose={() => { setShowAddContact(false); setEditingContact(null); setNewContact({ name: '', phone: '', email: '', relationship: '' }); }}
                      label={editingContact ? 'Edit contact' : 'Add trusted contact'}
                    />
                    <div style={{ background: 'var(--bg-card-solid)', width: '100%', borderRadius: 'var(--r-xl) var(--r-xl) 0 0', padding: '20px', maxHeight: 'min(80vh, 100%)', overflowY: 'auto', paddingBottom: 'calc(20px + var(--safe-bottom))' }}>
                      <h3 style={{ fontWeight: '700', fontSize: 'var(--t-title)', color: colors.navy, margin: '0 0 16px' }}>{editingContact ? 'Edit contact' : 'Add trusted contact'}</h3>

                      <div style={{ marginBottom: '10px' }}>
                        <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', marginBottom: '4px' }}>Name *</label>
                        <SearchInputLocal aria-label="Contact name" type="text" initialValue={newContact.name} onCommit={(v) => setNewContact(prev => ({ ...prev, name: v }))} placeholder="Contact name" style={{ ...styles.input, width: '100%' }} autoComplete="off" />
                      </div>

                      <div style={{ marginBottom: '10px' }}>
                        <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', marginBottom: '4px' }}>Phone number *</label>
                        <SearchInputLocal aria-label="Phone number" type="tel" initialValue={newContact.phone} onCommit={(v) => setNewContact(prev => ({ ...prev, phone: v }))} placeholder="+1 234 567 8900" style={{ ...styles.input, width: '100%' }} autoComplete="off" />
                      </div>

                      <div style={{ marginBottom: '10px' }}>
                        <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', marginBottom: '4px' }}>Email * <span style={{ fontWeight: '400', color: 'var(--text-tertiary)' }}>(alerts sent here)</span></label>
                        <SearchInputLocal aria-label="Email address" type="email" initialValue={newContact.email} onCommit={(v) => setNewContact(prev => ({ ...prev, email: v }))} placeholder="email@example.com" style={{ ...styles.input, width: '100%' }} autoComplete="off" />
                      </div>

                      <div style={{ marginBottom: '16px' }}>
                        <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-secondary)', marginBottom: '4px' }} htmlFor="contact-relationship">Relationship (optional)</label>
                        <select id="contact-relationship" value={newContact.relationship} onChange={(e) => setNewContact({ ...newContact, relationship: e.target.value })} style={{ ...styles.input, width: '100%', appearance: 'auto' }}>
                          <option value="">Select...</option>
                          <option value="parent">Parent</option>
                          <option value="sibling">Sibling</option>
                          <option value="partner">Partner</option>
                          <option value="friend">Friend</option>
                          <option value="roommate">Roommate</option>
                          <option value="other">Other</option>
                        </select>
                      </div>

                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button className="hit44 glass-btn glass-secondary" onClick={() => { setShowAddContact(false); setEditingContact(null); setNewContact({ name: '', phone: '', email: '', relationship: '' }); }} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-card-solid)', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer', color: colors.navy }}>Cancel</button>
                        <button className="hit44 glass-btn glass-navy" disabled={safetyLoading} onClick={handleSaveContact} style={{ flex: 1, padding: '12px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer', opacity: safetyLoading ? 0.6 : 1 }}>{safetyLoading ? 'Saving...' : editingContact ? 'Save changes' : 'Add contact'}</button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
            {profileScreen === 'blocked' && (
              <div>
                {blockedLoading && blockedUsers.length === 0 && (
                  <ListSkeleton count={2} thumb={40} thumbRadius="var(--r-pill)" label="Loading blocked accounts" />
                )}

                {!blockedLoading && blockedError && (
                  <div style={styles.card}>
                    <BirdNote
                      layout="row"
                      size={48}
                      role="alert"
                      title={blockedError}
                      body="Nobody has been unblocked. This is the list failing to load, not the list being empty."
                      action={<button className="hit44 glass-btn glass-navy" onClick={loadBlockedUsers} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-label)', cursor: 'pointer' }}>Try again</button>}
                    />
                  </div>
                )}

                {!blockedLoading && !blockedError && blockedUsers.length === 0 && (
                  <div style={{ ...styles.card, textAlign: 'center', padding: '28px 20px' }}>
                    <BirdieStill bird={WARM_BIRD} size={84} style={{ margin: '0 auto 10px' }} />
                    <p style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy, margin: '0 0 4px' }}>You have not blocked anyone</p>
                    <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: '1.4' }}>To block someone, tap one of their messages in a chat and pick the flag, or open the menu at the top of a direct message.</p>
                  </div>
                )}

                {/* Deliberately not gated on blockedError: a failed refresh should not
                    delete the list the user is looking at. */}
                {blockedUsers.length > 0 && (
                  <div style={styles.card}>
                    <h2 style={{ fontWeight: '700', fontSize: 'var(--t-title)', color: colors.navy, margin: '0 0 4px' }}>Blocked ({blockedUsers.length})</h2>
                    {blockedUsers.map((b, i) => {
                      const id = String(b.user_id);
                      const busy = unblockingId === id;
                      return (
                        <div key={id} style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '10px 0', borderBottom: i === blockedUsers.length - 1 ? 'none' : '1px solid var(--border-light)' }}>
                          <div style={{ width: '40px', height: '40px', borderRadius: 'var(--r-pill)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 }}>
                            {b.profile_image_url
                              ? <img src={b.profile_image_url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                              : <span style={{ fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>{b.name?.[0]?.toUpperCase() || '?'}</span>}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <p style={{ fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name || 'Deleted account'}</p>
                            {b.created_at && <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '2px 0 0' }}>Blocked {new Date(b.created_at).toLocaleDateString()}</p>}
                          </div>
                          {/* The row is only ever removed by a confirmed unblock. */}
                          <button
                            className="hit44"
                            // Every row's button reads "Unblock", so on its own
                            // it tells a screen reader nothing about which one.
                            aria-label={`Unblock ${b.name || 'this account'}`}
                            disabled={busy}
                            onClick={() => setUnblockTarget(b)}
                            style={{ padding: '8px 14px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.navy}`, backgroundColor: 'transparent', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.6 : 1, flexShrink: 0 }}
                          >{busy ? 'Unblocking…' : 'Unblock'}</button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {unblockTarget && (
                  <div onClick={() => { if (!unblockingId) setUnblockTarget(null); }} style={{ position: 'absolute', inset: 0, zIndex: 210, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px' }}>
                    <DialogBehavior onClose={() => setUnblockTarget(null)} label={`Unblock ${unblockTarget.name || 'this account'}`} />
                    <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '360px', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '22px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)' }}>
                      <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 8px' }}>Unblock {unblockTarget.name || 'this account'}?</h3>
                      <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 18px', lineHeight: 1.5 }}>They will be able to message you and see your activity again. You can block them again at any time.</p>
                      <div style={{ display: 'flex', gap: '10px' }}>
                        <button className="hit44" disabled={!!unblockingId} onClick={() => setUnblockTarget(null)} style={{ flex: 1, padding: '13px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Cancel</button>
                        <button className="hit44" disabled={!!unblockingId} onClick={() => handleUnblock(unblockTarget)} style={{ flex: 2, padding: '13px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyMidBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '700', cursor: unblockingId ? 'wait' : 'pointer', opacity: unblockingId ? 0.6 : 1 }}>{unblockingId ? 'Unblocking…' : 'Unblock'}</button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
            {profileScreen === 'phonediscovery' && (
              <div>
                <div style={styles.card}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.phone(colors.navy, 18)}</div>
                    {/* The privacy policy names this control in exactly these words. */}
                    <h2 style={{ flex: 1, minWidth: 0, fontWeight: '700', fontSize: 'var(--t-label)', color: colors.navy, margin: 0, lineHeight: 1.3 }}>Let friends find me by my phone number</h2>
                    <Toggle label="Let friends find me by my phone number" on={!!phoneDiscoverable} onChange={() => { if (!phoneDiscoveryBusy) handleTogglePhoneDiscovery(); }} />
                  </div>

                  {phoneDiscoveryError && (
                    <div role="alert" style={{ marginTop: '12px', padding: '10px 12px', borderRadius: 'var(--r-sm)', backgroundColor: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
                      <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, fontWeight: '600', margin: 0, lineHeight: '1.4' }}>{phoneDiscoveryError}</p>
                    </div>
                  )}

                  {/* The number is added in Edit Profile and nowhere else, so this is a
                      real destination rather than a sentence with no door behind it. */}
                  {(phoneDiscoveryNeedsNumber || (!profilePhone && phoneDiscoverable === false)) && (
                    <div style={{ marginTop: '12px' }}>
                      {/* A refusal with a number on file is the number's shape (no area
                          code, or another country's national form), and "there is no
                          number" would be untrue there. */}
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 8px', lineHeight: '1.4' }}>{profilePhone
                        ? 'The number on your account needs its area code, or a + and country code, before it can be matched.'
                        : 'There is no phone number on your account yet. Add one in Edit Profile and this switch will have something to match against.'}</p>
                      <button className="hit44 glass-btn glass-secondary" onClick={() => setProfileScreen('edit')} style={{ padding: '10px 16px', borderRadius: 'var(--r-sm)', border: `1.5px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', cursor: 'pointer' }}>Go to Edit profile</button>
                    </div>
                  )}
                </div>
              </div>
            )}
            {profileScreen === 'invites' && (
              <InvitesAndSuggestions Toggle={Toggle} colors={colors} styles={styles} />
            )}
            {profileScreen === 'birdieai' && (
              <div>
                <div style={styles.card}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '10px' }}>
                    <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{Icons.birdie(colors.navy, 16)}</div>
                    <h2 style={{ flex: 1, minWidth: 0, fontWeight: '700', fontSize: 'var(--t-label)', color: colors.navy, margin: 0, lineHeight: 1.3 }}>Let Birdie use Google's Gemini</h2>
                    {/* The same answer Birdie's own question records, and the way to take
                        it back (DELETE /api/ai/consent). */}
                    <Toggle label="Let Birdie use Google's Gemini" on={birdieConsented} onChange={() => { if (!birdieConsentBusy) answerBirdieConsent(!birdieConsented); }} />
                  </div>
                  {/* The privacy policy states both conditions in the same words. */}
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0, lineHeight: '1.5' }}>Birdie runs on Google's Gemini. To answer you, it sends Google your messages to Birdie, your first name, your age range if your account has one, and what you have open in Flock. It also sends your time zone with the date and time it is there, but only when your device reports its time zone. A yes to an earlier version of Birdie's question, which did not name them, keeps them out until you turn this off and on again. If location is on, your area goes too, rounded to about a kilometer. If you ask about your plans or friends, your plans and your friends' names go as well.</p>
                  {birdieConsentError && (
                    <div role="alert" style={{ marginTop: '12px', padding: '10px 12px', borderRadius: 'var(--r-sm)', backgroundColor: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)' }}>
                      <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, fontWeight: '600', margin: 0, lineHeight: '1.4' }}>{birdieConsentError}</p>
                    </div>
                  )}
                </div>
              </div>
            )}
            {profileScreen === 'interests' && (
              <div>
                <div style={styles.card}>
                  <h2 style={{ fontWeight: '700', fontSize: 'var(--t-title)', color: colors.navy, margin: '0 0 12px' }}>Your interests</h2>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                    {userInterests.map(interest => (
                      <div key={interest} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 12px', borderRadius: 'var(--r-pill)', background: colors.navyMidBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '500' }}>
                        {interest}
                        {/* hit44 sets the position itself. */}
                        <button aria-label="Remove interest" className="hit44" onClick={(e) => { confirmClick(e); setUserInterests(userInterests.filter(i => i !== interest)); }} style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,0.7)', cursor: 'pointer', padding: 0, display: 'flex' }}>{Icons.x('rgba(255,255,255,0.7)', 14)}</button>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <SearchInputLocal inputRef={interestInputRef} aria-label="Add an interest" type="text" initialValue={newInterest} onCommit={setNewInterest} placeholder="Add an interest..." style={{ ...styles.input, flex: 1 }} autoComplete="off" />
                    <button className="hit44 glass-btn glass-navy" onClick={(e) => {
                      const draft = newInterest.trim();
                      if (!draft) { interestInputRef.current?.focus(); return; }
                      if (userInterests.includes(draft)) { showToast(`${draft} is already on your list`, 'info'); return; }
                      confirmClick(e); setUserInterests([...userInterests, draft]); setNewInterest('');
                    }} style={{ padding: '0 16px', borderRadius: 'var(--r-sm)', border: 'none', background: colors.navyMidBg, color: 'white', fontWeight: '600', fontSize: 'var(--t-body)', cursor: 'pointer', position: 'relative', overflow: 'hidden', opacity: newInterest.trim() ? 1 : 0.55 }}>Add</button>
                  </div>
                </div>
                <div style={styles.card}>
                  <h2 style={{ fontWeight: '700', fontSize: 'var(--t-title)', color: colors.navy, margin: '0 0 12px' }}>Suggested interests</h2>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {suggestedInterests.filter(s => !userInterests.includes(s)).map(interest => (
                      <button key={interest} className="hit44 glass-btn glass-secondary" onClick={(e) => { confirmClick(e); setUserInterests([...userInterests, interest]); }} style={{ padding: '6px 12px', borderRadius: 'var(--r-pill)', border: `1px solid ${colors.creamDark}`, backgroundColor: 'var(--bg-card-solid)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '500', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px', position: 'relative', overflow: 'hidden' }}>
                        {Icons.plus(colors.navy, 12)} {interest}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {profileScreen === 'payment' && (
              <div>
                <div style={styles.card}>
                  <h2 style={{ fontWeight: '700', fontSize: 'var(--t-title)', color: colors.navy, margin: '0 0 16px' }}>How friends pay you back</h2>

                  {/* Venmo */}
                  <div style={{ marginBottom: '16px' }}>
                    <label style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px', display: 'block' }}>Venmo</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy }}>@</span>
                      <SearchInputLocal aria-label="Venmo username" type="text" initialValue={venmoUsername} onCommit={setVenmoUsername} transform={(v) => v.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50)} placeholder="your-venmo-username" style={{ ...styles.input, flex: 1 }} autoComplete="off" />
                    </div>
                  </div>

                  {/* Cash App */}
                  <div style={{ marginBottom: '16px' }}>
                    <label style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px', display: 'block' }}>Cash App</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ fontSize: 'var(--t-body)', fontWeight: '600', color: colors.navy }}>$</span>
                      <SearchInputLocal aria-label="Cash App cashtag" type="text" initialValue={cashappCashtag} onCommit={setCashappCashtag} transform={(v) => v.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 50)} placeholder="your-cashtag" style={{ ...styles.input, flex: 1 }} autoComplete="off" />
                    </div>
                  </div>

                  {/* Zelle */}
                  <div style={{ marginBottom: '16px' }}>
                    <label style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '6px', display: 'block' }}>Zelle</label>
                    {/* Trimmed, unlike the other two, which strip whitespace already
                        through their character filter. */}
                    <SearchInputLocal aria-label="Zelle email or phone number" type="text" initialValue={zelleIdentifier} onCommit={setZelleIdentifier} transform={(v) => v.trim().slice(0, 255)} placeholder="email or phone number" style={{ ...styles.input, width: '100%', boxSizing: 'border-box' }} autoComplete="off" />
                  </div>

                  <button className="hit44 glass-btn glass-primary" disabled={paymentSaving} onClick={async (e) => {
                    confirmClick(e);
                    setPaymentSaving(true);
                    try {
                      await updatePaymentMethods({ venmo_username: venmoUsername, cashapp_cashtag: cashappCashtag, zelle_identifier: zelleIdentifier });
                      onUserUpdated?.({ venmo_username: venmoUsername, cashapp_cashtag: cashappCashtag, zelle_identifier: zelleIdentifier });
                      showToast('Pay-back handles saved');
                    } catch (err) { if (!needsEmailVerification(err, 'save a pay-back handle')) showToast(err.message, 'error'); }
                    setPaymentSaving(false);
                  }} style={{ ...styles.gradientButton, marginTop: '4px', opacity: paymentSaving ? 0.5 : 1 }}>
                    {paymentSaving ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </div>
            )}
            {/* Room for the keyboard, sized by useScrollBoxKeyboard. Last, and
                never given a style here. */}
            <div ref={kbSpacerRef} aria-hidden="true" />
          </div>
          {/* Removed; the header arrow goes back. */}
        </div>
      );
    }

    // A read still out keeps its tile and its bar, a read that failed keeps its tile and
    // its dash, and the flame is lit only for a streak above zero.
    const statsPending = (flocksLoading && flocks.length === 0 && !flocksError) || !userStatsLoaded;
    const statsNothingYet = !statsPending && !flocksError && flocks.length === 0 && friendCount === 0 && !(streak > 0) && reliabilityScore == null;
    return (
      <div key="profile-main-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', backgroundColor: 'var(--bg-primary)' }}>
        <div style={{ padding: '20px', textAlign: 'center', background: colors.navyBg, flexShrink: 0 }}>
          <button aria-label="Change your profile photo" className="hit44" onClick={() => setShowPicModal(true)} style={{ width: '80px', height: '80px', borderRadius: 'var(--r-pill)', margin: '0 auto', backgroundColor: 'rgba(255,255,255,0.2)', border: '4px solid rgba(255,255,255,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', cursor: 'pointer' }}>
            {profilePic ? <img src={profilePic} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : Icons.user('white', 32)}
          </button>
          <button className="hit44" onClick={() => { if (canRecrop(profilePic)) { setCropImageSrc(profilePic); setCropZoom(1); setCropOffset({ x: 0, y: 0 }); } else { setShowPicModal(true); } }} style={{ display: 'block', margin: '4px auto 8px', padding: '2px 10px', borderRadius: 'var(--r-xs)', border: 'none', backgroundColor: 'transparent', color: 'rgba(255,255,255,0.7)', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Edit photo</button>
          <h1 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'white', margin: 0 }}>{profileName}</h1>
        </div>

        <div style={{ flex: 1, padding: '12px', overflowY: 'auto', marginTop: '-8px' }}>
          {statsNothingYet ? (
            <p data-stats-empty="true" style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', textAlign: 'center', margin: '4px 0 14px', lineHeight: 1.45 }}>Start a flock to get your streak going.</p>
          ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '6px', marginBottom: '12px' }}>
            {[{ l: 'Flocks', v: flocksError ? '\u2013' : flocks.length }, { l: 'Friends', v: friendCount ?? '\u2013' }, { l: 'Streak', v: streak ?? '\u2013', hasIcon: streak > 0 }, { l: 'Reliable', v: reliabilityScore != null ? `${Math.round(reliabilityScore)}%` : '–' }].map(s => {
              // Until each read lands its number's place is a bar; a read that failed
              // still shows the dash.
              const pending = s.l === 'Flocks' ? (flocksLoading && flocks.length === 0 && !flocksError) : !userStatsLoaded;
              return (
                <div key={s.l} style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', padding: '8px', textAlign: 'center', boxShadow: 'var(--card-shadow-sm)' }}>
                  {pending ? (
                    <div aria-busy="true">
                      <span className="sr-only">Loading</span>
                      <SkeletonBar width={28} height={20} radius="var(--r-xs)" style={{ margin: '2px auto 1px' }} />
                    </div>
                  ) : (
                    <p style={{ fontSize: 'var(--t-title)', fontWeight: '700', color: colors.navy, margin: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>{s.v}{s.hasIcon && Icons.flame('#F59E0B', 16)}</p>
                  )}
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: 0 }}>{s.l}</p>
                </div>
              );
            })}
          </div>
          )}

          {/* Add Friends Button */}
          <button className="hit44 glass-btn glass-secondary" onClick={() => setCurrentScreen('addFriends')} style={{ width: '100%', padding: '14px', borderRadius: 'var(--r-md)', border: 'none', background: 'var(--bg-card-solid)', color: colors.navy, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px', boxShadow: 'var(--card-shadow-sm)', position: 'relative', overflow: 'hidden' }}>
            {/* Repainted in the same language as the grouped rows below it, which is the
                one visual system this screen has. */}
            <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.userPlus(colors.navy, 18)}</div>
            <div style={{ flex: 1, textAlign: 'left' }}>
              <span className="shimmer-text" style={{ fontWeight: '600', fontSize: 'var(--t-body)', display: 'block' }}>Add friends</span>
            </div>
            {/* The requests waiting, in the badge the tab bar and Add Friends' Requests
                tab use: white figures on #B91C1C, 6.47:1 in both themes. */}
            {pendingRequests.length > 0 && (
              <>
                <span aria-hidden="true" style={{ minWidth: '18px', height: '18px', padding: '0 5px', boxSizing: 'border-box', flexShrink: 0, borderRadius: 'var(--r-pill)', backgroundColor: '#B91C1C', color: '#ffffff', fontSize: 'var(--t-micro)', fontWeight: '700', lineHeight: 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{pendingRequests.length > 99 ? '99+' : pendingRequests.length}</span>
                <span className="sr-only">{`, ${pendingRequests.length} ${pendingRequests.length === 1 ? 'friend request' : 'friend requests'}`}</span>
              </>
            )}
            <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('var(--text-tertiary)', 14)}</span>
          </button>

          {/* Grouped by what the rows are about, labels OUTSIDE the containers (rule 4),
              groups separated by page background (rule 3). */}
          {[
            {
              g: 'Account',
              rows: [
                { l: 'Edit profile', s: 'edit', icon: Icons.edit },
                // The door the welcome screen promised. Owners and admins only.
                ...((authUser?.role === 'venue_owner' || authUser?.role === 'admin') ? [{ l: 'Venue dashboard', s: 'venue', icon: Icons.mapPin }] : []),
                // And the admin console, for the one account that has it.
                ...(authUser?.role === 'admin' ? [{ l: 'Admin dashboard', s: 'admin', icon: Icons.barChart }] : []),
                { l: 'Interests', s: 'interests', icon: Icons.target, v: userInterests.length > 0 ? `${userInterests.length} interest${userInterests.length === 1 ? '' : 's'}` : 'None yet' },
                { l: 'Pay-back handles', s: 'payment', icon: Icons.dollar, v: [authUser?.venmo_username && 'Venmo', authUser?.cashapp_cashtag && 'Cash App', authUser?.zelle_identifier && 'Zelle'].filter(Boolean).join(', ') || 'Not set' },
              ],
            },
            {
              g: 'Safety and privacy',
              rows: [
                // "SOS and safety": a row called "Safety" sat inside the group
                // called "Safety and privacy", and what it opens is the SOS
                // button's trusted contacts and settings.
                { l: 'SOS and safety', s: 'safety', icon: Icons.shield },
                { l: 'Blocked accounts', s: 'blocked', icon: Icons.ban, v: blockedError ? null : (blockedUsers.length > 0 ? `${blockedUsers.length} ${blockedUsers.length === 1 ? 'person' : 'people'}` : 'None') },
                // Who can add you to a flock, and whether Quick Add suggests
                // you. The page reads the account's answer itself.
                { l: 'Invites and Quick Add', s: 'invites', icon: Icons.userPlus },
                // Nothing in contact discovery can find anybody until this is on, so it
                // is the switch the feature runs on rather than polish.
                { l: 'Find me by phone', s: 'phonediscovery', icon: Icons.phone, v: phoneDiscoverable === null ? null : (phoneDiscoverable ? 'On' : 'Off') },
                // Where Birdie's yes to Gemini can be taken back. The panel
                // asks once; this is the switch that answer lives behind.
                { l: 'Birdie and Google Gemini', s: 'birdieai', icon: Icons.birdie, size: 16, v: birdieConsented ? 'On' : 'Off' },
              ],
              // A switch rather than a row that opens a page, so it sits under the rows
              // in the same card, drawn like the Device switches.
              tail: <UsageAnalyticsRow Toggle={Toggle} colors={colors} />,
            },
          ].map(group => (
            <div key={group.g} style={{ marginBottom: '16px' }}>
              <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-tertiary)', margin: '0 0 6px' }}>{group.g}</h4>
              <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', boxShadow: 'var(--card-shadow-sm)', overflow: 'hidden' }}>
                {group.rows.map((m, i) => (
                  <button key={m.s} className="hit44 glass-btn glass-secondary press-row" onClick={() => { if (m.s === 'venue') { openVenueDashboard(); return; } if (m.s === 'admin') { openAdminDashboard(); return; } setProfileScreen(m.s); if (m.s === 'safety') loadTrustedContacts(); if (m.s === 'blocked') { setUnblockTarget(null); loadBlockedUsers(); } if (m.s === 'payment') { setVenmoUsername(authUser?.venmo_username || ''); setCashappCashtag(authUser?.cashapp_cashtag || ''); setZelleIdentifier(authUser?.zelle_identifier || ''); } if (m.s === 'phonediscovery') { setPhoneDiscoveryError(''); setPhoneDiscoveryNeedsNumber(false); loadPhoneDiscovery(); } }} style={{ width: '100%', padding: '12px', textAlign: 'left', borderBottom: i < group.rows.length - 1 ? '1px solid var(--border-light)' : 'none', display: 'flex', alignItems: 'center', gap: '12px', backgroundColor: 'var(--bg-card-solid)', border: 'none', cursor: 'pointer' }}>
                    <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{m.icon(colors.navy, m.size || 18)}</div>
                    <span style={{ flex: 1, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>{m.l}</span>
                    {m.v && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.v}</span>}
                    <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('var(--text-tertiary)', 14)}</span>
                  </button>
                ))}
                {group.tail || null}
              </div>
            </div>
          ))}

          <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-tertiary)', margin: '0 0 6px' }}>Device</h4>
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', boxShadow: 'var(--card-shadow-sm)', overflow: 'hidden' }}>
            {/* Location Toggle */}
            <div style={{ width: '100%', padding: '12px', backgroundColor: 'var(--bg-card-solid)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.mapPin(colors.navy, 18)}</div>
                <div style={{ flex: 1 }}>
                  <span style={{ fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy, display: 'block' }}>Location</span>
                  <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>{locationEnabled ? 'Venues and maps use your location' : 'Location is turned off'}</span>
                </div>
                <Toggle label="Location services" on={locationEnabled} onChange={() => toggleLocation(!locationEnabled)} />
              </div>
            </div>
            {/* Smart night mode */}
            <div style={{ width: '100%', padding: '12px', backgroundColor: 'var(--bg-card-solid)', borderTop: '1px solid var(--border-light)' }}>
              {/* Auto Night Mode toggle */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.moon(colors.navy, 18)}</div>
                <span style={{ flex: 1, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>Smart night mode</span>
                <Toggle label="Smart night mode" on={themeMode === 'auto'} onChange={() => setAutoMode(themeMode !== 'auto')} />
              </div>
              {/* Night mode active badge */}
              {themeMode === 'auto' && isNightModeActive && (
                <div style={{ marginTop: '8px', marginLeft: '44px', display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '4px 10px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--accent-purple-bg)', fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--accent-purple-text)' }}>
                  {Icons.moon('var(--accent-purple-text)', 12)} Night mode active
                </div>
              )}
              {/* Manual dark mode toggle — only when auto is off */}
              {themeMode !== 'auto' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--border-light)' }}>
                  <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{isDark ? Icons.moon(colors.navy, 18) : Icons.sun(colors.navy, 18)}</div>
                  <span style={{ flex: 1, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>Dark mode</span>
                  <Toggle label="Dark mode" on={isDark} onChange={toggleTheme} />
                </div>
              )}
            </div>
            {/* Notifications */}
            <div style={{ width: '100%', padding: '12px', backgroundColor: 'var(--bg-card-solid)', borderTop: '1px solid var(--border-light)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.bell(colors.navy, 18)}</div>
                <span style={{ flex: 1, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>Push notifications</span>
                {notifStatus === 'granted' ? (
                  <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#22c55e' }}>On</span>
                ) : notifStatus === 'denied' || notifStatus === 'unsupported' ? (
                  // The note under it says where to go, because "Blocked" on its own is a
                  // dead end wearing a status label.
                  <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>
                    {window.Capacitor?.isNativePlatform?.() === true ? 'Blocked in Settings' : notifStatus === 'unsupported' ? 'Not available in this browser' : 'Blocked in browser'}
                  </span>
                ) : (
                    <button className="hit44 glass-btn glass-secondary" onClick={() => requestNotificationPermission().then((token) => {
                      trackNotificationPermission(token ? 'granted' : getNotificationStatus(), 'settings');
                      if (token) { setNotifStatus('granted'); showToast('Notifications are on.'); }
                      else { setNotifStatus(pushSetupStatus(getNotificationStatus())); showToast("Notifications aren't on. Check your device settings.", 'error'); }
                    }).catch(() => showToast("Notifications aren't on. Check your device settings.", 'error'))} style={{ padding: '6px 12px', borderRadius: 'var(--r-sm)', border: `1px solid ${colors.navy}`, backgroundColor: 'var(--icon-bg)', color: colors.navy, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>Set up</button>
                )}
              </div>
              {notifStatus === 'unsupported' && (
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '6px 0 0 44px', lineHeight: 1.45 }}>This browser cannot show notifications. Flock for iPhone can, and it is on the App Store.</p>
              )}
              {notifStatus === 'denied' && (
                <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', margin: '4px 0 0 44px', lineHeight: 1.35 }}>
                  {window.Capacitor?.isNativePlatform?.() === true
                    ? 'Turn them back on in the Settings app, under Notifications and then Flock. Flock cannot ask again.'
                    : 'Turn them back on in your browser, under site settings for this page.'}
                </p>
              )}
              {/* This switch controls ONLY the pre-peak crowd push
                  (backend/services/crowdAlerts.js), so the label stays that narrow. */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '10px', paddingTop: '10px', borderTop: '1px solid var(--border-light)' }}>
                <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.users(colors.navy, 18)}</div>
                <div style={{ flex: 1 }}>
                  <span style={{ fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy, display: 'block' }}>Crowd alerts</span>
                  {entitlements?.paywallEnabled && !isPro && process.env.REACT_APP_PURCHASES === 'off' && <span style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)' }}>Crowd alerts aren't available on this account</span>}
                </div>
                {entitlements?.paywallEnabled && !isPro ? (
                  (process.env.REACT_APP_PURCHASES !== 'off') ? (
                    <button type="button" className="hit44" aria-label="Crowd alerts come with Flock Pro" onClick={() => setPaywallTrigger('settings')} style={{ padding: '4px 10px', borderRadius: 'var(--r-pill)', border: '1px solid var(--border-default)', background: 'none', fontSize: 'var(--t-meta)', fontWeight: '700', color: colors.steel, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                      Pro
                    </button>
                  ) : null
                ) : (
                  <Toggle label="Crowd alerts" on={crowdAlertsOn} onChange={() => setCrowdAlertsEnabled(!crowdAlertsOn)} />
                )}
              </div>
            </div>
          </div>

            {(process.env.REACT_APP_PURCHASES !== 'off') && <ProRow isPro={isPro} entitlements={entitlements} colors={colors} setPaywallTrigger={setPaywallTrigger} showToast={showToast} />}
            {/* .glass-danger paints this solid red with white text (both !important),
                so the icon must be white too — colors.red on red was invisible. */}
            {/* The last group has a name. Sign out everywhere, Sign out, Get a
                copy of my data and Delete account sat under Device with no
                label of their own, as if they were device settings. Labelled
                like Account, Safety and privacy, and Device above it. */}
            <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-tertiary)', margin: '20px 0 6px' }}>Sign out and your data</h4>
            {/* Every device at once. The server route has existed since the
                token-version claim shipped; nothing in the app reached it. */}
            <button className="hit44 glass-btn glass-secondary" disabled={signingOutEverywhere} aria-busy={signingOutEverywhere || undefined} onClick={async () => {
              // The server call is the only thing that signs the other devices out.
              if (signOutAllRef.current) return;
              signOutAllRef.current = true;
              setSigningOutEverywhere(true);
              try {
                const account = currentAccount();
                let everywhere = true;
                try { await logoutAll({ account }); } catch (err) {
                  if (err?.sessionEnded) return;
                  everywhere = false;
                }
                if (currentAccount() !== account) return;
                if (onLogout) onLogout(sessionEndCopy ? sessionEndCopy(everywhere ? 'signed_out_everywhere' : 'signed_out_here_only') : undefined);
              } finally {
                signOutAllRef.current = false;
                setSigningOutEverywhere(false);
              }
            }} style={{ width: '100%', minHeight: '44px', marginTop: 0, padding: '12px', textAlign: 'left', borderRadius: 'var(--r-md)', display: 'flex', alignItems: 'center', gap: '12px', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-card-solid)', color: 'var(--text-primary)', cursor: signingOutEverywhere ? 'wait' : 'pointer', fontWeight: '600', opacity: signingOutEverywhere ? 0.6 : 1 }}>
              Sign out everywhere
              {signingOutEverywhere && <span style={{ marginLeft: 'auto', fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)' }}>Signing out…</span>}
            </button>
            <button className="hit44 glass-btn glass-danger" onClick={() => { if (onLogout) onLogout(); }} style={{ width: '100%', minHeight: '44px', marginTop: '16px', padding: '12px', textAlign: 'left', borderRadius: 'var(--r-md)', display: 'flex', alignItems: 'center', gap: '12px', border: 'none', cursor: 'pointer' }}>
              {Icons.logout('#ffffff', 18)}
              {/* "Sign out", the verb the button above it and every session message in
                  App.js already use. */}
              <span style={{ fontWeight: '600', fontSize: 'var(--t-body)' }}>Sign out</span>
            </button>
            {/* Your data, before you decide anything else about the account. */}
            <button className="hit44 press-row" onClick={() => { setExportPassword(''); setExportError(''); setExportNeedsReauth(false); setShowExportData(true); }} style={{ width: '100%', marginTop: '10px', padding: '12px', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '12px', backgroundColor: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)' }}>
              {Icons.download('var(--text-tertiary)', 18)}
              <span style={{ fontWeight: '600', fontSize: 'var(--t-body)' }}>Get a copy of my data</span>
            </button>

            {/* Delete account (Apple Guideline 5.1.1(v)) — permanent, in-app */}
            <button className="hit44 press-row" onClick={() => { setDeleteConfirmText(''); setDeletePassword(''); setDeleteError(''); setDeleteNeedsReauth(false); setShowDeleteAccount(true); }} style={{ width: '100%', marginTop: '10px', padding: '12px', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '12px', backgroundColor: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-tertiary)' }}>
              {Icons.trash('var(--text-tertiary)', 18)}
              <span style={{ fontWeight: '600', fontSize: 'var(--t-body)' }}>Delete account</span>
            </button>

          {/* Get a copy of my data. Same proof of identity deletion asks for,
              and for a comparable reason: this file is every message, every
              flock and every trusted contact in one place, so a stolen 24h
              token must not be enough to lift it. */}
          {showExportData && (
            <div ref={exportBoxRef} data-kb-scroll="" onClick={() => !exportingData && setShowExportData(false)} style={{ position: 'absolute', inset: 0, zIndex: 210, backgroundColor: 'rgba(0,0,0,0.5)', overflowY: 'auto', padding: '24px' }}>
            <DialogBehavior onClose={() => setShowExportData(false)} label="Get a copy of my data" />
              {/* Centred by a wrapper, not by the box: in a flex box the room
                  for the keyboard would be squeezed back to nothing. */}
              <div style={{ minHeight: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div data-kb-keep="" onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '360px', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '22px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', fontFamily: "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, sans-serif" }}>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 8px' }}>Get a copy of my data</h3>
                <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>A JSON file with your profile, flocks, messages, votes, budgets, reviews, check-ins, friends and trusted contacts. Photos in messages and your profile photo are not included; they stay visible in the app. Our Privacy Policy lists the few things left out and why.</p>
                {/* Identity is already proven and the data is in hand, so the box goes
                    and one more tap hands it over. */}
                {exportReady && (
                  <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '0 0 12px', lineHeight: 1.5 }}>Your data is ready. Tap Save my data to choose where it goes.</p>
                )}
                {/* An Apple or Google account has no password here, and the box invited
                    them to type the one they use with Apple or Google into Flock, which
                    the server then ignored. */}
                {!exportReady && !exportNeedsReauth && !(authUser?.sign_in_method && authUser.sign_in_method !== 'password') && (
                  <SearchInputLocal
                    type="password"
                    autoComplete="current-password"
                    initialValue={exportPassword}
                    onCommit={(value) => { setExportPassword(value); if (exportError) setExportError(''); }}
                    placeholder="Your password"
                    aria-label="Your password"
                    disabled={exportingData}
                    style={{ width: '100%', padding: '10px 12px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'var(--bg-input)', color: 'var(--text-primary)', fontSize: 'var(--t-body)', marginBottom: '10px', boxSizing: 'border-box' }}
                  />
                )}
                {/* An Apple or Google session older than five minutes is not proof enough
                    for this file (routes/users.js hasFreshSession). */}
                {exportNeedsReauth && (
                  <div role="alert" style={{ padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--accent-amber-bg)', marginBottom: '12px' }}>
                    <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--accent-amber-text)', margin: '0 0 4px' }}>{canReconfirmHere(authUser?.sign_in_method) ? "Confirm it's you first" : 'Sign in again first'}</p>
                    {canReconfirmHere(authUser?.sign_in_method) ? (
                      <>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--accent-amber-text)', margin: 0, lineHeight: 1.5 }}>For your security, confirm it's you with {PROVIDER_NAMES[authUser.sign_in_method]}. Then tap Get my data again.</p>
                        <OAuthReconfirm
                          provider={authUser.sign_in_method}
                          expectedUserId={authUser.id}
                          onConfirmed={() => { setExportNeedsReauth(false); setExportError(''); }}
                          onOtherAccount={() => { if (onLogout) onLogout(`You confirmed with a different ${PROVIDER_NAMES[authUser.sign_in_method]} account, so Flock signed you out. Nothing was exported.`); }}
                        />
                      </>
                    ) : (
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--accent-amber-text)', margin: 0, lineHeight: 1.5 }}>For your security, sign out and back in, then try again.</p>
                    )}
                  </div>
                )}
                {exportError && (
                  <p role="alert" style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#EF4444', margin: '0 0 10px' }}>{exportError}</p>
                )}
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button className="hit44 glass-btn glass-secondary" disabled={exportingData} onClick={() => setShowExportData(false)} style={{ flex: 1, minHeight: '44px', borderRadius: 'var(--r-sm)', border: '1px solid var(--border-mid)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontWeight: '600', cursor: 'pointer' }}>Cancel</button>
                  <button className="hit44 glass-btn glass-primary" disabled={exportingData || exportNeedsReauth} onClick={handleExportData} style={{ flex: 1, minHeight: '44px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: colors.navy, color: '#ffffff', fontWeight: '700', cursor: exportingData ? 'default' : 'pointer' }}>{exportingData ? 'Preparing…' : exportReady ? 'Save my data' : 'Get my data'}</button>
                </div>
              </div>
              </div>
              <div ref={exportRoomRef} aria-hidden="true" />
            </div>
          )}
          {/* Delete-account confirmation — requires typing DELETE; hard-delete is irreversible */}
          {showDeleteAccount && (
            <div ref={deleteBoxRef} data-kb-scroll="" onClick={() => !deletingAccount && setShowDeleteAccount(false)} style={{ position: 'absolute', inset: 0, zIndex: 210, backgroundColor: 'rgba(0,0,0,0.5)', overflowY: 'auto', padding: '24px' }}>
            <DialogBehavior onClose={() => setShowDeleteAccount(false)} label="Delete account" />
              <div style={{ minHeight: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '360px', boxSizing: 'border-box', backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-lg)', padding: '22px', boxShadow: '0 8px 24px rgba(0,0,0,0.15)', fontFamily: "'Hanken Grotesk', -apple-system, BlinkMacSystemFont, sans-serif" }}>
                <h3 style={{ fontFamily: 'var(--font-display)', letterSpacing: '-0.005em', fontSize: 'var(--t-title)', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 8px' }}>Delete your account?</h3>
                <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>This permanently deletes your account, messages, friends and payment settings. <strong>Any flock you created is deleted for everyone in it</strong>, along with its chat and votes, and they are told it was cancelled. The exception is a plan whose bill somebody else paid and somebody besides you still owes on, which passes to the person who paid, or to another member if they have left the plan or been banned. Your direct messages disappear from the other person's app too. A few things are kept, and our Privacy Policy lists them. <strong>This cannot be undone.</strong></p>
                {/* Only once there is a subscription to speak of; Apple expects
                    the sheet to say deletion does not cancel one. A
                    REACT_APP_PURCHASES=off build sells nothing, but an
                    account that already has Pro may be paying Apple for it,
                    so that account still gets the warning and where to
                    cancel, with no plan name, price or link. When
                    the entitlement read never landed (entitlementsUnknown in
                    App.js), isPro is only a default, so the warning shows
                    then too: a paying account must not lose it to a failed
                    request.

                    Inside the app with purchases on, the web's sentence named
                    flockcorp.com as a place Pro is bought, which App Review
                    reads as steering (3.1.1), and it went quiet for an account
                    whose Pro could not be read. So the app says both halves
                    without naming where the second is bought: Pro from the App
                    Store keeps renewing until it is cancelled in Apple ID
                    settings, and a subscription Flock bills directly ends with
                    the account (backend/routes/users.js cancels it). Each is
                    true of whoever reads it. And it goes to an account that is
                    Pro or whose Pro is unknown, never just because Pro is on
                    sale (paywallEnabled is the global switch, and says nothing
                    about this account). The App Store build (iap) is the app
                    whatever its bridge says, so it carries this half alone and
                    the website's sentence is compiled out of it. */}
                {(process.env.REACT_APP_PURCHASES !== 'off') ? ((process.env.REACT_APP_PURCHASES === 'iap' || isNativeShell()) ? ((isPro || entitlementsUnknown) && (
                  <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>Deleting your account does not cancel Flock Pro bought in the App Store. It keeps renewing until you cancel it in your Apple ID settings, under Subscriptions. If Flock bills you directly, your subscription is cancelled with the account.</p>
                )) : ((entitlements?.paywallEnabled || isPro) && (
                  <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>Flock Pro bought on flockcorp.com is cancelled when you delete your account. Flock Pro bought in the App Store is not: cancel it first in your Apple ID settings, under Subscriptions.</p>
                ))) : ((isPro || entitlementsUnknown) && (
                  <p style={{ fontSize: 'var(--t-label)', color: 'var(--text-secondary)', margin: '0 0 16px', lineHeight: 1.5 }}>Deleting your account does not cancel a subscription paid through the App Store. Cancel it first in the Settings app: tap your name, then Subscriptions.</p>
                ))}
                {/* Both inputs below close the keyboard on Return
                    (enterKeyHint done + blur). In WKWebView a tap on a button
                    does not blur a focused field, so without this the
                    keyboard kept covering Cancel and the confirm button;
                    CreateScreen.js does the same for the plan name. */}
                {/* Deletion always stays possible; it just needs proof it is really you. */}
                {!deleteNeedsReauth && !(authUser?.sign_in_method && authUser.sign_in_method !== 'password') && (
                  <>
                    <label htmlFor="delete-password" style={{ display: 'block', fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', margin: '0 0 6px' }}>Your password</label>
                    {/* Typed in the box and published to App.js on a pause. */}
                    <SearchInputLocal
                      id="delete-password"
                      type="password"
                      autoComplete="current-password"
                      initialValue={deletePassword}
                      onCommit={(value) => { setDeletePassword(value); if (deleteError) setDeleteError(''); }}
                      placeholder="Password"
                      enterKeyHint="done"
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '12px', borderRadius: 'var(--r-md)', border: `1px solid ${deleteError ? '#EF4444' : 'var(--border-default)'}`, backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)', fontSize: 'var(--t-body)', marginBottom: '14px' }}
                    />
                  </>
                )}

                {/* This panel answers a server 403 in a destructive flow. */}
                {deleteNeedsReauth && (
                  <div role="alert" tabIndex={-1} ref={deleteAlertRef} style={{ padding: '12px', borderRadius: 'var(--r-md)', backgroundColor: 'var(--accent-amber-bg)', marginBottom: '14px' }}>
                    {/* Guideline 5.1.1(v) wants deletion easy to finish, and "sign out,
                        sign back in, then come straight here" sent the person out of the
                        app to do it. */}
                    <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--accent-amber-text)', margin: '0 0 4px' }}>{canReconfirmHere(authUser?.sign_in_method) ? "Confirm it's you first" : 'Sign in again first'}</p>
                    {canReconfirmHere(authUser?.sign_in_method) ? (
                      <>
                        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--accent-amber-text)', margin: 0, lineHeight: 1.5 }}>For your security, confirm it's you with {PROVIDER_NAMES[authUser.sign_in_method]}. Your account can still be deleted.</p>
                        <OAuthReconfirm
                          provider={authUser.sign_in_method}
                          expectedUserId={authUser.id}
                          onConfirmed={() => { setDeleteNeedsReauth(false); setDeleteError(''); }}
                          onOtherAccount={() => { if (onLogout) onLogout(`You confirmed with a different ${PROVIDER_NAMES[authUser.sign_in_method]} account, so Flock signed you out. Nothing was deleted.`); }}
                        />
                      </>
                    ) : (
                      <p style={{ fontSize: 'var(--t-meta)', color: 'var(--accent-amber-text)', margin: 0, lineHeight: 1.5 }}>Your account uses Google or Apple to sign in, and this session is older than five minutes. Sign out, sign back in, then come straight here. Your account can still be deleted.</p>
                    )}
                  </div>
                )}

                {deleteError && !deleteNeedsReauth && (
                  <p role="alert" tabIndex={-1} ref={deleteAlertRef} style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#EF4444', margin: '0 0 14px' }}>{deleteError}</p>
                )}

                <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)', margin: '0 0 6px' }}>Type <strong>DELETE</strong> to confirm</p>
                {/* This one stays controlled by App.js, unlike the password above it and
                    every other field on this screen. */}
                {/* Kept above the keys together: the field, and the button the
                    word is typed for. */}
                <div data-kb-keep="">
                <input aria-label="Type DELETE to confirm" value={deleteConfirmText} onChange={(e) => setDeleteConfirmText(e.target.value)} placeholder="DELETE" autoCapitalize="characters" enterKeyHint="done" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} style={{ width: '100%', boxSizing: 'border-box', padding: '12px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-hover)', color: 'var(--text-primary)', fontSize: 'var(--t-body)', outline: 'none', marginBottom: '16px', fontFamily: 'inherit' }} />
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button className="hit44" onClick={() => setShowDeleteAccount(false)} disabled={deletingAccount} style={{ flex: 1, padding: '13px', borderRadius: 'var(--r-md)', border: '1px solid var(--border-default)', backgroundColor: 'transparent', color: 'var(--text-secondary)', fontSize: 'var(--t-body)', fontWeight: '600', cursor: 'pointer' }}>Cancel</button>
                  <button className="hit44"
                    aria-label="Delete account, permanently"
                    disabled={deletingAccount || deleteNeedsReauth || deleteConfirmText.trim().toUpperCase() !== 'DELETE'}
                    onClick={async () => {
                      setDeletingAccount(true);
                      setDeleteError('');
                      try {
                        await deleteAccount(deletePassword || undefined);
                        setShowDeleteAccount(false);
                        // setAuthUser(null) unmounts this tree in the same commit, so a
                        // toast raised on it is never painted.
                        if (onLogout) onLogout(sessionEndCopy('account_deleted'));
                      } catch (err) {
                        const reauth = err?.data?.reauthRequired;
                        if (err?.isNetworkError || err?.isTimeout) {
                          let gone = false;
                          try { await getCurrentUser(); } catch (probe) { gone = probe?.status === 401; }
                          if (gone) {
                            clearLocalSession();
                            if (onLogout) onLogout(sessionEndCopy('account_deleted'));
                            return;
                          }
                        }
                        if (err?.status === 429) {
                          // The server names the real window (utils/retryAfter.js in the
                          // backend) and api.js carries that sentence.
                          setDeleteError(err?.message || 'Too many tries. Wait a few minutes and try again.');
                        } else if (reauth === 'reauth') {
                          setDeleteNeedsReauth(true);
                          setDeleteError('');
                        } else if (reauth === 'password') {
                          setDeleteError(deletePassword ? 'That password is not right. Try again.' : 'Enter your password to confirm it is you.');
                        } else if ((process.env.REACT_APP_PURCHASES === 'off' || process.env.REACT_APP_PURCHASES === 'iap') && DELETE_BILLING_NEUTRAL[err?.code]) {
                          setDeleteError(DELETE_BILLING_NEUTRAL[err.code]);
                        } else {
                          setDeleteError(err.message || 'Could not delete account. Try again.');
                        }
                        setDeletingAccount(false);
                      }
                    }}
                    style={{ flex: 1.6, padding: '13px', borderRadius: 'var(--r-md)', border: 'none', backgroundColor: '#EF4444', color: 'white', fontSize: 'var(--t-body)', fontWeight: '600', cursor: (deletingAccount || deleteNeedsReauth || deleteConfirmText.trim().toUpperCase() !== 'DELETE') ? 'not-allowed' : 'pointer', opacity: (deletingAccount || deleteNeedsReauth || deleteConfirmText.trim().toUpperCase() !== 'DELETE') ? 0.5 : 1 }}
                  >{deletingAccount ? 'Deleting…' : 'Delete account'}</button>
                </div>
                </div>
              </div>
              </div>
              <div ref={deleteRoomRef} aria-hidden="true" />
            </div>
          )}

          {/* The Admin and Venue Dashboard doors are rows under Account above
              (openAdminDashboard, openVenueDashboard). */}

          {/* Switch Mode Button — only show if user has multiple modes */}
          {userMode && (authUser?.role === 'venue_owner' || authUser?.role === 'admin') && (
            <button className="hit44"
              onClick={switchMode}
              style={{
                marginTop: '8px',
                padding: '8px 12px',
                borderRadius: 'var(--r-sm)',
                border: '1px solid #EF4444',
                backgroundColor: 'rgba(239,68,68,0.1)',
                color: '#EF4444',
                fontSize: 'var(--t-meta)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                justifyContent: 'center'
              }}
            >
              {Icons.repeat('#EF4444', 12)} Switch Mode (Current: {userMode === 'user' ? 'User' : userMode === 'venue' ? 'Venue' : 'Admin'})
            </button>
          )}

          <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-tertiary)', margin: '20px 0 6px' }}>Help</h4>
          <div style={{ backgroundColor: 'var(--bg-card-solid)', borderRadius: 'var(--r-md)', boxShadow: 'var(--card-shadow-sm)', overflow: 'hidden' }}>
            <button className="hit44 glass-btn glass-secondary press-row" onClick={() => openExternal('https://www.flockcorp.com/support')} style={{ width: '100%', padding: '12px', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '12px', backgroundColor: 'var(--bg-card-solid)', border: 'none', cursor: 'pointer' }}>
              <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.helpCircle(colors.navy, 18)}</div>
              <span style={{ flex: 1, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>Support</span>
              <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('var(--text-tertiary)', 14)}</span>
            </button>
          </div>

          <div style={{ marginTop: '20px' }}>
            <h4 style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: 'var(--text-tertiary)', margin: '0 0 6px' }}>Legal</h4>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'flex-start' }}>
              <button
                className="hit44 glass-btn glass-secondary" onClick={() => openExternal('https://www.flockcorp.com/terms')}
                style={{
                  padding: '10px 16px',
                  borderRadius: 'var(--r-sm)',
                  border: `1px solid ${colors.creamDark}`,
                  backgroundColor: 'var(--bg-card-solid)',
                  color: colors.navy,
                  fontSize: 'var(--t-meta)',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                {Icons.fileText(colors.navy, 14)} Terms of service
              </button>
              <button
                className="hit44 glass-btn glass-secondary" onClick={() => openExternal('https://www.flockcorp.com/privacy')}
                style={{
                  padding: '10px 16px',
                  borderRadius: 'var(--r-sm)',
                  border: `1px solid ${colors.creamDark}`,
                  backgroundColor: 'var(--bg-card-solid)',
                  color: colors.navy,
                  fontSize: 'var(--t-meta)',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                {Icons.shield(colors.navy, 14)} Privacy policy
              </button>
              {/* The guidelines are the same document the sign-in screen
                  links, reachable from inside the app too. */}
              <button
                className="hit44 glass-btn glass-secondary" onClick={() => openExternal('https://www.flockcorp.com/guidelines')}
                style={{
                  padding: '10px 16px',
                  borderRadius: 'var(--r-sm)',
                  border: `1px solid ${colors.creamDark}`,
                  backgroundColor: 'var(--bg-card-solid)',
                  color: colors.navy,
                  fontSize: 'var(--t-meta)',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                {Icons.users ? Icons.users(colors.navy, 14) : Icons.shield(colors.navy, 14)} Community guidelines
              </button>
            </div>
            <VersionLine />
          </div>

        </div>

        {SafetyButton()}
        {BottomNav()}
      </div>
    );
}

// Which build this is, said at the foot of the screen: "Flock 1.0.1 (50)" on the iPhone,
// read from iOS, and the web build's commit on the web.
function VersionLine() {
  const [line, setLine] = React.useState(() => initialVersionLine());
  React.useEffect(() => {
    let alive = true;
    readVersionLine().then((text) => { if (alive && text) setLine(text); });
    return () => { alive = false; };
  }, []);
  return <p data-version-line="true" style={{ fontSize: 'var(--t-meta)', color: 'var(--text-tertiary)', marginTop: '16px', textAlign: 'center' }}>{line}</p>;
}

// Apple's own page for a person's subscriptions. Capacitor hands a window.open
// to UIApplication.open, so on the phone this opens the App Store screen rather
// than loading inside the app.
const APPLE_SUBSCRIPTIONS_URL = 'https://apps.apple.com/account/subscriptions';

/* The Flock Pro row, and why it is its own component.
 *
 * It needs GET /api/pro/status (whether web checkout is on, and whether this
 * account has a web subscription to manage), and ProfileSettings has an early
 * return for its subscreens, so a hook in its body would be a conditional
 * hook. Declared at module level, never inside a render, for the remount rule
 * remountedSurfaces.test.js pins.
 *
 * WEB: a web subscriber gets Cancel subscription (or Keep Pro once it is set
 * to end), and Payment method and invoices (the Stripe portal). Anyone
 * not Pro gets a link to /pro, but only while checkout is actually on; with it
 * off there is no row, because a row that leads to "not on sale" is a dead end.
 */
export function ProRow(props) {
  // Nothing at all, and no /status read, in a REACT_APP_PURCHASES=off build.
  if (!(process.env.REACT_APP_PURCHASES !== 'off')) return null;
  return <ProRowInner {...props} />;
}

function ProRowInner({ isPro, entitlements, colors, setPaywallTrigger, showToast }) {
  // Spelled out so the App Store build drops the web half below: the link to
  // /pro and Stripe's cancel, resume and billing buttons (lib/purchasesBuild.js).
  const native = process.env.REACT_APP_PURCHASES === 'iap' || isNativeShell();
  const [status, setStatus] = React.useState(null);
  const [statusFailed, setStatusFailed] = React.useState(false);
  // 'portal', 'cancel' or 'resume' while one is in flight; every button waits
  // and only the one pressed says what it is doing.
  const [pending, setPending] = React.useState(null);
  // The cancel step asks once before it acts.
  const [confirming, setConfirming] = React.useState(false);
  // Only the newest read may write, so neither a retry nor a re-read after Pro
  // changes can be overwritten by the late answer to an older one.
  const statusRead = React.useRef(0);
  const loadStatus = React.useCallback(() => {
    const read = ++statusRead.current;
    setStatusFailed(false);
    getProStatus()
      .then((data) => { if (read === statusRead.current) setStatus(data); })
      .catch(() => { if (read === statusRead.current) setStatusFailed(true); });
  }, []);
  React.useEffect(() => {
    // Natively, /status only matters once somebody is Pro: it says whether
    // the purchase was a web one. Nothing on the native row sells anything.
    if (native && !isPro) return;
    loadStatus();
  }, [native, isPro, loadStatus]);

  const premium = isPro || !!status?.isPremium;
  const rowStyle = { width: '100%', marginTop: '16px', padding: '12px', textAlign: 'left', borderRadius: 'var(--r-md)', boxShadow: 'var(--card-shadow-sm)', display: 'flex', alignItems: 'center', gap: '12px', backgroundColor: 'var(--bg-card-solid)', border: 'none', textDecoration: 'none', boxSizing: 'border-box' };
  const icon = <div style={{ width: '32px', height: '32px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{Icons.pro(colors.navy, 18)}</div>;
  const title = (text) => <span style={{ flex: 1, fontWeight: '600', fontSize: 'var(--t-body)', color: colors.navy }}>{text}</span>;
  const on = <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: '#22c55e' }}>Active</span>;
  const chevron = <span aria-hidden="true" style={{ display: 'flex', flexShrink: 0 }}>{Icons.chevronRight('var(--text-tertiary)', 14)}</span>;
  // Also when the read answered but could not say whether there is a web
  // subscription (hasWebSubscription null): Cancel is behind that answer.
  const statusError = (statusFailed || (premium && !!status && status.hasWebSubscription === null)) ? (
    <span role="alert" style={{ flexBasis: '100%', paddingLeft: '44px', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>
      Could not load your subscription just now.{' '}
      <button type="button" className="hit44" onClick={loadStatus} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.navy, textDecoration: 'underline' }}>Try again</button>
    </span>
  ) : null;

  if (native) {
    if (premium) {
      // An App Store subscriber manages it in Apple's own subscriptions screen;
      // Apple expects an app that sells a subscription to lead there. The
      // button waits for /status so a web subscriber, whose subscription Apple
      // does not know about, is never sent to a screen that cannot show it.
      // It goes by where the LIVE subscription is: canManageWeb is true for
      // anybody who ever had a Stripe customer, so an App Store subscriber
      // who once paid on the web, and cancelled, never saw Manage at all.
      const fromApple = !!status && status.hasWebSubscription === false;
      return (
        <div style={{ ...rowStyle, flexWrap: 'wrap' }}>
          {icon}
          {title('Flock Pro is on')}
          {/* Nothing here points at the website. Outside the US storefront
              that is steering under App Store guideline 3.1.1, and the web
              subscriber already has the manage link in every Stripe email. */}
          {fromApple && (
            <button
              type="button"
              className="hit44"
              onClick={() => window.open(APPLE_SUBSCRIPTIONS_URL, '_blank', 'noopener,noreferrer')}
              style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.navy }}
            >
              Manage
            </button>
          )}
          {statusError}
        </div>
      );
    }
    if (!entitlements?.paywallEnabled) return null;
    return (
      <button className="hit44 glass-btn glass-secondary press-row" onClick={() => setPaywallTrigger('settings')} style={{ ...rowStyle, cursor: 'pointer' }}>
        {icon}
        {title('Flock Pro')}
        {chevron}
      </button>
    );
  }

  // Manage shows whenever the account has a web subscription, Pro or not: a
  // failed renewal or a subscription RevenueCat has not reported yet is still
  // billing, and the Terms tell that person to cancel from here.
  if (status?.canManageWeb) {
    const busy = pending !== null;
    const manage = async () => {
      if (busy) return;
      setPending('portal');
      try {
        const { url } = await openProPortal();
        if (!url) throw new Error('Could not open billing. Try again.');
        window.location.assign(url);
      } catch (err) {
        setPending(null);
        showToast?.(err?.message || 'Could not open billing. Try again.', 'error');
      }
    };
    const change = async (cancel) => {
      if (busy) return;
      setPending(cancel ? 'cancel' : 'resume');
      try {
        const result = cancel ? await cancelProSubscription() : await resumeProSubscription();
        setStatus((s) => (s ? { ...s, hasWebSubscription: true, cancelAtPeriodEnd: !!result?.cancelAtPeriodEnd, periodEnd: result?.periodEnd || s.periodEnd } : s));
        setConfirming(false);
        showToast?.(cancel ? 'Cancelled. You keep Pro until the paid period ends.' : 'Flock Pro will renew as before.', 'success');
      } catch (err) {
        showToast?.(userMessage(err, cancel ? 'Could not cancel your subscription. Try again.' : 'Could not keep your subscription. Try again.'), 'error');
      } finally {
        setPending(null);
      }
    };
    const until = status.periodEnd && Number.isFinite(Date.parse(status.periodEnd))
      ? new Date(status.periodEnd).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
      : null;
    let line = premium ? 'Active' : null;
    if (status.hasWebSubscription && status.cancelAtPeriodEnd) line = until ? `Ends ${until}` : 'Ends when the paid period does';
    else if (status.hasWebSubscription && until) line = `Renews ${until}`;
    const action = { background: 'none', border: 'none', padding: '6px 0', cursor: busy ? 'default' : 'pointer', fontSize: 'var(--t-meta)', fontWeight: '600', color: colors.navy };
    const live = !!status.hasWebSubscription;
    return (
      <div style={{ ...rowStyle, flexWrap: 'wrap' }}>
        {icon}
        {title('Flock Pro')}
        {line && <span style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: 'var(--text-secondary)' }}>{line}</span>}
        <div style={{ flexBasis: '100%', display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: '18px', paddingLeft: '44px' }}>
          {live && !status.cancelAtPeriodEnd && confirming && (
            <span style={{ flexBasis: '100%', fontSize: 'var(--t-meta)', color: 'var(--text-secondary)' }}>
              {until ? `Cancel Flock Pro? You keep it until ${until}.` : 'Cancel Flock Pro? You keep it until the paid period ends.'}
            </span>
          )}
          {live && !status.cancelAtPeriodEnd && !confirming && (
            <button type="button" className="hit44" onClick={() => setConfirming(true)} disabled={busy} style={action}>Cancel subscription</button>
          )}
          {live && !status.cancelAtPeriodEnd && confirming && (
            <>
              <button type="button" className="hit44" onClick={() => change(true)} disabled={busy} aria-busy={pending === 'cancel' || undefined} style={action}>{pending === 'cancel' ? 'Cancelling…' : 'Yes, cancel'}</button>
              <button type="button" className="hit44" onClick={() => setConfirming(false)} disabled={busy} style={action}>Keep Pro</button>
            </>
          )}
          {live && status.cancelAtPeriodEnd && (
            <button type="button" className="hit44" onClick={() => change(false)} disabled={busy} aria-busy={pending === 'resume' || undefined} style={action}>{pending === 'resume' ? 'Keeping Pro…' : 'Keep Pro'}</button>
          )}
          <button type="button" className="hit44" onClick={manage} disabled={busy} aria-busy={pending === 'portal' || undefined} style={action}>{pending === 'portal' ? 'Opening' : 'Payment method and invoices'}</button>
        </div>
        {statusError}
      </div>
    );
  }
  // Pro with no web subscription on record: bought through Apple, or a status
  // read that failed before any answer arrived. The second is said, with a
  // retry, because a web subscriber's Cancel is behind that read.
  if (premium) {
    return (
      <div style={{ ...rowStyle, flexWrap: 'wrap' }}>
        {icon}
        {title('Flock Pro')}
        {on}
        {statusError}
      </div>
    );
  }
  if (!status?.checkoutAvailable) return null;
  return (
    <a className="hit44 glass-btn glass-secondary" href="/pro" style={{ ...rowStyle, cursor: 'pointer' }}>
      {icon}
      {title('Get Flock Pro')}
      {chevron}
    </a>
  );
}
