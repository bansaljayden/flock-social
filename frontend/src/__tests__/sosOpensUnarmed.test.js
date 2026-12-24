/**
 * Android sends a tap's click after the finger has lifted, to whatever is under it by then. The
 * SOS sheet opens as the finger lifts, so one tap on SOS used to press a button of the sheet too.
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import EmergencySheet from '../components/safety/EmergencySheet';
import { dropTapsClick } from '../lib/tapClick';

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const button = APP.slice(APP.indexOf('const SafetyButton = () =>'), APP.indexOf('const SafetyButton = () =>') + 1600);
const release = /onPointerUp=\{(\(e\) => \{[^\n]*\})\}\n/.exec(button)[1];

function Rig({ wasDrag = false, sent }) {
  const [open, setShowSOS] = React.useState(false);
  const [armed, setArmed] = React.useState(false);
  // eslint-disable-next-line no-new-func
  const up = new Function('handleFabPointerUp', 'dropTapsClick', 'setShowSOS', `return ${release};`)(() => wasDrag, dropTapsClick, setShowSOS);
  if (!open) return <div role="button" tabIndex={0} aria-label="Safety and emergency SOS" onPointerUp={up} />;
  return (
    <EmergencySheet
      contactCount={1} armed={armed} onArmedChange={setArmed} sending={false}
      onAlertContacts={() => sent('alert')} onShareLocation={() => sent('location')}
      onAddContacts={() => sent('contacts')} onClose={() => setShowSOS(false)}
    />
  );
}

const lift = () => fireEvent.pointerUp(screen.getByRole('button', { name: 'Safety and emergency SOS' }));
const alertButton = () => screen.getByRole('button', { name: /Alert contacts|Tap again to confirm/ });
const later = (ms) => act(() => { jest.advanceTimersByTime(ms); });

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { later(1000); jest.useRealTimers(); });

test('the click of the tap that opened the sheet presses nothing in it', () => {
  const sent = jest.fn();
  render(<Rig sent={sent} />);
  lift();
  fireEvent.click(alertButton());
  expect(alertButton()).toHaveTextContent('Alert contacts');
  fireEvent.click(screen.getByRole('button', { name: /Share location/ }));
  expect(screen.getByRole('button', { name: /Share location/ })).toBeTruthy();
  const call = screen.getByRole('link', { name: /911/ });
  expect(fireEvent.click(call)).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('alertdialog')).toBeTruthy();
  expect(sent).not.toHaveBeenCalled();
});

test('a tap of its own works straight after: two of them alert the contacts', () => {
  const sent = jest.fn();
  render(<Rig sent={sent} />);
  lift();
  later(400);
  fireEvent.click(alertButton());
  expect(alertButton()).toHaveTextContent('Tap again to confirm');
  later(600);
  fireEvent.click(alertButton());
  expect(sent).toHaveBeenCalledWith('alert');
});

test('letting go of a drag opens nothing and drops no click', () => {
  const sent = jest.fn();
  const heard = jest.fn();
  render(<Rig wasDrag sent={sent} />);
  document.body.addEventListener('click', heard);
  lift();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  fireEvent.click(document.body);
  expect(heard).toHaveBeenCalledTimes(1);
  document.body.removeEventListener('click', heard);
});
