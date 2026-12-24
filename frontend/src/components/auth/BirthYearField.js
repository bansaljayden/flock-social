import React from 'react';
import { AuthFieldError } from './AuthShell';

// The one place the age gate's input shape lives.
export const birthYearToDob = (year) => (/^\d{4}$/.test(year) ? `${year}-12-31` : '');

// Digits only, at most four. Typing is filtered rather than validated after the
// fact so the field cannot hold something the derivation silently drops.
export const cleanBirthYear = (raw) => String(raw || '').replace(/\D/g, '').slice(0, 4);

// A plain numeric text input, NOT <input type="date">.
const BirthYearField = ({ id, hintId, value, onChange, label = 'Year of birth', hint, problem }) => (
  <div className="auth-field-row">
    <label className="auth-label" htmlFor={id}>{label}</label>
    <input
      id={id}
      className="auth-field"
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      maxLength={4}
      placeholder="YYYY"
      value={value}
      onChange={(e) => onChange(cleanBirthYear(e.target.value))}
      autoComplete="bday-year"
      aria-invalid={problem ? true : undefined}
      aria-describedby={problem ? `${id}-problem ${hintId}` : hintId}
      required
    />
    <AuthFieldError id={`${id}-problem`}>{problem}</AuthFieldError>
    {/* Says what the year is for and nothing else. */}
    <p className="auth-hint" id={hintId}>{hint || 'We use this to check your age, which the law requires.'}</p>
  </div>
);

export default BirthYearField;
