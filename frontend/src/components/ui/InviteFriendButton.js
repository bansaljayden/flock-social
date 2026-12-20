/** Invite a friend, where a people search finds nobody. */
import React from 'react';
import Icons from './Icons';

const InviteFriendButton = ({ colors, onClick, waiting }) => (
  <button type="button" className="hit44 glass-btn glass-navy" onClick={onClick} disabled={waiting}
    style={{ padding: '12px 20px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', opacity: waiting ? 0.5 : 1, cursor: waiting ? 'default' : 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
    {Icons.share('white', 16)} Invite a friend
  </button>
);

export default InviteFriendButton;
