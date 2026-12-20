/**
 * The longest message the server takes, in a plan chat and in a DM
 * (backend/sockets/handlers.js and routes/messages.js both refuse a text over this many
 * characters).
 */
export const MESSAGE_MAX_CHARS = 5000;
