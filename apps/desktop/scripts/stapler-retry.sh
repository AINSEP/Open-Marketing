#!/usr/bin/env bash
# `xcrun stapler <staple|validate> <file>`, retried. Both look the ticket up in Apple's CloudKit, which
# now and then drops a connection mid-request ("The network connection was lost.", NSURLErrorDomain
# Code=-1005). A really missing or invalid ticket fails every try, so five tries cost only time.
set -uo pipefail
action="${1:?usage: stapler-retry.sh <staple|validate> <file>}"; file="${2:?usage: stapler-retry.sh <staple|validate> <file>}"
for attempt in 1 2 3 4 5; do
  /usr/bin/xcrun stapler "$action" "$file" && exit 0
  if [ "$attempt" -lt 5 ]; then
    echo "stapler $action: attempt $attempt failed; retrying in 30s" >&2
    sleep "${STAPLER_RETRY_DELAY:-30}"
  fi
done
echo "stapler $action failed after 5 attempts: $file" >&2
exit 1
