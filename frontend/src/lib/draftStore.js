/* A store is the smallest change that ends it. */

export function createDraftStore(initial = '') {
  let value = typeof initial === 'string' ? initial : '';
  const listeners = new Set();
  return {
    get: () => value,
    set: (next) => {
      const text = typeof next === 'string' ? next : '';
      if (text === value) return;
      value = text;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
