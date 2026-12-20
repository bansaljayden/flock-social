#!/usr/bin/env bash
#
# The test suites, run before a push leaves this machine and scoped to what changed. Actions minutes
# are billed on this deployment source, so the workflow's push triggers are off and this is the
# gate. It cannot see what only another Node version shows.
# Skip deliberately with `git push --no-verify`.

set -u

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT" || exit 1

# What this push actually carries. With no upstream to compare against (a fresh
# clone, a new branch) everything runs, because "cannot tell" must not read as
# "nothing changed".
UPSTREAM="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)"
if [ -n "$UPSTREAM" ] && git rev-parse --verify --quiet "$UPSTREAM" >/dev/null; then
  CHANGED="$(git diff --name-only "$UPSTREAM"...HEAD)"
else
  echo "pre-push: no upstream to compare against, running everything"
  # One per line. `touched()` greps with a start-of-line anchor, so a single
  # space-separated line matched ^frontend/ and nothing else: the fallback that
  # exists to run EVERYTHING ran the frontend suite alone and printed a pass.
  # That is the worst possible place for it, because the case it fires on is
  # the first push of a new branch, and this hook is now the only gate there is.
  CHANGED=$'frontend/\nbackend/\nflock-sensor/'
fi

touched() { echo "$CHANGED" | grep -q "^$1"; }

FAILED=""

# The suites test what is installed, so a stale install would pass them on packages that do not ship.
for part in backend frontend; do
  if touched "$part/"; then
    node tools/hooks/installed-vs-lock.js "$part" || { echo "pre-push: REFUSED."; exit 1; }
  fi
done

if touched "flock-sensor/"; then
  echo "pre-push: sensor suite"
  ( cd flock-sensor && python -m unittest -q test_main.py ) || FAILED="$FAILED sensor"
fi

if touched "frontend/"; then
  echo "pre-push: frontend suite"
  ( cd frontend && CI=true npx react-scripts test --watchAll=false ) || FAILED="$FAILED frontend"

  # The build is a separate gate from the tests, and it has caught things the
  # tests cannot: Vercel builds with CI=true, which turns an eslint warning
  # into a failure, and `import/first` and `no-undef` are not gates Jest runs.
  # A build that fails leaves the previous deployment live and says nothing, so
  # the live site silently keeps the old bundle. That happened for seven
  # commits on 2026-09-05. It runs `npm run build`, not react-scripts directly,
  # so it builds through frontend/scripts/build.js as the shipped builds do.
  echo "pre-push: frontend production build"
  ( cd frontend && CI=true npm run build >/dev/null ) || FAILED="$FAILED frontend-build"
fi

# tools/flock-admin/admin.mjs is tested by the backend suite
# (__tests__/flockAdminCli.test.js), and it prints the money hub through
# frontend/src/lib/moneyHubSummary.js, so a change to either runs it too.
if touched "backend/" || touched "tools/flock-admin/" || touched "frontend/src/lib/moneyHubSummary.js"; then
  # Runs alone on purpose: the suite starts embedded PostgreSQL instances and
  # contends with itself when anything else is using the machine's cores, which
  # shows up as a file-level failure with no failing test inside it.
  echo "pre-push: backend suite (this one is long)"
  # Run it, and if it fails run it once more: the suite starts embedded PostgreSQL, which can die
  # while the frontend workers are still exiting. A real failure still fails, it just costs twice.
  if ( cd backend && npm test ); then
    :
  else
    echo "pre-push: backend suite failed once. Re-running on a quieter machine"
    echo "pre-push: (a file-level failure with no failing test inside it is contention, not a break)"
    ( cd backend && npm test ) || FAILED="$FAILED backend"
  fi
fi

# Dependency scan. Backend only: the frontend's advisories come through react-scripts, are dev-only
# and have no fix short of leaving it. --omit=dev, because a production advisory is the one that
# ships.
if touched "backend/"; then
  echo "pre-push: backend dependency audit"
  ( cd backend && npm audit --omit=dev --audit-level=high ) || FAILED="$FAILED backend-audit"
fi

if [ -n "$FAILED" ]; then
  echo ""
  echo "pre-push: REFUSED. Failing:$FAILED"
  echo "pre-push: fix it, or push with --no-verify if you know why it is failing."
  exit 1
fi

if [ -z "$CHANGED" ]; then
  echo "pre-push: nothing under frontend, backend or flock-sensor changed"
fi
exit 0
