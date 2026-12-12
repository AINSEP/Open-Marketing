#!/usr/bin/env bash
set -euo pipefail

for attempt in 1 2 3; do
    if timeout --kill-after=10s 120s pnpm exec playwright-core install --with-deps chromium; then
        exit 0
    else
        status=$?
    fi
    echo "Chromium install attempt $attempt of 3 failed (exit $status)." >&2
    if [[ "$attempt" -lt 3 ]]; then
        sleep "$((attempt * 5))"
    fi
done

exit "$status"
