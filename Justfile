set shell := ["bash", "-eu", "-o", "pipefail", "-c"]

# List recipes
default:
  @just --list

# --- Environment ------------------------------------------------------------

# Install the Python and JavaScript dependencies
install:
  poetry install
  pnpm install --frozen-lockfile

# Install the browser engines the `check` and browser-marked tests need
install-browsers *engines="chromium firefox webkit":
  pnpm exec playwright install --with-deps {{engines}}

# --- Lint -------------------------------------------------------------------

# Every gate a push has to satisfy, in the order the pre-push hook runs them
gates: lint fmt-check types complexity policy lint-web test matrix-check libraries-check channels-check bench-report-check

# Ruff
lint *paths="src tests playground/runner bench":
  poetry run ruff check {{paths}}

# Ruff, fixing what it can
lint-fix *paths="src tests playground/runner bench":
  poetry run ruff check --fix {{paths}}

# Format
fmt *paths="src tests playground/runner bench":
  poetry run ruff format {{paths}}

# Formatting is already applied
fmt-check *paths="src tests playground/runner bench":
  poetry run ruff format --check {{paths}}

# Pyright, strict
types:
  poetry run pyright

# Nothing above grade B
complexity:
  @offenders="$(poetry run radon cc -n C src)"; \
    if [[ -n "${offenders}" ]]; then \
      echo "${offenders}"; \
      echo "error: blocks above grade B; simplify or split them" >&2; \
      exit 1; \
    fi
  poetry run radon cc -a src | tail -2

# EIO_BACKEND=posix is load-bearing: without it semgrep-core fails intermittently with
# `Unix_error: Cannot allocate memory io_uring_queue_init` and returns an empty results
# list, so a crashed scan is indistinguishable from a clean one.

# Semgrep: the project conventions and the core-utils rules
policy:
  EIO_BACKEND=posix poetry run semgrep --config .semgrep/conventions.yml \
    --config .semgrep/core-utils.yml --metrics=off --error --quiet src

# eslint + stylelint + the principled-css rules over the CSS, and tsc over the example page
lint-web:
  pnpm lint:all

# --- Test -------------------------------------------------------------------

# The suite, minus the tests that need a browser binary
test *args:
  poetry run pytest -m "not browser" {{args}}

# The whole suite, browser-driving tests included
test-all *args:
  poetry run pytest {{args}}

# Only the tests that drive a real browser engine
test-browser *args:
  poetry run pytest -m browser {{args}}

# Skip everything that boots a real Pyodide - the offline path
test-fast *args:
  poetry run pytest -m "not slow and not browser" {{args}}

# The app on CPython, on Pyodide, in a browser and on a real pty, compared
check browser="chromium" *args:
  poetry run textual-wasm check --strict --browser {{browser}} {{args}}

# The same comparison with the interpreter in a Web Worker
check-worker browser="chromium" *args:
  poetry run textual-wasm check --strict --worker --browser {{browser}} {{args}}

# The whole experiment, plus the registry's claims re-measured under Pyodide
spike:
  ./scripts/run-spike.sh

# The porting matrix is still a faithful rendering of the substitution registry
matrix-check:
  poetry run textual-wasm matrix --check -o docs/porting-matrix.md

# Regenerate the porting matrix from the registry
matrix:
  poetry run textual-wasm matrix -o docs/porting-matrix.md

# The add-on support table is still a faithful rendering of the ecosystem registry
libraries-check:
  poetry run textual-wasm libraries --check -o docs/library-table.md

# The example page's TypeScript declarations still match the channels the app declares
channels-check:
  poetry run textual-wasm channels mixer_app.channels --path examples/page-bridge \
    --check -o examples/page-bridge/page/channels.d.ts

# Regenerate them
channels:
  poetry run textual-wasm channels mixer_app.channels --path examples/page-bridge \
    -o examples/page-bridge/page/channels.d.ts

# Regenerate the add-on support table from the registry
libraries:
  poetry run textual-wasm libraries -o docs/library-table.md

# --- Benchmarks -------------------------------------------------------------

# Strictly one browser at a time: the idle and memory readings are of the whole browser, so
# anything else heavy running on the machine shows up in them. A run resumes where it stopped;
# pass `--force` to redo cases the file already has, `--only NAME` to pick cases.

# The full benchmark run behind docs/benchmarks.md (about an hour, needs the network)
bench *args:
  PYTHONPATH=bench poetry run python -m textual_wasm_bench run --profile full \
    --out bench/results/latest.json {{args}}

# Every case at toy sizes, to check the harness works (a few minutes)
bench-smoke *args:
  PYTHONPATH=bench poetry run python -m textual_wasm_bench run --profile smoke \
    --out .scratch/bench/smoke.json {{args}}

# Render the committed results as the tables the benchmarks page includes
bench-report:
  PYTHONPATH=bench poetry run python -m textual_wasm_bench report bench/results/latest.json \
    -o docs/benchmark-results.md \
    --baseline bench/results/before-input-only-tick.json

# The benchmark tables are still a faithful rendering of the committed results
bench-report-check:
  PYTHONPATH=bench poetry run python -m textual_wasm_bench report bench/results/latest.json \
    -o docs/benchmark-results.md \
    --baseline bench/results/before-input-only-tick.json --check

# --- Build ------------------------------------------------------------------

# The sdist and the wheel
build:
  poetry build

# They are not Python, so a packaging change that drops them is otherwise silent: `build`
# then writes an empty site and `check` has no wasm or browser leg.

# Build, then assert the wheel carries the page, the harnesses and the assets
build-verify: build
  poetry run python scripts/verify-wheel.py

# The documentation site, including the live demos it embeds
docs out="":
  ./scripts/build-docs.sh {{out}}

# The build's dev server, called directly: `textual-wasm dev` refuses a directory that is not
# a build, and the plain http.server sends no CORS header, which the playground's sandboxed
# runner frame needs.

# Serve the built documentation site
docs-serve port="8000":
  poetry run python -c "from pathlib import Path; from textual_wasm.bundler import serve; \
    serve(Path('docs/_build/html'), port={{port}})"

# Regenerate the WASM requirements file from the installed native environment
pins:
  poetry run textual-wasm pins

# Remove build outputs and tool caches
clean:
  rm -rf dist docs/_build artifacts .pytest_cache .ruff_cache
  find . -name __pycache__ -type d -prune -not -path './.venv/*' -exec rm -rf {} +

# --- Git --------------------------------------------------------------------

# Rebase main onto origin/main, show what will go out, then push (runs the pre-push gates)
rebase-push:
  git pull --rebase origin main
  git log --oneline origin/main..main
  pm run -t 20m -- git push origin main

# --- Backlog board ----------------------------------------------------------
#
# Tasks live in backlog/ (gitignored: local planning, not shared). The board is a fork of Backlog.md
# that adds a Graph view; it serves this project on port 6436 so it can run beside other projects'
# boards on the default 6420.

# Checkout of the Backlog.md fork that adds a Graph view to the web board (override: BACKLOG_BOARD_DIR)
board_dir := env("BACKLOG_BOARD_DIR", home_directory() / "Projects/ext-projects/Backlog.md")

# Build the board fork (needs bun 1.4.4); run again after pulling or editing the fork
board-build:
  cd {{ board_dir }} && bun install --frozen-lockfile --ignore-scripts && bun scripts/build.ts

# Open this project's Backlog board (LAN host + printed ?token= URL; `just board 6436 127.0.0.1` stays local)
board port="6436" host=env("BACKLOG_BOARD_HOST", ""):
  #!/usr/bin/env bash
  set -euo pipefail
  # On a non-loopback address the server refuses every request without a session token: open the
  # `?token=` URL it prints once per browser (it sets a cookie), or send `Authorization: Bearer
  # <token>`. The token is random per start; BACKLOG_BROWSER_TOKEN (16+ characters) keeps it across
  # restarts. Anyone who holds it can edit tasks, so treat the URL as a password.
  test -x {{ board_dir }}/dist/backlog || { echo "no build in {{ board_dir }}: run just board-build (or set BACKLOG_BOARD_DIR)" >&2; exit 1; }
  test -f backlog/config.yml || { echo "no backlog/ here: run {{ board_dir }}/dist/backlog init" >&2; exit 1; }
  host={{ quote(host) }}
  if [ -z "$host" ]; then
      # The source address of the default route, i.e. this machine's LAN address.
      host=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}' || true)
      host=${host:-127.0.0.1}
  fi
  echo "board on http://$host:{{ port }} (open the ?token= URL printed below unless the host is 127.0.0.1)" >&2
  exec {{ board_dir }}/dist/backlog browser --port {{ port }} --host "$host" --no-open


# --- Release ----------------------------------------------------------------

# Bump version, commit, tag, push, and create GitHub release
release bump="patch":
  @bump="{{bump}}"; \
    if [[ "$bump" == bump=* ]]; then bump="${bump#bump=}"; fi; \
    poetry version "$bump"
  @version=$(poetry version --short); \
    just _release "$version"

# Use an explicit version
release-version version:
  @version="{{version}}"; \
    if [[ "$version" == version=* ]]; then version="${version#version=}"; fi; \
    poetry version "$version"; \
    just _release "$version"

# Re-trigger publish for an existing version by re-tagging HEAD
rerun version:
  @version="{{version}}"; \
    if [[ "$version" == version=* ]]; then version="${version#version=}"; fi; \
    git push; \
    git tag -d v"$version" || true; \
    git push --delete origin v"$version" || true; \
    git tag v"$version"; \
    git push origin v"$version"

# Delete and recreate the GitHub release + retag HEAD at the same version
rerelease version:
  @version="{{version}}"; \
    if [[ "$version" == version=* ]]; then version="${version#version=}"; fi; \
    gh release delete v"$version" -y || true; \
    just rerun "$version"; \
    gh release create v"$version" --title "v$version" --generate-notes

# Internal helper
_release version:
  @version="{{version}}"; \
    if [[ "$version" == version=* ]]; then version="${version#version=}"; fi; \
    git add pyproject.toml; \
    git add -f poetry.lock; \
    git commit -m "chore(release): v$version"; \
    git push; \
    git tag v"$version"; \
    git push origin v"$version"; \
    gh release create v"$version" --title "v$version" --generate-notes
