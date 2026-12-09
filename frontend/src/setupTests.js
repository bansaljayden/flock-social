// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom';

// Tests never reach a real server. A request that no test mocked is refused
// here, so a page that asks the API on mount cannot call the live service
// from a test run. A test that needs an answer sets its own fetch.
global.fetch = (input) => {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  return Promise.reject(new TypeError(`Network request blocked in tests: ${url}`));
};
