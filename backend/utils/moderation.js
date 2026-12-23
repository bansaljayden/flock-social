// This screening is voluntary (18 U.S.C. § 2258A(f) sets no duty to scan), and SafeSearch does not
// detect CSAM: its 'adult' category cannot judge age. The duty to report to the NCMEC CyberTipline
// and preserve for a year starts at actual knowledge, which here comes from reports and moderator
// review (MODERATION-LEGAL.md). So a hard adult flag must not look like a timeout in the logs: see
// [CHILD-SAFETY] in moderateImage.
const { Filter } = require('content-checker');

// Text screening only. Images go through Cloud Vision below.
const filter = new Filter();

// Text a map provider wrote is not text a person typed. The general list above refuses "Dick's
// Sporting Goods", "Cox
// Farms", "Wang's Kitchen", "Hell's Kitchen", "Sexy Fish", "Bloody Run Road"
// and "Butt Rd", every one of them a real business or street that Google
// Places hands the app verbatim, and the refusal told the person who picked
// it that THEY had written something objectionable, with nothing to rephrase.
const PROVIDER_ALLOWED = [
  'dick', 'dicks', 'cox', 'wang', 'wangs', 'willy', 'willys', 'willie', 'fanny', 'fannys',
  'sexy', 'hell', 'hells', 'god', 'damn', 'bloody', 'butt', 'butts', 'crap', 'screw',
  'balls', 'bum', 'knob', 'hooker', 'hookers', 'woody', 'arse', 'poo', 'pee',
];
const providerFilter = new Filter();
providerFilter.removeWords(...PROVIDER_ALLOWED);

// Chat is not a name field. "fuck you" in a flock chat
// or a DM was refused with "doesn't fit our community guidelines", which is
// not true of ordinary swearing between friends, and a refused message is a
// reason to leave the app. The everyday curse family comes off the list for
// CHAT BODIES ONLY; slurs, hate terms and explicit sexual words stay on it,
// and names, bios, flock names, venue text and reviews keep the full list.
const CHAT_ALLOWED = [
  'fuck', 'fucks', 'fucking', 'fucked', 'fucker', 'fuckers', 'motherfucker', 'motherfucking',
  'shit', 'shits', 'shitty', 'damn', 'goddamn', 'hell', 'ass', 'asses', 'asshole', 'assholes',
  'arse', 'bitch', 'bitches', 'bitching', 'bastard', 'bastards', 'crap', 'piss', 'pissed',
  'dick', 'dickhead', 'screw', 'balls', 'bloody', 'prick', 'turd', 'butt',
];
// Every message still carries Report and every sender can be blocked.
const CHAT_BLOCKED = [
  'nigger', 'niggers', 'n1gger', 'n1ggers', 'nigg3r', 'nigg3rs',
  'faggot', 'faggots', 'fagg0t', 'fagg0ts',
  'kike', 'kikes',
  'chink', 'chinks',
  'spic', 'spics',
];
const chatFilter = new Filter({ emptyList: true });
chatFilter.addWords(...CHAT_BLOCKED);

function compileScreen(f) {
  // The library asks exclude.includes(word.toLowerCase()), so the entries are
  // compared as stored (removeWords lowercases them on the way in).
  const excluded = new Set(f.exclude);
  const tests = f.list
    .filter((word) => !excluded.has(word.toLowerCase()))
    .map((word) => {
      const cleanWord = word.replace(/(\W)/g, '\\$1');
      // No `g` flag: a stored global RegExp carries lastIndex from one test()
      // to the next, and the library's fresh one always started at zero.
      return new RegExp(`\\b${cleanWord}(?:${cleanWord})*\\b`, 'i');
    });
  return (text) => tests.some((re) => re.test(text));
}
const screenFull = compileScreen(filter);
const screenChat = compileScreen(chatFilter);
const screenProvider = compileScreen(providerFilter);
// Frozen, either call throws instead.
for (const f of [filter, chatFilter, providerFilter]) {
  Object.freeze(f.list);
  Object.freeze(f.exclude);
  Object.freeze(f);
}

const TEXT_REJECTED_MESSAGE =
  "That doesn't fit our community guidelines. Rephrase and try again.";

/** Screen user-supplied text before storing it. */
function moderateText(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { allowed: true, flagged: false, reason: null };
  }
  if (screenFull(text)) {
    return { allowed: false, flagged: true, reason: 'profanity' };
  }
  return { allowed: true, flagged: false, reason: null };
}

/**
 * Screen a chat body (flock message or DM). Same verdict shape as
 * moderateText, on the chat list: swearing passes, slurs do not.
 */
function moderateChatText(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { allowed: true, flagged: false, reason: null };
  }
  if (screenChat(text)) {
    return { allowed: false, flagged: true, reason: 'profanity' };
  }
  return { allowed: true, flagged: false, reason: null };
}

function rejectIfProfaneChat(res, text) {
  const verdict = moderateChatText(text);
  if (!verdict.allowed) {
    res.status(400).json({ error: TEXT_REJECTED_MESSAGE, moderation: verdict.reason });
    return true;
  }
  return false;
}

/**
 * Usage: if (rejectIfProfane(res, req.body.content)) return;
 */
function rejectIfProfane(res, text) {
  const verdict = moderateText(text);
  if (!verdict.allowed) {
    res.status(400).json({ error: TEXT_REJECTED_MESSAGE, moderation: verdict.reason });
    return true;
  }
  return false;
}

/** Screen a venue name or address. */
function moderateVenueText(text, placeId) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { allowed: true, flagged: false, reason: null };
  }
  // A Google place id is a long token of URL-safe characters; anything else is typed text
  // and takes the full list.
  const fromProvider = typeof placeId === 'string' && /^[A-Za-z0-9_-]{20,}$/.test(placeId.trim());
  if ((fromProvider ? screenProvider : screenFull)(text)) {
    return { allowed: false, flagged: true, reason: 'profanity' };
  }
  return { allowed: true, flagged: false, reason: null };
}

// The venue twin: the refusal names the venue, because the person cannot
// rephrase a name Google gave them and the general sentence blamed them.
const VENUE_REJECTED_MESSAGE = "That venue's name or address can't be shown here. Pick a different spot.";
function rejectIfProfaneVenue(res, text, placeId) {
  const verdict = moderateVenueText(text, placeId);
  if (!verdict.allowed) {
    res.status(400).json({ error: VENUE_REJECTED_MESSAGE, moderation: verdict.reason });
    return true;
  }
  return false;
}

// A way to reach somebody outside the app: a link, an @handle or email address, or a phone
// number. Nine digits, so a date typed as 12-25-2026 is not read as a number to call.
// A link is a scheme, "www." or two labels joined by one dot where the second starts with two
// letters: "evil.ai" is one, and "7.30", "St. Patrick's", "a.m." and "wait...what" are not.
const LINK_SHAPE = /https?:|:\/\/|www\.|[\p{L}\p{N}]\p{M}*\.\p{L}{2,}/iu;
const HANDLE_SHAPE = /@[a-z0-9_.]{2,}/i;
const PHONE_SHAPE = /(?:\d[\s().+-]*){9,}/;
const UNSEEN_CHARACTERS = /\p{Cf}/gu;
const BRACKETED_DOT = /\s*[[({<]\s*(?:\.|dot)\s*[\])}>]\s*/giu;
const DIRECTION_CONTROL = /[\u202A-\u202E\u2066-\u2069]/;

// The text as a reader would retype it: characters that draw nothing dropped and "[.]" read as a
// dot. Text holding a direction control can show back to front, so that reading is checked too.
function contactReadings(text) {
  const folded = text.normalize('NFKC');
  const plain = folded.replace(UNSEEN_CHARACTERS, '').replace(BRACKETED_DOT, '.');
  return DIRECTION_CONTROL.test(folded) ? [plain, [...plain].reverse().join('')] : [plain];
}

function readsLikeLink(text) {
  return typeof text === 'string' && contactReadings(text).some((reading) => LINK_SHAPE.test(reading));
}

function readsLikeContact(text) {
  if (typeof text !== 'string') return false;
  return contactReadings(text).some(
    (reading) => LINK_SHAPE.test(reading) || HANDLE_SHAPE.test(reading) || PHONE_SHAPE.test(reading)
  );
}

// A safety default has to be the DEFAULT.
const IMAGE_MODERATION_REQUIRED =
  process.env.IMAGE_MODERATION_REQUIRED === 'true' ||
  (process.env.NODE_ENV === 'production' && process.env.IMAGE_MODERATION_REQUIRED !== 'false');

// Provider: Google Cloud Vision SafeSearch.
const VISION_API_KEY = process.env.VISION_API_KEY || process.env.GOOGLE_VISION_API_KEY;
const IMAGE_PROVIDER_CONFIGURED = !!VISION_API_KEY;

// The spend ceilings on that provider. Required here rather than restated,
// because the numbers and the reasoning behind them belong in one file.
const { allowVisionCall } = require('./visionBudget');

// Say it once, at boot, where a deploy log will show it.
if (process.env.NODE_ENV === 'production' && !IMAGE_PROVIDER_CONFIGURED) {
  console.error(
    '🛡️ STARTUP: no image moderation provider is configured (VISION_API_KEY unset). ' +
    (IMAGE_MODERATION_REQUIRED
      ? 'Every image upload in the app will be REJECTED until it is set.'
      : 'IMAGE_MODERATION_REQUIRED=false is set, so images are being stored UNSCREENED. Do not ship this to the App Store.')
  );
}

// SafeSearch returns a likelihood enum per category rather than a score.
const HARD_REJECT = new Set(['LIKELY', 'VERY_LIKELY']);
const STRICT_CATEGORIES = ['adult', 'racy'];
const OTHER_CATEGORIES = ['violence', 'medical'];

const LIKELIHOODS = new Set([
  'UNKNOWN', 'VERY_UNLIKELY', 'UNLIKELY', 'POSSIBLE', 'LIKELY', 'VERY_LIKELY',
]);

// Cloud Vision SafeSearch screens an animated image by its first frame only.

// Every parser below walks length-prefixed structures under a step ceiling, so a hostile
// file cannot spin the loop.
const MAX_PARSE_STEPS = 5_000_000;

function magicIs(buf, offset, ascii) {
  if (buf.length < offset + ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) {
    if (buf[offset + i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

// GIF sub-blocks: a chain of length-prefixed chunks ending in a zero byte.
function gifSkipSubBlocks(buf, start) {
  let p = start;
  for (let step = 0; step < MAX_PARSE_STEPS; step++) {
    if (p >= buf.length) return buf.length;
    const len = buf[p];
    if (len === 0) return p + 1;
    p += 1 + len;
  }
  return -1;
}

// Returns null when the byte stream stops making sense as a GIF, which for this format is
// treated as animated — see gifs in inspectImageFrames.
function gifIsAnimated(buf) {
  if (buf.length < 13) return null;
  const packed = buf[10];
  // Logical screen descriptor is 7 bytes; a global colour table may follow.
  let p = 13;
  if (packed & 0x80) p += 3 * (1 << ((packed & 0x07) + 1));

  let frames = 0;
  for (let step = 0; step < MAX_PARSE_STEPS; step++) {
    if (p >= buf.length) return frames > 1;   // truncated
    const block = buf[p];
    if (block === 0x3b) return frames > 1;    // trailer
    if (block === 0x21) {                     // extension: introducer + label + sub-blocks
      p = gifSkipSubBlocks(buf, p + 2);
      if (p < 0) return null;
      continue;
    }
    if (block === 0x2c) {                     // image descriptor == one frame
      frames++;
      if (frames > 1) return true;            // early exit, nothing else to learn
      if (p + 10 > buf.length) return false;
      const local = buf[p + 9];
      p += 10;
      if (local & 0x80) p += 3 * (1 << ((local & 0x07) + 1));
      p += 1;                                 // LZW minimum code size
      p = gifSkipSubBlocks(buf, p);
      if (p < 0) return null;
      continue;
    }
    return null;                              // not a block type the format defines
  }
  return null;
}

// APNG is a PNG carrying an `acTL` animation-control chunk, which the spec requires
// BEFORE the first IDAT.
function pngIsAnimated(buf) {
  let p = 8; // past the 8-byte signature
  for (let step = 0; step < MAX_PARSE_STEPS; step++) {
    if (p + 8 > buf.length) return false;
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    if (type === 'acTL') return true;
    // acTL after either of these is ignored by every decoder, so the file is a
    // still image no matter what follows.
    if (type === 'IDAT' || type === 'IEND') return false;
    if (len > 0x7fffffff) return false;
    p += 12 + len; // length(4) + type(4) + data + crc(4)
  }
  return false;
}

// Animated WebP is a RIFF file carrying ANIM/ANMF chunks, flagged in VP8X.
function webpIsAnimated(buf) {
  let p = 12; // past 'RIFF' + size + 'WEBP'
  for (let step = 0; step < MAX_PARSE_STEPS; step++) {
    if (p + 8 > buf.length) return false;
    const fourcc = buf.toString('latin1', p, p + 4);
    if (fourcc === 'ANIM' || fourcc === 'ANMF') return true;
    if (fourcc === 'VP8X' && p + 9 <= buf.length && (buf[p + 8] & 0x02)) return true;
    const size = buf.readUInt32LE(p + 4);
    if (size > 0x7fffffff) return false;
    p += 8 + size + (size % 2);
  }
  return false;
}

// The declared type gates nothing; only the bytes do.
function icoIsMultiFrame(buf, depth) {
  const count = buf.readUInt16LE(4);
  if (count > 1) return true;               // more than one image, by declaration
  if (count === 0) return false;            // nothing to render
  if (buf.length < 22) return false;        // header + one 16-byte directory entry
  const size = buf.readUInt32LE(14);
  const offset = buf.readUInt32LE(18);
  // Must point strictly past the directory and lie wholly inside the file, or
  // no decoder can reach it either.
  if (offset < 22 || size < 8 || offset + size > buf.length) return false;
  return inspectImageFramesUnguarded(buf.subarray(offset, offset + size), depth + 1).animated;
}

// ISO base media containers (`....ftyp....`): animated AVIF and HEIF image SEQUENCES both
// live here, and both are multi-frame images a browser plays in a plain <img>.
const ISOBMFF_SEQUENCE_BRANDS = new Set([
  'avis',                                                     // animated AVIF
  'msf1', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs',     // HEIF image sequences
]);

function isobmffIsAnimated(buf) {
  // Brands: major_brand at 8, minor_version at 12 (skipped — it is a number, not a
  // brand), compatible_brands from 16 to the end of the ftyp box.
  const ftypSize = buf.readUInt32BE(0);
  const brandEnd = (ftypSize >= 16 && ftypSize <= buf.length)
    ? ftypSize
    : Math.min(buf.length, 256);
  for (let p = 8; p + 4 <= brandEnd; p += 4) {
    if (p === 12) continue;
    if (ISOBMFF_SEQUENCE_BRANDS.has(buf.toString('latin1', p, p + 4))) return true;
  }
  let p = 0;
  for (let step = 0; step < 4096; step++) {
    if (p + 8 > buf.length) return false;
    let size = buf.readUInt32BE(p);
    if (buf.toString('latin1', p + 4, p + 8) === 'moov') return true;
    if (size === 1) {                       // 64-bit largesize follows the type
      if (p + 16 > buf.length) return false;
      if (buf.readUInt32BE(p + 8) !== 0) return false;  // larger than anything we hold
      size = buf.readUInt32BE(p + 12);
      if (size < 16) return false;
    } else if (size === 0) {
      return false;                         // runs to EOF; no box follows it
    } else if (size < 8) {
      return false;                         // malformed
    }
    p += size;
  }
  return false;
}

// TIFF pages are a linked list of IFDs; Vision screens the first one.
function tiffIsMultiPage(buf) {
  const le = buf[0] === 0x49;
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  if (buf.length < 8) return false;
  let off = u32(4);
  for (let step = 0; step < 4096; step++) {
    if (off === 0 || off + 2 > buf.length) return false;
    if (step > 0) return true;                    // a second IFD exists
    const entries = u16(off);
    const next = off + 2 + entries * 12;
    if (next + 4 > buf.length) return false;
    off = u32(next);
  }
  return false;
}

/** What kind of file is this, and does it hold more than one frame? */
function inspectImageFrames(buf) {
  try {
    return inspectImageFramesUnguarded(buf, 0);
  } catch (err) {
    // A bug in a safety parser has to land on the safe side of the fence explicitly.
    console.error('🛡️ Image frame inspection threw, treating the image as unscreenable:', err.message);
    return { format: 'unreadable', animated: true };
  }
}

// `depth` exists only for containers that embed a whole image inside themselves (ICO
// today).
const MAX_CONTAINER_DEPTH = 4;

function inspectImageFramesUnguarded(buf, depth = 0) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    return { format: 'unknown', animated: false };
  }
  if (depth > MAX_CONTAINER_DEPTH) {
    return { format: 'nested', animated: true };
  }
  if (magicIs(buf, 0, 'GIF87a') || magicIs(buf, 0, 'GIF89a')) {
    const animated = gifIsAnimated(buf);
    // GIF is the format whose entire risk profile IS animation.
    return { format: 'gif', animated: animated === null ? true : animated };
  }
  if (magicIs(buf, 0, '\x89PNG\r\n\x1a\n')) {
    return { format: 'png', animated: pngIsAnimated(buf) };
  }
  if (magicIs(buf, 0, 'RIFF') && magicIs(buf, 8, 'WEBP')) {
    return { format: 'webp', animated: webpIsAnimated(buf) };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { format: 'jpeg', animated: false }; // JPEG holds exactly one image
  }
  // MNG is the PNG family's animation container and is animation by definition.
  // It opens with its own signature, so it is not caught by the PNG branch.
  if (magicIs(buf, 0, '\x8aMNG\r\n\x1a\n')) {
    return { format: 'mng', animated: true };
  }
  // ISO base media: animated AVIF, HEIF image sequences, and the video containers that
  // share the box format.
  if (buf.length >= 12 && magicIs(buf, 4, 'ftyp')) {
    return { format: 'isobmff', animated: isobmffIsAnimated(buf) };
  }
  // ICO/CUR is a directory of images; a single entry can itself be an APNG.
  if (buf.length >= 6 && buf[0] === 0x00 && buf[1] === 0x00
      && (buf[2] === 0x01 || buf[2] === 0x02) && buf[3] === 0x00) {
    return { format: 'ico', animated: icoIsMultiFrame(buf, depth) };
  }
  if (magicIs(buf, 0, 'II\x2a\x00') || magicIs(buf, 0, 'MM\x00\x2a')) {
    return { format: 'tiff', animated: tiffIsMultiPage(buf) };
  }
  // If Vision ever learns JXL, this needs a real frame check before that ships.
  return { format: 'unknown', animated: false };
}

/** Screen an uploaded image before it becomes visible. */
async function moderateImage(imageUrl, { userId } = {}) {
  // No provider configured AND screening is mandatory: nothing below can change
  // the answer, so refuse before spending a fetch on it.
  if (!IMAGE_PROVIDER_CONFIGURED && IMAGE_MODERATION_REQUIRED) {
    console.error('🛡️ Image moderation REQUIRED but no provider configured, rejecting upload (fail-closed).');
    return { allowed: false, reason: 'moderation_unavailable' };
  }

  // Obtain the bytes ONCE, up front.
  let bytes;
  try {
    const blob = await imageToBlob(imageUrl);
    bytes = Buffer.from(await blob.arrayBuffer());
    if (bytes.length === 0) throw new Error('empty image data');
  } catch (err) {
    // Could not even obtain the bytes → FAIL CLOSED, in every environment.
    console.error('🛡️ Image could not be read for moderation, rejecting upload (fail-closed):', err.message);
    return { allowed: false, reason: 'moderation_error' };
  }

  // ANIMATION GATE — see the block comment above inspectImageFrames.
  const shape = inspectImageFrames(bytes);
  if (shape.animated) {
    console.warn(`🛡️ Rejected a multi-frame ${shape.format} upload: SafeSearch only sees frame 1.`);
    return { allowed: false, reason: 'animated_image' };
  }

  // No provider configured and screening is NOT required: dev only.
  if (!IMAGE_PROVIDER_CONFIGURED) {
    console.warn('⚠️ Image moderation provider not configured, allowing upload (dev only). Set VISION_API_KEY + IMAGE_MODERATION_REQUIRED=true before store submission.');
    return { allowed: true, reason: null };
  }

  // Exhaustion fails closed — the upload is REFUSED, not allowed through unscreened.
  const budget = allowVisionCall(userId);
  if (!budget.allowed) {
    return { allowed: false, reason: 'moderation_budget' };
  }

  try {
    const response = await fetch(
      `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(VISION_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requests: [{
            image: { content: bytes.toString('base64') },
            features: [{ type: 'SAFE_SEARCH_DETECTION' }],
          }],
        }),
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!response.ok) {
      let detail = '';
      try {
        const body = await response.json();
        const reason = body?.error?.details?.[0]?.reason || body?.error?.status || '';
        detail = ` ${reason} ${body?.error?.message || ''}`.trimEnd();
      } catch { /* body was not JSON */ }
      throw new Error(`vision ${response.status}${detail}`);
    }
    const data = await response.json();
    const verdict = data?.responses?.[0];
    if (verdict?.error) throw new Error(verdict.error.message || 'vision error');

    const safe = verdict?.safeSearchAnnotation;
    // A 200 with no annotation means we learned nothing about the image, which
    // is not the same as it being clean.
    if (!safe || typeof safe !== 'object') throw new Error('no safeSearch annotation');

    for (const key of STRICT_CATEGORIES) {
      if (!LIKELIHOODS.has(safe[key]) || safe[key] === 'UNKNOWN') {
        throw new Error(`incomplete safeSearch annotation: ${key}`);
      }
    }

    // Recorded so the admin cost panel can tell a $0 that means "nobody uploaded" from a
    // $0 that means "nothing works".
    noteVisionOutcome(true);
    // A hard adult flag gets its own token in the log (see MODERATION-LEGAL.md), so one
    // account tripping it again and again can be noticed. SafeSearch cannot judge age, so this
    // is not knowledge of CSAM and does not by itself trigger the § 2258A duty, and the image
    // was refused before storage. POSSIBLE is left out: it catches ordinary night-out photos.
    if (HARD_REJECT.has(safe.adult)) {
      console.error(
        `🛡️ [CHILD-SAFETY] SafeSearch scored an upload adult=${safe.adult} (racy=${safe.racy}). ` +
        'The image was rejected before storage; no copy was kept. SafeSearch cannot judge age, so this is ' +
        'a pattern signal for a human, not knowledge of CSAM. See MODERATION-LEGAL.md.'
      );
    }
    for (const key of STRICT_CATEGORIES) {
      if (HARD_REJECT.has(safe[key]) || safe[key] === 'POSSIBLE') {
        return { allowed: false, reason: `unsafe_${key}` };
      }
    }
    // The softer categories stay best-effort: a missing `violence` must not eat an
    // ordinary night-out photo, and neither of these is the reason the screen exists.
    for (const key of OTHER_CATEGORIES) {
      if (HARD_REJECT.has(safe[key])) {
        return { allowed: false, reason: `unsafe_${key}` };
      }
    }
    return { allowed: true, reason: null };
  } catch (err) {
    // Provider configured but call failed → FAIL CLOSED.
    noteVisionOutcome(false, err.message);
    console.error('🛡️ Image moderation call failed, rejecting upload (fail-closed):', err.message);
    return { allowed: false, reason: 'moderation_error' };
  }
}

const MAX_MODERATED_IMAGE_BYTES = 8 * 1024 * 1024;

// A separate question from "is a key set".

const VISION_PROBE_TTL_MS = 10 * 60 * 1000;
const VISION_PROBE_TIMEOUT_MS = 8000;

let visionLastOutcome = null;   // { at, ok, detail } or null if never attempted
let visionProbe = { at: 0, result: null, inFlight: null };

/** Strip anything key-shaped out of a provider message before publishing it. */
function scrubProviderDetail(text) {
  return String(text || '')
    .replace(/key=[^\s&"']+/gi, 'key=[redacted]')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[redacted]')
    .slice(0, 400);
}

function noteVisionOutcome(ok, detail) {
  visionLastOutcome = {
    at: new Date().toISOString(),
    ok: !!ok,
    detail: ok ? null : scrubProviderDetail(detail),
  };
}

/** Ask Google whether this key can use Vision at all, without buying a unit. */
async function probeVisionEnabled() {
  if (!IMAGE_PROVIDER_CONFIGURED) {
    return {
      configured: false,
      required: IMAGE_MODERATION_REQUIRED,
      keyVar: null,
      reachable: null,
      reason: 'no_key',
      detail: null,
      at: null,
      cached: false,
      lastOutcome: visionLastOutcome,
    };
  }

  const keyVar = process.env.VISION_API_KEY ? 'VISION_API_KEY' : 'GOOGLE_VISION_API_KEY';
  const base = {
    configured: true,
    required: IMAGE_MODERATION_REQUIRED,
    keyVar,
    lastOutcome: visionLastOutcome,
  };

  const fresh = Date.now() - visionProbe.at < VISION_PROBE_TTL_MS && visionProbe.result;
  if (fresh) return { ...base, ...visionProbe.result, cached: true };
  if (visionProbe.inFlight) return visionProbe.inFlight.then((r) => ({ ...base, ...r, cached: true }));

  visionProbe.inFlight = (async () => {
    let result;
    try {
      const response = await fetch(
        `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(VISION_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Zero images, so zero billable units. This asks about the key and
          // the project, not about a picture.
          body: JSON.stringify({ requests: [] }),
          signal: AbortSignal.timeout(VISION_PROBE_TIMEOUT_MS),
        }
      );
      let reason = '';
      let message = '';
      try {
        const body = await response.json();
        reason = body?.error?.details?.[0]?.reason || body?.error?.status || '';
        message = body?.error?.message || '';
      } catch { /* not JSON, which the status alone still answers */ }

      if (response.ok) {
        result = { reachable: true, reason: 'ok', detail: null, status: response.status };
      } else if (response.status === 400) {
        // Google read the request and objected to it, which it could only do
        // after accepting the key and finding the API enabled.
        result = {
          reachable: true,
          reason: 'ok',
          detail: 'The API answered and rejected an empty request, which is the expected reply and proves the key works.',
          status: 400,
        };
      } else if (response.status === 403 || response.status === 401) {
        result = {
          reachable: false,
          reason: reason || 'forbidden',
          detail: scrubProviderDetail(message),
          status: response.status,
        };
      } else {
        result = {
          reachable: null,
          reason: reason || `http_${response.status}`,
          detail: scrubProviderDetail(message),
          status: response.status,
        };
      }
    } catch (err) {
      // A timeout or a DNS failure says nothing about whether the API is
      // enabled, so it must not read as "not enabled".
      result = { reachable: null, reason: 'unreachable', detail: scrubProviderDetail(err.message), status: null };
    }
    result.at = new Date().toISOString();
    visionProbe = { at: Date.now(), result, inFlight: null };
    return result;
  })();

  const r = await visionProbe.inFlight;
  return { ...base, ...r, cached: false };
}

const dns = require('dns').promises;
const net = require('net');

function isPrivateIPv4(addr) {
  const parts = addr.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  return a === 127 || a === 10 || a === 0
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)   // link-local: cloud metadata lives at 169.254.169.254
    || (a === 100 && b >= 64 && b <= 127) // carrier-grade NAT
    || a >= 224;
}

// — and every other private IPv4 range slipped through in mapped form.
function isPrivateAddress(addr) {
  if (net.isIPv6(addr)) {
    const a = addr.toLowerCase();
    // IPv4-mapped and IPv4-compatible forms, e.g. ::ffff:169.254.169.254
    const mapped = a.match(/^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped) return isPrivateIPv4(mapped[1]);
    if (a === '::1' || a === '::') return true;
    if (a.startsWith('fe80')) return true;              // link-local
    if (/^f[cd]/.test(a)) return true;                  // unique-local fc00::/7
    if (a.startsWith('ff')) return true;                // multicast
    return false;
  }
  return isPrivateIPv4(addr);
}

async function assertPublicHttpsUrl(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { throw new Error('bad image URL'); }
  if (u.protocol !== 'https:') throw new Error('unsupported image URL scheme');
  if (net.isIP(u.hostname) && isPrivateAddress(u.hostname)) throw new Error('blocked address');
  if (!net.isIP(u.hostname)) {
    const addrs = await dns.lookup(u.hostname, { all: true });
    if (addrs.some(a => isPrivateAddress(a.address))) throw new Error('blocked address');
  }
  return u;
}

async function fetchPublicImage(rawUrl) {
  let url = rawUrl;
  for (let hop = 0; hop < 3; hop++) {
    await assertPublicHttpsUrl(url);
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      if (!loc) throw new Error('bad redirect');
      url = new URL(loc, url).href;
      continue;
    }
    if (!response.ok) throw new Error(`image fetch failed: ${response.status}`);
    const type = response.headers.get('content-type') || '';
    if (!type.startsWith('image/')) throw new Error(`not an image: ${type}`);
    const declared = parseInt(response.headers.get('content-length') || '0', 10);
    if (declared > MAX_MODERATED_IMAGE_BYTES) throw new Error('image too large');

    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > MAX_MODERATED_IMAGE_BYTES) throw new Error('image too large');
      chunks.push(chunk);
    }
    return new Blob([Buffer.concat(chunks)], { type });
  }
  throw new Error('too many redirects');
}

async function imageToBlob(imageUrl) {
  if (typeof imageUrl !== 'string' || imageUrl === '') {
    throw new Error('no image data');
  }
  if (imageUrl.startsWith('data:')) {
    const match = imageUrl.match(/^data:(image\/[\w+.-]+);base64,(.+)$/s);
    if (!match) throw new Error('unsupported data URL');

    // Requiring canonical base64 removes the ambiguity entirely.
    const b64 = match[2].replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error('malformed image data');
    const bytes = Buffer.from(b64, 'base64');
    const unpadded = (s) => s.replace(/=+$/, '');
    if (unpadded(bytes.toString('base64')) !== unpadded(b64)) {
      throw new Error('malformed image data');
    }

    if (bytes.length > MAX_MODERATED_IMAGE_BYTES) throw new Error('image too large');
    return new Blob([bytes], { type: match[1] });
  }
  if (/^https:\/\//.test(imageUrl)) {
    return fetchPublicImage(imageUrl);
  }
  throw new Error('unsupported image URL scheme');
}

const IMAGE_REJECTED_MESSAGE =
  "We couldn't verify that image is safe to share, so it wasn't posted.";

// A multi-frame image is refused by POLICY, not because it looked unsafe.
const ANIMATED_IMAGE_REJECTED_MESSAGE =
  "Animated images can't be posted here. Try a still photo instead.";

/** The message that belongs with a moderateImage() verdict. */
function imageRejectionMessage(verdict) {
  const reason = typeof verdict === 'string' ? verdict : verdict?.reason;
  return reason === 'animated_image' ? ANIMATED_IMAGE_REJECTED_MESSAGE : IMAGE_REJECTED_MESSAGE;
}

module.exports = {
  moderateText,
  rejectIfProfane,
  moderateChatText,
  rejectIfProfaneChat,
  CHAT_ALLOWED,
  CHAT_BLOCKED,
  rejectIfProfaneVenue,
  moderateVenueText,
  readsLikeLink,
  readsLikeContact,
  VENUE_REJECTED_MESSAGE,
  PROVIDER_ALLOWED,
  moderateImage,
  probeVisionEnabled,
  filter,
  TEXT_REJECTED_MESSAGE,
  IMAGE_REJECTED_MESSAGE,
  ANIMATED_IMAGE_REJECTED_MESSAGE,
  imageRejectionMessage,
};
// Exposed for __tests__/safetyFlow.test.js, __tests__/animatedImageModeration.test.js
// and __tests__/animatedImageScreening.test.js.
module.exports.__test = {
  screens: { full: [filter, screenFull], chat: [chatFilter, screenChat], provider: [providerFilter, screenProvider] },
  isPrivateAddress,
  inspectImageFrames,
  IMAGE_MODERATION_REQUIRED,
  IMAGE_PROVIDER_CONFIGURED,
};
