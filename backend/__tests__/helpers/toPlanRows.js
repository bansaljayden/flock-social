'use strict';

// A socket server that keeps every event the routes send, by room.
function recordingIo() {
  const emits = [];
  const io = {
    sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
    to(room) {
      const op = { except: () => op, emit: (event, payload) => { emits.push({ room, event, payload }); } };
      return op;
    },
    in: () => ({ socketsLeave() {}, disconnectSockets() {} }),
    socketsLeave() {},
  };
  return { emits, io };
}

async function guestRow(pool, flockId, name, status = 'in') {
  const { rows } = await pool.query(
    'INSERT INTO guest_rsvps (flock_id, name, status) VALUES ($1, $2, $3) RETURNING id, guest_token',
    [flockId, name, status]
  );
  return rows[0];
}

// guest_votes.created_at is zoned, unlike venue_votes.created_at.
async function guestVote(pool, flockId, guest, venue, minutesAgo = 0) {
  await pool.query(
    `INSERT INTO guest_votes (flock_id, guest_rsvp_id, venue_name, created_at)
     VALUES ($1, $2, $3, NOW() - make_interval(mins => $4::int))`,
    [flockId, guest.id, venue, minutesAgo]
  );
}

module.exports = { recordingIo, guestRow, guestVote };
