/** the service, run against a mocked plugin; 2. */

import React from 'react';
import { render, fireEvent } from '@testing-library/react';

const mockPlugin = {
  impact: jest.fn(() => Promise.resolve()),
  notification: jest.fn(() => Promise.resolve()),
};
jest.mock('@capacitor/haptics', () => ({
  Haptics: {
    impact: (...a) => mockPlugin.impact(...a),
    notification: (...a) => mockPlugin.notification(...a),
  },
  ImpactStyle: { Light: 'LIGHT', Medium: 'MEDIUM', Heavy: 'HEAVY' },
  NotificationType: { Success: 'SUCCESS', Warning: 'WARNING', Error: 'ERROR' },
}));
/* Inside the app shell: the service asks the plugin only there, and is silent on the web
   (pressFeel.test.js runs that side). */
jest.mock('../lib/nativeShell', () => ({
  ...jest.requireActual('../lib/nativeShell'),
  isNativeShell: () => true,
}));
/* The real service, with a spy on each verb so the rendered screen below can
   be counted while every call still goes through to the plugin above. */
jest.mock('../services/haptics', () => {
  const actual = jest.requireActual('../services/haptics');
  return {
    hapticTap: jest.fn(actual.hapticTap),
    hapticSuccess: jest.fn(actual.hapticSuccess),
    hapticWarning: jest.fn(actual.hapticWarning),
    hapticRefused: jest.fn(actual.hapticRefused),
    hapticAlarm: jest.fn(actual.hapticAlarm),
  };
});
const haptics = require('../services/haptics');
const FlockDetail = require('../screens/FlockDetail').default;

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

// CRA runs jest with resetMocks, which strips every implementation before
// each test, so the plugin's promises and the pass-through are put back here.
beforeEach(() => {
  mockPlugin.impact.mockImplementation(() => Promise.resolve());
  mockPlugin.notification.mockImplementation(() => Promise.resolve());
  const actual = jest.requireActual('../services/haptics');
  Object.keys(haptics).forEach((verb) => haptics[verb].mockImplementation(actual[verb]));
});

describe('services/haptics, run', () => {
  test('warning() is the error notification, not another impact', async () => {
    haptics.hapticWarning();
    await flush();
    expect(mockPlugin.notification).toHaveBeenCalledWith({ type: 'ERROR' });
    expect(mockPlugin.impact).not.toHaveBeenCalled();
  });

  test('the impacts keep their weights', async () => {
    haptics.hapticTap();
    haptics.hapticSuccess();
    haptics.hapticAlarm();
    await flush();
    expect(mockPlugin.impact.mock.calls.map((c) => c[0].style)).toEqual(['LIGHT', 'MEDIUM', 'HEAVY']);
  });

  test('a plugin that refuses is swallowed, never thrown at the action it decorates', async () => {
    mockPlugin.notification.mockImplementationOnce(() => Promise.reject(new Error('no taptic engine')));
    expect(() => haptics.hapticWarning()).not.toThrow();
    await flush();
    expect(mockPlugin.notification).toHaveBeenCalledTimes(1);
  });

  test('a refusal that put the screen back buzzes the refusal', async () => {
    haptics.hapticRefused(new Error('Voting is closed'), true);
    await flush();
    expect(mockPlugin.notification).toHaveBeenCalledWith({ type: 'ERROR' });
  });

  test('a refusal with nothing moved back on screen is silent', async () => {
    haptics.hapticRefused(new Error('Voting is closed'), false);
    await flush();
    expect(mockPlugin.notification).not.toHaveBeenCalled();
  });

  test('an expired session is a sign-out, not a refusal, and is silent', async () => {
    const err = new Error('Your session ended. Sign in again.');
    err.sessionExpired = true;
    haptics.hapticRefused(err, true);
    await flush();
    expect(mockPlugin.notification).not.toHaveBeenCalled();
  });
});

describe('the host\'s slide to complete', () => {
  const renderSlide = () => {
    const flock = {
      id: 7, name: 'Friday', status: 'confirmed', creatorId: 1, host: 'Me',
      members: [{ id: 1, name: 'Me', status: 'accepted' }], guests: [], votes: [],
      eventTime: '2026-01-01T20:00:00Z',
    };
    const slideRef = { current: null };
    const given = {
      authUser: { id: 1, name: 'Me' },
      getSelectedFlock: () => flock,
      selectedFlockId: 7,
      colors: {},
      styles: {},
      crowdPredictions: {},
      feedbackState: {},
      submittedFeedback: {},
      MOMENTUM_STAGES: [],
      momentumStageKey: () => 'planning',
      voteTotal: () => 0,
      resolveEventTime: (f) => (f && f.eventTime ? new Date(f.eventTime) : null),
      slideRef,
      slideFillRef: { current: null },
      slideThumbRef: { current: null },
      slidePctRef: { current: 0 },
      slidingRef: { current: false },
      slideStage: 'idle',
      setSlideStage: jest.fn(),
      markFlockCompleted: jest.fn(),
      DialogBehavior: () => null,
      MissingFlockPanel: () => null,
    };
    // Every other prop is a handler this test does not press.
    const props = new Proxy(given, { get: (t, k) => (k in t ? t[k] : () => {}), has: () => true });
    const utils = render(<FlockDetail {...props} />);
    const bar = utils.container.querySelector('[data-edge-swipe="off"]');
    bar.getBoundingClientRect = () => ({ left: 16, width: 358, top: 0, height: 44 });
    return { ...utils, bar, given };
  };

  test('one tick as the thumb crosses into armed, not one per move past it', () => {
    const { bar, given } = renderSlide();
    fireEvent.touchStart(bar, { touches: [{ clientX: 30, clientY: 20 }] });
    fireEvent.touchMove(bar, { touches: [{ clientX: 200, clientY: 20 }] });
    expect(haptics.hapticTap).not.toHaveBeenCalled();
    fireEvent.touchMove(bar, { touches: [{ clientX: 340, clientY: 20 }] });
    fireEvent.touchMove(bar, { touches: [{ clientX: 350, clientY: 20 }] });
    fireEvent.touchMove(bar, { touches: [{ clientX: 360, clientY: 20 }] });
    expect(haptics.hapticTap).toHaveBeenCalledTimes(1);
    // Back out and in again is a second crossing.
    fireEvent.touchMove(bar, { touches: [{ clientX: 150, clientY: 20 }] });
    fireEvent.touchMove(bar, { touches: [{ clientX: 355, clientY: 20 }] });
    expect(haptics.hapticTap).toHaveBeenCalledTimes(2);
    fireEvent.touchEnd(bar);
    expect(given.markFlockCompleted).toHaveBeenCalledWith(7);
  });
});

/* ── Where each verb is called ─────────────────────────────────────────── */
