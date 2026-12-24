/**
 * Closed, the button under the map reads "Filters" (or "Filters · Food"), and those words
 * are its name.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ExploreScreen from '../screens/ExploreScreen';
import { exploreProps } from './helpers/screenProps.cjs';

// The same props builder discoverResultCounts.test.js uses: every parameter

test('closed, its words are its name and it says the row is closed', () => {
  render(<ExploreScreen {...exploreProps({ category: 'Food' })} />);
  const toggle = screen.getByRole('button', { name: 'Filters · Food' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.hasAttribute('aria-label')).toBe(false);
});

test('open, the x is "Close filters", says the row is open, and closes it', () => {
  const p = exploreProps({ categoryExpanded: true });
  render(<ExploreScreen {...p} />);
  const toggle = screen.getByRole('button', { name: 'Close filters' });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  // The chips it opened are there beside it.
  expect(screen.getByRole('button', { name: 'Nightlife' })).toBeTruthy();
  fireEvent.click(toggle);
  expect(p.setCategoryExpanded).toHaveBeenCalledWith(false);
});

test('no button on the open row is left without a name', () => {
  const { container } = render(<ExploreScreen {...exploreProps({ categoryExpanded: true })} />);
  const unnamed = [...container.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent || '').trim());
  expect(unnamed.map((b) => b.outerHTML.slice(0, 120))).toEqual([]);
});
