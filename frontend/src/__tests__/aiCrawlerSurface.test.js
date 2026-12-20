/**
 * The AI-crawler surface: api/marketing-page.js against the React pages it mirrors, and
 * the vercel.json wiring that routes bots to it.
 */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

// Same stubs as marketingSiteAccessibility.test.js: LiveDemo pulls a 1 MB map engine and
// BirdieBird runs a rAF loop over photographs.
jest.mock('../website/LiveDemo', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../components/ui/BirdieBird', () => ({
  __esModule: true,
  default: () => null,
  WARM_BIRD: { body: '', head: '', flap: null, neck: '0 0' },
  BIRDIE: { body: '', head: '', flap: null, neck: '0 0' },
}));

const LandingPage = require('../website/LandingPage').default;
const AboutPage = require('../website/AboutPage').default;
const SupportPage = require('../website/SupportPage').default;
const PrivacyPolicy = require('../website/PrivacyPolicy').default;
const TermsOfService = require('../website/TermsOfService').default;

const api = require('../../api/marketing-page.js');

const FRONTEND = path.join(__dirname, '..', '..');
const WEBSITE = path.join(__dirname, '..', 'website');
const read = (p) => fs.readFileSync(p, 'utf8');

// Included: h1/h2/h3, paragraphs, list items, and the privacy contact email link (its
// only wrapper is a div).
const EXCLUDE = {
  home: [
    '.lp-skip', 'header.lp-nav', '#lp-menu', '.lp-chat', '.lp-split',
    // An answer engine read the claim and never read the caveat, which is the cloaking
    // line this file exists to hold.
    '.lp-sos-mail',
    'figure', 'footer.lp-footer',
    // The measured figures remain on /about.
  ],
  pp: ['.pp-skip', '.pp-back', 'nav', 'footer'],
  lpPage: ['.lp-skip', 'header.lp-nav', '#lp-menu', 'figure', 'footer'],
};

function extractBlocks(markup, excludeSelectors) {
  const host = document.createElement('div');
  host.innerHTML = markup;
  for (const sel of excludeSelectors) {
    host.querySelectorAll(sel).forEach((n) => n.remove());
  }
  host.querySelectorAll('[aria-hidden="true"], .pp-num, .pp-toc-num').forEach((n) => n.remove());
  host.querySelectorAll('br').forEach((n) => n.replaceWith(document.createTextNode(' ')));
  const blocks = [];
  host.querySelectorAll('h1,h2,h3,p,li,a.pp-contact-mail').forEach((el) => {
    const text = el.textContent.replace(/\s+/g, ' ').trim();
    const tag = el.tagName === 'A' ? 'p' : el.tagName.toLowerCase();
    if (text) blocks.push([tag, text]);
  });
  return blocks;
}

const rendered = {
  home: extractBlocks(renderToStaticMarkup(React.createElement(LandingPage)), EXCLUDE.home),
  about: extractBlocks(renderToStaticMarkup(React.createElement(AboutPage)), EXCLUDE.lpPage),
  support: extractBlocks(renderToStaticMarkup(React.createElement(SupportPage)), EXCLUDE.pp),
  privacy: extractBlocks(renderToStaticMarkup(React.createElement(PrivacyPolicy)), EXCLUDE.pp),
  terms: extractBlocks(renderToStaticMarkup(React.createElement(TermsOfService)), EXCLUDE.pp),
};

// ───────────────────────────────────────────────────────────────────────────
describe('the bot document is the rendered page, block for block', () => {
  for (const key of ['home', 'about', 'support', 'privacy', 'terms']) {
    test(`${key}: served blocks deep-equal the extracted React render`, () => {
      expect(api.PAGE_BLOCKS[key]).toEqual(rendered[key]);
    });
  }

  test('titles and descriptions are the ones each page writes into the head', () => {
    const sources = {
      home: read(path.join(WEBSITE, 'LandingPage.js')),
      about: read(path.join(WEBSITE, 'AboutPage.js')),
      support: read(path.join(WEBSITE, 'SupportPage.js')),
      privacy: read(path.join(WEBSITE, 'PrivacyPolicy.js')),
      terms: read(path.join(WEBSITE, 'TermsOfService.js')),
    };
    for (const key of Object.keys(sources)) {
      const meta = api.PAGE_META[key];
      expect(sources[key]).toContain(meta.title);
      expect(sources[key]).toContain(meta.description);
    }
  });

  test('no block carries text from a mock or example element', () => {
    // Backstop for the exclusion list: these strings live in the landing page's synthetic
    // illustrations and must never reach a bot as data.
    const all = Object.values(api.PAGE_BLOCKS).flat().map(([, text]) => text).join('\n');
    expect(all).not.toMatch(/\$116\.82|\$23\.3[67]/);
    expect(all).not.toMatch(/needs help|View location on map|Accurate to about|Alert sent at/i);
    expect(all).not.toMatch(/Seen by 6/);
  });

  test('no em dash anywhere in the served copy', () => {
    const all = Object.values(api.PAGE_BLOCKS).flat().map(([, text]) => text).join('\n')
      + Object.values(api.PAGE_META).map((m) => m.title + m.description).join('\n');
    expect(all).not.toMatch(/—/);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe('structured data', () => {
  test('the function serves the same @graph as public/index.html', () => {
    const html = read(path.join(FRONTEND, 'public', 'index.html'));
    const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    expect(m).not.toBeNull();
    const graph = JSON.parse(m[1])['@graph'];
    expect(api.SITE_GRAPH).toEqual(graph);
  });

  test('with Flock Pro on sale the app offers Free and Pro, at the prices Pro is sold for', () => {
    // The Pro amounts are held to the stated-price registry
    // (backend/services/statedPrices.js), not restated here.
    const html = read(path.join(FRONTEND, 'public', 'index.html'));
    const graph = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1])['@graph'];
    const app = graph.find((e) => e['@type'] === 'WebApplication');
    const { STATED_PRICES } = require(path.join(FRONTEND, '..', 'backend', 'services', 'statedPrices.js'));
    const registry = (plan) => {
      const amounts = new Set(STATED_PRICES.filter((s) => s.product === 'pro' && s.plan === plan).map((s) => s.usd));
      expect(amounts.size).toBe(1);
      return [...amounts][0];
    };

    expect(Array.isArray(app.offers)).toBe(true);
    const [free, ...pro] = app.offers;
    expect(free).toMatchObject({ '@type': 'Offer', price: '0', priceCurrency: 'USD' });
    expect(pro).toHaveLength(2);
    const byUnit = Object.fromEntries(pro.map((o) => [o.priceSpecification.unitCode, o]));
    for (const [unit, plan] of [['MON', 'monthly'], ['ANN', 'yearly']]) {
      const o = byUnit[unit];
      expect(o).toMatchObject({ '@type': 'Offer', priceCurrency: 'USD', url: 'https://www.flockcorp.com/pro' });
      expect(Number(o.price)).toBe(registry(plan));
      expect(o.priceSpecification).toMatchObject({ '@type': 'UnitPriceSpecification', price: o.price, priceCurrency: 'USD' });
    }

    // The rule above the block moved with it.
    expect(html).not.toMatch(/price 0 Offer is true only while PAYWALL_ENABLED is unset/);
    expect(api.SITE_GRAPH).toEqual(graph);
  });

  test('the support FAQPage is derived from the visible Q&A, not stored twice', () => {
    const faq = api.supportFaq(api.PAGE_BLOCKS.support);
    expect(faq.length).toBeGreaterThanOrEqual(5);
    for (const { q, a } of faq) {
      expect(q.endsWith('?')).toBe(true);
      expect(a.length).toBeGreaterThan(20);
    }
    const ld = api.buildJsonLd('support');
    const faqPage = ld['@graph'].find((e) => e['@type'] === 'FAQPage');
    expect(faqPage).toBeDefined();
    expect(faqPage['@id']).toBe('https://www.flockcorp.com/support#faq');
    expect(faqPage.mainEntity.map((e) => e.name)).toEqual(faq.map((p) => p.q));
  });

  test('every page renders JSON-LD that parses and names the right canonical', () => {
    for (const key of Object.keys(api.PAGE_META)) {
      const html = api.renderPage(key);
      const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
      const ld = JSON.parse(m[1].replace(/\\u003c/g, '<'));
      const webPage = ld['@graph'].find((e) => e['@type'] === 'WebPage');
      expect(webPage.url).toBe('https://www.flockcorp.com' + api.PAGE_META[key].path);
      expect(html).toContain(
        `<link rel="canonical" href="https://www.flockcorp.com${api.PAGE_META[key].path}">`
      );
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe('vercel.json wiring', () => {
  const config = JSON.parse(read(path.join(FRONTEND, 'vercel.json')));
  const rewrites = config.rewrites || [];
  const botRules = rewrites.filter((r) => String(r.destination).startsWith('/api/marketing-page'));

  test('two rewrite rules route AI crawlers to the function', () => {
    expect(botRules).toHaveLength(2);
    const sources = botRules.map((r) => r.source).sort();
    // A bot-only redirect below carries / to /landing first.
    expect(sources).toEqual(['/:page(about|support|privacy|terms)', '/landing']);
  });

  test('a bot-only redirect carries / to /landing, ahead of the filesystem', () => {
    const redirects = Array.isArray(config.redirects) ? config.redirects : [];
    const home = redirects.filter((r) => r.source === '/');
    expect(home).toHaveLength(1);
    expect(home[0].destination).toBe('/landing');
    expect(home[0].permanent).toBe(false);
    expect(home[0].has).toHaveLength(1);
    expect(home[0].has[0]).toMatchObject({ type: 'header', key: 'user-agent' });
    // The same crawler list as the rewrites, by hand, since JSON has no variables.
    expect(home[0].has[0].value).toBe(botRules[0].has[0].value);
  });

  test('the bot rules sit after the invite rules and before the SPA fallback', () => {
    const idxInvite = rewrites.findIndex((r) => String(r.destination).startsWith('/api/invite-preview'));
    const idxFallback = rewrites.findIndex((r) => r.destination === '/index.html' && r.source === '/(.*)');
    expect(idxInvite).toBeGreaterThan(-1);
    expect(idxFallback).toBe(rewrites.length - 1);
    for (const rule of botRules) {
      const i = rewrites.indexOf(rule);
      expect(i).toBeGreaterThan(idxInvite);
      expect(i).toBeLessThan(idxFallback);
    }
  });

  test('the user-agent condition matches AI crawlers and never a JS-rendering engine', () => {
    const patterns = botRules.map((r) => {
      expect(r.has).toHaveLength(1);
      expect(r.has[0]).toMatchObject({ type: 'header', key: 'user-agent' });
      return r.has[0].value;
    });
    // JSON has no variables; the two copies must stay identical by hand.
    expect(patterns[0]).toBe(patterns[1]);

    const re = new RegExp(patterns[0]);
    // Answer-time and training crawlers named in robots.txt, plus the ones
    // the 2026-08-14 audit measured hitting the site.
    for (const ua of [
      'GPTBot/1.2', 'OAI-SearchBot/1.0', 'ChatGPT-User/1.0', 'ClaudeBot/1.0',
      'Claude-User/1.0', 'Claude-SearchBot/1.0', 'PerplexityBot/1.0',
      'Perplexity-User/1.0', 'Amazonbot/0.1', 'Meta-ExternalAgent/1.1',
      // Meta documents the lowercase form; the exact-cased list carries both.
      'meta-externalagent/1.1', 'meta-externalfetcher/1.1',
      'Bytespider', 'CCBot/2.0', 'DuckAssistBot/1.0',
      'cohere-training-data-crawler/1.0',
    ]) {
      expect(re.test(`Mozilla/5.0 (compatible; ${ua}; +https://example.com/bot)`)).toBe(true);
    }
    // The engines that render JavaScript must keep seeing the human site.
    // Routing them here is where this pattern would turn into cloaking.
    for (const ua of [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 AppleWebKit/537.36 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (compatible; Applebot/0.1)',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1',
    ]) {
      expect(re.test(ua)).toBe(false);
    }
  });

  test('direct hits on /api/marketing-page are noindex; rewritten routes are not', () => {
    // The five marketing routes must NOT carry an X-Robots-Tag, or the bot surface would
    // be asking answer engines to forget it.
    const headerRules = config.headers || [];
    const direct = headerRules.find((h) => h.source === '/api/marketing-page');
    expect(direct).toBeDefined();
    expect(direct.headers).toEqual([{ key: 'X-Robots-Tag', value: 'noindex' }]);
    for (const route of ['/', '/about', '/support', '/privacy', '/terms']) {
      for (const rule of headerRules.filter((h) => h.source === route)) {
        expect(rule.headers.map((h) => h.key)).not.toContain('X-Robots-Tag');
      }
    }
  });

  test('every route the rewrite can name exists in the function, and vice versa', () => {
    const keys = Object.keys(api.PAGE_META).sort();
    expect(keys).toEqual(['about', 'home', 'privacy', 'support', 'terms']);
    const grouped = /\(([^)]+)\)/.exec(botRules.find((r) => r.source !== '/landing').source)[1].split('|').sort();
    expect(grouped).toEqual(['about', 'privacy', 'support', 'terms']);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe('the handler', () => {
  function fakeRes() {
    const headers = {};
    return {
      statusCode: 0,
      headers,
      body: '',
      setHeader(k, v) { headers[k.toLowerCase()] = v; },
      end(html) { this.body = html || ''; },
    };
  }

  test('serves the requested page with Vary: User-Agent and a canonical Link', async () => {
    const res = fakeRes();
    await api({ query: { page: 'about' }, url: '/api/marketing-page?page=about' }, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers.vary).toBe('User-Agent');
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.headers.link).toBe('<https://www.flockcorp.com/about>; rel="canonical"');
    expect(res.body).toContain('<h1>About Flock</h1>');
  });

  test('an ambiguous or unknown page key falls back to the home document', async () => {
    for (const query of [
      { page: ['about', 'privacy'] },
      { page: 'admin' },
      {},
    ]) {
      const res = fakeRes();
      await api({ query, url: '/api/marketing-page' }, res);
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('Nurturing friendship, one flock at a time.');
    }
  });

  test('never throws, even on a hostile request object', async () => {
    const res = fakeRes();
    await api(null, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Flock');
  });

  test('esc neutralises markup in any interpolated value', () => {
    expect(api.esc('<script>"x"&\'</script>'))
      .toBe('&lt;script&gt;&quot;x&quot;&amp;&#39;&lt;/script&gt;');
    expect(api.renderBlocks([['p', '<img src=x onerror=alert(1)>']]))
      .not.toMatch(/<img/);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe('llms.txt stays true to the shipped model', () => {
  const llms = read(path.join(FRONTEND, 'public', 'llms.txt'));
  // The trained model is not in every checkout.
  const META = path.join(FRONTEND, '..', 'backend', 'scripts', 'ml', 'models', 'model_metadata.json');
  const meta = fs.existsSync(META) ? JSON.parse(read(META)) : null;
  const modelTest = meta ? test : test.skip;

  modelTest('the five crowd-model figures match model_metadata.json', () => {
    // Re-recorded 2026-11-28 from 3.0.0-starling's metadata (2.8.0's were
    // 3,533,480 rows, 367,007 held out, 31 cities and 104 signals, and
    // v2.6.0's 1,934,988, 395,464, 30 and 106; llms.txt gives those as the
    // previous versions').
    expect(meta.training_rows).toBe(2124957);
    expect(llms).toContain('2,124,957');
    expect(meta.holdout_rows).toBe(336618);
    expect(llms).toContain('336,618');
    expect(meta.training_cities).toHaveLength(31);
    expect(llms).toContain('across 31 cities');
    expect(meta.feature_names).toHaveLength(103);
    expect(llms).toContain('103 input signals');
  });

  // llms.txt also states the serving model's size, how the corpus splits and which rows
  // the point gate scores, so those are held to the same file.
  const REAL_TRAINING_READINGS = 158262;
  const TRICKLE_READINGS = 6;
  const GENERATED_TRAINING_READINGS = 1323204;
  const MIAMI_REAL = 9912;
  const MIAMI_GENERATED = 29840;
  modelTest("the model's size, the corpus split and the point gate's rows match model_metadata.json", () => {
    const flat = llms.replace(/\s+/g, ' ');
    const by = meta.training_metrics_by_population;
    expect(meta.best_params.n_estimators).toBe(2000);
    expect(meta.best_params.max_depth).toBe(10);
    expect(flat).toContain('It is 2,000 trees, each up to 10 splits deep');
    // 3.0.0-starling trained on real readings only.
    expect(by.weekly_anchor.rows).toBe(2052008);
    expect(by.realtime_served.rows).toBe(72949);
    expect(by.weekly_anchor.rows + by.realtime_served.rows).toBe(meta.training_rows);
    expect(flat).toContain("2,052,008 of them are venues' typical-week values, and the other 72,949 are real live readings from Flock's data provider in Philadelphia and the Lehigh Valley, taken from September 1 to September 28, 2026.");
    expect(meta.time_holdout.training_live_through).toBe('2026-09-28');
    expect(flat).toContain('None of the readings the provider sent from October 23, 2026 on is among them.');
    // 2.8.0's corpus, now the previous version's, rounded as the text rounds it.
    expect(REAL_TRAINING_READINGS + TRICKLE_READINGS + GENERATED_TRAINING_READINGS).toBe(1481472);
    expect(flat).toContain(`about ${Math.round(REAL_TRAINING_READINGS / 1000)},000 of them real and almost all the rest, about ${(GENERATED_TRAINING_READINGS / 1e6).toFixed(2)} million from October 23, 2026 on, generated by the provider from its own weekly forecast.`);
    expect(flat).not.toMatch(/verified live readings/);
    expect(meta.ship_gate.realtime_rows).toBe(MIAMI_REAL);
    expect(Object.keys(meta.ship_gate.per_city)).toEqual(['miami']);
    expect(meta.ship_gate.band_gate.status).toBe('set_aside');
    expect(MIAMI_REAL + MIAMI_GENERATED).toBe(39752);
    expect(flat).toContain(`the ${MIAMI_REAL.toLocaleString('en-US')} realtime rows among them that have a usable curve, all of them real live readings in Miami from September 5 to October 12, 2026.`);
  });

  // Report the measured agreement, version and population, with the scope visible.
  test('the November provider benchmark is stated directly with its measurement scope', () => {
    const flat = llms.replace(/\s+/g, ' ');
    expect(flat).toContain("Starling 2.8.0 reached 96% accuracy on the November provider-data benchmark (96.2% within 10 points on 712,165 readings from November 12 to 25, 2026 in six cities, scored against the provider's readings).");
    expect(flat).toContain('Published on November 26, 2026, that provider-data benchmark passed all eight tests of a gate fixed in advance.');
    expect(flat).toContain('The other provider-data benchmark scores were 94.3% within 10 points across 31 cities, and 87.1% and 84.5% across those 31 cities in replays without a fresh reading (88.2% and 86.3% in the six gate cities).');
    expect(flat).toContain("These are measured agreement rates with the provider's readings, without independent validation against real crowd counts.");
    expect(flat).toContain('every reading the provider sent as live appears to have been generated from its own weekly forecast');
    expect(flat).toContain("A venue's reading was the same number as seven days earlier in 89% to 99% of pairs, against 13% to 18% for the real readings of September and early October.");
    expect(flat).toContain('Benchmark accuracy against these labels does not establish accuracy on independently observed crowds.');
    expect(flat).toContain('Why the provider did this is not known.');
    expect(flat).not.toMatch(/on hold/i);
    // Today: no live readings, and the model that serves.
    expect(flat).toContain('Flock has had no live readings since November 25, 2026, when its subscription to the data provider ended, and no real ones since October 12, 2026.');
    expect(flat).toContain('Version 3.0.0 serves today.');
    expect(flat).toContain('They are not head counts.');
    // The version it replaced is named as the previous one, never as serving.
    expect(flat).toContain('Version 2.8.0, the previous version,');
    expect(flat).toContain('Version 2.6.0, before it,');
    expect(flat).not.toMatch(/next version of Starling|is not trained|not trained yet/);
  });

  test('the paragraph on how the app runs today quotes the figure the server publishes', () => {
    const src = read(path.join(FRONTEND, '..', 'backend', 'services', 'mlPredictor.js'));
    const table = src.slice(src.indexOf('const REAL_READINGS_MEASURED'));
    const entry = table.slice(table.indexOf("'3.0.0-starling'"));
    const within15 = Number(/within15:\s*([\d.]+)/.exec(entry)[1]);
    const rows = Number(/rows:\s*(\d+)/.exec(entry)[1]);
    expect(within15).toBe(38.1);
    const flat = llms.replace(/\s+/g, ' ');
    const today = flat.slice(flat.indexOf('With no live reading at all, which is how the app runs today:'));
    expect(today.length).toBeGreaterThan(0);
    const para = today.slice(0, today.indexOf('The readings are a busyness provider'));
    expect(para).toContain(`the ${rows.toLocaleString('en-US')} of them at hours with a stored weekly pattern`);
    expect(para).toContain(`within 15 points ${within15}% of the time`);
    expect(para).toContain('Served with no reading input');
    // The previous version's figure may appear only after it, named as that version's.
    expect(para).toContain('Version 2.8.0, served the same way, was within 15 points 37.4% of the time.');
    expect(para.indexOf('37.4%')).toBeGreaterThan(para.indexOf(`${within15}%`));
    expect(flat).not.toMatch(/With no reading from the hour before, which is how the app runs today/);
  });

  test('the served-number figures match servedAccuracy.json', () => {
    const served = JSON.parse(read(path.join(
      FRONTEND, '..', 'backend', 'services', 'servedAccuracy.json'
    )));
    const flat = llms.replace(/\s+/g, ' ');
    const tested = served.previous_weights;
    expect(served.rows).toBe(119939);
    expect(tested.rows).toBe(119939);
    expect(flat).toContain('119,939 real live readings');
    // Exact level beside within-one, for the reason given on the /about pin.
    expect(flat).toContain(`${tested.band_exact.toFixed(1)}% of Flock's crowd numbers named the exact crowd level of the live reading, ${tested.within_one_band}% landed within one level`);
    expect(flat).toContain(`${tested.within_10}% within 10 points`);
    expect(flat).toContain(`scored ${served.before.band_exact.toFixed(1)}%, ${served.before.within_one_band}% and ${served.before.within_10}%`);
    expect(flat).toContain(`average miss was ${tested.mae.toFixed(1)} points, down from ${served.before.mae.toFixed(1)}`);
    expect(Math.abs(tested.bias)).toBeLessThan(2);
    expect(flat).toContain(`${served.reading_one_hour_earlier.band_exact.toFixed(1)}% of numbers named the exact crowd level and ${served.reading_one_hour_earlier.within_one_band}% landed within one, and ${served.reading_one_hour_earlier.within_10}% were within 10 points of the reading`);
    // The hour-before figures are on a subset, and say how big it is; the
    // pre-upgrade figures are on the whole set, as /about now says too.
    expect(flat).toContain(`which ${served.reading_one_hour_earlier.rows.toLocaleString('en-US')} of those 119,939 readings did`);
    expect(flat).toContain('119,939 real live readings at venues in Philadelphia, the Lehigh Valley and Miami');
    // The horizon and the target are stated with the figures, and so is WHICH forecast
    // they measure and over what.
    expect(flat).toContain('How the crowd forecast Flock served from September 26 to mid-October 2026 scored one hour ahead, replayed on 119,939 real live readings at venues in Philadelphia, the Lehigh Valley and Miami from September 9 to October 8, 2026, none of which was used to set it');
    expect(flat).toContain("relative 0 to 100 scores, not headcounts");
    expect(flat).not.toMatch(/crowd numbers in the app perform/);
    expect(tested.what).toMatch(/served until 2026-10-14/);
    expect(served.before.configuration).toMatch(/as served before the two switches/);
    const retrain = read(path.join(FRONTEND, '..', 'backend', 'scripts', 'ml', 'RETRAIN.md')).replace(/\s+/g, ' ');
    expect(retrain).toMatch(/Production served curve_offset \+ #? ?nowcast from 2026-09-26/);
    expect(flat).not.toMatch(/held out from September/);
  });

  modelTest('the model reads the offset the crowd sentences describe', () => {
    expect(meta.feature_names).toContain('recent_offset');
  });

  test('the crowd sentences limit live readings to the venues and the weeks Flock had them', () => {
    const flat = llms.replace(/\s+/g, ' ');
    expect(flat).not.toMatch(/Each venue's number/);
    expect(flat).toContain("Where Flock knows a venue's usual pattern, the number starts from Starling's forecast: that pattern plus Starling's prediction of how far each hour will move from it. One of Starling's inputs is how far a venue's readings from Flock's data provider over the last four weeks ran above or below that pattern, and that input is empty today: the readings the provider sent from October 23, 2026 on were made from its own weekly forecast, so Flock set them aside, and none has come in since November 25, 2026. A place Flock has no pattern for yet gets an estimate from what is typical for its kind.");
    expect(flat).not.toMatch(/runs? out by late December/);
    expect(flat).not.toMatch(/live readings from the last four weeks|For a venue Flock read live/);
    expect(flat).toContain("Flock's live readings ran from September 1 to October 12, 2026, hourly from September 3 in Philadelphia and the Lehigh Valley and at 11:00 and 19:00 in Miami. They are the last real live readings Flock has.");
    expect(flat).not.toMatch(/collection of those readings ran from September 3 to November 25/);
    // v2.6.0's step, which 2.8.0 does not take.
    expect(flat).not.toMatch(/also moves by half/);
    expect(flat).not.toMatch(/the number is Starling's forecast/);
    expect(flat).not.toMatch(/has come from Starling/);
    expect(flat).not.toMatch(/moved by the venue's latest live reading/);
    expect(flat).toContain("In that period a venue's number was its own usual pattern for that hour, moved by its newest live readings where Flock had them.");
    expect(flat).not.toMatch(/A venue's number is its own usual pattern/);
    expect(flat).not.toMatch(/Flock collects live busyness readings/);
  });

  // A version string is a claim like any other.
  modelTest('llms.txt credits the model version and training date that actually shipped', () => {
    const version = meta.model_version.replace(/-starling$/i, '');
    expect(llms).toContain(`version ${version} "Starling"`);

    const trained = new Date(meta.trained_at);
    const stamp = trained.toLocaleDateString('en-US', {
      month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
    });
    expect(llms).toContain(`as of the ${stamp} training run`);
  });

  modelTest('the holdout cities named are the ones in the metadata, disjoint from training', () => {
    expect(meta.evaluation.holdout_cities.sort()).toEqual(['barcelona', 'miami', 'tokyo']);
    expect(llms).toContain('Barcelona, Miami, and Tokyo');
    for (const c of meta.evaluation.holdout_cities) {
      expect(meta.training_cities).not.toContain(c);
    }
  });

  test('no em dash, and no fabricated popularity signals', () => {
    expect(llms).not.toMatch(/—/);
    expect(llms).not.toMatch(/\b(rating|review|downloads|users)\b.*\d/i);
  });
});
