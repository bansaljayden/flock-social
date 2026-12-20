/**
 * Accessibility sweep — the first pass over the app for screen reader, keyboard, contrast
 * and focus, on the screens people actually use.
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(SRC, p), 'utf8');

const app = read('App.js') + read('screens/ChatDetail.js') + read('screens/DmDetail.js') + read('screens/VenueDashboard.js') + read('screens/AddFriends.js')
  + read('screens/ProfileSettings.js') + read('screens/FlockDetail.js') + read('screens/CreateScreen.js')
  + read('screens/PastFlocksScreen.js') + read('screens/CalendarScreen.js') + read('screens/ChatListScreen.js')
  + read('components/PaymentSheets.js')
  + read('components/SearchResultsOverlay.js')
  + read('components/overlays/VenueDetailSheet.js')
  // APPENDED, like the three above it, because the scans below slice windows that start
  // in App.js.
  + read('components/birdie/BirdiePanel.js')
  // APPENDED, like the four above it, for the same reason.
  + read('components/venue/ConsumerVenueCard.js')
  // APPENDED, like the five above it, for the same reason.
  + read('screens/ExploreScreen.js')
  + read('components/EditProfileForm.js') + read('components/NewDmModal.js') + read('components/VerifyEmailSheet.js');
// Where an assertion is about a CONTROL, it reads whichever of the two now draws that
// control.
const CHAT_MODULE_FILES = [
  'components/chat/MessageList.js', 'components/chat/MessageGroup.js', 'components/chat/MessageRow.js',
  'components/chat/StatusLine.js', 'components/chat/TypingRow.js', 'components/chat/DayDivider.js',
  'components/chat/ChatInputBar.js',
  'components/chat/cards/VenueCardRow.js', 'components/chat/cards/BillCard.js', 'components/chat/cards/PollCard.js',
  'components/chat/cards/LocationCard.js', 'components/chat/cards/WhoIsHereCard.js',
  'components/chat/cards/SystemRow.js', 'components/chat/cards/NudgeRow.js',
  'components/chat/sheets/FlockProfileSheet.js', 'components/chat/sheets/ComposerPlusSheet.js',
  'components/chat/sheets/PinStrip.js', 'components/chat/sheets/PinnedMessageBar.js',
];
const chatModule = CHAT_MODULE_FILES.map(read).join('\n');
const css = read('index.css');
const paywall = read('components/PaywallSheet.js');
const birdieBird = read('components/ui/BirdieBird.js');

// ── Relative luminance / contrast, so the ratios in this file are measured
// rather than remembered. Same formula as WCAG 2.x 1.4.3.
const luminance = (hex) => {
  const c = hex.replace('#', '');
  const channel = (i) => {
    const v = parseInt(c.substr(i, 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
};
const contrast = (fg, bg) => {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

// The surfaces text actually lands on, per theme.
const LIGHT_SURFACES = ['#ffffff', '#f1ede0', '#e8e0d5'];
const DARK_SURFACES = ['#0f172a', '#1e293b', '#1e3a5c'];

describe('the venue search dropdown names its rows', () => {
  it('no row carries the moderation button\'s label', () => {
    // The row is built inside `venueResults.filter(...).slice(0, 4).map(`.
    const rows = app.slice(app.indexOf('venueResults.filter'));
    const row = rows.slice(0, rows.indexOf('key={venue.place_id}') + 400);
    expect(row).not.toMatch(/aria-label="Report"/);
  });

  it('the one real Report button still has its label', () => {
    // Deleting the wrong one would be the obvious way to "fix" this test.
    expect(app).toMatch(/aria-label="Report" className="hit44"[\s\S]{0,160}?setModerationTarget/);
  });
});

describe('the toast is a live region that outlives its message', () => {
  it('the region is a wrapper in the app tree, not the toast node', () => {
    expect(app).toMatch(
      // Called as Toast(), not mounted as <Toast />, since 2026-10-03: it is
      // declared inside the render, so a tag was a new type every render.
      /<div role="status" aria-live=\{toast && toast\.type === 'error' \? 'assertive' : 'polite'\}>\s*(?:\{\/\*[\s\S]*?\*\/\}\s*)?\{Toast\(\)\}\s*<\/div>/
    );
  });

  it('the toast node itself declares no competing region', () => {
    // Two nested live regions announce twice. The node is created and
    // destroyed with its text, which is exactly what must not be the region.
    const toast = app.slice(app.indexOf('const Toast = () => toast && ('));
    const openingTag = toast.slice(0, toast.indexOf('willChange'));
    expect(openingTag).not.toMatch(/role=/);
    expect(openingTag).not.toMatch(/aria-live=/);
  });

  it('an error toast still has a real exit', () => {
    // Errors have no timer: Dismiss ends one, and so does the next tap.
    expect(app).toMatch(/aria-label="Dismiss"[\s\S]{0,200}?onClick=\{closeToast\}/);
  });
});

describe('the keyboard focus ring is visible in both themes', () => {
  it('the ring is a token, not a literal', () => {
    expect(css).toMatch(/:focus-visible \{\s*outline: 2px solid var\(--focus-ring\);/);
  });

  it('both themes define --focus-ring', () => {
    const light = css.match(/--focus-ring: rgba\((\d+),(\d+),(\d+),[\d.]+\);/g) || [];
    expect(light.length).toBe(2); // :root and [data-theme="dark"]
  });

  it('each theme\'s ring clears 3:1 on every surface it is drawn on', () => {
    // WCAG 1.4.11: a focus indicator is non-text contrast.
    const lightRing = '#2d5a87';
    const darkRing = '#f1ede0';
    expect(css).toContain('--focus-ring: rgba(45,90,135,0.9)');   // #2d5a87
    expect(css).toContain('--focus-ring: rgba(241,237,224,0.9)'); // #f1ede0
    LIGHT_SURFACES.forEach((bg) => {
      expect(contrast(lightRing, bg)).toBeGreaterThanOrEqual(3);
    });
    DARK_SURFACES.forEach((bg) => {
      expect(contrast(darkRing, bg)).toBeGreaterThanOrEqual(3);
    });
  });
});

describe('accent hues used as text clear the text floor', () => {
  const LIGHT_TEXT = { redText: '#b91c1c', amberText: '#92400e', foodText: '#9a3412' };
  const DARK_TEXT = { redText: '#fca5a5', amberText: '#fbbf24', foodText: '#fb923c' };

  it('the light palette defines the text variants', () => {
    Object.entries(LIGHT_TEXT).forEach(([key, hex]) => {
      expect(app).toMatch(new RegExp(`${key}: '${hex}'`));
    });
  });

  it('the dark palette defines them too', () => {
    Object.entries(DARK_TEXT).forEach(([key, hex]) => {
      expect(app).toMatch(new RegExp(`${key}: '${hex}'`));
    });
  });

  it('every text variant clears 4.5:1 on every surface of its theme', () => {
    Object.values(LIGHT_TEXT).forEach((hex) => {
      LIGHT_SURFACES.forEach((bg) => expect(contrast(hex, bg)).toBeGreaterThanOrEqual(4.5));
    });
    Object.values(DARK_TEXT).forEach((hex) => {
      DARK_SURFACES.forEach((bg) => expect(contrast(hex, bg)).toBeGreaterThanOrEqual(4.5));
    });
  });

  it('the saturated hues they replaced would have failed, which is why they exist', () => {
    // Guards against someone "simplifying" the palette back to one key.
    expect(contrast('#EF4444', '#ffffff')).toBeLessThan(4.5);
    expect(contrast('#F59E0B', '#ffffff')).toBeLessThan(4.5);
    expect(contrast('#F97316', '#ffffff')).toBeLessThan(4.5);
  });

  it('no bare accent hue is used as a text colour any more', () => {
    // `color: colors.red` survives ONLY inside the { color, ink } objects,
    // where it paints a dot and `ink` paints the word beside it.
    ['red', 'amber', 'food'].forEach((key) => {
      const uses = app.match(new RegExp(`(?<![A-Za-z])color: colors\\.${key}(?![A-Za-z])`, 'g')) || [];
      const paired = app.match(new RegExp(`color: colors\\.${key}, ink: colors\\.${key}Text`, 'g')) || [];
      expect(uses.length).toBe(paired.length);
    });
  });

  it('the noise readouts paint the dot and the word separately', () => {
    expect(app).toMatch(/color: noiseLabel\.ink/);
    expect(app).toMatch(/backgroundColor: noiseLabel\.color/);
  });
});

describe('form controls have a real accessible name', () => {
  // These three had a visible label with no htmlFor, no id, no aria-label and
  // no placeholder, so each announced as an unnamed "edit text".
  const PAIRS = [
    ['profile-name-input', 'Display name *'],
    ['profile-email-input', 'Email *'],
    ['contact-relationship', 'Relationship (optional)'],
    ['venue-info-name', 'Venue Name'],
    ['venue-info-address', 'Address'],
    ['venue-info-phone', 'Phone'],
    ['promo-time-slot', 'Time Slot'],
    ['promo-days-active', 'Days Active'],
  ];

  PAIRS.forEach(([id, text]) => {
    it(`"${text}" is wired to its control by htmlFor/id`, () => {
      expect(app).toMatch(new RegExp(`htmlFor="${id}"[^>]*>${text.replace(/[*()]/g, '\\$&')}</label>`));
      expect(app).toMatch(new RegExp(`id="${id}"`));
    });
  });

  it('the flock name field is named by its visible label, not over it', () => {
    // It carried BOTH <label>What's the plan?</label> and aria-label="Flock name".
    expect(app).toMatch(/htmlFor="flock-name-input"/);
    expect(app).not.toMatch(/<SearchInputLocal aria-label="Flock name"/);
    // The error wiring it already had must survive.
    expect(app).toMatch(/aria-invalid=\{flockNameError \? 'true' : undefined\}/);
    expect(app).toMatch(/aria-describedby=\{flockNameError \? 'flock-name-error' : undefined\}/);
  });

  it('repeated hours rows do not all announce the same word', () => {
    ['Days for hours row', 'Opening time for hours row', 'Closing time for hours row', 'Delete hours row']
      .forEach((label) => expect(app).toContain(`${label} \${index + 1}`));
  });
});

describe('icon-only controls on the hot paths are named', () => {
  // A sample across the screens a user cannot avoid: flock chat, DM, Birdie,
  // Discover, the calendar and the profile.
  const HANDLERS = [
    ['setShowNewDmModal(true)', 'New message'],
    ['handleAcceptFlockInvite(f.id)', 'Accept invite'],
    ['handleDeclineFlockInvite(f.id)', 'Decline invite'],
    ['onClick={sendAiMessage}', 'Send'],
    ['setShowFlockMenu(!showFlockMenu)', 'More options'],
    ['setShowPicModal(true)', 'Change your profile photo'],
    ['setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1))', 'Previous month'],
    ['setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1))', 'Next month'],
  ];

  HANDLERS.forEach(([handler, label]) => {
    it(`the control that runs ${handler.slice(0, 34)} announces "${label}"`, () => {
      const at = app.indexOf(handler);
      expect(at).toBeGreaterThan(-1);
      // Walk back to the opening <button and confirm the label rides on it.
      const opening = app.lastIndexOf('<button', at);
      expect(app.slice(opening, at)).toContain(`aria-label="${label}"`);
    });
  });

  it('the chat composer names its send control and both photo doors', () => {
    [
      'aria-label="Send message"',
      'aria-label="More to send"',
      'aria-label="Take a photo"',
      'aria-label="Choose a photo from your library"',
      'aria-label="Remove photo"',
    ].forEach((label) => expect(chatModule).toContain(label));
  });

  // The cases above are a hand-written list, and a hand-written list is exactly as good
  // as whoever last edited it.
  const iconScanSource = `${app}\n${chatModule}`;
  const iconOnlyButtons = (() => {
    const BACKSLASH = String.fromCharCode(92);
    // Find the '>' that closes an opening <button tag, skipping any '>' that is inside a
    // JSX expression (`(e) => ...`) or a string, and any comment inside an expression.
    const openTagEnd = (s, i) => {
      let depth = 0;
      for (let j = i + '<button'.length; j < s.length; j += 1) {
        const c = s[j];
        if (depth > 0 && c === '/' && s[j + 1] === '/') {
          const eol = s.indexOf('\n', j);
          if (eol === -1) return -1;
          j = eol;
          continue;
        }
        if (depth > 0 && c === '/' && s[j + 1] === '*') {
          const close = s.indexOf('*/', j + 2);
          if (close === -1) return -1;
          j = close + 1;
          continue;
        }
        if (c === '{') { depth += 1; continue; }
        if (c === '}') { depth -= 1; continue; }
        if (c === "'" || c === '"' || c === '`') {
          const quote = c;
          j += 1;
          while (j < s.length) {
            if (s[j] === BACKSLASH) { j += 2; continue; }
            if (s[j] === quote) break;
            j += 1;
          }
          continue;
        }
        if (c === '>' && depth === 0) return j;
      }
      return -1;
    };
    const found = [];
    let i = 0;
    while ((i = iconScanSource.indexOf('<button', i)) !== -1) {
      const end = openTagEnd(iconScanSource, i);
      if (end === -1) { i += '<button'.length; break; }
      const attrs = iconScanSource.slice(i, end);
      const close = iconScanSource.indexOf('</button>', end);
      const inner = close === -1 ? '' : iconScanSource.slice(end + 1, close);
      const line = iconScanSource.slice(0, i).split('\n').length;
      i = end + 1;
      // One Icons.* call, alone, allowing one level of nested parens for
      // arguments like `colors.navy` or a ternary.
      if (!/^\s*\{Icons\.\w+\((?:[^()]|\([^()]*\))*\)\}\s*$/.test(inner)) continue;
      found.push({ line, attrs: attrs.replace(/\s+/g, ' ') });
    }
    return found;
  })();

  it('the scan finds the icon-only buttons rather than an empty set', () => {
    // Without this, every assertion below passes on a scan that matched nothing, which is
    // how a sweep survives the code moving out from under it.
    expect(iconOnlyButtons.length).toBeGreaterThanOrEqual(78);
  });

  it('every button whose only child is an icon carries a name', () => {
    const unnamed = iconOnlyButtons
      .filter((b) => !/aria-label|aria-labelledby/.test(b.attrs))
      .map((b) => `line ${b.line}: ${b.attrs.slice(0, 140)}`);
    expect(unnamed).toEqual([]);
  });

  it('the "Features" toggle that is left keeps a name when it collapses to an X', () => {
    // It renders the word "Features" when closed and a bare Icons.x when open, so the
    // name vanished exactly when the control mattered.
    ['discoverNavOpen'].forEach((state) => {
      expect(app).toContain(`aria-label="Events and friends" aria-expanded={${state}}`);
    });
    // And neither chat grew one back.
    expect(app).not.toContain('aria-label="Features" aria-expanded={chatNavOpen}');
    expect(app).not.toContain('aria-label="Features" aria-expanded={dmNavOpen}');
  });

  it('state toggles say which state they are in', () => {
    expect(app).toMatch(/aria-label=\{isPinned \? 'Unpin' : 'Pin'\} aria-pressed=\{isPinned\}/);
    // A pressed state is the wrong announcement for a control that is not there.
    expect(chatModule).toContain("label: 'Share location'");
    expect(app).toMatch(/sharingLocation=\{sharingLocationForFlock === flock\.id\}/);
    expect(app).toMatch(/onShareLocation=\{sharingLocationForFlock === flock\.id \? undefined :/);
  });

  it('the reaction pills in a message row announce their own pressed state', () => {
    expect(chatModule).toMatch(/aria-pressed=\{canTellMine \? mine : undefined\}/);
  });

  it('emoji reaction buttons do not rely on the glyph as their name', () => {
    // A lone emoji is announced inconsistently and sometimes not at all.
    expect(app).toContain('aria-label={`React with ${r}`}');
    expect(app).toContain('aria-label={`React with ${emoji}`}');
  });

  it('labels copy-pasted from other controls are gone', () => {
    // The cash pool stepper wore the map zoom buttons' labels, and the venue detail CTA
    // said "Back" while printing "Add to Flock".
    expect(app).not.toMatch(/aria-label="Zoom out" className="hit44 glass-btn/);
    expect(app).not.toMatch(/aria-label="Back" onClick=\{\(e\) => \{ confirmClick\(e\);/);
  });

  it('"Close" is not used for controls that clear or remove', () => {
    expect(app).not.toMatch(/aria-label="Close"[^>]*setDmChatSearch\(''\)/);
    expect(app).not.toMatch(/aria-label="Close"[^>]*setFlockFriends\(prev/);
    expect(app).toMatch(/aria-label=\{`Remove \$\{f\.name\}`\}/);
  });
});

describe('controls that open the paywall are reachable by keyboard', () => {
  it('the forecast teasers are buttons, not clickable spans', () => {
    const spans = app.match(/<span onClick=\{\(e\) => \{ e\.stopPropagation\(\); if \(!venueOwnerView\) setPaywallTrigger/g) || [];
    expect(spans.length).toBe(0);
    const buttons = app.match(/<button type="button" onClick=\{\(e\) => \{ e\.stopPropagation\(\); if \(!venueOwnerView\) setPaywallTrigger/g) || [];
    // Three blurred teasers plus the locked hour-by-hour row.
    expect(buttons.length).toBe(4);
  });
});

describe('PaywallSheet can be left without a pointer', () => {
  it('announces itself as a modal dialog', () => {
    expect(paywall).toMatch(/role="dialog"/);
    expect(paywall).toMatch(/aria-modal="true"/);
    expect(paywall).toMatch(/aria-label="Flock Pro"/);
  });

  it('Escape closes it, but never mid-purchase', () => {
    expect(paywall).toMatch(/if \(e\.key !== 'Escape'\) return;/);
    expect(paywall).toMatch(/e\.stopImmediatePropagation\(\);/);
    expect(paywall).toMatch(/if \(!busy && !restoring\) onClose\?\.\(\);/);
  });

  it('focus moves into the sheet when it opens', () => {
    expect(paywall).toMatch(/sheetRef\.current\?\.querySelector\('button'\)/);
    expect(paywall).toMatch(/ref=\{sheetRef\}/);
  });

  it('has a real close control, not just a backdrop and a drag handle', () => {
    expect(paywall).toMatch(/aria-label="Close"/);
    expect(paywall).toMatch(/<div aria-hidden="true" className="sheet-grab" \{\.\.\.grabProps\} style=\{\{ padding: '10px 0' \}\}>\s*<div style=\{\{ width: '38px', height: '4px'/);
  });
});

describe('states that arrive on their own announce themselves', () => {
  it('BirdNote takes an opt-in role so error states can be regions', () => {
    expect(birdieBird).toMatch(/^\s*role,$/m);
    expect((birdieBird.match(/<div role=\{role\}/g) || []).length).toBe(2);
  });

  it('the three BirdNote error states use it', () => {
    ['pastFlocksError', 'flockInviteFriendsError', 'blockedError'].forEach((state) => {
      expect(app).toMatch(new RegExp(`role="alert"\\s*\\n\\s*title=\\{${state}\\}`));
    });
  });

  it('a chat send that times out is announced, not just drawn', () => {
    // The failure lands eight seconds later with no keypress behind it.
    const wraps = chatModule.match(/role="alert"\s*\n\s*style=\{\{/g) || [];
    expect(wraps.length).toBe(1);
    // Still on the wrapper, never on Retry or Remove: a button that claims
    // the alert role stops announcing as a button.
    expect(chatModule).toMatch(/role="alert"[\s\S]{0,900}?Didn&apos;t send/);
    expect(chatModule).not.toMatch(/<button[^>]*role="alert"/);
    expect(app).toMatch(/status="failed"[\s\S]{0,300}?retryFailedDm/);
    expect(app).toMatch(/status="failed"[\s\S]{0,300}?retryFailedMessage/);
  });

  it('a saved profile says so', () => {
    // Drawn through withSupportAddress, so the address in it is a mail link.
    expect(app).toMatch(/<div role="status"[^>]*>\s*\{withSupportAddress\(editSuccess\)\}/);
  });
});

/* Everything above this line is about what a control is CALLED. */

const parser = require('@babel/parser');

/** The same source, with every comment blanked out. */
const stripComments = (src) => {
  const ast = parser.parse(src, { sourceType: 'module', plugins: ['jsx'], errorRecovery: true });
  const chars = src.split('');
  (ast.comments || []).forEach((c) => {
    for (let i = c.start; i < c.end; i += 1) chars[i] = ' ';
  });
  return chars.join('');
};

const APP_FILES = [
  'App.js', 'screens/ChatDetail.js', 'screens/DmDetail.js', 'screens/VenueDashboard.js', 'screens/AddFriends.js',
  'screens/ProfileSettings.js', 'screens/FlockDetail.js', 'screens/CreateScreen.js',
  'screens/PastFlocksScreen.js', 'screens/CalendarScreen.js', 'screens/ChatListScreen.js',
  'components/EditProfileForm.js', 'components/NewDmModal.js', 'components/VerifyEmailSheet.js',
  'components/overlays/AttendanceModal.js',
  'components/EventDetailOverlay.js',
  // And both pay sheets, lazily fetched since the same day.
  'components/PaymentSheets.js',
  // And the full-screen results list, lazily fetched since the same day.
  'components/SearchResultsOverlay.js',
  // And the venue detail sheet, lazily fetched since the same day.
  'components/overlays/VenueDetailSheet.js',
  // And Birdie's panel, lazily fetched since the same day.
  'components/birdie/BirdiePanel.js',
  // And the card a map pin opens, lazily fetched since the same day.
  'components/venue/ConsumerVenueCard.js',
  // And the Discover screen, lazily fetched since the same day.
  'screens/ExploreScreen.js',
];
const code = APP_FILES.map((f) => stripComments(read(f))).join('\n');

/** The `style={{ ... }}` object an offset sits inside. */
const styleAround = (s, i) => {
  const start = s.lastIndexOf('style={{', i);
  if (start === -1) return null;
  const end = s.indexOf('}}', i);
  if (end === -1) return null;
  return s.slice(start, end + 2);
};

describe('a container that hides its contents hides them from the keyboard too', () => {
  // Every style that clips its children and fades them out: the three header navs.
  const collapsers = (() => {
    const found = [];
    const re = /overflow: 'hidden'[^\n]*?opacity: (\w+) \? 1 : 0/g;
    let m;
    while ((m = re.exec(code)) !== null) {
      const style = styleAround(code, m.index);
      if (!style) continue;
      found.push({ state: m[1], style });
    }
    return found;
  })();

  it('the scan finds the collapsing containers rather than an empty set', () => {
    // One, and it is named: discoverNavOpen.
    expect(collapsers.length).toBeGreaterThanOrEqual(1);
    expect(collapsers.map((c) => c.state).sort()).toEqual(['discoverNavOpen']);
  });

  it('the typing strip is unmounted rather than faded, on both threads', () => {
    const typingRow = stripComments(read('components/chat/TypingRow.js'));
    // Nothing to hide: no pill exists until somebody is present or typing.
    expect(typingRow).toMatch(/\{shown\.length > 0 && \(/);
    expect(typingRow).not.toMatch(/opacity: \w+ \? 1 : 0/);
    expect(typingRow).toMatch(/<div className="chat-sr-only" aria-live="polite">\{spoken\}<\/div>/);
    // And neither screen kept its own faded slot behind.
    expect(code).not.toMatch(/opacity: (dmIsTyping|isTyping) \? 1 : 0/);
  });

  it('each one toggles visibility on the same state it fades on', () => {
    const missing = collapsers
      .filter((c) => !c.style.includes(`visibility: ${c.state} ? undefined : 'hidden'`))
      .map((c) => `${c.state}: ${c.style.replace(/\s+/g, ' ').slice(0, 150)}`);
    expect(missing).toEqual([]);
  });

  it('the collapse still animates, so the fix did not just delete the transition', () => {
    // A `visibility` change is not animatable, so it is delayed out and
    // instant in. Without the delay the group vanishes before it has slid.
    collapsers.forEach((c) => {
      expect(c.style).toMatch(
        new RegExp(`visibility 0s linear \\$\\{${c.state} \\? '0s' : '[0-9.]+s'\\}`),
      );
    });
  });

  it('the open state is `undefined` everywhere but the one place it cannot be', () => {
    // `visibility` inherits and an explicit open state on a child overrides a hidden
    // ancestor.
    const explicit = code.match(/visibility: \w+ \? 'visible'/g) || [];
    expect(explicit).toEqual(["visibility: isExploreVisible ? 'visible'"]);
  });
});

describe('the parked events panel is hidden, not merely un-clickable', () => {
  it('the closed panel leaves the tab order', () => {
    const at = code.indexOf('zIndex: showEventsView ? 45 : -1');
    expect(at).toBeGreaterThan(-1);
    const style = styleAround(code, at);
    expect(style).toContain("pointerEvents: showEventsView ? 'auto' : 'none'");
    expect(style).toContain("visibility: showEventsView ? undefined : 'hidden'");
  });

  it('and focus cannot slide the whole screen over to it', () => {
    expect(styleAround(code, code.indexOf('zIndex: showEventsView ? 45 : -1'))).toContain("overflow: 'hidden'");
  });

  it('can still be left with a key while the panel is open', () => {
    // Conditional on purpose: the wrapper is mounted for the whole session,
    // so an unconditional marker would grab focus at app start.
    expect(code).toContain('{showEventsView && <DialogBehavior modal={false}');
  });
});

describe('every overlay that covers the app manages focus', () => {
  // A full-bleed positioned container at a stacking level that puts it over the product,
  // holding something focusable.
  const OFFLINE_GATE = "zIndex: 99999, backgroundColor: '#16283d'";
  const overlays = (() => {
    const re = /style=\{\{ ?position: '(?:fixed|absolute)',[^\n]*?(?:inset: 0|top: 0, left: 0, right: 0, bottom: 0)[^\n]*/g;
    const found = [];
    let m;
    while ((m = re.exec(code)) !== null) {
      const head = m[0];
      const zi = /zIndex: ([^,}]+)/.exec(head);
      const ziText = zi ? zi[1].trim() : '';
      const ziNum = Number(ziText);
      // A stateful z-index is an overlay that opens and closes. A literal one
      // below 40 is paint: a gradient scrim, a photo wash, a focus ring.
      if (!(ziText.includes('?') || (Number.isFinite(ziNum) && ziNum >= 40))) continue;
      // A childless <div ... /> is a dismiss scrim. It has an onClick and
      // nothing to focus, and wrapping it in a dialog would be wrong.
      const tail = code.slice(m.index + head.length - 20, m.index + head.length + 8);
      if (/\}\}\s*\/>/.test(tail)) continue;
      const body = code.slice(m.index, m.index + 3200);
      if (!/<button|<input|<textarea|<a href|<SearchInputLocal/.test(body)) continue;
      found.push({
        head: head.replace(/\s+/g, ' ').slice(0, 130),
        hasDialog: /<DialogBehavior/.test(code.slice(Math.max(0, m.index - 400), m.index + 3200)),
        isOfflineGate: head.includes(OFFLINE_GATE),
      });
    }
    return found;
  })();

  it('the scan finds the overlays rather than an empty set', () => {
    // The number moves; the floor is here so a refactor of how overlays are declared
    // shows up as a failure rather than as a silently empty scan.
    expect(overlays.length).toBeGreaterThanOrEqual(30);
  });

  it('each one carries a DialogBehavior, or is the offline gate', () => {
    const missing = overlays.filter((o) => !o.hasDialog && !o.isOfflineGate).map((o) => o.head);
    expect(missing).toEqual([]);
  });

  it('the offline gate really is in the set, so the exception is not a dead branch', () => {
    expect(overlays.filter((o) => o.isOfflineGate).length).toBe(1);
  });

  it('the six added in this pass are named, so a revert is loud', () => {
    [
      'onClose={closeVenueDetail}',                        // the venue detail card
      'onClose={() => setEventDetail(null)}',              // the event detail screen
      "label={editingContact ? 'Edit contact' : 'Add trusted contact'}",
      'label="Crop photo"',
      /* A row inside the composer is not an overlay and has nothing to trap focus for, so
         it is correctly absent from this list rather than renamed into it. */
      'label="Share this venue"',
      'modal={false} onClose={() => setShowSearchResults(false)}',
    ].forEach((anchor) => expect(code).toContain(anchor));
  });
});

describe('DialogBehavior hands focus back to something that can take it', () => {
  const dialog = code.slice(
    code.indexOf('const FOCUSABLE_SELECTOR'),
    code.indexOf('SOS LOCATION TIMING'),
  );

  it('the slice under test is the helper and not an empty string', () => {
    expect(dialog.length).toBeGreaterThan(2000);
    expect(dialog).toContain('const DialogBehavior = ');
  });

  it('focusability is judged on computed visibility, not on the box', () => {
    // An element under a hidden ancestor keeps its width, its height and its client
    // rects.
    expect(dialog).toMatch(/const isFocusable = /);
    expect(dialog).toMatch(/cs\.visibility === 'hidden'/);
    expect(dialog).toMatch(/cs\.display === 'none'/);
  });

  it('the Tab trap uses the same test as the focus restore', () => {
    // Two different answers to "can this take focus" is how a trap ends up
    // cycling onto a control nobody can reach.
    expect(dialog).toMatch(/\.filter\(\(el\) => isFocusable\(el\) \|\| el === document\.activeElement\)/);
  });

  it('a restore onto the document body is refused rather than counted as success', () => {
    expect(dialog).toMatch(/if \(!restoreTo \|\| restoreTo === document\.body\) return;/);
  });

  it('when the opener has hidden itself, focus goes to what replaced it', () => {
    // "Vote on a venue" collapses the header nav on its way to opening the sheet, so by
    // the time the sheet closes the opener is inside a hidden group.
    expect(dialog).toMatch(/let hop = restoreTo\.parentElement;/);
    // `takes` is isFocusable, minus a text field on a touch screen (a field
    // there raises the keyboard; sheetCloseNoKeyboard.test.js).
    expect(dialog).toMatch(/const takes = \(el\) => isFocusable\(el\) && !\(noKeyboard && isTextEntryField\(el\)\);/);
    expect(dialog).toMatch(/const near = Array\.from\(hop\.querySelectorAll\(FOCUSABLE_SELECTOR\)\)\.find\(takes\);/);
  });

  it('the element that last held focus is remembered before the browser drops it', () => {
    expect(code).toMatch(/let lastFocusedElement = null;/);
    expect(code).toMatch(/document\.addEventListener\('focusin'/);
    expect(dialog).toMatch(/lastFocusedElement && !node\.contains\(lastFocusedElement\)/);
  });

  it('the cleanup still calls it, so the helper is not orphaned', () => {
    expect(dialog).toMatch(/restoreFocusTo\(restoreTo\);/);
  });
});

describe('reduce motion reaches the animations CSS cannot see', () => {
  it('the CSS half is still there', () => {
    // Collapses every CSS animation and transition in the app. It is the half
    // that has been right all along, and it reaches none of framer-motion.
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{/);
    expect(css).toMatch(/animation-duration: 0\.001ms !important;/);
    expect(css).toMatch(/transition-duration: 0\.01ms !important;/);
  });

  it('framer-motion is told to follow the OS setting', () => {
    // framer-motion writes inline styles frame by frame from JavaScript, so no CSS
    // animation and no CSS transition exists for the media query above to shorten.
    expect(code).toMatch(/import \{ MotionConfig, LazyMotion \} from 'framer-motion';/);
    expect(code).toMatch(/import \{ AnimatePresence \} from 'framer-motion';/);
    expect(code).toMatch(/import \{ m \} from 'framer-motion';/);
    expect(code).toMatch(/<MotionConfig reducedMotion="user">/);
  });

  it('the m component is loaded through LazyMotion with only domAnimation', () => {
    // The full `motion` component bundles drag, pan, layout and every gesture into the
    // boot chunk.
    expect(code).toMatch(/<LazyMotion features=\{loadMotionFeatures\} strict>/);
    expect(code).toMatch(/const loadMotionFeatures = \(\) => import\('framer-motion'\)\.then\(\(mod\) => mod\.domAnimation\);/);
    expect(code).not.toMatch(/import \{[^}]*\bmotion\b[^}]*\} from 'framer-motion'/);
  });

  it('MotionConfig wraps the whole app rather than one screen', () => {
    // A provider below the root reaches only what is under it, and motion
    // components are added in this file all the time.
    const providers = code.slice(code.indexOf('const FlockAppWithProviders'));
    const block = providers.slice(0, providers.indexOf('export default'));
    expect(block).toMatch(/<MotionConfig reducedMotion="user">[\s\S]*<FlockApp \/>[\s\S]*<\/MotionConfig>/);
  });

  it('MotionConfig is set to "user", not "always" or "never"', () => {
    // "always" would strip motion from people who never asked, and "never"
    // is the bug. There must be exactly one declaration and it follows the OS.
    const all = code.match(/reducedMotion="\w+"/g) || [];
    expect(all).toEqual(['reducedMotion="user"']);
  });
});
