'use strict';
// Does node_modules hold what package-lock.json lists? Reads each package's own package.json,
// because npm's record can be ahead of the disk: `npm audit fix --dry-run` rewrites it.
//   node tools/hooks/installed-vs-lock.js <folder> [<folder> ...]
const fs = require('fs');
const path = require('path');

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
let wrong = 0;

for (const dir of process.argv.slice(2)) {
  const problems = [];
  for (const [key, entry] of Object.entries(read(path.join(dir, 'package-lock.json')).packages)) {
    if (!key || entry.link) continue;
    const file = path.join(dir, key, 'package.json');
    if (!fs.existsSync(file)) {
      // Another system's build of a package, or one nothing here needs.
      if (!entry.optional && !entry.peer) problems.push(`${key} is not installed`);
    } else if (read(file).version !== entry.version) {
      problems.push(`${key} is ${read(file).version}, the lockfile says ${entry.version}`);
    }
  }
  if (problems.length > 0) {
    console.error(`${dir}: ${problems.length} package(s) are not what the lockfile lists. Run npm ci there.`);
    problems.slice(0, 20).forEach((p) => console.error(`  ${p}`));
  }
  wrong += problems.length;
}
process.exit(wrong > 0 ? 1 : 0);
