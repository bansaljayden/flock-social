/** System rows, the client half (migration 067). */

const React = require('react');
const { render, screen } = require('@testing-library/react');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

const appSrc = read('App.js');
const chatDetailSrc = read('screens', 'ChatDetail.js');
const groupRowsSrc = read('components', 'chat', 'groupRows.js');

const SystemRow = require('../components/chat/cards/SystemRow').default;

describe('the row reaches the screen', () => {
  test('mapFlockRow carries system_kind', () => {
    // Without it every system row arrives as an unrecognised kind and draws
    // nothing, which looks exactly like the feature not being wired at all.
    expect(appSrc).toMatch(/system_kind: m\.system_kind \|\| null,/);
  });

  test('the system branch claims only rows the SERVER authored', () => {
    /* A server row always has a kind; a synthetic one never does. */
    expect(chatDetailSrc).toMatch(/if \(m\.message_type === 'system' && m\.system_kind\) \{/);
    expect(chatDetailSrc).not.toMatch(/if \(m\.message_type === 'system'\) \{/);
  });

  test('the bill row still reaches BillCard', () => {
    // The end-to-end version of the check above, stated as the thing a user
    // would notice: the synthetic row must not be intercepted on its way.
    const at = chatDetailSrc.indexOf("if (m.message_type === 'system' && m.system_kind)");
    const bill = chatDetailSrc.indexOf('if (m.id === BILL_ROW_ID)');
    expect(at).toBeGreaterThan(-1);
    expect(bill).toBeGreaterThan(-1);
    // Order no longer matters for correctness, but the bill row must still be
    // reachable, so assert the branch exists rather than where it sits.
    const systemBranch = chatDetailSrc.slice(at, bill > at ? bill : at + 1200);
    expect(systemBranch).not.toMatch(/BILL_ROW_ID/);
  });

  test('an unknown kind draws NOTHING rather than a broken row', () => {
    /* This is the reason messages.system_kind carries no CHECK constraint. */
    const branch = chatDetailSrc.slice(
      chatDetailSrc.indexOf("if (m.message_type === 'system' && m.system_kind)"),
      chatDetailSrc.indexOf('if (m.id === BILL_ROW_ID)')
    );
    expect(branch).toMatch(/return null;/);
    // And the fall-through must be inside the system branch, not after it, or
    // an unknown system row would drop through to the venue-card branch.
    expect(branch.indexOf('return null;')).toBeGreaterThan(branch.indexOf("m.system_kind === 'venue_set'"));
  });

  test('the module note points at the migration that actually shipped', () => {
    // groupRows said "migration 066, W4"; 066 became the flock reply and system
    // rows landed in 067. A stale number sends the next reader to the wrong file.
    expect(groupRowsSrc).toMatch(/migration 067/);
    expect(groupRowsSrc).not.toMatch(/migration 066, W4/);
  });
});

describe('SystemRow draws the sentence the screen assembles', () => {
  test('venue_set reads as a sentence with the venue accented', () => {
    render(
      React.createElement(SystemRow, {
        kind: 'venue_set',
        parts: [{ text: 'Maya set the venue: ' }, { text: 'Kome', accent: true }],
      })
    );
    // The row is one line of text to a reader, however many pieces built it.
    expect(screen.getByText(/Maya set the venue:/)).toBeInTheDocument();
    expect(screen.getByText('Kome')).toBeInTheDocument();
  });

  test('the accented piece is the value that changed, and it is marked as such', () => {
    // jsdom drops a var() colour off an inline style, so data-accent is the only thing
    // that can prove the venue and not the prefix is the accented piece.
    const { container } = render(
      React.createElement(SystemRow, {
        kind: 'venue_set',
        parts: [{ text: 'Maya set the venue: ' }, { text: 'Kome', accent: true }],
      })
    );
    const accented = container.querySelectorAll('[data-accent="true"]');
    expect(accented).toHaveLength(1);
    expect(accented[0].textContent).toBe('Kome');
  });

  test('a row with nothing in it renders nothing at all', () => {
    /* pieceText keeps any string of length > 0, so a piece of pure whitespace WOULD draw
       an invisible row that still takes vertical space. */
    const { container } = render(
      React.createElement(SystemRow, { kind: 'venue_set', parts: [{ text: '' }] })
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the sentence is assembled on the client, never sent as prose', () => {
  test('the wording lives in ChatDetail, not in anything from the server', () => {
    /* SystemRow's documented contract is that it receives pieces and decides itself which
       piece is accented. */
    expect(chatDetailSrc).toMatch(/set the venue: /);
    expect(chatDetailSrc).toMatch(/\{ text: m\.text, accent: true \}/);
  });

  test('the actor reads as "You" on your own action', () => {
    // mapFlockRow already resolves the sender to 'You' for the viewer's own
    // rows, so the branch reuses that rather than re-deriving it from ids.
    expect(chatDetailSrc).toMatch(/m\.sender === 'You' \? 'You' : m\.sender/);
  });
});
