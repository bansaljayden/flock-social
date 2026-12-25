/** The rating on a map pin is drawn with the icon set's own star. */

const fs = require('fs');
const path = require('path');
const { liftCallback } = require('./helpers/liftSource.cjs');
const { starSvgString } = require('../components/ui/Icons');

const MAP = fs.readFileSync(path.join(__dirname, '..', 'components', 'map', 'MapLibreMapView.js'), 'utf8').replace(/\r\n/g, '\n');

test('the MapLibre marker label draws the system star string', () => {
  const scope = {
    useCallback: (fn) => fn,
    PIN_PX: 48,
    PIN_ACTIVE_PX: 58,
    photoCacheRef: { current: {} },
    photoKey: () => 'photo',
    paintPhoto: () => {},
    buildPinSvg: () => '<svg></svg>',
    buildDiscSvg: () => '<svg></svg>',
    glyphCategoryFor: () => 'Food',
    starSvgString,
    escapeHtml: (text) => String(text),
  };
  const build = new Function(...Object.keys(scope), `${liftCallback(MAP, 'buildMarkerEl')}\nreturn buildMarkerEl;`)(...Object.values(scope));
  const rating = build({ id: 1, name: 'Hoppers', rating: 4.5 }, false).querySelector('.mlb-label-rating');
  const star = document.createElement('span');
  star.innerHTML = starSvgString(12);
  expect(star.querySelector('svg')).not.toBeNull();
  expect(rating.innerHTML).toBe(`${star.innerHTML} 4.5`);
});
