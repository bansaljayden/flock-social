'use strict';

function recordingRoom(emitted, key, room) {
  const op = {
    excepted: null,
    except(r) { op.excepted = [].concat(r); return op; },
    emit(event, payload) { emitted.push({ [key]: room, event, payload, excepted: op.excepted }); },
  };
  return op;
}

function fakeSocket(id, user) {
  const handlers = new Map();
  const emitted = [];
  const rooms = new Set();
  const socket = {
    id, user, rooms, handlers, emitted,
    handshake: null, // no handshake, so the session watchdog timer stays off
    on(event, handler) { handlers.set(event, handler); },
    join(room) { rooms.add(room); },
    leave(room) { rooms.delete(room); },
    emit(event, payload) { emitted.push({ target: 'self', event, payload }); },
    to: (room) => recordingRoom(emitted, 'target', room),
    disconnect() { socket.disconnected = true; },
  };
  return socket;
}

function fakeIo() {
  const emitted = [];
  return {
    emitted,
    sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
    to: (room) => recordingRoom(emitted, 'room', room),
  };
}

module.exports = { fakeSocket, fakeIo };
