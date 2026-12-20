/** A band's heading: a section label, 13/600 in the secondary ink. */
export const BAND_HEAD = {
  margin: '0 0 8px',
  fontSize: 'var(--t-label)',
  fontWeight: '600',
  lineHeight: 1.3,
  color: 'var(--text-secondary)',
};

/**
 * A label inside a band, over a group of its cards (Coming up's This week, Later). Quieter than the
 * band's own heading, so the two do not read as headings stacked: --t-meta in the tertiary ink,
 * with a hairline in --nest-edge running on to the edge, 12px under the heading and 20px under the
 * group before.
 */
export const BAND_LABEL = {
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  margin: '0 0 8px',
  fontSize: 'var(--t-meta)',
  fontWeight: '500',
  lineHeight: 1.3,
  color: 'var(--text-tertiary)',
};
/** The hairline after a band label, drawn for the eye only. */
export const BAND_LABEL_RULE = { flex: 1, minWidth: '24px', height: '1px', backgroundColor: 'var(--nest-edge)' };
/** Room above a band label: under the band's heading, then under the group before. */
export const LABEL_GAP_FIRST = '12px';
export const LABEL_GAP = '20px';

/** Under the hero, before Needs you. */
export const HERO_GAP = '20px';
/** After every other band. */
export const BAND_GAP = '32px';
