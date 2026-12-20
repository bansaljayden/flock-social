import React from 'react';

/* Apple's "Download on the App Store" badge, linking to Flock's listing. */
export const APP_STORE_URL = 'https://apps.apple.com/app/id6781442127';
export const APP_STORE_BADGE = '/marks/download-on-the-app-store-black.svg';

export default function AppStoreBadge({ className, onClick }) {
  return (
    <a
      className={className}
      href={APP_STORE_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={onClick}
    >
      {/* 120 x 40 is the artwork's own box (119.66 x 40), so the browser holds
          the right space before the file arrives; CSS sets the height. */}
      <img src={APP_STORE_BADGE} width="120" height="40" alt="Download on the App Store" decoding="async" />
    </a>
  );
}
