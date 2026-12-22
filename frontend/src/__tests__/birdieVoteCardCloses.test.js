import fs from 'fs';
import path from 'path';
import { voteClosedIn } from '../lib/voteClosed';

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const PANEL = read('components', 'birdie', 'BirdiePanel.js');
const VENUES = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'venues.js'), 'utf8');

describe('a plan that no longer takes votes', () => {
  const flocks = [
    { id: 4, status: 'planning' },
    { id: 5, status: 'confirmed' },
    { id: 6, status: 'locked' },
    { id: 7, status: 'completed' },
    { id: 8, status: 'cancelled' },
  ];

  test('is each state the server closes the vote in, and no other', () => {
    expect(flocks.map((f) => voteClosedIn(flocks, f.id))).toEqual([false, true, true, true, true]);
    const server = /const VOTING_CLOSED = new Set\(\[([^\]]+)\]\)/.exec(VENUES)[1].replace(/['\s]/g, '').split(',').sort();
    expect(server).toEqual(['cancelled', 'completed', 'confirmed', 'locked']);
  });

  test('matches the id as text or number, and a plan not on hand still offers the vote', () => {
    expect(voteClosedIn(flocks, '5')).toBe(true);
    expect(voteClosedIn(flocks, 99)).toBe(false);
    expect(voteClosedIn(null, 5)).toBe(false);
    expect(voteClosedIn([null, { id: 5 }], 5)).toBe(false);
  });
});

describe("Birdie's vote card", () => {
  const card = PANEL.slice(PANEL.indexOf('{msg.voteStage && ('), PANEL.indexOf('{msg.venues && msg.venues.length > 0 && ('));

  test('says the vote has closed, with no button, once its plan is locked in or over', () => {
    const closed = card.slice(card.indexOf('{(msg.voteStage.closed || voteClosedIn(flocks, msg.voteStage.flock_id)) ? ('), card.indexOf(') : ('));
    expect(closed.length).toBeGreaterThan(0);
    expect(closed).toContain('Voting in {msg.voteStage.flock_name} has closed.');
    expect(closed).not.toContain('<button');
  });

  test('still offers the vote, once, while the plan is open', () => {
    const open = card.slice(card.indexOf(') : ('));
    expect(open).toContain('onClick={() => confirmBirdieVoteStage(msg.voteStage)}');
    expect(card.split('confirmBirdieVoteStage(').length - 1).toBe(1);
  });
});
