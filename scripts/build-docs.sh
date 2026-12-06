#!/usr/bin/env bash
# Build the documentation site, including the live demos it embeds.
#
# The demos are real builds of the example applications, served as static files from the same
# site as the prose. That is not a presentation choice: the claim this project makes is that a
# Textual app becomes static files, and a documentation page that demonstrated it with a video
# would be arguing for it rather than showing it.
#
# Everything runs from the root virtualenv. The examples have their own for people who copy
# them out, but `build` only reads a package directory - it never imports the app - so one
# environment can build all three.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-${ROOT}/docs/_build/html}"
cd "${ROOT}"

step() { printf '\n==> %s\n' "$1"; }

step "sphinx"
# Doctrees outside the output tree: they are a 3 MB build cache, and publishing them puts
# build internals on the site for no reason.
# -W: a warning in the docs is a broken link or a mis-nested directive, and both
# render as silently wrong output rather than as a failure.
poetry run sphinx-build -W -b html -d "${ROOT}/docs/_build/doctrees" docs "${OUT}"

step "demo: simple"
poetry run textual-wasm build simple_app.app:TaskList examples/simple-app/simple_app \
  -o "${OUT}/demos/simple" --title "Tasks"

step "demo: embedded"
poetry run textual-wasm build dashboard_app.app:Dashboard examples/embedded-page/dashboard_app \
  -o "${OUT}/demos/embedded" --title "A terminal in a page" \
  --template examples/embedded-page/page

step "demo: bridge"
# --worker on purpose: the channel this demo is about crosses a postMessage boundary here,
# and a demo built the easy way would not be demonstrating the claim.
poetry run textual-wasm build mixer_app.app:Mixer examples/page-bridge/mixer_app \
  -o "${OUT}/demos/bridge" --title "Mixer" \
  --template examples/page-bridge/page --worker

step "demo: svelte"
# Two builds that do not know about each other: the app becomes static files under `public/`,
# and Vite copies that directory through untouched.
poetry run textual-wasm build palette_app.app:Palette examples/svelte-app/palette_app \
  -o examples/svelte-app/public/terminal --title "Palette"
pnpm --dir examples/svelte-app install --frozen-lockfile
pnpm --dir examples/svelte-app exec vite build
rm -rf "${OUT}/demos/svelte"
mkdir -p "${OUT}/demos"
cp -r examples/svelte-app/dist "${OUT}/demos/svelte"

step "playground"
# The same two-build shape as the Svelte demo: the runner is an ordinary textual-wasm build
# under `public/`, and Vite bundles the editor page around it without ever seeing the Python.
# The playground's own `build` script, so this and a local build cannot drift apart. The
# origin goes into the runner's policy for WebKit, which does not count a sandboxed page's
# own server as 'self'; override it for a deploy elsewhere.
pnpm --dir playground install --frozen-lockfile
PLAYGROUND_ORIGIN="${PLAYGROUND_ORIGIN:-https://kaierikniermann.github.io}" \
  pnpm --dir playground build
rm -rf "${OUT}/playground"
cp -r playground/dist "${OUT}/playground"

step "size"
du -sh "${OUT}" "${OUT}/demos"/* "${OUT}/playground"
