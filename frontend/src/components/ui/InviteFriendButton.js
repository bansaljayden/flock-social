/**
 * INVITE A FRIEND, where a people search finds nobody.
 *
 * On a new app most of somebody's friends are not on Flock yet, so a search
 * that comes back empty is the ordinary answer, and the next thing to do is
 * send one of them the link. Add Friends, New Message and Discover's people
 * search all put this button there.
 *
 * `waiting` is while the code it sends is still on its way. The share sheet
 * opens only from inside the tap, so the code is read before the tap and not
 * after it.
 */
import React from 'react';
import Icons from './Icons';

const InviteFriendButton = ({ colors, onClick, waiting }) => (
  <button type="button" className="hit44 glass-btn glass-navy" onClick={onClick} disabled={waiting}
    style={{ padding: '12px 20px', borderRadius: 'var(--r-md)', border: 'none', background: colors.navyBg, color: 'white', fontSize: 'var(--t-label)', fontWeight: '600', opacity: waiting ? 0.5 : 1, cursor: waiting ? 'default' : 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
    {Icons.share('white', 16)} Invite a friend
  </button>
);

export default InviteFriendButton;
