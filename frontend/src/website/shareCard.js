// The link card for a marketing page that is served as prerendered HTML.

import CARDS from './shareCards.json';

const ORIGIN = 'https://www.flockcorp.com';

// index.html's SHARE PREVIEW values. marketingRouteMetadata.test.js reads them
// out of that file and holds these equal.
export const DEFAULT_CARD = {
  title: 'Flock | Nurturing friendship, one flock at a time',
  description: 'Flock, founded by Jayden Bansal, a high school junior in Pennsylvania, is an app for bringing friends together and venues to life.',
  image: 'https://www.flockcorp.com/og-image.png?v=b3512f5c',
  imageAlt: 'Flock. Nurturing friendship, one flock at a time.',
};

export const PAGE_CARDS = CARDS;

function setMeta(attribute, key, value) {
  let tag = document.head.querySelector(`meta[${attribute}="${key}"]`);
  if (value == null) {
    if (tag) tag.remove();
    return;
  }
  if (!tag) {
    tag = document.createElement('meta');
    tag.setAttribute(attribute, key);
    document.head.appendChild(tag);
  }
  tag.setAttribute('content', value);
}

function writeCard({ title, description, url, image, imageAlt }) {
  setMeta('property', 'og:title', title);
  setMeta('property', 'og:description', description);
  setMeta('property', 'og:url', url);
  setMeta('property', 'og:image', image);
  setMeta('property', 'og:image:type', /\.jpe?g(\?|$)/.test(image) ? 'image/jpeg' : 'image/png');
  setMeta('property', 'og:image:alt', imageAlt);
  setMeta('name', 'twitter:title', title);
  setMeta('name', 'twitter:description', description);
  setMeta('name', 'twitter:image', image);
  setMeta('name', 'twitter:image:alt', imageAlt);
}

// Copies the title and description the page has just written into the card, with the
// page's canonical URL and its own picture (or `card`'s: the address of the page it shares
// one with, or { image, alt }), and returns the effect's cleanup.
export function shareThisPage(path, card = path) {
  const meta = document.querySelector('meta[name="description"]');
  const own = typeof card === 'string' ? CARDS[card] : card;
  writeCard({
    title: document.title,
    description: meta ? meta.getAttribute('content') : DEFAULT_CARD.description,
    url: ORIGIN + path,
    image: own ? own.image : DEFAULT_CARD.image,
    imageAlt: own ? own.alt : DEFAULT_CARD.imageAlt,
  });
  return () => writeCard({
    title: DEFAULT_CARD.title,
    description: DEFAULT_CARD.description,
    url: null,
    image: DEFAULT_CARD.image,
    imageAlt: DEFAULT_CARD.imageAlt,
  });
}
