/**
 * An SOS pressed indoors goes out with no position, and the app keeps asking the phone
 * for a fix for up to 45 seconds, then posts it as a second alert.
 */
import { createSosFollowUp } from '../services/sosFollowUp';
import { sendEmergencyAlert } from '../services/api';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const FIX = { coords: { latitude: 40.7128, longitude: -74.006, accuracy: 35 } };

// A phone whose next fix arrives when the test says so.
function phone() {
  const waits = [];
  const getPosition = jest.fn(() => {
    const d = deferred();
    waits.push(d);
    return d.promise;
  });
  return { getPosition, land: (i, fix = FIX) => waits[i].resolve(fix) };
}

function handlers() {
  return { onSent: jest.fn(), onWithdrawn: jest.fn(), onFailed: jest.fn() };
}

describe('the stand-down ends the chase', () => {
  it('a fix that lands after the stand-down sends nothing', async () => {
    const p = phone();
    const send = jest.fn(async () => ({ contactsAlerted: 1 }));
    const chase = createSosFollowUp(p.getPosition, send);
    const h = handlers();

    chase.start(42, h);
    await flush();
    expect(p.getPosition).toHaveBeenCalledTimes(1); // waiting on the phone

    chase.cancel(); // "Tell them I'm OK"
    p.land(0); // the fix arrives 20 seconds later anyway
    await flush();

    expect(send).not.toHaveBeenCalled();
    expect(h.onSent).not.toHaveBeenCalled();
    expect(h.onFailed).not.toHaveBeenCalled();
  });

  it('with nothing to wait for, settled() resolves at once', async () => {
    const chase = createSosFollowUp(phone().getPosition, jest.fn());
    let done = false;
    chase.settled().then(() => { done = true; });
    await flush();
    expect(done).toBe(true);
  });

  it('a follow-up already on the wire lands BEFORE the stand-down, and is not announced after it', async () => {
    // A request cannot be recalled.
    const p = phone();
    const wire = deferred();
    const server = [];
    const send = jest.fn((body) => { server.push({ kind: 'follow-up', body }); return wire.promise; });
    const chase = createSosFollowUp(p.getPosition, send);
    const h = handlers();

    chase.start(42, h);
    p.land(0);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);

    // The stand-down, as App.js runs it: end the chase, wait, then send.
    const standDown = (async () => {
      chase.cancel();
      await chase.settled();
      server.push({ kind: 'stand-down' });
    })();
    await flush();
    expect(server.map((e) => e.kind)).toEqual(['follow-up']); // still waiting

    wire.resolve({ contactsAlerted: 1 });
    await standDown;
    expect(server.map((e) => e.kind)).toEqual(['follow-up', 'stand-down']);
    // The person has said they are OK; "your location has been sent" would be
    // the wrong last word, and the band must not be re-armed by it.
    expect(h.onSent).not.toHaveBeenCalled();
  });
});

describe('the chase itself', () => {
  it('posts the fix the moment it lands, naming the alert it follows', async () => {
    const p = phone();
    const send = jest.fn(async () => ({ contactsAlerted: 2, alertId: 43 }));
    const chase = createSosFollowUp(p.getPosition, send);
    const h = handlers();

    chase.start(42, h);
    p.land(0);
    await flush();

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      latitude: 40.7128, longitude: -74.006, accuracy: 35, includeLocation: true, followUpTo: 42,
    });
    expect(h.onSent).toHaveBeenCalledWith({ contactsAlerted: 2, alertId: 43 });
  });

  it('an alert id the server did not send is left off, rather than sent as nothing', async () => {
    // An older server answered without alertId. The follow-up then goes out
    // untagged, which that server always accepted.
    const p = phone();
    const send = jest.fn(async () => ({}));
    const chase = createSosFollowUp(p.getPosition, send);
    chase.start(undefined, handlers());
    p.land(0);
    await flush();
    expect(send.mock.calls[0][0]).not.toHaveProperty('followUpTo');
  });

  it('no fix, nothing sent', async () => {
    const p = phone();
    const send = jest.fn();
    const chase = createSosFollowUp(p.getPosition, send);
    chase.start(42, handlers());
    p.land(0, { coords: null, denied: false });
    await flush();
    expect(send).not.toHaveBeenCalled();
  });

  it('a fresh press supersedes a chase that is still waiting', async () => {
    const p = phone();
    const send = jest.fn(async () => ({ contactsAlerted: 1 }));
    const chase = createSosFollowUp(p.getPosition, send);

    chase.start(1, handlers());
    chase.start(2, handlers());
    p.land(0); // the first press's fix, late
    await flush();
    expect(send).not.toHaveBeenCalled();

    p.land(1);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].followUpTo).toBe(2);
  });

  it('the server refusing a withdrawn alert is reported as that, not as a failed send', async () => {
    // Stood down from another phone: the server answers { withdrawn: true }
    // and sends nothing. That is not "could not send your location".
    const p = phone();
    const refusal = Object.assign(new Error('You said you are OK'), { status: 409, data: { withdrawn: true } });
    const send = jest.fn(async () => { throw refusal; });
    const chase = createSosFollowUp(p.getPosition, send);
    const h = handlers();
    chase.start(42, h);
    p.land(0);
    await flush();
    expect(h.onWithdrawn).toHaveBeenCalledWith(refusal);
    expect(h.onFailed).not.toHaveBeenCalled();
  });

  it('an ordinary failure is reported as one', async () => {
    const p = phone();
    const failure = Object.assign(new Error('offline'), { isNetworkError: true });
    const send = jest.fn(async () => { throw failure; });
    const chase = createSosFollowUp(p.getPosition, send);
    const h = handlers();
    chase.start(42, h);
    p.land(0);
    await flush();
    expect(h.onFailed).toHaveBeenCalledWith(failure);
    expect(h.onWithdrawn).not.toHaveBeenCalled();
  });

  it('settled() never rejects, even when a handler throws', async () => {
    // The stand-down awaits it; a rejection there would report the stand-down
    // itself as failed.
    const p = phone();
    const send = jest.fn(async () => ({ contactsAlerted: 1 }));
    const chase = createSosFollowUp(p.getPosition, send);
    chase.start(42, { onSent: () => { throw new Error('toast blew up'); } });
    p.land(0);
    await flush();
    await expect(chase.settled()).resolves.toBeUndefined();
  });
});

describe('a deliberate press is marked fresh, and the chase never is', () => {
  const fs = require('fs');
  const path = require('path');
  const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

  function jsonRes(body, status = 200) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  }

  beforeEach(() => {
    global.fetch = jest.fn();
  });

  it('the chase sends the fix and the alert it follows, and no mark', async () => {
    const p = phone();
    const send = jest.fn(async () => ({ contactsAlerted: 1 }));
    const chase = createSosFollowUp(p.getPosition, send);
    chase.start(42, handlers());
    p.land(0);
    await flush();
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0][0];
    expect(sent.followUpTo).toBe(42);
    expect('fresh' in sent).toBe(false);
  });

  it('the press in App.js marks itself fresh', () => {
    const start = APP.indexOf('const handleEmergencyAlert = useCallback(');
    expect(start).toBeGreaterThan(-1);
    const press = APP.slice(start, APP.indexOf('const handleStandDown = useCallback(', start));
    // fresh, and the account taken before the wait for a fix (a sign-out and
    // another sign-in in those seconds must not send it from the next account).
    expect(press).toMatch(/await sendEmergencyAlert\(\{[^}]*includeLocation: !!loc,\s*fresh: true,\s*account,\s*\}\)/);
  });

  it('the request carries fresh: true only when the caller said exactly true', async () => {
    global.fetch.mockResolvedValue(jsonRes({ success: true, alertId: 1 }));
    await sendEmergencyAlert({ latitude: 1, longitude: 2, includeLocation: true, fresh: true });
    await sendEmergencyAlert({ latitude: 1, longitude: 2, includeLocation: true, followUpTo: 9 });
    await sendEmergencyAlert({ latitude: 1, longitude: 2, includeLocation: true, fresh: 'yes' });
    const bodies = global.fetch.mock.calls.map(([, opts]) => JSON.parse(opts.body));
    expect(bodies).toHaveLength(3);
    expect(bodies[0].fresh).toBe(true);
    expect('fresh' in bodies[1]).toBe(false);
    expect(bodies[1].followUpTo).toBe(9);
    expect('fresh' in bodies[2]).toBe(false);
  });
});

describe('a second press while the first alert is still looking for a location', () => {
  const APP = require('fs').readFileSync(require('path').join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
  const OK = "}, [trustedContacts, trustedContactsLoaded, showToast, startSosLocationFollowUp, cancelSosLocationFollowUp, sosFollowUp, rememberSosAlert, standingSosAlert]);";
  const at = APP.indexOf('const handleEmergencyAlert = useCallback(');
  const code = APP.slice(at, APP.indexOf(OK, at) + OK.length);
  const NOWHERE = { coords: null, denied: false };

  function app({ first, answer }) {
    const p = phone();
    const sent = [];
    const send = jest.fn((body) => {
      sent.push(body);
      return body.fresh ? answer() : Promise.resolve({ contactsAlerted: 1 });
    });
    const chase = createSosFollowUp(p.getPosition, send);
    const started = [];
    const deps = {
      useCallback: (fn) => fn,
      trustedContacts: [{ id: 1 }],
      trustedContactsLoaded: true,
      showToast: jest.fn(),
      sosFollowUp: chase,
      cancelSosLocationFollowUp: () => chase.cancel(),
      startSosLocationFollowUp: (id) => { started.push(id); chase.start(id, handlers()); },
      setSosAlertSending: () => {},
      setShowSOS: () => {},
      currentAccount: () => 'a',
      hapticAlarm: () => {},
      geolocationAvailable: () => true,
      getSosPosition: first,
      SOS_FIRST_FIX_MS: 4000,
      sendEmergencyAlert: send,
      rememberSosAlert: () => {},
      standingSosAlert: () => true,
      sosFailure: () => ({ reached: null, text: 'Your alert went out to 1 contact 20 seconds ago.' }),
      userMessage: () => '',
    };
    // eslint-disable-next-line no-new-func
    const press = new Function(...Object.keys(deps), `${code}\nreturn handleEmergencyAlert;`)(...Object.values(deps));
    return { p, sent, chase, started, press };
  }

  const chased = (sent) => sent.filter((b) => !b.fresh);

  it('a refused press leaves the search running, and the fix is sent once', async () => {
    const answer = deferred();
    const { p, sent, chase, press } = app({ first: async () => NOWHERE, answer: () => answer.promise });
    chase.start(42, handlers());
    const pressed = press();
    await flush();
    // Found while the press is still being answered.
    p.land(0);
    await flush();
    expect(chased(sent)).toEqual([]);
    answer.reject(Object.assign(new Error('x'), { status: 429, data: { alreadySent: true } }));
    await pressed;
    await flush();
    expect(chased(sent)).toEqual([expect.objectContaining({ followUpTo: 42, latitude: 40.7128 })]);
  });

  it('a press that went out with a location ends the search', async () => {
    const { p, sent, chase, started, press } = app({ first: async () => FIX, answer: async () => ({ alertId: 43 }) });
    chase.start(42, handlers());
    await press();
    p.land(0);
    await flush();
    expect(chased(sent)).toEqual([]);
    expect(started).toEqual([]);
  });

  it('a press that went out without one searches for the new alert only', async () => {
    const { p, sent, chase, press } = app({ first: async () => NOWHERE, answer: async () => ({ alertId: 43 }) });
    chase.start(42, handlers());
    await press();
    p.land(0);
    p.land(1);
    await flush();
    expect(chased(sent).map((b) => b.followUpTo)).toEqual([43]);
  });

  it('a stand-down during the press sends nothing after it', async () => {
    const answer = deferred();
    const { p, sent, chase, press } = app({ first: async () => NOWHERE, answer: () => answer.promise });
    chase.start(42, handlers());
    const pressed = press();
    p.land(0);
    await flush();
    chase.cancel();
    answer.reject(new Error('x'));
    await pressed;
    await flush();
    expect(chased(sent)).toEqual([]);
  });
});
