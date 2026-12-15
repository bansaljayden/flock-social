import React, { useEffect } from 'react';
import './LandingPage.css';
import './ResearchPage.css';
import './OwlPaperPage.css';
import SiteFooter from './SiteFooter';
import SiteNav, { useSiteMenu } from './SiteNav';
import { shareThisPage } from './shareCard';
import { citePaper } from './scholarCitation';
import {
  OWL_PAGE, OWL_URL, OWL_PAGES, OWL_TITLE, OWL_AUTHOR, OWL_INSTITUTION, OWL_ABSTRACT, OWL_CITATION, OWL_DOI_URL,
} from './owlPaper';

const DESCRIPTION = 'Owl is a small thermal vision model that counts the people in a room and identifies no one. The abstract of the research paper, and the paper itself.';

// The word the title's second block starts at. The title is set as two
// blocks, so the break between them is in the markup and not the browser's to
// choose; OwlPaperPage.css says why, and sizes the blocks. The word occurs
// once in the title, which owlPaperPage.test.js holds.
export const TITLE_SECOND_BLOCK = 'People';

function TitleInBlocks({ title }) {
  const at = title.indexOf(` ${TITLE_SECOND_BLOCK} `);
  if (at < 0) return title;
  return (
    <>
      <span className="pp-title-a">{title.slice(0, at)}</span>
      {' '}
      <span className="pp-title-b">{title.slice(at + 1)}</span>
    </>
  );
}

// Owl's paper on a page of its own: the title, who wrote it, the abstract and
// the PDF, in that order and with nothing to click before the abstract can be
// read. owlPaper.js says why it is a page and not a section of /research.
// Reached from /research; set on that page's stylesheets, so its way home is
// the wordmark in the top bar.
export default function OwlPaperPage() {
  const menu = useSiteMenu();
  // Everything behind the open menu goes inert, as on the landing page.
  const pageInert = menu.menuOpen ? { inert: true } : {};

  useEffect(() => {
    document.title = 'Owl: a thermal vision model for counting people | Flock';
    const meta = document.querySelector('meta[name="description"]');
    if (meta) meta.setAttribute('content', DESCRIPTION);
    const uncite = citePaper(OWL_CITATION);
    const unshare = shareThisPage(OWL_PAGE);
    return () => { uncite(); unshare(); };
  }, []);

  return (
    <div className="lp rs">
      <a className="lp-skip" href="#pp-main">Skip to the main content</a>

      <SiteNav menu={menu} current={OWL_PAGE} />

      <main id="pp-main" tabIndex={-1} {...pageInert}>
        <section className="lp-sec-navy lp-on-navy rs-hero pp-head">
          <div className="lp-wrap">
            <h1><TitleInBlocks title={OWL_TITLE} /></h1>
            <p className="pp-by">{OWL_AUTHOR}, {OWL_INSTITUTION}</p>
            <div className="rs-paper-actions">
              <a className="lp-btn lp-btn-cream" href={OWL_URL} target="_blank" rel="noopener noreferrer">
                Read the paper (PDF, {OWL_PAGES} pages)
              </a>
              <a className="lp-btn lp-btn-ghost" href={OWL_DOI_URL} aria-label="Owl paper on Zenodo" target="_blank" rel="noopener noreferrer">Zenodo</a>
              <a className="lp-btn lp-btn-ghost" href="/research">All of the research</a>
            </div>
          </div>
        </section>

        <section className="lp-sec lp-sec-paper pp-abstract">
          <div className="lp-wrap">
            <h2>Abstract</h2>
            <p>{OWL_ABSTRACT}</p>
          </div>
        </section>
      </main>

      <div {...pageInert}>
        <SiteFooter className="rs-footer" linkStyle={{ color: 'var(--cream-2)' }}>
          <p>
            Flock &middot; <a href="/" style={{ color: 'var(--cream-2)' }}>flockcorp.com</a>
          </p>
        </SiteFooter>
      </div>
    </div>
  );
}
