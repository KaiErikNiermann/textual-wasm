/**
 * Run the page's PEP 723 reader and writer over a batch of sources, for
 * `tests/test_playground_dependencies.py` to compare with the runner's reader.
 *
 * Input `{ sources, writes: [{source, dependencies}] }`; emits `{ blocks, reads, written }`,
 * one entry per input, in order.
 */

import { readFileSync } from "node:fs";
import process from "node:process";

import {
  doesDeclarePackages,
  findBlocks,
  readDependencies,
  writeDependencies,
} from "../../playground/src/dependencies.mjs";

const config = JSON.parse(readFileSync(process.argv[2], "utf8"));

process.stdout.write(
  `${JSON.stringify({
    blocks: config.sources.map((source) =>
      findBlocks(source).map(({ type, content }) => ({ type, content })),
    ),
    declares: config.sources.map((source) => doesDeclarePackages(source)),
    reads: config.sources.map((source) => readDependencies(source)),
    written: config.writes.map(({ source, dependencies }) =>
      writeDependencies(source, dependencies),
    ),
  })}\n`,
);
