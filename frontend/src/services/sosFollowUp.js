// An SOS pressed indoors goes out with no position; this sends the fix when the phone finds one.
export function createSosFollowUp(getPosition, send) {
  let generation = 0;
  let inFlight = null;
  let held = null;

  // A fix found while a new press is being answered waits for the answer: a press that goes through
  // cancels the chase, and one that is refused leaves it running.
  const hold = () => {
    let release;
    const mine = new Promise((resolve) => { release = resolve; });
    held = mine;
    return () => {
      if (held === mine) held = null;
      release();
    };
  };

  const cancel = () => {
    generation += 1;
  };

  const start = (alertId, handlers = {}) => {
    generation += 1;
    const mine = generation;
    const current = () => mine === generation;
    // In this tick.
    let position;
    try {
      position = Promise.resolve(getPosition());
    } catch (_) {
      position = Promise.resolve(null);
    }
    return position
      .then((fix) => (held ? held.then(() => fix) : fix))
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
          // settled() must not reject, or the stand-down waiting on it would report its own
          // failure.
          .catch(() => {});
        inFlight = run;
        return run.then(() => {
          if (inFlight === run) inFlight = null;
        });
      }, () => undefined);
  };

  const settled = () => inFlight || Promise.resolve();

  return { start, cancel, hold, settled };
}
