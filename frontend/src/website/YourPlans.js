// The way back to a plan started in this browser, over the lists and the start form: a link in a video
// or a chat opens those, and the plan's own page is a tab somebody has closed.
import React, { useState } from 'react';
import useRestoredPage from '../hooks/useRestoredPage';
import { startedPlansAhead } from '../lib/guestLink';

export default function YourPlans({ className }) {
  const [plans, setPlans] = useState(() => startedPlansAhead());
  useRestoredPage(() => setPlans(startedPlansAhead()));
  return plans.map(({ token, title }) => (
    <p key={token} className={className}><a href={`/w/${encodeURIComponent(token)}`}>{`Your plan: ${title}`}</a></p>
  ));
}
