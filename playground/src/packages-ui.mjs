/**
 * The Packages panel, and the notice that asks before a link installs anything.
 *
 * Everything shown here is someone else's text when it came from a link, so every name is
 * put on the page with `textContent` and every link built from a validated package name;
 * nothing here writes HTML.
 */

import {
  entryProblem,
  packageName,
  pinned,
  readDependencies,
  writeDependencies,
} from "./dependencies.mjs";

const SVG = "http://www.w3.org/2000/svg";

/**
 * Lucide's `x`, the one glyph the panel needs. Drawn, not typed: a `×` character would come
 * from whichever font has it.
 */
function closeIcon() {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("icon");
  for (const d of ["M18 6 6 18", "m6 6 12 12"]) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/**
 * One row: the entry as written, linked to its PyPI page when it starts with a package name.
 *
 * @param {string} entry
 * @param {(() => void) | null} remove
 */
function packageRow(entry, remove) {
  const row = document.createElement("li");
  row.className = "package-row";
  const name = packageName(entry);
  const label = document.createElement(name === null ? "span" : "a");
  label.className = "package-entry";
  label.textContent = entry;
  if (name !== null) {
    label.href = `https://pypi.org/project/${encodeURIComponent(name)}/`;
    label.target = "_blank";
    label.rel = "noopener noreferrer";
  }
  row.append(label);
  if (remove !== null) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "control icon-button";
    button.setAttribute("aria-label", `Remove ${entry}`);
    button.title = `Remove ${entry}`;
    button.append(closeIcon());
    button.addEventListener("click", remove);
    row.append(button);
  }
  return row;
}

/**
 * Wire the panel to the editor.
 *
 * @param {object} options
 * @param {() => string} options.source the editor's program
 * @param {(source: string) => void} options.replace put a new program in the editor
 * @param {(message: string, tone?: "info" | "error") => void} options.setStatus
 * @returns {{refresh: () => void}} call `refresh` when the program changes
 */
export function attachPackagesPanel({ source, replace, setStatus }) {
  const toggle = document.querySelector("#packages-toggle");
  const panel = document.querySelector("#packages-panel");
  const list = document.querySelector("#packages-list");
  const count = document.querySelector("#packages-count");
  const form = document.querySelector("#packages-form");
  const input = document.querySelector("#packages-input");

  const setEntries = (entries) => {
    try {
      replace(writeDependencies(source(), entries));
    } catch (error) {
      setStatus(`The program's '# /// script' block cannot be edited: ${error.message}`, "error");
    }
  };

  const refresh = () => {
    const { dependencies, problem } = readDependencies(source());
    count.textContent = dependencies.length > 0 ? String(dependencies.length) : "";
    const rows = dependencies.map((entry, index) =>
      packageRow(entry, () => setEntries(dependencies.filter((_, other) => other !== index))),
    );
    if (problem !== null) {
      const row = document.createElement("li");
      row.className = "package-problem";
      row.textContent = `The '# /// script' block cannot be read: ${problem}`;
      rows.push(row);
    }
    list.replaceChildren(...rows);
  };

  toggle.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute("aria-expanded", String(!panel.hidden));
    if (panel.hidden) {
      return;
    }
    refresh();
    input.focus();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const typed = input.value.trim();
    const problem = typed === "" ? "type a package name" : entryProblem(typed);
    if (problem !== null) {
      setStatus(`Cannot add ${typed}: ${problem}.`, "error");
      return;
    }
    let entry;
    try {
      entry = await pinned(typed);
    } catch (error) {
      setStatus(`Cannot add ${typed}: ${error.message}.`, "error");
      return;
    }
    const name = packageName(entry).toLowerCase();
    const { dependencies } = readDependencies(source());
    // A second entry for the same package replaces the first, rather than asking micropip
    // to satisfy both.
    const others = dependencies.filter((other) => packageName(other)?.toLowerCase() !== name);
    setEntries([...others, entry]);
    input.value = "";
    setStatus(`Added ${entry}. Run to install it.`);
  });

  refresh();
  return { refresh };
}

/**
 * Show the packages a link's program installs, and resolve when the reader chooses to run it.
 *
 * @param {string} source the program from the link
 * @returns {Promise<void>} resolves on "Install and run"
 */
export function askBeforeInstalling(source) {
  const notice = document.querySelector("#consent");
  const list = document.querySelector("#consent-list");
  const button = document.querySelector("#consent-run");
  const { dependencies, problem } = readDependencies(source);
  const rows = dependencies.map((entry) => packageRow(entry, null));
  if (problem !== null || rows.length === 0) {
    // Asked all the same: `doesDeclarePackages` said there is a block, and the runner will
    // read it and say what is wrong with it.
    const row = document.createElement("li");
    row.className = "package-problem";
    const detail = problem === null ? "" : `: ${problem}`;
    row.textContent = `The '# /// script' block cannot be listed here${detail}. The runner checks it before installing anything.`;
    rows.push(row);
  }
  list.replaceChildren(...rows);
  notice.hidden = false;
  return new Promise((resolve) => {
    button.addEventListener(
      "click",
      () => {
        notice.hidden = true;
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Take the notice down without running, when something else runs first.
 */
export function dismissAsk() {
  document.querySelector("#consent").hidden = true;
}
