const CALL_911 = 'If you are in danger, call 911.';
const LOST = `We lost the connection and can't tell whether your alert went out. ${CALL_911} Try again in a moment.`;

/* What a failed SOS request is known to have done. `reached` is what the stand-down band keeps:
   true, false, 'maybe', or null when no alert went out. A reply that never came back says nothing
   about the alert, so only a request that stayed on the phone or was refused alerted nobody. */
export function sosFailure(err, line) {
  const status = Number(err && err.status) || 0;
  const data = (err && err.data) || {};
  const said = typeof data.error === 'string' ? data.error : '';
  if (status === 429 && data.alreadySent === true) return { reached: true, text: line };
  if (status === 502 && data.contactsAlerted === 0) return { reached: false, text: line };
  const stayedHere = Boolean(err) && [err.notSent, err.isCaptivePortal, err.sessionExpired, err.sessionEnded, err.accountSwitched].includes(true);
  if (stayedHere || (status >= 400 && status < 500 && status !== 408)) {
    if (line.includes('911')) return { reached: null, text: line };
    return { reached: null, text: `${line.replace(/([^.!?])$/, '$1.')} Nobody has been alerted. Call 911 if you need help now.` };
  }
  return { reached: 'maybe', text: said.includes('911') ? said : LOST };
}
