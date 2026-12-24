import React, { useEffect, useRef, useState } from 'react';
import Icons from '../ui/Icons';
import './EmergencySheet.css';

/* Every action calls App.js's handler, through props. */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), ' +
  'select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), ' +
  '[contenteditable="true"]';

const EmergencySheet = ({
  contactCount,
  contactsUnknown = false,
  armed,
  onArmedChange,
  sending,
  onAlertContacts,
  onShareLocation,
  onAddContacts,
  onClose,
  alertLive = false,
  contactsAlerted = true,
  onStandDown,
  standingDown = false,
}) => {
  const sheetRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Which request 'Sending...' belongs to.
  const [pendingAction, setPendingAction] = useState(null);
  // Disarms itself, so a sheet left open is not one tap from sending.
  const [shareArmed, setShareArmed] = useState(false);
  useEffect(() => {
    if (!sending) setPendingAction(null);
  }, [sending]);

  // An armed alert disarms itself after 4 seconds.
  useEffect(() => {
    if (!armed) return undefined;
    const t = setTimeout(() => onArmedChange(false), 4000);
    return () => clearTimeout(t);
  }, [armed, onArmedChange]);
  useEffect(() => {
    if (!shareArmed) return undefined;
    const t = setTimeout(() => setShareArmed(false), 4000);
    return () => clearTimeout(t);
  }, [shareArmed]);

  useEffect(() => {
    const node = sheetRef.current;
    if (!node) return undefined;
    const restoreTo = document.activeElement;

    const focusables = () => {
      const all = Array.from(node.querySelectorAll(FOCUSABLE));
      const visible = all.filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0);
      return visible.length > 0 ? visible : all;
    };

    // One tick late: the sheet animates in.
    const t = setTimeout(() => {
      if (node.contains(document.activeElement) && document.activeElement !== document.body) return;
      // The sheet itself, never the first control: that one dials 911.
      try { node.focus({ preventScroll: true }); } catch { /* detached */ }
    }, 0);

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (onCloseRef.current) onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      e.stopPropagation();
      const list = focusables();
      if (list.length === 0) {
        e.preventDefault();
        node.focus({ preventScroll: true });
        return;
      }
      const i = list.indexOf(document.activeElement);
      if (i === -1) {
        // Focus is on the container or escaped: enter the ring at the end that matches the
        // direction.
        e.preventDefault();
        (e.shiftKey ? list[list.length - 1] : list[0]).focus();
      } else if (e.shiftKey && i === 0) {
        e.preventDefault();
        list[list.length - 1].focus();
      } else if (!e.shiftKey && i === list.length - 1) {
        e.preventDefault();
        list[0].focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKeyDown, true);
      if (restoreTo && document.contains(restoreTo) && typeof restoreTo.focus === 'function') {
        try { restoreTo.focus({ preventScroll: true }); } catch { /* gone */ }
      }
    };
  }, []);

  const noContacts = !contactsUnknown && contactCount === 0;
  const contactLine = contactsUnknown
    ? "Couldn't check your contacts. You can still send the alert."
    : noContacts
      ? 'No trusted contacts set up'
      : `${contactCount} trusted contact${contactCount === 1 ? '' : 's'} will be emailed.`;
  // The server refuses an alert with nobody to email.
  const flockLine = noContacts
    ? null
    : 'People on a confirmed plan with you around now also get an alert in the app, with your location if your phone has a fix.';

  return (
    <div className="es-backdrop">
      <div
        ref={sheetRef}
        className="es-sheet"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="es-title"
        aria-describedby="es-desc"
        tabIndex={-1}
      >
        <div className="es-head">
          <span className="es-siren" aria-hidden="true">
            {Icons.siren('currentColor', 26)}
          </span>
          <div>
            <h2 id="es-title" className="es-title">Emergency</h2>
            {/* The live contact count, and who else an alert reaches. */}
            <p id="es-desc" className="es-desc">
              {contactLine}
              {flockLine && ` ${flockLine}`}
            </p>
          </div>
        </div>

        {/* A status band, not a fourth red button. */}
        {alertLive && (
          <div className="es-standdown">
            <p className="es-standdown-line">
              {contactsAlerted === 'untold'
                ? 'Some of your contacts have not been told you are OK. Call them, or try again.'
                : contactsAlerted === 'maybe'
                ? 'Your contacts may have been alerted. Flock could not confirm it.'
                : contactsAlerted
                  ? 'Your contacts were alerted. They have not been told anything since.'
                  : 'None of your contacts could be emailed. Anyone on a plan with you may still have been alerted in the app.'}
            </p>
            <button
              type="button"
              className="es-btn es-ok"
              disabled={sending || standingDown}
              onClick={onStandDown}
            >
              {Icons.check('currentColor', 18)}
              <span>{standingDown ? 'Telling them...' : "Tell them I'm OK"}</span>
            </button>
          </div>
        )}

        <div className="es-actions">
          <a className="es-btn es-call" href="tel:911">
            {Icons.phone('currentColor', 20)}
            <span>Call 911</span>
          </a>
          {/* The Terms say the same. */}
          <p className="es-911-note">Flock does not contact emergency services for you.</p>

          {noContacts && (
            <button type="button" className="es-btn es-setup" onClick={onAddContacts}>
              {Icons.userPlus('currentColor', 18)}
              <span>Add trusted contacts</span>
            </button>
          )}

          <button
            type="button"
            className={`es-btn es-alert${armed ? ' es-armed' : ''}${noContacts ? ' es-dead' : ''}`}
            disabled={sending || standingDown || noContacts}
            onClick={() => {
              if (!armed) {
                onArmedChange(true);
              } else {
                onArmedChange(false);
                setPendingAction('alert');
                onAlertContacts();
              }
            }}
          >
            {Icons.bell('currentColor', 18)}
            <span>
              {sending && pendingAction === 'alert'
                ? 'Sending...'
                : armed
                  ? 'Tap again to confirm'
                  : 'Alert contacts'}
            </span>
          </button>

          <button
            type="button"
            className={`es-btn es-share${noContacts ? ' es-dead' : ''}`}
            disabled={sending || standingDown || noContacts}
            aria-live="polite"
            onClick={() => {
              if (!shareArmed) { setShareArmed(true); return; }
              setShareArmed(false);
              setPendingAction('share');
              onShareLocation();
            }}
          >
            {Icons.mapPin('currentColor', 18)}
            <span>{sending && pendingAction === 'share' ? 'Sending...' : shareArmed ? 'Tap again to send your location' : 'Share location'}</span>
          </button>

          <button type="button" className="es-btn es-cancel" disabled={sending} onClick={onClose}>
            Cancel
          </button>
        </div>

        {/* A label swap on a pressed button is not reliably announced. */}
        <span className="sr-only" role="status">
          {armed ? 'Tap Alert Contacts again within 4 seconds to send the alert.' : ''}
        </span>
      </div>
    </div>
  );
};

export default EmergencySheet;
