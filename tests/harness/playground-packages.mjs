/**
 * The playground's package installs, driven in a real browser against the built site.
 *
 * Every check records the requests made by the page and the runner frame, because the
 * security claims are about what is *not* fetched: nothing before the reader agrees, nothing
 * from a host a link names, nothing at all for a program the runner refuses.
 *
 * Input `{ resolveFrom, url, engine, endpoint, links: {name: fragment}, topLevel: fragment }`,
 * where `endpoint`, when set, is a Playwright browser server to connect to instead of
 * launching. Emits one record per scenario: `{ asked, listed, pypiLinks, beforeClick, screen,
 * hosts, urls, sandbox, scriptElements }`, and `topLevel: { screen, title }`.
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import process from "node:process";

const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
const require = createRequire(`${config.resolveFrom}/`);
const playwright = require("playwright");

/**
 * A cold Pyodide boot plus a micropip install, on a slow engine.
 */
const BOOT_TIMEOUT_MS = 300_000;

/**
 * How both engines word a policy violation in the console: Chromium "violates the following
 * Content Security Policy directive", Firefox "Content-Security-Policy: The page's settings
 * blocked". Measured 2026-12-06.
 */
const VIOLATION = /Content.Security.Policy/i;

/**
 * Hosts a page or frame request went to, deduplicated, in first-seen order.
 *
 * @param {string[]} urls
 */
function hosts(urls) {
  return [...new Set(urls.map((url) => new URL(url).host))];
}

/**
 * The runner frame's screen once it shows `text`, or its last screen if it never does.
 *
 * @param {import("playwright").Frame} frame
 * @param {string} text
 */
async function screenWith(frame, text) {
  const read = () =>
    frame.evaluate(() => globalThis.textualWasm?.screen().lines.map((line) => line.trimEnd()));
  try {
    await frame.waitForFunction(
      (wanted) => globalThis.textualWasm?.screen().lines.some((line) => line.includes(wanted)),
      text,
      { timeout: BOOT_TIMEOUT_MS, polling: 250 },
    );
  } catch {
    // Reported below: the screen that was there instead is the useful evidence.
  }
  return (await read()) ?? [];
}

/**
 * The runner frame, once it has navigated: the iframe's `src` is set before its document is.
 *
 * @param {import("playwright").Page} page
 * @returns {Promise<import("playwright").Frame>}
 */
async function runnerFrame(page) {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const frame = page.frames().find((candidate) => candidate.url().includes("/runner/"));
    if (frame !== undefined) {
      return frame;
    }
    await page.waitForTimeout(100);
  }
  throw new Error("the runner frame never navigated");
}

/**
 * Open the playground at a link, record what it asks, then agree and wait for `expect`.
 *
 * @param {import("playwright").Browser} browser
 * @param {string} fragment
 * @param {string} expect text the runner's screen should come to show
 */
async function openLink(browser, fragment, expect) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const requests = [];
  context.on("request", (request) => requests.push(request.url()));
  const page = await context.newPage();
  const violations = [];
  page.on("console", (message) => {
    process.stderr.write(`[page] ${message.text()}\n`);
    if (VIOLATION.test(message.text())) {
      violations.push(message.text());
    }
  });
  await page.goto(`${config.url}#${fragment}`);
  // Settled either way: the notice is up, or the frame has been pointed at the runner.
  await page.waitForFunction(
    () =>
      !document.querySelector("#consent").hidden ||
      document.querySelector("#runner").src.includes("/runner/"),
  );
  const asked = await page.locator("#consent").isVisible();
  const listed = await page.locator("#consent-list li").allTextContents();
  const pypiLinks = await page
    .locator("#consent-list a")
    .evaluateAll((links) => links.map((link) => link.href));
  const scriptElements = await page.locator("#consent script").count();
  const beforeClick = hosts(requests);
  if (asked) {
    await page.locator("#consent-run").click();
  }
  const screen = await screenWith(await runnerFrame(page), expect);
  const sandbox = await page.locator("#runner").getAttribute("sandbox");
  await context.close();
  return {
    asked,
    listed,
    pypiLinks,
    scriptElements,
    beforeClick,
    screen,
    hosts: hosts(requests),
    urls: requests,
    sandbox,
    violations,
  };
}

/**
 * Open the runner itself as a top-level page with a program that would retitle the page.
 *
 * @param {import("playwright").Browser} browser
 */
async function openRunnerDirectly(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${config.url}runner/#${config.topLevel}`);
  const screen = await screenWith(page.mainFrame(), "Open this program in the playground");
  const title = await page.title();
  await context.close();
  return { screen, title };
}

/**
 * Add a package from the panel to a program typed in the editor, then run it: the entry is
 * pinned from PyPI, written into the editor, and running it does not ask.
 *
 * @param {import("playwright").Browser} browser
 */
async function addFromPanel(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await page.goto(`${config.url}#${config.links.plain.fragment}`);
  await page.locator("#packages-toggle").click();
  await page.locator("#packages-input").fill("humanize");
  await page.locator("#packages-form button[type=submit]").click();
  await page.locator("#packages-list .package-entry").first().waitFor();
  const listed = await page.locator("#packages-list .package-entry").allTextContents();
  const editor = await page.locator(".cm-content").innerText();
  await page.locator("#run").click();
  await page.waitForFunction(() => document.querySelector("#runner").src.includes("/runner/"));
  const asked = await page.locator("#consent").isVisible();
  await context.close();
  return { listed, editor, asked };
}

/**
 * A link opened in a tab that already shows the playground becomes the saved draft. Opening
 * the playground with no link later must still ask before that program installs anything.
 *
 * @param {import("playwright").Browser} browser
 */
async function draftFromLink(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const linked = await context.newPage();
  await linked.goto(`${config.url}#${config.links.plain.fragment}`);
  // The page listens for `hashchange` only once it has decoded its first link, which can be
  // after `load`. The first run comes after the listener, so a change before it can be lost.
  await linked.waitForFunction(() => document.querySelector("#runner").src.includes("/runner/"));
  await linked.evaluate((fragment) => {
    location.hash = fragment;
  }, config.links.install.fragment);
  await linked.locator("#consent").waitFor({ state: "visible" });
  // Past the editor's settle delay, so the link's program has been saved as the draft.
  await linked.waitForFunction(() =>
    localStorage.getItem("textual-playground:draft")?.includes("humanize"),
  );
  // Closed, not navigated: the first link's runner may still be booting, and its requests to
  // PyPI would be counted against the load below.
  await linked.close();
  const page = await context.newPage();
  const requests = [];
  context.on("request", (request) => requests.push(request.url()));
  // A fresh load with no fragment. Not followed by a reload: a run writes its program into
  // the address bar, so a reload would open it as a link, which asks anyway.
  await page.goto(config.url);
  await page.waitForFunction(
    () =>
      !document.querySelector("#consent").hidden ||
      document.querySelector("#runner").src.includes("/runner/"),
  );
  const asked = await page.locator("#consent").isVisible();
  await context.close();
  return { asked, hosts: hosts(requests) };
}

/**
 * Run the escape program, and record every response any frame got from the other origin.
 *
 * @param {import("playwright").Browser} browser
 */
async function escape(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const otherResponses = [];
  context.on("response", (response) => {
    if (response.url().startsWith(config.other)) {
      otherResponses.push(`${response.status()} ${response.url()}`);
    }
  });
  const page = await context.newPage();
  page.on("console", (message) => process.stderr.write(`[escape] ${message.text()}\n`));
  await page.goto(`${config.url}#${config.escape}`);
  const frame = await runnerFrame(page);
  const screen = await screenWith(frame, "PROBED");
  const report = await frame.evaluate(() => globalThis.escapeReport ?? null);
  await context.close();
  return { screen, report: report === null ? null : JSON.parse(report), otherResponses };
}

/**
 * Run a program that loads another page into its frame, and see what the playground does.
 *
 * @param {import("playwright").Browser} browser
 */
async function navigateAway(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  // Engines differ here (measured 2026-12-06): Firefox applies the playground page's
  // `frame-src 'self'` to the frame's own navigation and blocks it; Chromium lets it load,
  // and the playground replaces the frame. Either ends the wait.
  let blocked = false;
  page.on("console", (message) => {
    blocked ||= VIOLATION.test(message.text()) && message.text().includes("frame-src");
  });
  await page.goto(`${config.url}#${config.navigate}`);
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  let status = "";
  while (Date.now() < deadline && !blocked && !status.includes("left the runner")) {
    await page.waitForTimeout(250);
    status = (await page.locator("#status").textContent()) ?? "";
  }
  // Long enough for a page that got through to finish loading, if one did.
  await page.waitForTimeout(2000);
  status = (await page.locator("#status").textContent()) ?? "";
  const frameUrls = page.frames().map((frame) => frame.url());
  await context.close();
  return { status, blocked, frameUrls };
}

async function main() {
  const engine = playwright[config.engine];
  const browser = await (config.endpoint ? engine.connect(config.endpoint) : engine.launch());
  try {
    const result = { browserVersion: browser.version(), other: config.other };
    for (const [name, { fragment, expect }] of Object.entries(config.links)) {
      result[name] = await openLink(browser, fragment, expect);
    }
    result.topLevel = await openRunnerDirectly(browser);
    result.added = await addFromPanel(browser);
    result.draft = await draftFromLink(browser);
    result.escape = await escape(browser);
    result.navigate = await navigateAway(browser);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await browser.close();
  }
}

await main();
