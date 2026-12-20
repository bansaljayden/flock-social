const CALL_911 = 'If you are in danger, call 911.';
// What is known about an alert already out when this one failed.
const EARLIER = {
  true: 'Your earlier alert did go out.',
  maybe: 'Your earlier alert may have gone out.',
  false: 'None of your contacts have been emailed.',
};

/* What a failed SOS request is known to have done. `reached` is what the stand-down band keeps:
   true, 'maybe', false, or null when this press alerted nobody. `earlier` is the same for an alert
   already standing. Only a request that stayed on the phone or was refused alerted nobody: a reply
   that never came back says nothing about the alert. */
export function sosFailure(err, line, earlier = null) {
  const status = Number(err && err.status) || 0;
  const data = (err && err.data) || {};
  const said = typeof data.error === 'string' ? data.error : '';
  if (status === 429 && data.alreadySent === true) return { reached: true, text: line };
  if (status === 429 && data.sending === true) return { reached: 'maybe', text: line };
  if (status === 502 && data.contactsAlerted === 0) {
    return { reached: data.contactsUnconfirmed > 0 ? 'maybe' : false, text: earlier === true ? `${line} ${EARLIER.true}` : line };
  }
  // A 429 nobody could read may be the one that says an alert is already out.
  const refused = status >= 400 && status < 500 && status !== 408 && (status !== 429 || said !== '');
  if (refused || Boolean(err && err.notSent)) {
    if (line.includes('911')) return { reached: null, text: line };
    const standing = EARLIER[earlier] || 'Nobody has been alerted.';
    return { reached: null, text: `${line.replace(/([^.!?])$/, '$1.')} ${standing} Call 911 if you need help now.` };
  }
  if (said.includes('911')) return { reached: 'maybe', text: said };
  const start = err && err.isCaptivePortal ? `${line} We` : 'We lost the connection and';
  const which = earlier === true ? 'this one went out. Your earlier alert did' : 'your alert went out';
  return { reached: 'maybe', text: `${start} can't tell whether ${which}. ${CALL_911} Try again in a moment.` };
}
