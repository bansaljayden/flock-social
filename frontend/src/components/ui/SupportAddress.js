// The support address, inside a sentence, as something to use.
import React from 'react';

export const SUPPORT_EMAIL = 'social@flockcorp.com';

export function withSupportAddress(text, { link = true } = {}) {
  if (typeof text !== 'string' || !text.includes(SUPPORT_EMAIL)) return text;
  const parts = text.split(SUPPORT_EMAIL);
  return (
    <>
      {parts.map((part, i) => (
        <React.Fragment key={i}>
          {i > 0 && (link ? (
            <a className="selectable" href={`mailto:${SUPPORT_EMAIL}`} style={{ color: 'inherit', textDecoration: 'underline' }}>{SUPPORT_EMAIL}</a>
          ) : (
            <span className="selectable">{SUPPORT_EMAIL}</span>
          ))}
          {part}
        </React.Fragment>
      ))}
    </>
  );
}

export default withSupportAddress;
