#!/usr/bin/env bash
# Runs the test suites for whatever this push changes, before it leaves the machine.

set -u

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT" || exit 1

# With nothing to compare against, everything runs.
UPSTREAM="$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null)"
if [ -n "$UPSTREAM" ] && git rev-parse --verify --quiet "$UPSTREAM" >/dev/null; then
  CHANGED="$(git diff --name-only "$UPSTREAM"...HEAD)"
else
  echo "pre-push: no upstream to compare against, running everything"
  # One path per line, because touched() matches from the start of a line.
  CHANGED=$'frontend/\nbackend/\nflock-sensor/'
fi

touched() { echo "$CHANGED" | grep -q "^$1"; }

FAILED=""

# A stale install would pass the tests on packages that do not ship.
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

  # The site builds with CI=true, which turns a lint warning into a failed build.
  echo "pre-push: frontend production build"
  ( cd frontend && CI=true npm run build >/dev/null ) || FAILED="$FAILED frontend-build"
fi

# The backend suite also tests the admin tool and the money summary.
if touched "backend/" || touched "tools/flock-admin/" || touched "frontend/src/lib/moneyHubSummary.js"; then
  # Last and alone: it starts its own PostgreSQL servers and needs the cores.
  echo "pre-push: backend suite (this one is long)"
  # One retry: PostgreSQL can die while the site's test workers are still exiting.
  if ( cd backend && npm test ); then
    :
  else
    echo "pre-push: backend suite failed once. Re-running on a quieter machine"
    echo "pre-push: (a file-level failure with no failing test inside it is contention, not a break)"
    ( cd backend && npm test ) || FAILED="$FAILED backend"
  fi
fi

# Production packages of the backend only.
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
