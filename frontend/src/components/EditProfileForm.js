/**
 * EDIT PROFILE.
 *
 * This was an arrow function declared inside `ProfileScreen`, which is itself
 * declared inside `FlockAppInner`, and it was mounted as `<EditProfileForm />`.
 * A component whose identity is rebuilt on every parent render is a new
 * component TYPE to React, and a new type is not reconciled: React unmounts
 * the old subtree and mounts a fresh one. Every piece of state below, and the
 * DOM holding what the person had typed, was destroyed and rebuilt on every
 * unrelated render of the app shell.
 *
 * What that looked like on a phone. You typed your bio, paused to think, and
 * about a second later the box was empty again, because something elsewhere in
 * the shell had re-rendered and the form had been rebuilt from
 * `profileBio`. Tapping the photo button at the top of this form emptied every
 * field for the same reason. And the save worked: the PUT went out, the server
 * stored the change, and then `setProfileName` and `setProfileBio` in the
 * handler below re-rendered the parent, which remounted this form and threw
 * away the `editSuccess` message the handler had just set. So the one form in
 * the app that asks for a password answered a correct password with a blanked
 * password field and no confirmation at all.
 *
 * Binding it at module scope gives it one identity for the life of the page,
 * so the local state below lives as long as the screen does. It still resets
 * when the screen closes, because `profileScreen === 'edit'` stops rendering
 * it and React unmounts it for real, which is what makes a saved bio reappear
 * in the box on the next visit.
 *
 * Everything from `FlockAppInner` arrives as a prop, the same contract
 * VenueDashboard, ChatDetail and AddFriends use and
 * `__tests__/extractionEquivalence.test.js` enforces. `updateProfile` and
 * `Icons` are imported here because they are modules, not parent state.
 *
 * The body below is the old block verbatim, including its original
 * indentation, so it can be diffed against the deleted lines character for
 * character. Nothing was renamed or reformatted on the way across.
 */
import React from 'react';
import Icons from './ui/Icons';
import { canRecrop } from '../lib/avatarImage';
import { updateProfile, resendVerificationEmail, userMessage } from '../services/api';
import { connectSocket } from '../services/socket';
import { syncPushRegistration } from '../services/firebase';
// The support address in a sentence, as a link and text that copies.
import { withSupportAddress } from './ui/SupportAddress';

const EditProfileForm = ({
  authUser,
  colors,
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
  onUserUpdated,
  setShowPicModal,
  styles,
}) => {
                const [editName, setEditName] = React.useState(profileName);
                const [editEmail, setEditEmail] = React.useState(authUser?.email || '');
                const [editPhone, setEditPhone] = React.useState(profilePhone);
                const [editBio, setEditBio] = React.useState(profileBio);
                const [currentPw, setCurrentPw] = React.useState('');
                const [newPw, setNewPw] = React.useState('');
                const [confirmPw, setConfirmPw] = React.useState('');
                const [showCurrentPw, setShowCurrentPw] = React.useState(false);
                const [showNewPw, setShowNewPw] = React.useState(false);
                const [editError, setEditError] = React.useState('');
                const [editSuccess, setEditSuccess] = React.useState('');
                // What a save came back with is drawn above the first field,
                // and Save is the last thing on a form taller than the screen,
                // so the answer landed out of view. It is brought into view.
                const resultRef = React.useRef(null);
                React.useEffect(() => {
                  if (editError || editSuccess) resultRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                }, [editError, editSuccess]);
                const [editLoading, setEditLoading] = React.useState(false);
                // How this account signs in. The server compares a current
                // password only when the row has one; an Apple or Google
                // account has none, and this form still refused to save
                // without one, so those accounts could not change a name or a
                // bio at all. Unknown (an older payload with no sign_in_method)
                // keeps the field, the same rule the export and delete sheets
                // in ProfileSettings apply.
                const passwordAccount = !authUser?.sign_in_method || authUser.sign_in_method === 'password';
                // Changing your address un-verifies the account (routes/users.js
                // clears both columns), and that route deliberately does not mail
                // the new link itself: it answers emailVerificationRequired and
                // the client asks for the link. That makes this form the ONLY
                // sender, and it used to fire and forget. So a resend that was
                // rate limited (one a minute, five an hour, and correcting a
                // typo in your own address inside a minute is the ordinary way
                // to hit that), refused because the mailbox had bounced before,
                // or accepted but never sent, all rendered as "We sent a link to
                // your new address". The person then waits for mail that will
                // never arrive while every plan, friend request and payment
                // handle answers 403, on a screen that offered no way to ask
                // again. These four carry the real answer and the way back.
                const [verifyPending, setVerifyPending] = React.useState(false);
                const [verifyLinkSent, setVerifyLinkSent] = React.useState(false);
                const [verifyRefused, setVerifyRefused] = React.useState(false);
                const [resendCooldown, setResendCooldown] = React.useState(0);

                React.useEffect(() => {
                  if (resendCooldown <= 0) return undefined;
                  const t = setTimeout(() => setResendCooldown((n) => n - 1), 1000);
                  return () => clearTimeout(t);
                }, [resendCooldown]);

                // The same three answers SignupScreen reads, worded the same way.
                // A 200 is not a send: the route reports `verificationSent`
                // separately, so a request that was accepted and never left is
                // not reported as one that arrived.
                const applyResendResult = (data) => {
                  // Already confirmed (the link was opened somewhere else):
                  // nothing is sent, so nothing here says a link is coming.
                  if (data?.email_verified === true) {
                    setVerifyPending(false);
                    setResendCooldown(0);
                    if (onUserUpdated) onUserUpdated({ email_verified: true });
                    setEditSuccess('Saved. Your address is confirmed.');
                    return;
                  }
                  const sent = data?.verificationSent !== false;
                  setVerifyLinkSent((was) => was || sent);
                  if (data?.mailRefused) setVerifyRefused(true);
                  setEditSuccess(data?.mailRefused
                    ? 'Saved. We cannot mail your new address: mail to it bounced or was reported as spam before. Email social@flockcorp.com from it and we will clear that.'
                    : sent
                      ? 'Saved. We sent a link to your new address; confirm it to keep making plans.'
                      : 'Saved, but the confirmation link did not go out. Nothing is wrong with your account, and the link is still worth asking for.');
                };

                const handleResendVerification = async () => {
                  if (resendCooldown > 0 || verifyRefused) return;
                  // Cooldown first, so a double tap cannot get through.
                  setResendCooldown(60);
                  try {
                    applyResendResult(await resendVerificationEmail());
                  } catch (err) {
                    // The server words a 429 with the real window and api.js
                    // carries that sentence. Render it rather than guessing.
                    setEditSuccess('Saved. ' + userMessage(err, 'We could not send the confirmation link just now.'));
                  }
                };

                // The eye the sign-in screen draws (AuthShell), struck when
                // the password shows.
                const EyeSvg = ({ show }) => (show ? Icons.eyeOff : Icons.eye)('var(--text-secondary)', 18);

                const handleSaveProfile = async () => {
                  setEditError('');
                  setEditSuccess('');
                  // Cleared per save, not left standing. Nothing turned this off
                  // once an email change had turned it on, so every later save
                  // of an unrelated field drew a Send the link control under
                  // "Profile updated successfully!", including after the person
                  // had already confirmed the address.
                  setVerifyPending(false);

                  if (!editName.trim()) { setEditError('Name is required'); return; }
                  if (!editEmail.trim()) { setEditError('Email is required'); return; }
                  if (passwordAccount && !currentPw) { setEditError('Current password is required to save changes'); return; }
                  // All three of the server's rules, said together. Only the
                  // length was checked here, so the server refused a new
                  // password one rule at a time, a save apart.
                  if (newPw && (newPw.length < 8 || !/[A-Z]/.test(newPw) || !/[0-9]/.test(newPw))) { setEditError('New password needs at least 8 characters, with one uppercase letter and one number'); return; }
                  if (newPw && newPw !== confirmPw) { setEditError('New passwords do not match'); return; }

                  setEditLoading(true);
                  // Optimistic: the bio shows everywhere it renders the moment
                  // Save is tapped, and rolls back if the server says no.
                  const trimmedBio = editBio.trim().slice(0, 200);
                  const prevBio = profileBio;
                  setProfileBio(trimmedBio);
                  try {
                    const payload = {
                      name: editName.trim(),
                      email: editEmail.trim(),
                      bio: trimmedBio,
                    };
                    // Only a password account has one to send. The server
                    // skips the compare when the row has no password, and an
                    // absent field is read as absent, the same as phone below.
                    if (passwordAccount) payload.current_password = currentPw;
                    // Left out entirely when the field is blank: undefined
                    // falls out of JSON.stringify, and the server reads an
                    // absent phone as "leave the column alone". Sending '' on
                    // every save would do the same thing, but only by accident.
                    if (editPhone.trim()) payload.phone = editPhone.trim();
                    // An emptied field on an account that HAD a number is a
                    // removal, spelled null: the server clears the number, its
                    // digest and the discovery switch together.
                    else if (profilePhone) payload.phone = null;
                    if (newPw) payload.new_password = newPw;

                    const data = await updateProfile(payload);
                    // A NEW PASSWORD ENDS EVERY SESSION, INCLUDING THE ONE
                    // THIS SOCKET IS HOLDING. The server bumps
                    // users.token_version and mints a replacement token in
                    // the same answer, which api.js stores, so every later
                    // HTTP call is fine. The websocket is not: it
                    // authenticated at handshake time with the token that
                    // was just revoked, and nothing re-dialled it. It kept
                    // working until the connection next dropped and was
                    // then refused, so messages, votes, typing, live
                    // location and read receipts all went quiet with no
                    // sign anything was wrong, until the app was restarted.
                    // connectSocket rebuilds when the token has changed,
                    // which it has, and carries the push token up again
                    // with it.
                    if (newPw) connectSocket();
                    // The same revoke deleted every device row the account
                    // had, this phone's included (backend middleware/auth.js
                    // revokeUserSessions), and the push watcher registers
                    // again only on a focus, a reconnect or a return to the
                    // app, so this phone heard nothing until it was next
                    // backgrounded and reopened. It registers again now,
                    // under the session api.js has just stored. Never a
                    // prompt: syncPushRegistration only registers where
                    // permission is already granted.
                    if (newPw) syncPushRegistration().catch(() => {});
                    // Push the row of record up to the app shell. `authUser` is
                    // a prop that is read at sign-in and never refetched, so an
                    // address changed here stayed stale everywhere above: the
                    // verify sheet says "We sent a link to {authUser.email}",
                    // which named the mailbox the person had just moved AWAY
                    // from, and told them to go and look in it.
                    // A 200 with no user row used to surface as a raw
                    // TypeError in the error line; say what happened instead.
                    // Marked as written for people, so userMessage below
                    // shows this sentence rather than the general one.
                    if (!data || !data.user) throw Object.assign(new Error('The profile did not come back from the server. Try again.'), { userFacing: true });
                    // email_verified too: moving the address un-verifies the
                    // row, and App.js's emailUnconfirmed and the confirm line
                    // read it off authUser. Left out, they stayed silent until
                    // the next plan or friend request came back 403.
                    if (onUserUpdated && data.user) {
                      onUserUpdated({
                        name: data.user.name,
                        email: data.user.email,
                        ...(typeof data.user.bio === 'string' ? { bio: data.user.bio } : {}),
                        ...('phone' in data.user ? { phone: data.user.phone || null } : {}),
                        ...(typeof data.user.email_verified === 'boolean' ? { email_verified: data.user.email_verified } : {}),
                      });
                    }
                    setProfileName(data.user.name);
                    // Keep the server's word for the bio when it gives one; a
                    // backend that has not learned the field yet answers
                    // without it, and the optimistic value stands.
                    if (typeof data.user.bio === 'string') setProfileBio(data.user.bio);
                    // The row of record, not what was typed, so the switch
                    // under Safety and privacy reads what actually got stored.
                    if ('phone' in data.user) setProfilePhone(data.user.phone || '');
                    // And the discovery switch with it: clearing the number
                    // turns discovery off on the server, and the You tab kept
                    // reading "Find me by phone: On".
                    if ('phone_discoverable' in data.user && setPhoneDiscoverable) setPhoneDiscoverable(Boolean(data.user.phone_discoverable));
                    if (data.emailVerificationRequired) {
                      // The address moved, so the account is unverified again
                      // and the next plan, request or payment handle would
                      // 403. Mail the link now (the server asked us to) and
                      // say so, instead of "updated successfully".
                      setVerifyPending(true);
                      setResendCooldown(60);
                      try {
                        applyResendResult(await resendVerificationEmail());
                      } catch (err) {
                        setEditSuccess('Saved. ' + userMessage(err, 'We could not send the confirmation link just now.'));
                      }
                    } else {
                      setEditSuccess('Profile updated successfully!');
                    }
                    setCurrentPw('');
                    setNewPw('');
                    setConfirmPw('');
                                     } catch (err) {
                    setProfileBio(prevBio);
                    // The server's sentence when it wrote one (a wrong
                    // password, an address already in use), and plain copy
                    // for anything else, so a TypeError thrown in this try
                    // never reaches the error line.
                    setEditError(userMessage(err, "Your changes didn't save. Try again."));
                  } finally {
                    setEditLoading(false);
                  }
                };

                const pwFieldStyle = { position: 'relative' };
                const eyeBtnStyle = { position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', padding: '4px', display: 'flex', alignItems: 'center' };

                return (
                  <div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: '16px' }}>
                      <button aria-label="Change your profile photo" className="hit44" onClick={() => setShowPicModal(true)} style={{ width: '80px', height: '80px', borderRadius: 'var(--r-pill)', background: colors.navyBg, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', position: 'relative' }}>
                        {profilePic ? <img src={profilePic} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : Icons.user('white', 32)}
                      </button>
                      <button className="hit44" onClick={() => { if (canRecrop(profilePic)) { setCropImageSrc(profilePic); setCropZoom(1); setCropOffset({ x: 0, y: 0 }); } else { setShowPicModal(true); } }} style={{ marginTop: '6px', padding: '4px 12px', borderRadius: 'var(--r-sm)', border: 'none', backgroundColor: 'transparent', color: colors.steel, fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer' }}>
                        Edit photo
                      </button>
                    </div>

                    <div ref={resultRef} />
                    {editError && (
                      <div role="alert" style={{ backgroundColor: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: 'var(--r-sm)', padding: '10px 14px', marginBottom: '14px', color: colors.redText, fontSize: 'var(--t-label)', fontWeight: '600' }}>{editError}</div>
                    )}
                    {editSuccess && (
                      <div role="status" style={{ backgroundColor: 'rgba(45,90,135,0.10)', border: '1px solid rgba(45,90,135,0.35)', borderRadius: 'var(--r-sm)', padding: '10px 14px', marginBottom: '14px', color: colors.steel, fontSize: 'var(--t-label)', fontWeight: '600' }}>
                        {withSupportAddress(editSuccess)}
                        {/* Only after an address change, and only while the
                            mailbox is one we can still write to. A refused
                            address cannot be helped by pressing this. */}
                        {verifyPending && !verifyRefused && (
                          <button
                            type="button"
                            className="hit44"
                            onClick={handleResendVerification}
                            disabled={resendCooldown > 0}
                            style={{ display: 'block', marginTop: '8px', padding: 0, background: 'none', border: 'none', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', textDecoration: 'underline', cursor: resendCooldown > 0 ? 'not-allowed' : 'pointer', opacity: resendCooldown > 0 ? 0.5 : 1 }}
                          >
                            {/* "again" is a claim too. Nothing was sent when
                                verifyLinkSent is false, and a button that says
                                otherwise repeats the sentence above it. */}
                            {resendCooldown > 0
                              ? 'Try again in ' + resendCooldown + 's'
                              : (verifyLinkSent ? 'Send the link again' : 'Send the link')}
                          </button>
                        )}
                      </div>
                    )}

                    <div style={{ marginBottom: '12px' }}>
                      <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }} htmlFor="profile-name-input">Display name *</label>
                      <input id="profile-name-input" type="text" value={editName} onChange={(e) => setEditName(e.target.value)} style={styles.input} autoComplete="off" />
                    </div>
                    <div style={{ marginBottom: '12px' }}>
                      <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }} htmlFor="profile-email-input">Email *</label>
                      <input id="profile-email-input" type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} style={styles.input} autoComplete="off" />
                    </div>
                    {/* Signup does not accept a phone number, on purpose, so
                        this field is the only way one ever reaches an account.
                        Without it "Let friends find me by my phone number"
                        could never be turned on by anybody, and every contact
                        check in the app would answer nobody forever. */}
                    <div style={{ marginBottom: '12px' }}>
                      <label htmlFor="profile-phone-input" style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }}>Phone</label>
                      <input id="profile-phone-input" type="tel" inputMode="tel" value={editPhone} maxLength={20} onChange={(e) => setEditPhone(e.target.value)} placeholder="(555) 555-0123" style={styles.input} autoComplete="tel" />
                    </div>
                    <div style={{ marginBottom: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '4px' }}>
                        <label htmlFor="profile-bio-input" style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>Bio</label>
                        <span aria-hidden style={{ fontSize: 'var(--t-meta)', color: editBio.length >= 200 ? colors.red : 'var(--text-tertiary)', fontWeight: '500' }}>{editBio.length}/200</span>
                      </div>
                      <textarea
                        id="profile-bio-input"
                        value={editBio}
                        maxLength={200}
                        rows={3}
                        onChange={(e) => setEditBio(e.target.value.slice(0, 200))}
                        placeholder="A line or two about you. Friends see it on your card."
                        style={{ ...styles.input, width: '100%', resize: 'none', lineHeight: 1.4, fontFamily: 'inherit' }}
                        autoComplete="off"
                      />
                    </div>

                    {/* Password accounts only. An Apple or Google account has
                        no password to confirm and none to change here; the
                        server refuses to bolt one on without proof that the
                        address is theirs. */}
                    {passwordAccount && (
                    <div style={{ borderTop: `1px solid ${colors.creamDark}`, marginTop: '16px', paddingTop: '16px' }}>
                      <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, marginBottom: '12px' }}>Security</p>

                      <div style={{ marginBottom: '12px' }}>
                        <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }}>Current password *</label>
                        <div style={pwFieldStyle}>
                          <input aria-label="Current password" type={showCurrentPw ? 'text' : 'password'} value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} placeholder="Required to save changes" style={{ ...styles.input, paddingRight: '40px' }} autoComplete="off" />
                          <button className="hit44" type="button" aria-label={showCurrentPw ? 'Hide current password' : 'Show current password'} onClick={() => setShowCurrentPw(!showCurrentPw)} style={eyeBtnStyle}><EyeSvg show={showCurrentPw} /></button>
                        </div>
                      </div>
                      <div style={{ marginBottom: '12px' }}>
                        <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }}>New password <span style={{ fontWeight: 'normal', color: 'var(--text-secondary)' }}>(optional)</span></label>
                        <div style={pwFieldStyle}>
                          <input aria-label="New password" type={showNewPw ? 'text' : 'password'} value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder="8+ characters, 1 uppercase, 1 number" style={{ ...styles.input, paddingRight: '40px' }} autoComplete="off" />
                          <button className="hit44" type="button" aria-label={showNewPw ? 'Hide new password' : 'Show new password'} onClick={() => setShowNewPw(!showNewPw)} style={eyeBtnStyle}><EyeSvg show={showNewPw} /></button>
                        </div>
                      </div>
                      {newPw && (
                        <div style={{ marginBottom: '12px' }}>
                          <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }}>Confirm new password</label>
                          <input aria-label="Confirm new password" type="password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} placeholder="Re-enter new password" style={styles.input} autoComplete="off" />
                          {confirmPw && newPw !== confirmPw && (
                            <p style={{ fontSize: 'var(--t-meta)', color: colors.redText, margin: '4px 0 0' }}>Passwords do not match</p>
                          )}
                        </div>
                      )}
                    </div>
                    )}

                    <button
                      className="hit44 glass-btn glass-primary"
                      onClick={() => handleSaveProfile()}
                      disabled={editLoading}
                      style={{ ...styles.gradientButton, marginTop: '8px', opacity: editLoading ? 0.7 : 1, position: 'relative', overflow: 'hidden' }}
                    >
                      {editLoading ? 'Saving...' : 'Save changes'}
                    </button>
                  </div>
                );
};

export default EditProfileForm;
