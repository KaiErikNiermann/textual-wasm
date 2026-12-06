/**
 * The playground page: an editor, a frame that runs what is in it, and a link that carries it.
 *
 * The page never runs Python itself. Each run encodes the editor's contents into the URL
 * fragment of a fresh `runner/` frame - an ordinary `textual-wasm build` whose app reads its
 * program from that fragment - so every run is a new interpreter with nothing left over from
 * the last, and the runtime is exactly the one every other build ships.
 *
 * The frame is sandboxed without `allow-same-origin`. A shared link is someone else's code,
 * and Python in Pyodide can reach JavaScript; on a `*.github.io` origin that other sites
 * share, an unsandboxed frame would hand that code their storage. The cost is that the frame
 * has an opaque origin and reads its own files cross-origin, which GitHub Pages permits with
 * `Access-Control-Allow-Origin: *`.
 */

import { indentWithTab } from "@codemirror/commands";
import { python } from "@codemirror/lang-python";
import { Compartment, Prec } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap } from "@codemirror/view";
import { basicSetup } from "codemirror";

import { doesDeclarePackages } from "./dependencies.mjs";
import { askBeforeInstalling, attachPackagesPanel, dismissAsk } from "./packages-ui.mjs";
import { decode, encode } from "./share.mjs";
import counter from "../starters/counter.py?raw";
import layout from "../starters/layout.py?raw";
import todo from "../starters/todo.py?raw";

/**
Shown in the picker in this order; the first is what an empty playground opens with.
*/
const STARTERS = new Map([
  ["Counter", counter],
  ["To-do list", todo],
  ["CSS grid", layout],
]);

const DRAFT_KEY = "textual-playground:draft";

/**
How long typing has to pause before the address bar and the draft catch up.
*/
const SETTLE_MS = 400;

/**
 * Chat clients and issue trackers start truncating or refusing links somewhere past this; the
 * page says so rather than handing over a link that arrives cut short.
 */
const LONG_LINK = 8000;

const statusElement = document.querySelector("#status");
const starterPicker = document.querySelector("#starter");
const runnerUrl = new URL("runner/", document.baseURI);

/**
 * @param {string} message
 * @param {"info" | "error"} [tone]
 */
function setStatus(message, tone = "info") {
  statusElement.dataset.tone = tone;
  statusElement.textContent = message;
}

/**
 * Storage is a convenience here, never a dependency: a private window or blocked site data
 * makes these throw, and the playground works the same without a draft.
 */
const draft = {
  read() {
    try {
      return localStorage.getItem(DRAFT_KEY);
    } catch {
      return null;
    }
  },
  write(source) {
    try {
      localStorage.setItem(DRAFT_KEY, source);
    } catch {
      // Nothing to do: the address bar still holds the program.
    }
  },
};

/**
 * The program this page opens with: a link's, else the last draft, else the first starter.
 *
 * @returns {Promise<{source: string, problem: string | null}>} `problem`
 *   says why a link that was present could not be used, so the page can say so instead of
 *   silently showing something else.
 */
async function initialProgram() {
  const fallback = draft.read() ?? STARTERS.values().next().value;
  if (location.hash.length <= 1) {
    return { source: fallback, problem: null };
  }
  try {
    return {
      source: await decode(location.hash),
      problem: null,
    };
  } catch (error) {
    return {
      source: fallback,
      problem: `This link could not be opened: ${error.message}`,
    };
  }
}

/**
Put `fragment` in the address bar without adding a history entry per keystroke.
*/
function showInAddressBar(fragment) {
  history.replaceState(null, "", `#${fragment}`);
}

/**
Counts calls to `run`, so one whose compression finished late can tell it has been overtaken.
*/
const runs = { latest: 0 };

/**
Run `source` in a fresh frame.

Compression is asynchronous and need not finish in call order - Firefox finishes a short
program started second before a long one started first - so a run checks that it is still
the latest before replacing the frame, or the older program would replace the newer one.
*/
/**
 * A new, empty runner frame in the place and style of `frame`, sandboxed.
 *
 * @param {HTMLIFrameElement} frame
 * @returns {HTMLIFrameElement}
 */
function runnerFrameLike(frame) {
  const fresh = document.createElement("iframe");
  fresh.id = frame.id;
  fresh.className = frame.className;
  fresh.title = frame.title;
  // See the module comment: no allow-same-origin, ever.
  fresh.sandbox.add("allow-scripts", "allow-popups", "allow-downloads");
  return fresh;
}

/**
 * Replace a runner frame that has left the runner with an empty one, and say why.
 *
 * @param {HTMLIFrameElement} frame
 */
function stopNavigatedFrame(frame) {
  frame.replaceWith(runnerFrameLike(frame));
  setStatus(
    "The program left the runner by loading another page in its frame, so it was stopped.",
    "error",
  );
}

async function run(source) {
  dismissAsk();
  runs.latest += 1;
  const ticket = runs.latest;
  const fragment = await encode(source);
  if (ticket !== runs.latest) {
    return;
  }
  showInAddressBar(fragment);
  const current = document.querySelector("#runner");
  const fresh = runnerFrameLike(current);
  fresh.src = new URL(`#${fragment}`, runnerUrl).href;
  // The runner loads once. A second load means the program navigated its frame elsewhere,
  // which no policy in the frame can prevent, so the frame is replaced. A second layer only:
  // the built page's `frame-src 'self'` already blocks the navigation in Chromium and
  // Firefox (measured 2026-12-06). This catches what gets past that, as under `vite dev`
  // with no page policy, but not a page that never finishes loading, since it never fires
  // `load`.
  let loads = 0;
  fresh.addEventListener("load", () => {
    loads += 1;
    if (loads > 1) {
      stopNavigatedFrame(fresh);
    }
  });
  current.replaceWith(fresh);
  setStatus("Running in a fresh interpreter. Click the terminal to type into the app.");
}

/**
Run a program the page opened with, asking first if it installs packages.

Programs that came from outside ask: a link's, and the saved draft, which can hold a link's
program the reader never agreed to run (a link opened in a tab that already shows the
playground becomes the draft once it is on screen). A program run with Run is the reader's
own. The question is decided by `doesDeclarePackages`, which errs towards asking, so no
reading of the block can let a program install without it. Until the reader answers,
nothing runs and nothing is downloaded.
*/
async function runOpened(source, current) {
  if (!doesDeclarePackages(source)) {
    await run(source);
    return;
  }
  setStatus("This program installs packages. Check them, then Install and run.");
  await askBeforeInstalling(source);
  await run(current());
}

async function copyLink(source) {
  const fragment = await encode(source);
  showInAddressBar(fragment);
  const link = location.href;
  const size = `${(link.length / 1024).toFixed(1)} KB`;
  const warning = link.length > LONG_LINK ? " Long links can get cut off in chat apps." : "";
  try {
    await navigator.clipboard.writeText(link);
    setStatus(`Link copied (${size}).${warning}`);
  } catch {
    // The clipboard is refused to a frame whose embedder did not delegate it, and to pages
    // without focus. The address bar still has the link.
    setStatus(`Could not reach the clipboard; the address bar has the link (${size}).${warning}`);
  }
}

/**
Follow the reader's colour scheme, live, rather than fixing one at load.
*/
function colourScheme() {
  const theme = new Compartment();
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const pick = () => (dark.matches ? oneDark : []);
  return {
    extension: theme.of(pick()),
    follow(view) {
      dark.addEventListener("change", () => view.dispatch({ effects: theme.reconfigure(pick()) }));
    },
  };
}

function createEditor(initialSource, onSettle) {
  const scheme = colourScheme();
  let settle;
  const view = new EditorView({
    doc: initialSource,
    parent: document.querySelector("#editor"),
    extensions: [
      basicSetup,
      python(),
      scheme.extension,
      // Tab indents here rather than moving focus, which is what anyone writing Python
      // expects. Escape then Tab still leaves the editor - CodeMirror's documented way out.
      keymap.of([indentWithTab]),
      // Highest precedence so Mod-Enter is not taken by basicSetup's "insert blank line".
      Prec.highest(
        keymap.of([
          { key: "Mod-Enter", run: (editor) => (void run(editor.state.doc.toString()), true) },
          { key: "Mod-s", run: (editor) => (void run(editor.state.doc.toString()), true) },
        ]),
      ),
      EditorView.updateListener.of((update) => {
        if (!update.docChanged) {
          return;
        }
        clearTimeout(settle);
        settle = setTimeout(() => {
          const source = update.state.doc.toString();
          draft.write(source);
          onSettle();
          void encode(source).then(showInAddressBar);
        }, SETTLE_MS);
      }),
    ],
  });
  scheme.follow(view);
  return view;
}

function populateStarters(view) {
  starterPicker.append(new Option("—", ""));
  for (const name of STARTERS.keys()) {
    starterPicker.append(new Option(name, name));
  }
  starterPicker.addEventListener("change", () => {
    const source = STARTERS.get(starterPicker.value);
    if (source === undefined) {
      return;
    }
    // One transaction, so Ctrl+Z brings back what was there before.
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } });
    starterPicker.value = "";
    void run(source);
  });
}

async function main() {
  // Embedded in the documentation, the page offers a way out to a full window; standalone,
  // that link would point at itself.
  document.documentElement.dataset.embedded = String(globalThis !== top);

  const { source: opening, problem } = await initialProgram();
  let panel;
  const view = createEditor(opening, () => panel.refresh());
  populateStarters(view);
  const source = () => view.state.doc.toString();
  panel = attachPackagesPanel({
    source,
    replace: (next) =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
      }),
    setStatus,
  });
  document.querySelector("#run").addEventListener("click", () => void run(source()));
  document.querySelector("#share").addEventListener("click", () => void copyLink(source()));
  document.querySelector("#detach").addEventListener("click", (event) => {
    event.currentTarget.href = location.href;
  });
  // `replaceState` fires no event, so this hears only a link pasted into the address bar of an
  // open playground - which should open that program, not leave the old one on screen.
  addEventListener("hashchange", async () => {
    try {
      const incoming = await decode(location.hash);
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: incoming },
      });
      await runOpened(incoming, source);
    } catch (error) {
      setStatus(`This link could not be opened: ${error.message}`, "error");
    }
  });
  // Not awaited: a program that asks first waits on the reader, and the page is ready now.
  // A draft goes through the same question as a link, for the reason `runOpened` gives.
  void (async () => {
    try {
      await runOpened(source(), source);
    } catch (error) {
      setStatus(`The program could not be started: ${error}`, "error");
    }
  })();
  if (problem !== null) {
    setStatus(problem, "error");
  }
}

try {
  await main();
} catch (error) {
  setStatus(`The playground failed to start: ${error}`, "error");
  throw error;
}
