import React from 'react';
import Icons from './ui/Icons';
import { canRecrop } from '../lib/avatarImage';
import { updateProfile, resendVerificationEmail, userMessage } from '../services/api';
import { connectSocket } from '../services/socket';
import { syncPushRegistration } from '../services/firebase';
import { withSupportAddress } from './ui/SupportAddress';
import { cutTo } from '../lib/initialOf';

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
                const resultRef = React.useRef(null);
                React.useEffect(() => {
                  if (editError || editSuccess) resultRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                }, [editError, editSuccess]);
                const [editLoading, setEditLoading] = React.useState(false);
                const passwordAccount = !authUser?.sign_in_method || authUser.sign_in_method === 'password';
                // Until the new address is confirmed, plans, friend requests and payment handles
                // answer 403.
                const [verifyPending, setVerifyPending] = React.useState(false);
                const [verifyLinkSent, setVerifyLinkSent] = React.useState(false);
                const [verifyRefused, setVerifyRefused] = React.useState(false);
                const [resendCooldown, setResendCooldown] = React.useState(0);

                React.useEffect(() => {
                  if (resendCooldown <= 0) return undefined;
                  const t = setTimeout(() => setResendCooldown((n) => n - 1), 1000);
                  return () => clearTimeout(t);
                }, [resendCooldown]);

                const applyResendResult = (data) => {
                  // Already confirmed somewhere else: nothing was sent, so nothing says a link is
                  // coming.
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
                    // The server words a 429 with the real window.
                    setEditSuccess('Saved. ' + userMessage(err, 'We could not send the confirmation link just now.'));
                  }
                };

                const EyeSvg = ({ show }) => (show ? Icons.eyeOff : Icons.eye)('var(--text-secondary)', 18);

                const handleSaveProfile = async () => {
                  setEditError('');
                  setEditSuccess('');
                  // Cleared per save, or a later save of another field would still offer Send the
                  // link.
                  setVerifyPending(false);

                  if (!editName.trim()) { setEditError('Name is required'); return; }
                  if (!editEmail.trim()) { setEditError('Email is required'); return; }
                  // Only a new address, phone number or password needs the current password.
                  const lastTen = (p) => String(p || '').replace(/\D/g, '').slice(-10);
                  const movesAddress = editEmail.trim() !== String(authUser?.email || '').trim();
                  const movesPhone = lastTen(editPhone) !== lastTen(profilePhone);
                  if (passwordAccount && !currentPw && (movesAddress || movesPhone || newPw)) {
                    setEditError('Enter your current password to change your email, phone or password.');
                    return;
                  }
                  if (newPw && (newPw.length < 8 || !/[A-Z]/.test(newPw) || !/[0-9]/.test(newPw))) { setEditError('New password needs at least 8 characters, with one uppercase letter and one number'); return; }
                  if (newPw && newPw !== confirmPw) { setEditError('New passwords do not match'); return; }

                  setEditLoading(true);
                  // Optimistic: rolls back if the server says no.
                  const trimmedBio = cutTo(editBio.trim(), 200);
                  const prevBio = profileBio;
                  setProfileBio(trimmedBio);
                  try {
                    const payload = {
                      name: editName.trim(),
                      email: editEmail.trim(),
                      bio: trimmedBio,
                    };
                    if (passwordAccount && currentPw) payload.current_password = currentPw;
                    // Blank is left out: the server reads an absent phone as "leave the column
                    // alone".
                    if (editPhone.trim()) payload.phone = editPhone.trim();
                    // null is a removal: the server clears the number, its digest and the discovery
                    // switch.
                    else if (profilePhone) payload.phone = null;
                    if (newPw) payload.new_password = newPw;

                    const data = await updateProfile(payload);
                    // The server bumps users.token_version, so the socket needs the new token.
                    if (newPw) connectSocket();
                    // Never a prompt: it only registers where permission is already granted.
                    if (newPw) syncPushRegistration().catch(() => {});
                    if (!data || !data.user) throw Object.assign(new Error('The profile did not come back from the server. Try again.'), { userFacing: true });
                    // email_verified too: App.js's emailUnconfirmed reads it off authUser.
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
                    // The server's word for the bio when it gives one.
                    if (typeof data.user.bio === 'string') setProfileBio(data.user.bio);
                    // What got stored, not what was typed.
                    if ('phone' in data.user) setProfilePhone(data.user.phone || '');
                    if ('phone_discoverable' in data.user && setPhoneDiscoverable) setPhoneDiscoverable(Boolean(data.user.phone_discoverable));
                    if (data.emailVerificationRequired) {
                      // The account is unverified again.
                      setVerifyPending(true);
                      setResendCooldown(60);
                      try {
                        applyResendResult(await resendVerificationEmail());
                      } catch (err) {
                        setEditSuccess('Saved. ' + userMessage(err, 'We could not send the confirmation link just now.'));
                      }
                    } else {
                      setEditSuccess('Profile updated');
                    }
                    setCurrentPw('');
                    setNewPw('');
                    setConfirmPw('');
                                     } catch (err) {
                    setProfileBio(prevBio);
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

                    <div style={{ marginBottom: '12px' }}>
                      <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }} htmlFor="profile-name-input">Display name *</label>
                      <input id="profile-name-input" type="text" value={editName} onChange={(e) => setEditName(e.target.value)} style={styles.input} autoComplete="off" />
                    </div>
                    <div style={{ marginBottom: '12px' }}>
                      <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }} htmlFor="profile-email-input">Email *</label>
                      <input id="profile-email-input" type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} style={styles.input} autoComplete="off" />
                    </div>
                    {/* Signup does not accept a phone number, so this field is the only way one
                        reaches an account. */}
                    <div style={{ marginBottom: '12px' }}>
                      <label htmlFor="profile-phone-input" style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }}>Phone</label>
                      <input id="profile-phone-input" type="tel" inputMode="tel" value={editPhone} maxLength={20} onChange={(e) => setEditPhone(e.target.value)} placeholder="(555) 555-0123" style={styles.input} autoComplete="tel" />
                    </div>
                    <div style={{ marginBottom: '12px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '4px' }}>
                        <label htmlFor="profile-bio-input" style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy }}>Bio</label>
                        <span aria-hidden style={{ fontSize: 'var(--t-meta)', color: editBio.length >= 200 ? colors.redText : 'var(--text-tertiary)', fontWeight: '500' }}>{editBio.length}/200</span>
                      </div>
                      <textarea
                        id="profile-bio-input"
                        value={editBio}
                        maxLength={200}
                        rows={3}
                        onChange={(e) => setEditBio(cutTo(e.target.value, 200))}
                        placeholder="A line or two about you. Friends see it on your card."
                        style={{ ...styles.input, width: '100%', resize: 'none', lineHeight: 1.4, fontFamily: 'inherit' }}
                        autoComplete="off"
                      />
                    </div>

                    {/* An Apple or Google account has no password to confirm or change. */}
                    {passwordAccount && (
                    <div style={{ borderTop: `1px solid ${colors.creamDark}`, marginTop: '16px', paddingTop: '16px' }}>
                      <p style={{ fontSize: 'var(--t-meta)', fontWeight: '500', color: colors.navy, marginBottom: '12px' }}>Security</p>

                      <div style={{ marginBottom: '12px' }}>
                        <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }}>Current password</label>
                        <div style={pwFieldStyle}>
                          <input aria-label="Current password" type={showCurrentPw ? 'text' : 'password'} value={currentPw} onChange={(e) => setCurrentPw(e.target.value)} placeholder="To change email, phone or password" style={{ ...styles.input, paddingRight: '40px' }} autoComplete="off" />
                          <button className="hit44" type="button" aria-label={showCurrentPw ? 'Hide current password' : 'Show current password'} onClick={() => setShowCurrentPw(!showCurrentPw)} style={eyeBtnStyle}><EyeSvg show={showCurrentPw} /></button>
                        </div>
                      </div>
                      <div style={{ marginBottom: '12px' }}>
                        <label style={{ display: 'block', fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, marginBottom: '4px' }}>New password <span style={{ fontWeight: 'normal', color: 'var(--text-secondary)' }}>(optional)</span></label>
                        <div style={pwFieldStyle}>
                          <input aria-label="New password" type={showNewPw ? 'text' : 'password'} value={newPw} onChange={(e) => setNewPw(e.target.value)} placeholder="8+ characters, capital, number" style={{ ...styles.input, paddingRight: '40px' }} autoComplete="off" />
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

                    <div ref={resultRef} />
                    {editError && (
                      <div role="alert" style={{ backgroundColor: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: 'var(--r-sm)', padding: '10px 14px', marginBottom: '14px', color: colors.redText, fontSize: 'var(--t-label)', fontWeight: '600' }}>{editError}</div>
                    )}
                    {editSuccess && (
                      <div role="status" style={{ backgroundColor: 'rgba(45,90,135,0.10)', border: '1px solid rgba(45,90,135,0.35)', borderRadius: 'var(--r-sm)', padding: '10px 14px', marginBottom: '14px', color: colors.steel, fontSize: 'var(--t-label)', fontWeight: '600' }}>
                        {withSupportAddress(editSuccess)}
                        {/* Only while the mailbox is one we can still write to. */}
                        {verifyPending && !verifyRefused && (
                          <button
                            type="button"
                            className="hit44"
                            onClick={handleResendVerification}
                            disabled={resendCooldown > 0}
                            style={{ display: 'block', marginTop: '8px', padding: 0, background: 'none', border: 'none', color: colors.navy, fontSize: 'var(--t-label)', fontWeight: '600', textDecoration: 'underline', cursor: resendCooldown > 0 ? 'not-allowed' : 'pointer', opacity: resendCooldown > 0 ? 0.5 : 1 }}
                          >
                            {resendCooldown > 0
                              ? 'Try again in ' + resendCooldown + 's'
                              : (verifyLinkSent ? 'Send the link again' : 'Send the link')}
                          </button>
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
