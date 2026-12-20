// routes/safety.js sends both: the alarm when somebody presses SOS, the
// all-clear when they say they are OK. services/pushHelper.js sends either one
// again when a phone has ended on the wrong one (rule 4 there), and sometimes
// it has to build that push from what the database holds, because nothing in
// memory still has the first copy. Both read the words and the data from here,
// so a push sent again says what the first one said.

// Wider than this and a fix is an area to search rather than a spot. See HOW
// SURE ARE WE in routes/safety.js, which labels the email the same way.
const COARSE_FIX_METRES = 1000;

// Metres, in the words a person driving somewhere would use.
function accuracyPhrase(metres) {
  if (metres >= 1000) {
    const km = metres / 1000;
    return `about ${km >= 10 ? Math.round(km) : Math.round(km * 10) / 10} km`;
  }
  if (metres >= 100) return `about ${Math.round(metres / 100) * 100} m`;
  return `about ${Math.max(5, Math.round(metres / 5) * 5)} m`;
}

function shownName(name) {
  return String(name || 'Someone you are out with').slice(0, 80);
}

// The alarm, as { title, body, data }.
function alarmPush({ senderId, name, coords = null, fixMetres = null, radiusLost = false, contactsAlerted, at }) {
  const shown = shownName(name);
  const radius = coords && Number.isFinite(fixMetres) ? fixMetres : null;
  const coarse = radius !== null && radius > COARSE_FIX_METRES;
  const approximate = Boolean(coords) && radius === null && radiusLost === true;
  const body = coords
    ? (coarse
      ? `They pressed SOS on Flock and shared an approximate location, within ${accuracyPhrase(radius)}. Open the app, then call them.`
      : approximate
        ? 'They pressed SOS on Flock and shared an approximate location. Open the app, then call them.'
        : 'They pressed SOS on Flock and shared their location. Open the app, then call them.')
    : 'They pressed SOS on Flock. Open the app, then call them.';
  return {
    title: `${shown} needs help`,
    body,
    data: {
      type: 'safety_alert',
      fromUserId: String(senderId),
      fromUserName: shown,
      // The coordinates are { lat, lng } here. An earlier reader took
      // .latitude/.longitude from them, so the keys were undefined, the FCM
      // builder dropped them, and every flockmate's alarm screen said "They did
      // not share their location" and hid the map while the push body said the
      // opposite (2026-09-04).
      ...(coords ? { latitude: coords.lat, longitude: coords.lng } : {}),
      // The radius in whole metres, when the phone gave one, so the alarm screen can say
      // "approximate" and "the area" exactly where the email does.
      ...(radius !== null ? { accuracy: Math.round(radius) } : {}),
      // A position whose radius was lost, so the alarm screen calls it an
      // area too (frontend/src/services/pushNavigation.js). Absent otherwise.
      ...(approximate ? { approximate: true } : {}),
      // How many trusted contacts the emails actually reached.
      ...(typeof contactsAlerted === 'number' ? { contactsAlerted } : {}),
      at,
    },
  };
}

// The all-clear, as { title, body, data }. It carries no location, ever: the
// whole content of the message is that the earlier one is withdrawn. `at` is
// the stand-down's own time (withdrawn_at), never the moment this copy was
// built: the app compares it with an alarm's `at` to tell the alarm it called
// off from a newer one (see WHICH ALARM A STAND-DOWN CALLS OFF in
// routes/safety.js).
function allClearPush({ senderId, name, at }) {
  const shown = shownName(name);
  return {
    title: `${shown} says they are OK`,
    body: 'They withdrew their SOS on Flock. If you already set out or called someone, let them know.',
    data: {
      type: 'safety_alert_cancelled',
      fromUserId: String(senderId),
      fromUserName: shown,
      at,
    },
  };
}

module.exports = {
  COARSE_FIX_METRES,
  accuracyPhrase,
  alarmPush,
  allClearPush,
};
