// A stalled connection still says it is connected, so what counts is when the server was last heard.
jest.mock('socket.io-client', () => {
  const instances = [];
  const io = () => {
    const handlers = {};
    const instance = {
      connected: true, active: true, calls: [],
      on: (event, fn) => { (handlers[event] = handlers[event] || []).push(fn); },
      onAny: (fn) => { instance.any = fn; },
      off: () => {}, emit: () => {}, removeAllListeners: () => {},
      connect: () => { instance.calls.push('connect'); },
      disconnect: () => { instance.calls.push('disconnect'); instance.connected = false; },
      fire: (event) => (handlers[event] || []).forEach((fn) => fn()),
      io: { on: (event, fn) => { if (event === 'ping') instance.ping = fn; } },
    };
    instances.push(instance);
    return instance;
  };
  return { io, __instances: instances };
});

const { __instances } = require('socket.io-client');
const api = require('../services/api');
const socketApi = require('../services/socket');

let now;
beforeEach(() => {
  now = 1000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(api, 'getToken').mockReturnValue('t');
  jest.spyOn(api, 'storedSessionIsThisTabs').mockReturnValue(true);
});
afterEach(() => { socketApi.disconnectSocket(); jest.restoreAllMocks(); });

test('a connect, a ping and any event each count as hearing from the server', () => {
  socketApi.connectSocket();
  const s = __instances[__instances.length - 1];
  for (const hear of [() => s.fire('connect'), () => s.ping(), () => s.any('user_typing', {})]) {
    now += 1000;
    expect(socketApi.socketHeardSince(now)).toBe(false);
    hear();
    expect(socketApi.socketHeardSince(now)).toBe(true);
  }
});

test('a redial drops a connection that says it is up, and leaves one already dialling alone', () => {
  socketApi.connectSocket();
  const s = __instances[__instances.length - 1];
  socketApi.redialSocket();
  expect(s.calls).toEqual(['disconnect', 'connect']);
  socketApi.redialSocket();
  expect(s.calls).toEqual(['disconnect', 'connect']);
});
