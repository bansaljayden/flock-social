// node-postgres sends a query with values as an UNNAMED statement, and Postgres parses
// and plans an unnamed statement from scratch every time.

const nameByText = new Map();
const textByName = new Map();
const retired = new Set();

/** Register `text` as the named statement `name` and hand the text back. */
function prepared(name, text) {
  const known = textByName.get(name);
  if (known === undefined) {
    textByName.set(name, text);
    nameByText.set(text, name);
  } else if (known !== text) {
    throw new Error(`prepared statement "${name}" is already registered with a different text`);
  }
  return text;
}

/** The statement name for `text`, or null when it is not registered or was retired. */
function preparedName(text) {
  if (typeof text !== 'string' || retired.has(text)) return null;
  return nameByText.get(text) || null;
}

/** Stop naming `text` in this process (its result row changed under it). */
function retirePrepared(text) {
  retired.add(text);
}

module.exports = { prepared, preparedName, retirePrepared };
