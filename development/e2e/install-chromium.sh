#!/usr/bin/env bash
set -euo pipefail

# The time limit cannot stop the root apt-get that a cut-off attempt leaves downloading, and that one holds
# the dpkg lock. A retry waits for it to finish instead of failing at once.
echo 'DPkg::Lock::Timeout "300";' | sudo tee /etc/apt/apt.conf.d/80-wait-for-lock >/dev/null

for attempt in 1 2 3; do
    if timeout --kill-after=10s 300s pnpm exec playwright-core install --with-deps chromium; then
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
