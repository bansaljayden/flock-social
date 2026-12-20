// Date and time text through cached Intl.DateTimeFormat instances.

const cache = new Map();

const TIME_FIELDS = ['hour', 'minute', 'second', 'dayPeriod', 'fractionalSecondDigits', 'timeStyle'];
const DATE_FIELDS = ['weekday', 'year', 'month', 'day', 'dateStyle'];
const has = (options, fields) => !!options && fields.some((f) => options[f] !== undefined);

const formatter = (locales, options) => {
  const key = JSON.stringify([locales === undefined ? null : locales, options]);
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locales === null ? undefined : locales, options);
    cache.set(key, f);
  }
  return f;
};

const run = (date, locales, options) => {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return 'Invalid Date';
  return formatter(locales, options).format(d);
};

export const localeTime = (date, locales, options) => run(date, locales,
  has(options, TIME_FIELDS) ? options : { ...options, hour: 'numeric', minute: 'numeric', second: 'numeric' });

export const localeDate = (date, locales, options) => run(date, locales,
  has(options, DATE_FIELDS) ? options : { ...options, year: 'numeric', month: 'numeric', day: 'numeric' });

export const localeDateTime = (date, locales, options) => run(date, locales,
  has(options, TIME_FIELDS) || has(options, DATE_FIELDS)
    ? options
    : { ...options, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
