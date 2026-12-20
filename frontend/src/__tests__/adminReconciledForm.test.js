/**
 * adminCostsRendered.test.js pins the rest of that panel by reading the source, so this
 * does the same for the form.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8').replace(/\r\n/g, '\n');
const screen = read('screens/RevenueScreen.js');
const api = read('services/api.js');

describe('the paid-invoice form on the Reconciled card', () => {
  test('renders one form per reconciled line, guarded on a real lines array', () => {
    expect(screen).toContain("d.reconciled && Array.isArray(d.reconciled.lines) && (");
    expect(screen).toContain('d.reconciled.lines.map((l) => (');
    expect(screen).toContain('<ReconciledLineForm key={l.id} line={l} colors={colors} onSaved={() => fetchCosts()} />');
  });

  test('says which lines were recorded here and which still come from code, each with its own date', () => {
    expect(screen).toContain("line.source === 'dashboard' ? `saved ${line.asOf}` : `from code as of ${line.asOf}, never recorded here`");
  });

  test('each line says where its figure is read, and the labels fit an estimated bill as well as an invoice', () => {
    const form = screen.slice(screen.indexOf('function ReconciledLineForm('), screen.indexOf('// The money hub'));
    expect(form).toContain('{line.readFrom && <span');
    expect(form).toContain('Read it from {line.readFrom}.');
    expect(form).toContain('aria-label={`Monthly amount for ${line.label}`}');
    expect(form).toContain('aria-label={`Date read for ${line.label}`}');
    expect(form).not.toContain('Paid amount for');
    expect(form).not.toContain('Invoice date for');
  });

  test('the card is only as current as its oldest line, not its newest', () => {
    // Two vendors read on different days: quoting the newest date would let a
    // fresh Railway entry vouch for a stale Google figure.
    expect(screen).toContain('d.reconciled?.oldestAsOf');
    expect(screen).toContain('so the total is only as current as its oldest line.');
    expect(screen).not.toContain('d.reconciled?.asOf ?');
  });

  test('the Railway inventory row resolves against the reconciled block, since it is no longer a fixed line', () => {
    expect(screen).toContain('const reconciledById = Object.fromEntries((d.reconciled?.lines || []).map((l) => [l.id, l]));');
    expect(screen).toContain('if (e.reconciledId && reconciledById[e.reconciledId]) {');
  });

  test('without the expense list, the burn still adds the reconciled lines, so Railway is not dropped', () => {
    expect(screen).toContain('const effectiveMonthly = ledger ? ledger.burnMonthlyUsd : (listCutShort ? null : fixed.effectiveMonthlyUsd + reconciledMonthly);');
    expect(screen).toContain('? ledger.burnMonthlyUsd\n              : (!listCutShort && Number.isFinite(fixed.effectiveMonthlyUsd) ? fixed.effectiveMonthlyUsd + reconciledTotal : null);');
  });

  test('a failed read of saved entries is named, not silently shown as the code figure', () => {
    expect(screen).toContain('d.reconciled.readError && (');
    expect(screen).toContain('so the figures above are the code fallback');
  });

  test('saving posts through the API client and then refetches the merged payload', () => {
    expect(screen).toContain("import { saveAdminReconciled } from '../services/api';");
    expect(screen).toContain('await saveAdminReconciled({ id: line.id, usdPerMonth: Number(usd), asOf, note: note.trim() || undefined });');
    expect(screen).toContain('if (onSaved) onSaved();');
    expect(screen).not.toMatch(/fetch\(['"`][^'"`]*costs\/reconciled/);
  });

  test('the client helper targets the mounted admin route with the validated fields', () => {
    expect(api).toContain("return request('/api/admin/costs/reconciled', {");
    expect(api).toContain("method: 'POST',");
    expect(api).toContain('body: JSON.stringify({ id, usdPerMonth, asOf, note }),');
  });

  test('the form has its own note, starting empty, so a new invoice never inherits an old one\'s words', () => {
    // The server side of that is pinned in backend/__tests__/costReconciled.test.js; this
    // is the field.
    const form = screen.slice(screen.indexOf('function ReconciledLineForm('), screen.indexOf('// The money hub'));
    expect(form).toContain("const [note, setNote] = React.useState('');");
    expect(form).toMatch(/<input aria-label=\{`Note for \$\{line\.label\}`\} type="text" maxLength=\{500\}[^>]*value=\{note\}/);
    expect(form).not.toContain('React.useState(line.note');
  });

  test('the amount cannot be saved empty and the date cannot be in the future', () => {
    expect(screen).toContain("disabled={busy || usd === ''}");
    // The device's own date, not the UTC date: after 8 PM Eastern the UTC day
    // has already rolled, and the picker used to offer, and default to, tomorrow.
    expect(screen).toContain('max={localToday()}');
    expect(screen).toContain('value={asOf}');
    expect(screen).toMatch(/const localToday = \(\) => \{\s*const d = new Date\(\);\s*return `\$\{d\.getFullYear\(\)\}-/);
    expect(screen).not.toContain('toISOString().slice(0, 10)');
  });
});
