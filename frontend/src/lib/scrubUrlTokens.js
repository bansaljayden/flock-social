// Bearer tokens ride in URLs in a few places.
const COORD = '-?\\d{1,3}(?:\\.\\d+)?';
export const scrubUrlTokens = (v) =>
  (typeof v === 'string'
    ? v
      .replace(/\/([iw])\/[A-Za-z0-9_-]+/g, '/$1/:token')
      .replace(/\/(add|by-code)\/[^/?#\s"']+/gi, '/$1/:code')
      .replace(/(\/claim\/?#)[^\s"']+/gi, '$1:token')
      .replace(/(\/start\/?[?#])[^\s"']+/gi, '$1:plan')
      .replace(/([?#&](?:token|host)=)[^&#\s"']*/gi, '$1redacted')
      .replace(/([?#&](?:lat|lon|lng|latitude|longitude)=)[^&#\s"']*/gi, '$1redacted')
      .replace(
        new RegExp(`([?#&]location=)${COORD}(?:,|%2C)${COORD}`, 'gi'),
        '$1redacted',
      )
      .replace(new RegExp(`(/static/)${COORD}(?:(?:,|%2C)${COORD}){1,3}(?=/)`, 'gi'), '$1redacted')
      .replace(/([?#&]markers=)[^&#\s"']*/gi, '$1redacted')
      .replace(/([?#&]key=)[^&#\s"']*/gi, '$1redacted')
    : v);
