/**
 * The packages a program declares, in its PEP 723 `# /// script` block: read, listed, edited.
 *
 * The runner (`runner/playground_runner/dependencies.py`) is the authority on what is
 * installed: it validates every entry and refuses the program if any is wrong. This module
 * serves the page: it lists what a program declares, edits the block from the Packages panel,
 * and decides whether a link has to ask before it runs. That last decision does not depend on
 * reading the block correctly - see `doesDeclarePackages`.
 *
 * `scriptBlock` finds blocks as PEP 723's reference regex does (peps/pep-0723.rst:203 at
 * python/peps 8e4f0b0), in one pass over the lines, like the runner's `find_blocks`; the
 * regex itself backtracks quadratically on hostile input, and this runs on links before
 * anyone has clicked anything. A test runs both readers over the same sources.
 */

import { parse, stringify } from "smol-toml";

const HEADER = /^# \/\/\/ ([a-zA-Z0-9-]+)$/;
const CLOSE = "# ///";

/**
 * PEP 508's name, at the start of an entry. Enough to link a package to its PyPI page; the
 * runner parses the whole requirement.
 */
const NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?/;

/**
 * @typedef {{type: string, content: string, start: number, end: number}} Block
 * `content` is the lines between header and closing line, comment prefixes still on, each
 * ending in a newline; `start` and `end` are the character offsets of the header line's first
 * character and the end of the closing line (its newline excluded).
 */

/**
 * @param {string} line
 */
function isContent(line) {
  return line === "#" || line.startsWith("# ");
}

/**
 * Every PEP 723 block in `source`, in order. See the runner's `find_blocks` for the rules.
 *
 * @param {string} source
 * @returns {Block[]}
 */
export function findBlocks(source) {
  const lines = source.split("\n");
  const count = lines.length;
  const runEnd = Array.from({ length: count + 1 }, () => count);
  for (let index = count - 1; index >= 0; index -= 1) {
    runEnd[index] = index < count - 1 && isContent(lines[index]) ? runEnd[index + 1] : index;
  }
  const lastClose = [];
  let previous = -1;
  for (const [index, line] of lines.entries()) {
    if (line === CLOSE) {
      previous = index;
    }
    lastClose.push(previous);
  }
  const offsets = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }

  const closingLine = (header) => {
    const end = runEnd[header + 1];
    if (end === count - 1 && lines[end] === CLOSE && end >= header + 2) {
      return end;
    }
    const close = end - 1 > header ? lastClose[end - 1] : -1;
    return close >= header + 2 ? close : -1;
  };

  const blocks = [];
  let index = 0;
  while (index < count - 1) {
    const header = HEADER.exec(lines[index]);
    const close = header === null ? -1 : closingLine(index);
    if (close < 0) {
      index += 1;
      continue;
    }
    blocks.push({
      type: header[1],
      content: lines
        .slice(index + 1, close)
        .map((line) => `${line}\n`)
        .join(""),
      start: offsets[index],
      end: offsets[close] + CLOSE.length,
    });
    index = close + 1;
  }
  return blocks;
}

/**
 * Whether a program might declare packages, decided so that it can only err towards asking.
 *
 * The page asks before running a link that declares packages. If that decision used
 * `findBlocks` and the runner's reader disagreed with it on some input, a link could install
 * packages without asking. So any line that opens a `script` block counts, whether or not
 * the block is complete or valid: a wrong answer here costs one extra prompt, never a
 * missing one.
 *
 * @param {string} source
 * @returns {boolean}
 */
export function doesDeclarePackages(source) {
  return /^# \/\/\/ script$/m.test(source);
}

/**
 * The TOML inside a block: each line without its `# ` or bare `#`, as PEP 723 says.
 *
 * @param {string} content
 */
function uncomment(content) {
  return content
    .split(/(?<=\n)/)
    .map((line) => line.slice(line.startsWith("# ") ? 2 : 1))
    .join("");
}

/**
 * @param {string} source
 * @returns {Block | null}
 */
function scriptBlock(source) {
  const blocks = findBlocks(source).filter((block) => block.type === "script");
  if (blocks.length > 1) {
    throw new Error(`the program has ${blocks.length} '# /// script' blocks; PEP 723 allows one`);
  }
  return blocks[0] ?? null;
}

/**
 * The entries of the program's `dependencies`, as written, or an empty list.
 *
 * @param {string} source
 * @returns {{dependencies: string[], problem: string | null}} `problem` says why the block
 *   could not be read; the runner will refuse such a program and say the same.
 */
export function readDependencies(source) {
  try {
    const block = scriptBlock(source);
    if (block === null) {
      return { dependencies: [], problem: null };
    }
    const value = parse(uncomment(block.content)).dependencies ?? [];
    const isListOfStrings =
      Array.isArray(value) && value.every((entry) => typeof entry === "string");
    return isListOfStrings
      ? { dependencies: value, problem: null }
      : {
          dependencies: [],
          problem: "'dependencies' must be a list of strings",
        };
  } catch (error) {
    return { dependencies: [], problem: String(error.message ?? error) };
  }
}

/**
 * `source` with its `dependencies` set to `dependencies`.
 *
 * Other keys in the block are kept; comments inside the block are not, because the block is
 * written back from its parsed table. A block left empty is removed, and a program without
 * one gets it at the top, which is where PEP 723 tools put it.
 *
 * @param {string} source
 * @param {string[]} dependencies
 * @returns {string}
 * @throws {Error} if the existing block cannot be read, so that nothing is overwritten
 */
export function writeDependencies(source, dependencies) {
  const block = scriptBlock(source);
  const table = block === null ? {} : parse(uncomment(block.content));
  if (dependencies.length > 0) {
    table.dependencies = dependencies;
  } else {
    delete table.dependencies;
  }
  const toml = Object.keys(table).length > 0 ? stringify(table) : "";
  const written =
    toml === ""
      ? ""
      : [
          "# /// script",
          ...toml
            .trimEnd()
            .split("\n")
            .map((line) => (line === "" ? "#" : `# ${line}`)),
          CLOSE,
        ].join("\n");
  if (block === null) {
    return written === "" ? source : `${written}\n\n${source}`;
  }
  if (written === "") {
    // The block and the blank line that separated it from the code.
    return source.slice(0, block.start) + source.slice(block.end).replace(/^\n\n?/, "");
  }
  return source.slice(0, block.start) + written + source.slice(block.end);
}

/**
 * The package an entry names, or null if it does not start with one.
 *
 * @param {string} entry
 */
export function packageName(entry) {
  return NAME.exec(entry.trim())?.[0] ?? null;
}

/**
 * Why an entry typed into the Packages panel will be refused, or null. The same refusals the
 * runner makes, checked early so the panel can say so before the program runs; the runner
 * still checks everything itself.
 *
 * @param {string} entry
 * @returns {string | null}
 */
export function entryProblem(entry) {
  if (entry.length > 200) {
    return "longer than 200 characters";
  }
  const name = packageName(entry);
  if (name === null) {
    return "not a package name";
  }
  if (/@|:\/\/|;/.test(entry)) {
    return "only package names and versions; URLs and markers are not installed";
  }
  if (name.toLowerCase().endsWith(".whl")) {
    return "a wheel file name, not a package name";
  }
  if (entry.includes("===")) {
    return "'===' is not supported; use '=='";
  }
  return null;
}

/**
 * The entry the Packages panel writes for what was typed: a bare name pinned to PyPI's current
 * release, so a shared link installs the same version later; anything with a version as typed.
 *
 * @param {string} typed
 * @param {(url: string) => Promise<Response>} [fetcher]
 * @returns {Promise<string>}
 * @throws {Error} if PyPI has no such package or cannot be reached
 */
export async function pinned(typed, fetcher = fetch) {
  const entry = typed.trim();
  const name = packageName(entry);
  if (name === null || name !== entry) {
    return entry;
  }
  const response = await fetcher(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
  if (response.status === 404) {
    throw new Error(`PyPI has no package named ${name}`);
  }
  if (!response.ok) {
    throw new Error(`PyPI answered ${response.status} for ${name}`);
  }
  const { info } = await response.json();
  return `${info.name}==${info.version}`;
}
