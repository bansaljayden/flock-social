// Reading a friend code out of whatever it arrived in.

const PREFIX = 'FLOCK';

// Longer than anything a code field, a QR code or an invite message holds.
const MAX_TEXT = 512;

// The one shape this route has always taken: FLOCK-, then one unbroken run of
// letters and digits, and nothing else.
const PREFIXED_RUN = new RegExp(`^${PREFIX}-([A-Z0-9]+)$`);

const LINK = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+/gi;

// The hosts a Flock link is minted on.
const FLOCK_HOSTS = ['flockcorp.com', 'www.flockcorp.com'];

function hostsFor(origins) {
  const hosts = new Set(FLOCK_HOSTS);
  for (const origin of origins || []) {
    try {
      hosts.add(new URL(String(origin)).host.toLowerCase());
    } catch {
      // Not a URL. Nothing to add, and nothing to fail over: the canonical
      // hosts above still read.
    }
  }
  return hosts;
}

/** Build the reader for one issuing scheme. */
function createFriendCodeReader({ alphabet, length }) {
  if (typeof alphabet !== 'string' || !/^[A-Z0-9]+$/.test(alphabet)) {
    throw new Error('friendCode: the alphabet must be upper-case letters and digits');
  }
  if (!Number.isInteger(length) || length < 1) {
    throw new Error('friendCode: the length must be a positive integer');
  }
  const issued = new RegExp(`^[${alphabet}]{${length}}$`);
  // FLOCK, at most a few characters of punctuation, then exactly one issued code that is
  // not the start of a longer word.
  const inText = new RegExp(`${PREFIX}[^A-Z0-9]{0,3}([${alphabet}]{${length}})(?![A-Z0-9])`);

  const spelled = (body) => `${PREFIX}-${body}`;

  // The whole text is a code.
  function fromCode(text) {
    const upper = String(text).toUpperCase();
    const run = upper.match(PREFIXED_RUN);
    if (run) return spelled(run[1]);
    const squeezed = upper.replace(/[^A-Z0-9]/g, '');
    const body = squeezed.length === PREFIX.length + length && squeezed.startsWith(PREFIX)
      ? squeezed.slice(PREFIX.length)
      : squeezed;
    return issued.test(body) ? spelled(body) : null;
  }

  // A link to a code's page, on one of Flock's own hosts. A link anywhere
  // else that happens to end in /add/<something> is not a Flock code.
  function fromLink(text, hosts) {
    let url;
    try {
      url = new URL(text);
    } catch {
      return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (!hosts.has(url.host.toLowerCase())) return null;
    const m = url.pathname.match(/^\/add\/([^/]+)\/?$/i);
    if (!m) return null;
    let segment = m[1];
    try {
      segment = decodeURIComponent(segment);
    } catch {
      // Kept as it came: a stray % cannot make it read as some other code.
    }
    return fromCode(segment);
  }

  // A code with its prefix somewhere in a sentence.
  function fromSentence(text) {
    const named = text.toUpperCase().match(inText);
    return named ? spelled(named[1]) : null;
  }

  return function friendCodeFrom(input, { origins = [] } = {}) {
    if (typeof input !== 'string') return null;
    const text = input.trim();
    if (!text || text.length > MAX_TEXT) return null;

    // The QR code's old payload. Text that opens like JSON and is not that
    // payload is not a code, even with a code-shaped string inside it.
    if (text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        return parsed && parsed.type === 'flock_friend' && typeof parsed.code === 'string'
          ? fromCode(parsed.code)
          : null;
      } catch {
        return null;
      }
    }

    const hosts = hostsFor(origins);
    const links = text.match(LINK) || [];
    for (const link of links) {
      const code = fromLink(link, hosts);
      if (code) return code;
    }
    // The app's reader draws the same line.
    const words = links.reduce((rest, link) => rest.split(link).join(' '), text).trim();
    if (!words) return null;
    return fromCode(words) || fromSentence(words);
  };
}

module.exports = { createFriendCodeReader, FLOCK_HOSTS };
