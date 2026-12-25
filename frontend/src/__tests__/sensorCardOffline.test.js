import React from 'react';
import { render, screen } from '@testing-library/react';
import { sensorUnitOf, sinceWords } from '../lib/sensorUnit';
import { MESSAGE_MAX_CHARS } from '../lib/messageLimits';
import VenueDashboard from '../screens/VenueDashboard';
import { dashboardProps } from './helpers/tools.cjs';

jest.mock('../services/api', () => require('./helpers/tools.cjs').dashboardApi());
jest.mock('../components/ui/BirdieBird', () => require('./helpers/tools.cjs').birdStub());
jest.mock('../components/VenueInsightCards', () => ({ __esModule: true, default: () => null, clearAdvisorCards: () => {} }));
jest.mock('../components/VenueAdvisorChat', () => ({ __esModule: true, default: () => null }));

const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');
const DASH = read('screens', 'VenueDashboard.js');
const CHAT = read('screens', 'ChatDetail.js');
const DM = read('screens', 'DmDetail.js');
const SHEET = read('components', 'overlays', 'VenueDetailSheet.js');
const API = read('services', 'api.js');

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

describe('the dashboard asks, and draws the quiet unit', () => {
  test('the status read sits beside the other two and a refusal reads as no unit', () => {
    expect(API).toMatch(/export async function getSensorStatus\(placeId\) \{\s*return request\(`\/api\/sensors\/\$\{encodeURIComponent\(placeId\)\}\/status`\);/);
    expect(APP).toMatch(/getSensorHistory\(pid, 24\)\.catch\(\(\) => null\),\s*(\/\/[^\n]*\s*)*getSensorStatus\(pid\)\.catch\(\(\) => null\),\s*\]\)\.then\(\(\[current, history, status\]\) => \{/);
    expect(APP).toMatch(/if \(status \|\| !again\) setOwnerSensorStatus\(status \|\| null\);/);
  });

  test('the sensor card is drawn for a reading or for a unit, and the no-hardware card only for neither', () => {
    expect(DASH).toMatch(/\{ownerSensorData && \(ownerSensorData\.sensor_data \|\| sensorUnitOf\(ownerSensorStatus\)\) && \(\(\) => \{/);
    expect(DASH).toMatch(/\{ownerSensorData && !ownerSensorData\.sensor_data && !sensorUnitOf\(ownerSensorStatus\) && \(/);
  });

  test('with no reading it is Offline, last seen when the unit said so', () => {
    expect(DASH).toMatch(/const lastSeenAt = sd \? \(sd\.recorded_at \? new Date\(sd\.recorded_at\)\.getTime\(\) : NaN\) : \(unit\?\.lastSeenAt \?\? NaN\);/);
    expect(DASH).toMatch(/const online = !!sd && lastSeenMin < \(unit\?\.onlineWithinMin \|\| 15\);/);
    expect(DASH).toContain("{!Number.isFinite(lastSeenMin) ? 'never reported' : `last seen ${sinceWords(lastSeenMin)}`}");
    // The two tiles that need a reading are not drawn without one.
    expect(DASH).toMatch(/\{sd && \(\s*<div>\s*\{\/\* "In View Now"/);
    expect(DASH).toMatch(/\{sd && online && \(\s*<div>\s*<p[^\n]*>Noise level<\/p>/);
  });

  test('offline, the last figure is not called "now", and its range and stay are not shown', () => {
    expect(DASH).toContain("{!online ? 'Last reading' : hasOccupancy ? 'Estimated inside' : 'In view now'}");
    expect(DASH).toMatch(/const band = hasOccupancy && online && /);
    expect(DASH).toMatch(/const dwell = online && typeof sd\.dwell_minutes === 'number'/);
  });

  test('the beam figure is called what it counts', () => {
    const now = new Date().toISOString();
    render(<VenueDashboard {...dashboardProps({
      venueTab: 'analytics',
      ownerSensorData: { sensor_data: { recorded_at: now, thermal_headcount: 6 }, recent_checkins: 2 },
      ownerSensorHistory: [{ recorded_at: now, ir_beam_count: 9 }, { recorded_at: now, ir_beam_count: 5 }],
    })} />);
    // The beam fires on the way in and on the way out, so 14 is crossings, not people.
    expect(screen.getByText('Door crossings today').nextElementSibling.textContent).toBe('14');
  });
});

describe('a photo sent while replying', () => {
  test('the plan chat sends the quote with it and takes the bar down', () => {
    const fn = APP.slice(APP.indexOf('const shareImageToChat = useCallback('), APP.indexOf('const handleChatImageSelect = useCallback('));
    expect(fn).toMatch(/const quoting = flockReplyingTo;\s*setFlockReplyingTo\(null\);/);
    expect(fn).toMatch(/message_type: 'image',\s*image_url: image,\s*\.\.\.quoteFields\(quoting\),/);
    expect(fn).toMatch(/\}, \[pendingImage, transmitFlockMessage, setChatInput, flockReplyingTo\]\);/);
  });

  test('the DM no longer asks for the quote to be left off', () => {
    expect(DM).toContain("sendDmMessage({ text: caption, message_type: 'image', image_url: image });");
    // The venue cards sent from the pin row still leave it off; a photo does not.
    expect(DM).not.toMatch(/message_type: 'image', image_url: image, noReply: true/);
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
