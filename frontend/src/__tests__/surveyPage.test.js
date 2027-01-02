import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import SurveyPage from '../website/SurveyPage';
import ANSWERS from '../website/surveyAnswers.json';

const text = (el) => el.textContent.replace(/\s+/g, ' ');

test('the page says what the answers add up to', () => {
  const { container } = render(<SurveyPage />);
  const counts = Object.values(ANSWERS);
  expect(counts.reduce((a, b) => a + b, 0)).toBe(726);
  const page = text(container);
  for (const said of ['726 answers', '89.9%', '653 said more', '73 said no change', '530 of the 726 answers, 73.0%', 'Middle answer70%', 'Average65%']) {
    expect(page).toContain(said);
  }
});

test('every answer is in the table, and a bar says its count', () => {
  const { container } = render(<SurveyPage />);
  const rows = [...container.querySelectorAll('.sv-all tbody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
  expect(rows).toEqual(Object.entries(ANSWERS).map(([percent, count]) => [`${percent}%`, String(count)]));
  expect(container.querySelector('.sv-tip')).toBeNull();
  fireEvent.pointerDown(container.querySelectorAll('.sv-col')[14]);
  expect(text(container.querySelector('.sv-tip'))).toBe('36 said 70%');
});
