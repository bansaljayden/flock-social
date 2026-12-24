import { sensorUnitOf, sinceWords } from '../lib/sensorUnit';
import { MESSAGE_MAX_CHARS } from '../lib/messageLimits';

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const CHAT = read('screens', 'ChatDetail.js');
const DM = read('screens', 'DmDetail.js');
const SHEET = read('components', 'overlays', 'VenueDetailSheet.js');
describe('which unit a venue runs', () => {
  test('none, for no answer and for an answer with no units', () => {
    expect(sensorUnitOf(null)).toBe(null);
    expect(sensorUnitOf(undefined)).toBe(null);
    expect(sensorUnitOf({ devices: [] })).toBe(null);
    expect(sensorUnitOf({ devices: 'x' })).toBe(null);
  });

  test('a retired unit is not the venue running one', () => {
    expect(sensorUnitOf({ devices: [{ device_id: 'a', is_active: false, last_seen_at: '2026-12-01T10:00:00Z' }] })).toBe(null);
  });

  test('the newest report of any of them, and the server window', () => {
    const unit = sensorUnitOf({
      online_within_minutes: 15,
      devices: [
        { device_id: 'a', is_active: true, last_seen_at: '2026-12-01T10:00:00Z' },
        { device_id: 'b', is_active: true, last_seen_at: '2026-12-03T10:00:00Z' },
        { device_id: 'c', is_active: true, last_seen_at: null },
      ],
    });
    expect(unit).toEqual({ lastSeenAt: new Date('2026-12-03T10:00:00Z').getTime(), onlineWithinMin: 15 });
  });

  test('a unit that has never reported is still a unit', () => {
    expect(sensorUnitOf({ devices: [{ device_id: 'a', is_active: true, last_seen_at: null }] })).toEqual({ lastSeenAt: null, onlineWithinMin: null });
  });
});

describe('how long ago, in words', () => {
  test.each([
    [0, 'just now'],
    [1, '1 min ago'],
    [59, '59 min ago'],
    [60, '1 hour ago'],
    [200, '3 hours ago'],
    [47 * 60, '47 hours ago'],
    [48 * 60, '2 days ago'],
    [9 * 24 * 60, '9 days ago'],
  ])('%i minutes reads "%s"', (min, words) => {
    expect(sinceWords(min)).toBe(words);
  });
});

describe('a photo sent while replying', () => {
  test('the plan chat sends the quote with it and takes the bar down', () => {
    const fn = APP.slice(APP.indexOf('const shareImageToChat = useCallback('), APP.indexOf('// Handle image selection.'));
    expect(fn).toMatch(/const quoting = flockReplyingTo;\s*setFlockReplyingTo\(null\);/);
    expect(fn).toMatch(/message_type: 'image',\s*image_url: image,\s*\.\.\.\(quoting \? \{\s*reply_to_id: quoting\.id,/);
    expect(fn).toMatch(/\}, \[pendingImage, transmitFlockMessage, setChatInput, flockReplyingTo\]\);/);
  });
});

describe('a message longer than the server takes', () => {
  test('both composers stop at the server limit', () => {
    expect(MESSAGE_MAX_CHARS).toBe(5000);
    const server = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'sockets', 'handlers.js'), 'utf8');
    expect(server).toContain(`message_text.length > ${MESSAGE_MAX_CHARS}`);
    expect(server).toContain(`text.length > ${MESSAGE_MAX_CHARS}`);
    expect(CHAT).toMatch(/<ChatInputBar\s*variant="flock"\s*(\/\*[\s\S]*?\*\/\s*)*maxLength=\{MESSAGE_MAX_CHARS\}/);
    expect(DM).toMatch(/<ChatInputBar\s*variant="dm"\s*(\/\*[\s\S]*?\*\/\s*)*maxLength=\{MESSAGE_MAX_CHARS\}/);
  });
});

describe('a review that posted', () => {
  const submit = SHEET.slice(SHEET.indexOf('setReviewSubmitting(true);'), SHEET.indexOf('setReviewSubmitting(false);'));

  test('closes the form on the save alone, and reads the list with the reader tied to the open venue', () => {
    expect(submit).toMatch(/await submitVenueReview\(placeId, reviewRating, reviewText\);\s*(\/\/[^\n]*\s*)*setShowReviewForm\(\(open\) => \(open === placeId \? false : open\)\);\s*loadVenueDetailReviews\(placeId\);\s*\} catch/);
    expect(submit).not.toContain('getPublicReviews');
  });

  test('a refused save still says why and keeps the form', () => {
    expect(submit).toMatch(/showToast\(userMessage\(e, "That review didn't post\. Try again\."\), 'error'\);/);
  });
});
