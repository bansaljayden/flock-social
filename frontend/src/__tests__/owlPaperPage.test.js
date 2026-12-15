// /papers/owl is Owl's abstract page: the one place a reader, or Google
// Scholar, finds the paper's title, author, abstract and PDF together. These
// hold it to what Scholar's inclusion guidelines ask of such a page
// (scholar.google.com/intl/en/scholar/inclusion.html), each of which is easy to
// break from somewhere else: moving the PDF, moving the page, putting something
// above the abstract, or dropping the one link that leads here.

import React from 'react';
import { render, screen, within } from '@testing-library/react';
import OwlPaperPage, { TITLE_SECOND_BLOCK } from '../website/OwlPaperPage';
import ResearchPage, { PAPER_ARXIV_URL } from '../website/ResearchPage';
import {
  OWL_PAGE, OWL_URL, OWL_TITLE, OWL_AUTHOR, OWL_INSTITUTION, OWL_ABSTRACT, OWL_CITATION, OWL_DOI, OWL_DOI_URL,
} from '../website/owlPaper';

const fs = require('fs');
const path = require('path');

const FRONTEND = path.join(__dirname, '..', '..');

const tags = () => [...document.head.querySelectorAll('meta[name^="citation_"]')]
  .map((tag) => [tag.getAttribute('name'), tag.getAttribute('content')]);

beforeEach(() => {
  document.head.innerHTML = '<meta name="description" content="">';
  document.title = '';
});

describe('the tags Google Scholar reads', () => {
  test('name this paper, its one author, its year and its PDF', () => {
    const { unmount } = render(<OwlPaperPage />);
    expect(tags()).toEqual([
      ['citation_title', OWL_TITLE],
      ['citation_author', OWL_AUTHOR],
      ['citation_publication_date', '2026'],
      ['citation_technical_report_institution', OWL_INSTITUTION],
      ['citation_pdf_url', `https://www.flockcorp.com${OWL_URL}`],
    ]);
    expect(OWL_CITATION.authors).toEqual([OWL_AUTHOR]);
    // Left in the head they would name Owl on the next page opened.
    unmount();
    expect(tags()).toEqual([]);
  });

  test('the PDF is in the folder the page is in, and is a file the site serves', () => {
    // "for security reasons, it must refer to a file in the same subdirectory
    // as the HTML abstract": a PDF anywhere else is read as a page with no
    // tags at all.
    const folder = (p) => p.slice(0, p.lastIndexOf('/') + 1);
    expect(folder(OWL_PAGE)).toBe('/papers/');
    expect(folder(OWL_URL)).toBe(folder(OWL_PAGE));
    expect(fs.existsSync(path.join(FRONTEND, 'public', OWL_URL))).toBe(true);
    // Scholar does not take a file over 5 MB.
    expect(fs.statSync(path.join(FRONTEND, 'public', OWL_URL)).size).toBeLessThan(5 * 1024 * 1024);
  });

  test('the page is one the build writes as HTML, under the name its address needs', () => {
    // Scholar's crawler runs no JavaScript: without a snapshot the page is
    // index.html's empty shell and carries none of the tags.
    // eslint-disable-next-line global-require
    const { PRERENDER } = require('../../scripts/build-cloudflare.js');
    expect(PRERENDER).toContainEqual({ route: OWL_PAGE, file: `${OWL_PAGE.slice(1)}.html` });
  });
});

describe('what a reader sees', () => {
  test('the title, who wrote it, then the whole abstract under its own heading', () => {
    render(<OwlPaperPage />);
    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { level: 1 })).toHaveTextContent(OWL_TITLE);
    expect(within(main).getByText(`${OWL_AUTHOR}, ${OWL_INSTITUTION}`)).toBeInTheDocument();

    const heading = within(main).getByRole('heading', { level: 2, name: 'Abstract' });
    const abstract = heading.nextElementSibling;
    expect(abstract.tagName).toBe('P');
    expect(abstract.textContent).toBe(OWL_ABSTRACT);
    // Nothing to open, expand or sign in to before it can be read.
    expect(abstract.closest('details, dialog, [hidden], [aria-hidden="true"]')).toBeNull();
    expect(main.querySelectorAll('h2')).toHaveLength(1);
  });

  test('the title is the paper\'s, in two blocks that break where the page says', () => {
    // The page holds the title's lines (OwlPaperPage.css says why). A word
    // that is not in the title would leave it one block, wrapping where the
    // browser likes; one that is in it twice would break at the wrong place.
    expect(OWL_TITLE.split(' ').filter((word) => word === TITLE_SECOND_BLOCK)).toEqual([TITLE_SECOND_BLOCK]);

    render(<OwlPaperPage />);
    const h1 = screen.getByRole('heading', { level: 1 });
    // The blocks add nothing to the words: a reader, a screen reader and a
    // crawler all get the title as the paper prints it.
    expect(h1.textContent).toBe(OWL_TITLE);
    const blocks = [...h1.children];
    expect(blocks.map((b) => `${b.tagName}.${b.className}`)).toEqual(['SPAN.pp-title-a', 'SPAN.pp-title-b']);
    expect(blocks[0].textContent).toBe('Owl: A Real-Time Thermal Vision Model for Counting');
    expect(blocks[1].textContent).toBe('People in Restaurants and Other Venues');
    // Nothing starts in the middle of a line (the stylesheet says what that
    // would break).
    expect(h1.querySelectorAll('br, span span')).toHaveLength(0);
    // The blocks are in the heading's face. The site sets the text face on
    // every element, so without this the title is painted in Hanken Grotesk,
    // which is how the page first shipped (2026-12-15).
    const css = fs.readFileSync(path.join(FRONTEND, 'src', 'website', 'OwlPaperPage.css'), 'utf8');
    expect(css).toMatch(/\.pp-title-a, \.pp-title-b \{[^}]*font-family: inherit;/);
  });

  test('the abstract is the paper\'s, whole', () => {
    // Its first and last sentences, and the length the paper's own runs to.
    expect(OWL_ABSTRACT.startsWith('Can a model on a credit-card-sized computer count the people inside a venue')).toBe(true);
    expect(OWL_ABSTRACT.endsWith('though its own test was inconclusive against owl-5.')).toBe(true);
    expect(OWL_ABSTRACT).toHaveLength(1323);
    expect(OWL_ABSTRACT).not.toMatch(/\s{2,}|\n/);
  });

  test('one button opens the PDF and one link leads back to the research', () => {
    render(<OwlPaperPage />);
    const main = screen.getByRole('main');
    const pdf = within(main).getByRole('link', { name: /^Read the paper \(PDF, 15 pages\)$/ });
    expect(pdf).toHaveAttribute('href', OWL_URL);
    expect(within(main).getByRole('link', { name: 'All of the research' })).toHaveAttribute('href', '/research');
  });

  test('the archived copy is one click from the PDF, by its DOI', () => {
    render(<OwlPaperPage />);
    const main = screen.getByRole('main');
    const pdf = within(main).getByRole('link', { name: /^Read the paper/ });
    const archive = within(main).getByRole('link', { name: 'Owl paper on Zenodo' });
    expect(archive.textContent).toBe('Zenodo');
    expect(archive).toHaveAttribute('href', OWL_DOI_URL);
    expect(archive).toHaveAttribute('target', '_blank');
    expect(archive).toHaveAttribute('rel', 'noopener noreferrer');
    expect(pdf.nextElementSibling).toBe(archive);
    // The tags Scholar reads keep naming the file this site serves: the
    // archived copy is another edition of the paper, not this page's PDF.
    expect(OWL_CITATION.pdfUrl).toBe(`https://www.flockcorp.com${OWL_URL}`);
  });
});

describe('each paper\'s archive link on the research page', () => {
  // The DOI and the arXiv number are typed once each; a slip in either sends
  // a reader to someone else's paper, or nowhere.
  test('the addresses are a Zenodo DOI and an arXiv abstract, with nothing after them', () => {
    expect(OWL_DOI).toMatch(/^10\.5281\/zenodo\.\d+$/);
    expect(OWL_DOI_URL).toBe(`https://doi.org/${OWL_DOI}`);
    expect(PAPER_ARXIV_URL).toMatch(/^https:\/\/arxiv\.org\/abs\/\d{4}\.\d{5}$/);
  });

  test('arXiv sits right after the forecast paper and Zenodo right after Owl, in both rows of buttons', () => {
    render(<ResearchPage />);
    const rows = [...document.querySelectorAll('.rs-paper-actions')];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const pairs = [...row.querySelectorAll('.rs-paper-pair')];
      expect(pairs).toHaveLength(2);
      const [forecast, owl] = pairs.map((pair) => [...pair.querySelectorAll('a')]);
      expect(forecast).toHaveLength(2);
      expect(forecast[0].textContent.trim()).toMatch(/^Forecast paper \(PDF, \d+ pages\)$/);
      expect(forecast[1].textContent).toBe('arXiv');
      expect(forecast[1]).toHaveAttribute('href', PAPER_ARXIV_URL);
      expect(forecast[1]).toHaveAttribute('aria-label', 'Forecast paper on arXiv');
      expect(owl).toHaveLength(2);
      expect(owl[0].textContent.trim()).toMatch(/^Owl paper \(PDF, \d+ pages\)$/);
      expect(owl[0]).toHaveAttribute('href', OWL_URL);
      expect(owl[1].textContent).toBe('Zenodo');
      expect(owl[1]).toHaveAttribute('href', OWL_DOI_URL);
      expect(owl[1]).toHaveAttribute('aria-label', 'Owl paper on Zenodo');
      for (const link of [forecast[1], owl[1]]) {
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      }
      // The summary still leads the row, ahead of both papers.
      expect(row.firstElementChild.textContent.trim()).toMatch(/^Read the summary/);
    }
  });

  test('the summary has a line to itself, then each paper has one with its archive link', () => {
    // The first version let the five buttons wrap freely: on a laptop arXiv
    // sat after the forecast paper on the summary's line and on a 390px phone
    // it dropped to a line of its own, so a reader could not tell which link
    // went with which paper. A pair takes a whole line and does not wrap;
    // where the line is too narrow the buttons tighten, then the paper's
    // label takes two lines. The line is the container because its width
    // decides, not the screen's.
    render(<ResearchPage />);
    for (const row of document.querySelectorAll('.rs-paper-actions')) {
      expect(row.classList.contains('rs-paper-lines')).toBe(true);
    }
    const css = fs.readFileSync(path.join(FRONTEND, 'src', 'website', 'ResearchPage.css'), 'utf8');
    const pair = css.match(/\.rs-paper-pair \{([^}]*)\}/)[1];
    expect(pair).toMatch(/flex: 1 1 100%;/);
    expect(pair).toMatch(/display: flex;/);
    expect(pair).not.toMatch(/flex-wrap/);
    expect(css).toMatch(/\.rs-paper-lines \{ container-type: inline-size; \}/);
    expect(css).toMatch(/\.rs-paper-pair > \.lp-btn:first-child \{[^}]*flex: 0 1 auto;[^}]*white-space: normal;/);
    expect(css).toMatch(/@container \(max-width: 351px\) \{\s*\.rs-paper-lines \.lp-btn \{[^}]*font-size: 14px;/);
    expect(css).toMatch(/@container \(max-width: 296px\) \{\s*\.rs-paper-pair > \.lp-btn:first-child \{ max-width: [\d.]+em; \}/);
  });

  test('the Owl page keeps its own row of buttons: one paper, nothing to pair', () => {
    render(<OwlPaperPage />);
    const row = document.querySelector('.rs-paper-actions');
    expect(row.classList.contains('rs-paper-lines')).toBe(false);
    expect(row.querySelector('.rs-paper-pair')).toBeNull();
  });
});

describe('how the page is found', () => {
  test('the research page links to it with a plain link', () => {
    // Scholar reaches a paper by following "simple HTML links" from the site's
    // pages; this is the only one that leads here.
    render(<ResearchPage />);
    const links = [...document.querySelectorAll(`a[href="${OWL_PAGE}"]`)];
    expect(links).toHaveLength(1);
    expect(links[0]).not.toHaveAttribute('target');
    expect(links[0].textContent).toBe('Owl');
  });

  test('the sitemap lists it', () => {
    const sitemap = fs.readFileSync(path.join(FRONTEND, 'public', 'sitemap.xml'), 'utf8');
    expect(sitemap).toContain(`<loc>https://www.flockcorp.com${OWL_PAGE}</loc>`);
  });
});
