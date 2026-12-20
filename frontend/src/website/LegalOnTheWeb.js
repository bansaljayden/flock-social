import React from 'react';

// What the App Store build shows where the website has prices: it may not offer a way to
// buy outside the App Store.
export const LEGAL_URLS = {
  terms: 'https://www.flockcorp.com/terms',
  privacy: 'https://www.flockcorp.com/privacy',
  about: 'https://www.flockcorp.com/about',
};

const TITLES = {
  terms: 'Terms of Service',
  privacy: 'Privacy Policy',
  about: 'About Flock',
};

// The subject of the sentence below, per page.
const NAMES = {
  terms: "Flock's Terms of Service",
  privacy: "Flock's Privacy Policy",
  about: 'The page about Flock',
};

export default function LegalOnTheWeb({ doc }) {
  const url = LEGAL_URLS[doc];
  const title = TITLES[doc];
  React.useEffect(() => {
    document.title = `${title} | Flock`;
  }, [title]);
  return (
    <main style={{ maxWidth: 560, margin: '0 auto', padding: '48px 16px', fontFamily: 'inherit', lineHeight: 1.5 }}>
      <h1 style={{ fontSize: 24, margin: '0 0 12px' }}>{title}</h1>
      <p style={{ margin: '0 0 16px' }}>
        {NAMES[doc]} is published at{' '}
        <a href={url} target="_blank" rel="noopener noreferrer">{url.replace('https://www.', '')}</a>.
        It opens in your browser, and it is the complete and current text.
      </p>
      <p style={{ margin: 0 }}>
        <a href="/">Back to Flock</a>
      </p>
    </main>
  );
}
