/** The Nest's note when its list does not load, rendered from App.js with the real bird note. */
const React = require('react');
const fs = require('fs');
const path = require('path');
const babel = require('@babel/core');
const { render, screen, fireEvent } = require('@testing-library/react');
const { BirdNote, WARM_BIRD } = require('../components/ui/BirdieBird');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

test('a list that did not load says the plans are still there, once, with Try again', () => {
  const from = APP.indexOf('{!flocksLoading && flocksError && (');
  const to = APP.indexOf('{!flocksLoading && !flocksError && ', from);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  const { code } = babel.transformSync(`const Note = () => <>${APP.slice(from, to)}</>;`, { presets: ['@babel/preset-react'], babelrc: false, configFile: false });
  const env = { React, BirdNote, WARM_BIRD, BAND_GAP: 12, flocksLoading: false, flocksError: 'Your flocks are not loading right now.', loadFlocks: jest.fn() };
  const Note = new Function(...Object.keys(env), `${code}\nreturn Note;`)(...Object.values(env));
  render(React.createElement(Note));
  const note = screen.getByRole('alert');
  expect(note).toHaveTextContent('Your flocks are not loading right now.');
  expect(note.textContent.match(/Your plans are still there\./g)).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(env.loadFlocks).toHaveBeenCalledTimes(1);
});
