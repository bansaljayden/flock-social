// The link card for a marketing page that is served as prerendered HTML.
//
// iMessage, LinkedIn, Slack, Discord and the other preview bots run no
// JavaScript, so a route answered with index.html gets index.html's generic
// card (its SHARE PREVIEW block, which is why that block stays generic). The
// routes scripts/build-cloudflare.js prerenders are answered with a snapshot
// taken after the page's effects have run, so a card written here is in the
// HTML those bots read. Each of those pages calls shareThisPage at the end of
// the effect that writes its title and description. The card then carries the
// same title and description as the search result, the values
// api/marketing-page.js already gives the AI crawlers, and og:url names the
// page's canonical address whatever URL was pasted.
//
// Since 2026-11-29 the card also carries the page's own picture
// (public/cards/<page>.png, made with its ?v= hash in shareCards.json by
// scripts/make-page-cards.mjs). Before that every page showed og-image.png, the
// homepage's tagline card, so a link to /research looked like the homepage.
//
// The returned cleanup puts index.html's card back and removes og:url, so a
// page reached by navigating inside the app never carries the previous page's
// card. index.html explains why it ships no og:url of its own.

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
  setMeta('property', 'og:image:alt', imageAlt);
  setMeta('name', 'twitter:title', title);
  setMeta('name', 'twitter:description', description);
  setMeta('name', 'twitter:image', image);
  setMeta('name', 'twitter:image:alt', imageAlt);
}

// Copies the title and description the page has just written into the card,
// with the page's canonical URL and its own picture, and returns the effect's
// cleanup.
export function shareThisPage(path) {
  const meta = document.querySelector('meta[name="description"]');
  const own = CARDS[path];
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
