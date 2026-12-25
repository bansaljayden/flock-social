/**
 * The tap routes straight to the chat, the plan or the DM, which has nothing to draw
 * until the plan list (or the DM list) answers.
 */
import React from 'react';
import fs from 'fs';
import path from 'path';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import * as babel from '@babel/core';
import { OpeningScreenSkeleton } from '../App';
import FlockDetail from '../screens/FlockDetail';

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');
const APP = read('App.js');
const COLORS = { navyBg: '#1e293b' };

function expectNoSpinnerOrLoadingText(container) {
  const spinning = Array.from(container.querySelectorAll('*')).filter((el) => /spin\b/.test(el.style.animation || ''));
  expect(spinning).toEqual([]);
  expect(container.textContent).not.toMatch(/Loading\.\.\.|Loading members/);
}

// Busy is for shapes alone now (components/ui/Skeleton.js SkeletonStatus).
function expectNothingLiveInsideBusy(container) {
  for (const control of container.querySelectorAll('button')) expect(control.closest('[aria-busy="true"]')).toBeNull();
  for (const status of container.querySelectorAll('[role="status"]')) expect(status.closest('[aria-busy="true"]')).toBeNull();
  expect(container.firstChild.hasAttribute('aria-busy')).toBe(false);
}

describe('the opening screens', () => {
  test('a plan\'s chat: the navy header with a way back, the name and state as dark bars, and the bubbles', () => {
    const onBack = jest.fn();
    const { container } = render(<OpeningScreenSkeleton kind="chat" label="Opening your plan" colors={COLORS} onBack={onBack} />);
    expect(screen.getByRole('status', { name: 'Opening your plan' })).toBeTruthy();
    const dark = container.querySelectorAll('.skeleton.skeleton-dark');
    // Name, state line, menu button.
    expect(dark).toHaveLength(3);
    // ChatSkeleton's four bubble rows: a face and a bubble each.
    expect(container.querySelectorAll('.skeleton:not(.skeleton-dark)')).toHaveLength(8);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    // No bird and no heading pretending to be the screen.
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByRole('heading')).toBeNull();
    expectNoSpinnerOrLoadingText(container);
    expectNothingLiveInsideBusy(container);
  });

  test('a conversation: the face beside the name, one line, and the bubbles', () => {
    const { container } = render(<OpeningScreenSkeleton kind="dm" label="Opening your messages" colors={COLORS} onBack={() => {}} />);
    expect(screen.getByRole('status', { name: 'Opening your messages' })).toBeTruthy();
    const dark = Array.from(container.querySelectorAll('.skeleton.skeleton-dark'));
    expect(dark.filter((b) => b.style.borderRadius === '50%').map((b) => b.style.width)).toEqual(['34px', '34px']);
    expect(dark).toHaveLength(3);
    expectNoSpinnerOrLoadingText(container);
    expectNothingLiveInsideBusy(container);
  });

  test('a plan: the plan screen\'s header, its two pills, and the Going row', () => {
    const onBack = jest.fn();
    const { container } = render(<OpeningScreenSkeleton kind="plan" label="Opening your plan" colors={COLORS} onBack={onBack} />);
    expect(screen.getByRole('status').textContent).toBe('Opening your plan');
    const dark = Array.from(container.querySelectorAll('.skeleton.skeleton-dark'));
    expect(dark.filter((b) => b.style.height === '24px' && b.style.borderRadius === 'var(--r-pill)')).toHaveLength(2);
    const faces = Array.from(container.querySelectorAll('.skeleton')).filter((b) => b.style.width === '44px' && b.style.borderRadius === '50%');
    expect(faces).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Back to your plans' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expectNoSpinnerOrLoadingText(container);
    expectNothingLiveInsideBusy(container);
    // The Going row's faces are the busy part, with their line beside them.
    for (const face of faces) expect(face.closest('[aria-busy="true"]')).not.toBeNull();
  });
});

describe('the panels that draw them', () => {
  test('MissingFlockPanel opens as the screen the tap routed to', () => {
    const start = APP.indexOf('const MissingFlockPanel = useCallback(() => (flocksLoading ? (');
    expect(start).toBeGreaterThan(-1);
    const tail = '[flocksLoading, currentScreen, colors]);';
    const end = APP.indexOf(tail, start);
    expect(end).toBeGreaterThan(start);
    const { code } = babel.transformSync(APP.slice(start, end + tail.length), { presets: ['@babel/preset-react'], babelrc: false, configFile: false });
    const waitingOn = (currentScreen) => {
      const env = {
        React, OpeningScreenSkeleton, BirdieStill: () => null, useCallback: (fn) => fn,
        flocksLoading: true, currentScreen, colors: COLORS, setCurrentScreen: jest.fn(), setSelectedFlockId: jest.fn(),
      };
      const Panel = new Function(...Object.keys(env), `${code}\nreturn MissingFlockPanel;`)(...Object.values(env));
      render(<Panel />);
      return env;
    };
    const plan = waitingOn('detail');
    fireEvent.click(screen.getByRole('button', { name: 'Back to your plans' }));
    expect(plan.setCurrentScreen).toHaveBeenCalledWith('main');
    expect(plan.setSelectedFlockId).toHaveBeenCalledWith(null);
    cleanup();
    waitingOn('chat');
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy();
  });
});

describe("the plan screen's Going row", () => {
  const paramsOf = (src, start, end) => {
    const from = src.indexOf(start);
    const to = src.indexOf(end, from);
    return src.slice(from, to).split('\n').slice(1)
      .map((l) => l.replace(/\/\/.*$/, '').trim())
      .filter(Boolean)
      .flatMap((l) => l.split(','))
      .map((s) => s.trim())
      .filter(Boolean);
  };
  const PARAMS = paramsOf(read('screens', 'FlockDetail.js'), 'export default function FlockDetail({', '}) {');
  const plan = (extra = {}) => ({
    id: 41, name: 'Friday', host: 'Ava', creatorId: 9, status: 'voting', venue: 'TBD', members: [], guests: [], votes: [], ...extra,
  });
  const props = (flock, over = {}) => {
    const p = {};
    for (const name of PARAMS) p[name] = jest.fn();
    return Object.assign(p, {
      DialogBehavior: () => null,
      MissingFlockPanel: () => null,
      MOMENTUM_STAGES: [],
      authUser: { id: 9 },
      checkinSaving: false,
      colors: {},
      crowdPredictions: {},
      feedbackState: { crowdLevel: null, priceWorth: null, rating: null },
      feedbackSubmitting: false,
      getSelectedFlock: () => flock,
      recapSharing: false,
      rerunningFlockId: null,
      rosterError: null,
      showTimeEditor: false,
      slideFillRef: { current: null },
      slidePctRef: { current: 0 },
      slideRef: { current: null },
      slideStage: 'idle',
      slideThumbRef: { current: null },
      slidingRef: { current: false },
      styles: { card: {} },
      submittedFeedback: new Set(),
      timeEditDay: 'Tonight',
      timeEditHour: '9 PM',
      voteTotal: () => 0,
    }, over);
  };

  test('while the roster is on the wire: four faces over name bars, no "Loading members..."', () => {
    const { container } = render(<FlockDetail {...props(plan())} />);
    expect(screen.getByText('Loading who is going')).toBeTruthy();
    const faces = Array.from(container.querySelectorAll('.skeleton')).filter((b) => b.style.width === '44px' && b.style.borderRadius === '50%');
    expect(faces).toHaveLength(4);
    expect(Array.from(container.querySelectorAll('.skeleton')).filter((b) => b.style.width === '36px' && b.style.height === '10px')).toHaveLength(4);
    expect(screen.queryByText(/Just you so far/)).toBeNull();
    expectNoSpinnerOrLoadingText(container);
  });

  test('a roster that failed says so with its retry, not a skeleton', () => {
    const { container } = render(<FlockDetail {...props(plan(), { rosterError: true })} />);
    expect(screen.getByText("Couldn't load who's going.")).toBeTruthy();
    expect(screen.queryByText('Loading who is going')).toBeNull();
    expect(Array.from(container.querySelectorAll('.skeleton')).filter((b) => b.style.width === '44px')).toHaveLength(0);
  });

  test('a roster that landed draws the faces and no skeleton', () => {
    render(<FlockDetail {...props(plan({ members: [{ id: 9, name: 'Ava', status: 'accepted' }, { id: 10, name: 'Sam Lee', status: 'accepted' }] }))} />);
    expect(screen.getByText('Sam')).toBeTruthy();
    expect(screen.queryByText('Loading who is going')).toBeNull();
  });
});
