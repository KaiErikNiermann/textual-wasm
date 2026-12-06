# playground

The Textual playground on the documentation site: a CodeMirror editor, a frame that runs what is in it under Pyodide, and a link that carries the program to someone else.

```bash
poetry install
pnpm install

pnpm dev                      # with Vite's reload
pnpm build && pnpm preview    # the static site
```

## How it fits together

- `runner/playground_runner` is an ordinary Textual package built with `textual-wasm build` into `public/runner/`. Its entry, `playground_runner.app:create`, reads the program from the frame's URL fragment, runs it as `__main__` with `App.run` intercepted, and returns the app it built. A bad link or an exception becomes an app that shows the problem.
- `src/main.mjs` is the page. Each run replaces the frame, so every run gets a fresh interpreter and the runtime is the same one every other build ships.
- `src/share.mjs` and `runner/playground_runner/share.py` read and write the same link format: `#v2.` followed by the source, raw-DEFLATE compressed against the preset dictionary in `runner/playground_runner/share_dictionary.txt` and base64url-encoded. It is a fragment, so the program never reaches a server. `#v1.` links, from before the dictionary, are still read.
- `share_dictionary.txt` is part of the link format and never changes: every `v2.` link decodes only against its exact bytes. `scripts/build_share_dictionary.py` records how it was built, from the example programs in Textual's documentation (MIT licensed, Copyright (c) 2021 Will McGugan). A different dictionary needs a new prefix, with this one kept for old links.
- `starters/` holds the programs in the "Start from" picker. `tests/test_playground.py` checks that each one builds an app.

The runner frame is sandboxed without `allow-same-origin`. A shared link is someone else's code, and Python in Pyodide can call JavaScript, so on a `*.github.io` origin that other sites share, an unsandboxed frame would give that code their storage. With the sandbox the frame has an opaque origin and fetches its own files cross-origin. GitHub Pages, `textual-wasm dev` and the Vite servers configured here all allow that.

A program installs extra packages by declaring them in a PEP 723 `# /// script` block. The runner's entry is `async`: it reads the block (`runner/playground_runner/dependencies.py`), refuses anything that is not a plain PyPI requirement or that conflicts with the runner's own packages, then installs the rest through `textual_wasm.packages`, which uses the runtime's own retrying installer. `src/dependencies.mjs` reads and writes the same block for the Packages panel, and decides whether a link has to ask before it runs; that decision errs towards asking, so it never depends on the two readers agreeing. `tests/test_playground_dependencies.py` holds the two readers to PEP 723's reference regex and to each other, and `tests/test_playground_browser.py` checks the requests and the sandbox in real browsers.

The runner refuses to run outside a frame with an opaque origin (`self.origin` is `"null"`), so a link straight to `runner/` cannot run a program unsandboxed.
