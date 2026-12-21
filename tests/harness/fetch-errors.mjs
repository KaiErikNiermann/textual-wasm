/**
 * `giveFetchErrorsAStack` against fake globals whose `fetch` rejects the way each engine
 * does: WebKit with a `TypeError` that has no `stack`, Chromium with an own `stack`, Firefox
 * with a `stack` on the prototype. Emits what each wrapped `fetch` rejected or resolved with.
 */

import process from "node:process";

import { giveFetchErrorsAStack } from "../../src/textual_wasm/assets/boot.mjs";

/**
 * @param {() => Promise<unknown>} fetch
 */
function fakeGlobal(fetch) {
  const scope = { fetch };
  giveFetchErrorsAStack(scope);
  return scope;
}

function stackless() {
  const error = new TypeError("Load failed");
  delete error.stack;
  return error;
}

async function settle(scope) {
  try {
    return { resolved: await scope.fetch("https://example.invalid/") };
  } catch (error) {
    return {
      name: error.name,
      message: error.message,
      ownStack: Object.hasOwn(error, "stack") ? error.stack : null,
      hasStack: "stack" in error,
      isOriginal: error === scope.thrown,
    };
  }
}

const webkit = stackless();
const webkitScope = fakeGlobal(() => Promise.reject(webkit));
webkitScope.thrown = webkit;

const chromium = new TypeError("Failed to fetch");
const chromiumStack = chromium.stack;
const chromiumScope = fakeGlobal(() => Promise.reject(chromium));
chromiumScope.thrown = chromium;

class ProtoStackError extends TypeError {}
Object.defineProperty(ProtoStackError.prototype, "stack", { get: () => "from the prototype" });
const firefox = new ProtoStackError("NetworkError");
delete firefox.stack;
const firefoxScope = fakeGlobal(() => Promise.reject(firefox));
firefoxScope.thrown = firefox;

const okScope = fakeGlobal(() => Promise.resolve("response"));

// Wrapping the same global twice must not stack a second wrapper on the first.
const twice = { fetch: () => Promise.resolve("once") };
giveFetchErrorsAStack(twice);
const first = twice.fetch;
giveFetchErrorsAStack(twice);

process.stdout.write(
  `${JSON.stringify({
    webkit: await settle(webkitScope),
    chromium: { ...(await settle(chromiumScope)), stackUnchanged: chromium.stack === chromiumStack },
    firefox: await settle(firefoxScope),
    resolved: await settle(okScope),
    wrappedOnce: twice.fetch === first,
  })}\n`,
);
