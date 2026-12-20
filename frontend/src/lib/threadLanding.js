/** cut under the top edge of the card. */

// Within this of the end, the reader is reading the end, not away from it.
export const THREAD_END_SLACK_PX = 48;

// Read off the laid-out rows rather than counted, so everything drawn under the answer
// (Birdie's venue cards, Roost's follow-up chips) counts toward its height.
export function landingTop(box, row, gap = 0) {
  if (!box || !row) return null;
  const top = box.scrollTop + (row.getBoundingClientRect().top - box.getBoundingClientRect().top) - gap;
  const endTop = box.scrollHeight - box.clientHeight;
  return top < endTop - 1 ? Math.max(0, top) : null;
}

// Whether the reader is further from the end than the slack: scrolled away to
// read something on purpose, so an answer arriving now leaves them there.
export function awayFromEnd(box, slack = THREAD_END_SLACK_PX) {
  return box.scrollHeight - box.scrollTop - box.clientHeight > slack;
}
