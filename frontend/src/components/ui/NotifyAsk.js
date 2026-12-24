import React from 'react';
import { trackNotificationPermission } from '../../services/api';
import { getNotificationStatus, pushSetupStatus, requestNotificationPermission } from '../../services/firebase';
import Icons from './Icons';

const NOT_ON = "Notifications aren't on. Check your device settings.";

/** Puts up the phone's own prompt, which iOS gives once per install, so only ever from a tap. */
export const turnOnNotifications = (surface, { setNotifStatus, showToast }) => (
  requestNotificationPermission().then((token) => {
    trackNotificationPermission(token ? 'granted' : getNotificationStatus(), surface);
    if (token) {
      setNotifStatus('granted');
      showToast('Notifications are on.');
      return;
    }
    // A grant with no token (Brave fails every registration) is not on.
    setNotifStatus(pushSetupStatus(getNotificationStatus()));
    showToast(NOT_ON, 'error');
  }).catch(() => showToast(NOT_ON, 'error'))
);

/** The one-line notification ask at the top of a chat and of Add Friends. */
export default function NotifyAsk({ line, padding = '10px 14px', colors, onContinue }) {
  return (
    <div style={{ padding, background: 'var(--bg-primary)', borderBottom: `1px solid ${colors.creamDark}`, flexShrink: 0, display: 'flex', alignItems: 'center', gap: '10px' }}>
      <div style={{ width: '36px', height: '36px', borderRadius: 'var(--r-sm)', backgroundColor: 'var(--icon-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
        {Icons.bell(colors.navy, 18)}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <p style={{ fontSize: 'var(--t-label)', fontWeight: '600', color: colors.navy, margin: 0 }}>Know when they answer</p>
        <p style={{ fontSize: 'var(--t-meta)', color: 'var(--text-secondary)', margin: '1px 0 0' }}>{line}</p>
      </div>
      <button
        type="button"
        className="hit44 glass-btn glass-navy"
        onClick={onContinue}
        style={{ padding: '8px 14px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-meta)', fontWeight: '600', cursor: 'pointer', flexShrink: 0 }}
      >
        Continue
      </button>
    </div>
  );
}
