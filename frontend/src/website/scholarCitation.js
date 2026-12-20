// Google Scholar's citation tags for the page that carries a paper.

const clear = () => {
  document.head.querySelectorAll('meta[name^="citation_"]').forEach((tag) => tag.remove());
};

function add(name, content) {
  const tag = document.createElement('meta');
  tag.setAttribute('name', name);
  tag.setAttribute('content', content);
  document.head.appendChild(tag);
}

export function citePaper({ title, authors, date, institution, pdfUrl }) {
  clear();
  add('citation_title', title);
  for (const author of authors) add('citation_author', author);
  add('citation_publication_date', date);
  add('citation_technical_report_institution', institution);
  add('citation_pdf_url', pdfUrl);
  return clear;
}
