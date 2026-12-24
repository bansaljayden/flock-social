'use strict';

// Puts `exports` in the require cache under a resolved path, for the modules that load after.
function stubModule(file, exports) {
  require.cache[file] = { id: file, filename: file, loaded: true, children: [], paths: [], exports };
}

module.exports = { stubModule };
