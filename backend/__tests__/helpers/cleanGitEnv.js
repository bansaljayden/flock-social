// A git hook runs with GIT_DIR (and, in a linked worktree, GIT_INDEX_FILE, GIT_COMMON_DIR
// and friends) set for the repository being pushed.

function cleanGitEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^GIT_/i.test(key)) env[key] = value;
  }
  return { ...env, ...extra };
}

module.exports = { cleanGitEnv };
