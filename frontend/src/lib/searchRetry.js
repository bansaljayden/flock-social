/** Whether asking again can change a failed search: not when it names its own wait, or search is switched off. */
export const searchRetryHelps = (message) => !!message && !/again in \d+|turned off right now/i.test(message);
