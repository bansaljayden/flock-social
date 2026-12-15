// The research page tells a reader how long each PDF is before they open it.
// The forecast paper went from 24 pages to 21 on 3 December 2026 and the page
// went on saying 24, because nothing compared the number with the file.
//
// A PDF's page tree keeps a /Count on each node, and the root's is the number
// of pages in the document: the largest one in the file. (The pages themselves
// are packed inside compressed streams in these files, so they cannot be
// counted one by one from here.)

const fs = require('fs');
const path = require('path');

const FRONTEND = path.join(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(FRONTEND, 'src', 'website', file), 'utf8').replace(/\r\n/g, '\n');
// The summary and the forecast paper are named on the research page; Owl's
// paper in owlPaper.js, which its own page shares.
const source = read('ResearchPage.js');
const declared = `${source}\n${read('owlPaper.js')}`;

const stated = (name) => {
  const found = declared.match(new RegExp(`^(?:export )?const ${name} = (.+);$`, 'm'));
  if (!found) throw new Error(`neither ResearchPage.js nor owlPaper.js declares ${name}`);
  // eslint-disable-next-line no-new-func
  return Function(`return (${found[1]});`)();
};

const pagesIn = (servedPath) => {
  const bytes = fs.readFileSync(path.join(FRONTEND, 'public', servedPath)).toString('latin1');
  const counts = [...bytes.matchAll(/\/Count (\d+)/g)].map((m) => Number(m[1]));
  if (counts.length === 0) throw new Error(`${servedPath} shows no page count`);
  return Math.max(...counts);
};

describe('each PDF on the research page is as long as the page says', () => {
  test.each([
    ['the summary', 'SUMMARY_URL', 'SUMMARY_PAGES'],
    ['the forecast paper', 'PAPER_URL', 'PAPER_PAGES'],
    ['the Owl paper', 'OWL_URL', 'OWL_PAGES'],
  ])('%s', (_what, url, pages) => {
    expect(stated(pages)).toBe(pagesIn(stated(url)));
  });

  test('the page reads its counts from those three names and nowhere else', () => {
    // A number typed into the text beside a button would pass the check above
    // and still be wrong.
    for (const page of [source, read('OwlPaperPage.js')]) {
      expect(page).not.toMatch(/\(PDF, \d+ pages\)/);
      expect(page).not.toMatch(/\d+-page summary/);
    }
  });
});
