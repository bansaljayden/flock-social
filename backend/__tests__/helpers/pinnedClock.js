'use strict';
// After pinClock(startMs), Date.now() and `new Date()` with no argument answer startMs
// plus the real time that has passed since the pin.

function pinClock(startMs) {
  if (!Number.isFinite(startMs)) throw new Error(`pinClock: startMs must be a number, got ${String(startMs)}`);
  const RealDate = global.Date;
  const realStart = RealDate.now();
  const read = () => startMs + (RealDate.now() - realStart);
  class PinnedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(read());
      else super(...args);
    }

    static now() {
      return read();
    }

    static [Symbol.hasInstance](value) {
      return value instanceof RealDate;
    }
  }
  global.Date = PinnedDate;
  return {
    restore() {
      global.Date = RealDate;
    },
  };
}

module.exports = { pinClock };
