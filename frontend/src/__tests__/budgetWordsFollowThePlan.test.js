/** The budget sheet asks about the plan's own night and counts the people it still needs. */
import { budgetQuestionFor } from '../lib/nestTime';

const fs = require('fs');
const path = require('path');

const at = (y, m, d, h) => new Date(y, m - 1, d, h, 0, 0);
// A Tuesday morning.
const NOW = at(2026, 12, 22, 10);
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test("the budget question names the plan's own night", () => {
  expect(budgetQuestionFor(null, NOW)).toBeNull();
  expect(budgetQuestionFor(at(2026, 12, 22, 21), NOW)).toBeNull();
  // Two in the morning still belongs to tonight.
  expect(budgetQuestionFor(at(2026, 12, 23, 2), NOW)).toBeNull();
  expect(budgetQuestionFor(at(2026, 12, 23, 21), NOW)).toBe("What's your budget tomorrow?");
  expect(budgetQuestionFor(at(2026, 12, 26, 21), NOW)).toBe("What's your budget for Saturday?");
  expect(budgetQuestionFor(at(2027, 1, 5, 21), NOW)).toBe("What's your budget for this plan?");
  expect(budgetQuestionFor(at(2026, 12, 23, 21).toISOString(), NOW)).toBe("What's your budget tomorrow?");
});

test('the chat and the link ask it the same way, and tonight keeps its usual line', () => {
  expect(read('screens/ChatDetail.js')).toContain(`{budgetQuestionFor(flock.eventTime) || "What's your budget tonight?"}`);
  expect(read('website/GuestInvite.js')).toContain(`{budgetQuestionFor(eventDate) || "What's your budget tonight?"}`);
});

test('the sheet counts the people still needed, and the chat line says when you have answered', () => {
  const chat = read('screens/ChatDetail.js');
  expect(chat).toContain("budgetCrowdSize(budgetStatus) === 1 ? 'Invite two more people to join' : 'Invite one more person to join'");
  expect(chat).toContain("budgetStatus.userSubmitted ? 'You answered · a group number needs three in the chat' : 'A group number needs three in the chat'");
});
