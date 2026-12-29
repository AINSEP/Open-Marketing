#!/usr/bin/env bash
set -euo pipefail

browser=${1:-chromium}

# APT owns the downloads and can outlive the Playwright timeout. Let APT retry a stalled
# transfer itself, and let the next install attempt wait if APT still holds the lock.
sudo tee /etc/apt/apt.conf.d/80-browser-install >/dev/null <<'APT'
Acquire::http::Timeout "30";
Acquire::https::Timeout "30";
Acquire::Retries "2";
DPkg::Lock::Timeout "300";
APT

for attempt in 1 2 3; do
    if timeout --kill-after=10s 300s pnpm exec playwright-core install --with-deps "$browser"; then
        exit 0
    else
        status=$?
    fi
    echo "$browser install attempt $attempt of 3 failed (exit $status)." >&2
    if [[ "$attempt" -lt 3 ]]; then
        sleep "$((attempt * 5))"
    fi
done

exit "$status"
