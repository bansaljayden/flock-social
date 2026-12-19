// A clock for a question put to a phone plugin.
//
// A call across the Capacitor bridge has no time limit of its own: one the
// phone never answers is a promise that stays open for the life of the page,
// and whatever is waiting on it waits with it. `withinWindow` ends the wait.
// The call itself is not cancelled, so an answer that comes late still reaches
// anything chained on the original promise.
//
// Never put one on a question a person is reading a system sheet to answer.
export function withinWindow(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error('The phone did not answer in time');
      err.code = 'unavailable';
      reject(err);
    }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}
