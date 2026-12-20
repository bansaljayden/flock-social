/**
 * You do not read the names in a busy group, you read the colours, and a run belongs to
 * somebody before you have processed a word of it.
 */

/* Tokens, not literals, and that is the whole of the accessibility story. */
export const RUN_COLOURS = [
  'var(--chat-run-1)',
  'var(--chat-run-2)',
  'var(--chat-run-3)',
  'var(--chat-run-4)',
  'var(--chat-run-5)',
  'var(--chat-run-6)',
];

/* The other person in a one to one thread. */
export const DM_FRIEND_COLOUR = 'var(--chat-run-friend)';

/** A stable index for an id, by summing its characters. */
export const runColourFor = (senderId) => {
  if (senderId == null) return null;
  const s = String(senderId);
  let sum = 0;
  for (let i = 0; i < s.length; i += 1) sum += s.charCodeAt(i);
  return RUN_COLOURS[sum % RUN_COLOURS.length];
};

export default runColourFor;
