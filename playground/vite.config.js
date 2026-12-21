import { defineConfig } from "vite";

// The runner frame is sandboxed into an opaque origin, so every file it loads - its page,
// its scripts, its manifest - is a cross-origin request. GitHub Pages answers those with
// `Access-Control-Allow-Origin: *`; these make the local servers do the same.
const cors = { origin: "*" };

/**
 * The page's own Content Security Policy, written into the built page only: Vite's dev
 * server injects inline scripts and a websocket that it would block.
 *
 * The page needs its own scripts, CodeMirror's injected `<style>` elements, PyPI's JSON API
 * (the Packages panel pins a version from it) and the runner frame. The runner page carries
 * a stricter policy of its own, written by `textual-wasm build --csp`; nothing here loosens
 * it, since a frame's policy is its own document's.
 */
const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src https://pypi.org",
  "frame-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/**
 * @type {import("vite").Plugin}
 */
const pagePolicy = {
  name: "page-content-security-policy",
  apply: "build",
  transformIndexHtml(html) {
    const charset = '<meta charset="utf-8" />';
    // Loudly, not a silent no-op: a page that loses this line would ship without a policy.
    if (!html.includes(charset)) {
      throw new Error(`index.html has no ${charset} to put the policy after`);
    }
    const at = html.indexOf(charset) + charset.length;
    const policy = `\n    <meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}" />`;
    return html.slice(0, at) + policy + html.slice(at);
  },
};

export default defineConfig({
  // Relative asset URLs, so the built site works from any subdirectory - which is where it
  // ends up on the documentation site.
  base: "./",
  plugins: [pagePolicy],
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
  server: { cors },
  preview: { cors },
});
