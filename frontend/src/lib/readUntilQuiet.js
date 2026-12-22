/** A read that was on its way when news of the same thing arrived may not hold it, so it is read
 *  again. Three reads at most. */
export async function readUntilQuiet(read, heard, reads = 3) {
  const before = heard();
  const data = await read();
  return reads > 1 && heard() !== before ? readUntilQuiet(read, heard, reads - 1) : data;
}

/** News that keeps arriving about one thing starts its read at once, then one more per gap at
 *  most, the last of them after the last of the news. */
export function spacedReads(read, gapMs) {
  const readAt = new Map();
  const waiting = new Map();
  const start = (key) => {
    waiting.delete(key);
    readAt.set(key, Date.now());
    read(key);
  };
  const ask = (key) => {
    if (waiting.has(key)) return;
    const wait = readAt.has(key) ? gapMs - (Date.now() - readAt.get(key)) : 0;
    if (wait <= 0) start(key);
    else waiting.set(key, setTimeout(() => start(key), wait));
  };
  ask.stop = () => {
    waiting.forEach((timer) => clearTimeout(timer));
    waiting.clear();
  };
  return ask;
}

// How often each list has changed: by this phone's own requests (services/api.js) and by live
// news (services/socket.js).
const changed = {};
export const noteChange = (list) => { changed[list] = (changed[list] || 0) + 1; };
export const changesTo = (list) => changed[list] || 0;
