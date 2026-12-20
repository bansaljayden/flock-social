// jest-dom adds custom jest matchers for asserting on DOM nodes.
import '@testing-library/jest-dom';

// Tests never reach a real server.
global.fetch = (input) => {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  return Promise.reject(new TypeError(`Network request blocked in tests: ${url}`));
};
