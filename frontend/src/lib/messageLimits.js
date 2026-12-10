/**
 * The longest message the server takes, in a plan chat and in a DM
 * (backend/sockets/handlers.js and routes/messages.js both refuse a text over
 * this many characters). Both composers stop at it, so a long paste is cut in
 * the box where it can be seen and trimmed, not sent, refused, and left as a
 * failed bubble whose Retry is refused the same way.
 */
export const MESSAGE_MAX_CHARS = 5000;
