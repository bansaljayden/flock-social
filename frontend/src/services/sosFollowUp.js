/* Pressed indoors, an SOS goes out after a few seconds with no position, and the app
   keeps asking the phone for one for up to 45 seconds more. */
export function createSosFollowUp(getPosition, send) {
  let generation = 0;
  let inFlight = null;

  const cancel = () => {
    generation += 1;
  };

  const start = (alertId, handlers = {}) => {
    generation += 1;
    const mine = generation;
    const current = () => mine === generation;
    // The phone is asked straight away, in this tick, as it always was.
    let position;
    try {
      position = Promise.resolve(getPosition());
    } catch (_) {
      position = Promise.resolve(null);
    }
    return position
      .then((fix) => {
        const coords = fix && fix.coords;
        if (!coords || !current()) return undefined;
        const run = Promise.resolve()
          .then(() => send({
            latitude: coords.latitude,
            longitude: coords.longitude,
            accuracy: coords.accuracy,
            includeLocation: true,
            ...(alertId != null ? { followUpTo: alertId } : {}),
          }))
          .then(
            (data) => {
              if (current() && handlers.onSent) handlers.onSent(data);
            },
            (err) => {
              if (!current()) return;
              if (err && err.data && err.data.withdrawn === true) {
                if (handlers.onWithdrawn) handlers.onWithdrawn(err);
              } else if (handlers.onFailed) {
                handlers.onFailed(err);
              }
            },
          )
          // A handler that throws must not leave settled() rejecting, or the
          // stand-down waiting on it would report its own failure instead.
          .catch(() => {});
        inFlight = run;
        return run.then(() => {
          if (inFlight === run) inFlight = null;
        });
      }, () => undefined);
  };

  const settled = () => inFlight || Promise.resolve();

  return { start, cancel, settled };
}
