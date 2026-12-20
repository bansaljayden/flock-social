// A test that replaces `run` on its own session therefore never reaches another
// predictor's.

const fs = require('fs');
const crypto = require('crypto');
const ort = require('onnxruntime-node');

const opened = new Map(); // key -> Promise of the first session
let realOpens = 0;

function keyOf(source) {
  if (typeof source === 'string') {
    const st = fs.statSync(source);
    return `path:${source}:${st.size}:${st.mtimeMs}`;
  }
  if (source instanceof Uint8Array) {
    return `bytes:${source.length}:${crypto.createHash('sha1').update(source).digest('hex')}`;
  }
  return null;
}

if (!ort.InferenceSession.create.sharedForTests) {
  const realCreate = ort.InferenceSession.create;
  const sharedCreate = function create(source, ...rest) {
    let key = null;
    if (rest.length === 0) {
      try { key = keyOf(source); } catch (_) { key = null; }
    }
    if (key === null) return realCreate.call(this, source, ...rest);
    if (!opened.has(key)) {
      realOpens += 1;
      const first = realCreate.call(this, source);
      // A failed open is not remembered: the next one tries again.
      first.catch(() => opened.delete(key));
      opened.set(key, first);
    }
    return opened.get(key).then((session) => Object.create(session));
  };
  sharedCreate.sharedForTests = true;
  ort.InferenceSession.create = sharedCreate;
}

module.exports = {
  // How many graphs were really opened, for a test that wants to say so.
  realOpens: () => realOpens,
};
