// Owl's paper, as the site names it: on the research page's buttons, on the
// paper's own page (/papers/owl, OwlPaperPage.js) and in the tags Google
// Scholar reads there.
//
// WHY THE PAPER HAS A PAGE OF ITS OWN. This is the paper's abstract page, and
// Google Scholar cannot take the paper from the PDF alone: with no tags it
// wants a title of 24 points or more and the paper's is 15. Its inclusion
// guidelines (scholar.google.com/intl/en/scholar/inclusion.html) ask for one
// paper to a page, the whole abstract in view on it, and a citation_pdf_url
// that names a file "in the same subdirectory as the HTML abstract". Hence
// /papers/owl beside /papers/flock-owl-paper.pdf, and not a section of
// /research, whose own tags name the forecast paper.
//
// The abstract is the paper's own, word for word: the text between "Abstract"
// and "Keywords:" on the first page of the PDF this site serves, read out of
// the file with PyMuPDF and its line breaks turned into spaces. Nothing checks
// it against the PDF (the page's text is not readable without a PDF library,
// and the app has none), so take it again when the paper's first page changes.

export const OWL_PAGE = '/papers/owl';
export const OWL_URL = '/papers/flock-owl-paper.pdf';
export const OWL_PAGES = 15;
// The paper's archived copy and its DOI (Zenodo, published 2026-12-15). The
// record holds the paper's full edition; the PDF this site serves is the site
// edition, so OWL_CITATION keeps pointing Scholar at the site's own file.
export const OWL_DOI = '10.5281/zenodo.25256035';
export const OWL_DOI_URL = `https://doi.org/${OWL_DOI}`;
export const OWL_TITLE = 'Owl: A Real-Time Thermal Vision Model for Counting People in Restaurants and Other Venues';
export const OWL_AUTHOR = 'Jayden Bansal';
export const OWL_INSTITUTION = 'Flock Social LLC';

export const OWL_ABSTRACT = 'Can a model on a credit-card-sized computer count the people inside a venue from a thermal camera without identifying anyone? Flux, Flock’s sensor for restaurants and other venues, carries a 160 × 120 thermal camera; its first counter, a heat-threshold rule, took a hand at the lens for a person. I built Owl, a thermal vision model (718,550 parameters, with a second of the same size for crowded frames) that marks each person and nine kinds of warm objects; owl-4.9’s main model runs in real time, 14 to 16 ms a frame on one Raspberry Pi 5 core. Owl learns from generated thermal scenes and from real datasets used with permission, not from footage of my own. Trained on generated scenes alone, Owl counted no ceiling frame right; adding real frames lifted that to 94%. On five of six test sets owl-4.9 counts 82 to 96% of frames exactly, against 9 to 77% for the old rule, though a rule tuned to each Lepton 3.5 set matches or beats it there. On 300 unseen office frames, Owl is exact on 94.3% against 40.7% (counts from a vision-language model, not checked by people). On 12 public sets kept out of training, it is exact on 40.4% against 33.0%, but the rule wins on frames of three or more people. In November owl-5 failed its test; owl-5.1 runs on Flux by my choice, though its own test was inconclusive against owl-5.';

// Scholar takes a full date as year/month/day or a year alone, and the paper's
// first page names no day, so the date is the year.
export const OWL_CITATION = {
  title: OWL_TITLE,
  authors: [OWL_AUTHOR],
  date: '2026',
  institution: OWL_INSTITUTION,
  pdfUrl: `https://www.flockcorp.com${OWL_URL}`,
};
