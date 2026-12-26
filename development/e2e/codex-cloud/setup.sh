#!/usr/bin/env bash

# Run from the checkout root. Source this file to keep the exported tool paths.
om_e2e_cloud_setup() (
  set -euo pipefail
  cd "$(git rev-parse --show-toplevel)"
  om_e2e_tools="$PWD/test-results/e2e-cloud"
  mkdir -p "$om_e2e_tools/bin"
  export PATH="$om_e2e_tools/bin:$om_e2e_tools/node_modules/.bin:$om_e2e_tools/corepack/node_modules/.bin:$PATH"

  if [[ "$(node --version 2>/dev/null)" != v24.2.0 ]]; then
    npm install --global=false --prefix "$om_e2e_tools" --no-save --no-audit --no-fund node@24.2.0 corepack@0.34.0
    hash -r
  elif ! command -v corepack >/dev/null; then
    # Reuse the working Node and install only the missing package manager shim.
    mkdir -p "$om_e2e_tools/corepack"
    npm install --global=false --prefix "$om_e2e_tools/corepack" --no-save --no-audit --no-fund corepack@0.34.0
    hash -r
  fi
  [[ "$(node --version)" == v24.2.0 ]]
  corepack enable --install-directory "$om_e2e_tools/bin" pnpm
  [[ "$(corepack pnpm --version)" == 10.24.0 ]]
  corepack pnpm install --frozen-lockfile

  om_e2e_chromium="$(om_e2e_find_chromium)"
  if [[ -z "$om_e2e_chromium" ]]; then
    if om_e2e_apt update && om_e2e_apt install -y chromium; then
      om_e2e_chromium="$(om_e2e_find_chromium)"
    fi
  fi
  if [[ -z "$om_e2e_chromium" ]]; then
    echo 'Provide system Chromium in the Codex Cloud image or set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH.' >&2
    exit 1
  fi
  if [[ "${OM_E2E_HEADED:-0}" == 1 ]] && ! command -v xvfb-run >/dev/null; then
    om_e2e_apt update
    om_e2e_apt install -y xvfb xauth
  fi
  om_e2e_profile="$(mktemp -d "$om_e2e_tools/chromium.XXXXXXXX")"
  trap 'rm -rf -- "$om_e2e_profile"' EXIT
  timeout 30s "$om_e2e_chromium" --headless --no-sandbox --disable-dev-shm-usage \
    --user-data-dir="$om_e2e_profile" --dump-dom about:blank >/dev/null

  # Chart bundles are in the checkout. Build the web runtime and its local plugins.
  om_e2e_revision="$(git rev-parse HEAD)"
  if [[ "$(cat "$om_e2e_tools/built-revision" 2>/dev/null || true)" != "$om_e2e_revision" ]] ||
    [[ ! -f apps/studio/dist/index.html || ! -f apps/server/dist/composition/index.js || ! -f apps/agent/dist/composition/serve.js ]]; then
    corepack pnpm --filter @open-marketing/server... --filter @open-marketing/agent... --filter @open-marketing/studio... build
    corepack pnpm om:build-plugins
    printf '%s\n' "$om_e2e_revision" > "$om_e2e_tools/built-revision"
  fi
  printf 'export PATH=%q\nexport PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=%q\n' "$PATH" "$om_e2e_chromium" > "$om_e2e_tools/env.sh"
)

om_e2e_find_chromium() {
  local om_e2e_candidate
  for om_e2e_candidate in "${OM_E2E_CHROMIUM:-${PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:-}}" \
    chromium chromium-browser google-chrome google-chrome-stable; do
    om_e2e_candidate="$(command -v -- "$om_e2e_candidate" 2>/dev/null)" || continue
    if [[ "$om_e2e_candidate" == /* && -x "$om_e2e_candidate" ]] && "$om_e2e_candidate" --version >/dev/null 2>&1; then
      printf '%s\n' "$om_e2e_candidate"
      return
    fi
  done
  return 0
}

om_e2e_apt() {
  if (( EUID == 0 )); then apt-get "$@"; else sudo apt-get "$@"; fi
}

om_e2e_cloud_setup
om_e2e_setup_status=$?
if (( om_e2e_setup_status != 0 )); then
  return "$om_e2e_setup_status" 2>/dev/null || exit "$om_e2e_setup_status"
fi
source "$(git rev-parse --show-toplevel)/test-results/e2e-cloud/env.sh"
