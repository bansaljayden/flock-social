'use strict';
// Each cache keeps its own TTL inside that: readingsExpiry is the earlier of the two.

const HOUR_MS = 60 * 60 * 1000;
const READINGS_IN_BY_MINUTE = 3;

// The first boundary after `ms`: HH:03 when `ms` is in HH:00..HH:03, else the
// next HH:00.
function nextReadingsBoundary(ms) {
  const hourStart = Math.floor(ms / HOUR_MS) * HOUR_MS;
  const inBy = hourStart + READINGS_IN_BY_MINUTE * 60 * 1000;
  return ms < inBy ? inBy : hourStart + HOUR_MS;
}

// When an answer cached at `createdMs` with a time-to-live of `ttlMs` stops
// being served.
function readingsExpiry(createdMs, ttlMs) {
  return Math.min(createdMs + ttlMs, nextReadingsBoundary(createdMs));
}

function secondsUntilReadingsExpiry(createdMs, ttlMs, nowMs) {
  return Math.max(0, Math.floor((readingsExpiry(createdMs, ttlMs) - nowMs) / 1000));
}

module.exports = {
  READINGS_IN_BY_MINUTE,
  nextReadingsBoundary,
  readingsExpiry,
  secondsUntilReadingsExpiry,
};
