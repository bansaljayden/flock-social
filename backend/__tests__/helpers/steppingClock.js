'use strict';
// A clock for code that reads the global one, in the cases where two reads of "now" have
// to land on two different days.

async function withSteppingClock(startMs, fn) {
  const RealDate = global.Date;
  let next = startMs;
  const read = () => {
    const v = next;
    next += 1;
    return v;
  };
  class SteppingDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(read());
      else super(...args);
    }

    static now() {
      return read();
    }
  }
  global.Date = SteppingDate;
  try {
    return await fn({ set: (ms) => { next = ms; } });
  } finally {
    global.Date = RealDate;
  }
}

module.exports = { withSteppingClock };
