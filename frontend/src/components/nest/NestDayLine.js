/** The line over "Hey, {name}" on the Nest: "Friday evening". */
import React from 'react';
import { dayLine, useNow } from '../../lib/nestTime';

export default function NestDayLine() {
  const line = useNow(60000, dayLine);
  return (
    <p style={{ fontSize: 'var(--t-label)', fontWeight: '500', color: 'var(--text-secondary)', margin: 0, lineHeight: 1.3 }}>
      {line}
    </p>
  );
}
