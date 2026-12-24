'use strict';

// Pass require.resolve(name) from the test, before anything loads the real module.
module.exports = (filename, exports) => {
  require.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] };
};
