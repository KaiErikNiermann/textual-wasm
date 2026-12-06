"""A Content Security Policy for a built page, derived from what the build loads.

The policy is written into the page as a `<meta http-equiv>` element, because the hosts
these sites deploy to (GitHub Pages, any plain file server) cannot set response headers.
It is derived rather than written by hand, so it cannot drift from the asset URLs: a new
CDN or a new Pyodide version changes the manifest, and the policy follows.

What it allows, each measured as needed in Chromium and Firefox (2026-12-06, Pyodide
314.0.6, xterm 6.0.0; a probe logged every violation while a package installed and ran):

- scripts from the page's own origin and the CDNs the manifest names, plus
  `'wasm-unsafe-eval'` to compile Pyodide. Not `'unsafe-eval'`: Pyodide and micropip
  booted and installed without it, so `eval` and `new Function` stay blocked.
- inline styles, because xterm writes `<style>` elements and `style` attributes. Styles
  cannot load anything from another host: images and fonts stay limited to the page.
- network requests to the page's own origin, the CDN Pyodide loads from, PyPI when the
  build installs packages, and any extra origin the caller names.

Everything else falls to `default-src 'none'`.

What a meta policy cannot do (CSP Level 3, Editor's Draft 2026-11-11, section 3.3): it
applies only to content after it, so it has to be the first thing in `<head>`; and
`frame-ancestors`, `report-uri` and `sandbox` are ignored in it. It also does not stop a
page from navigating itself to another URL.

Nor does it reach a Web Worker. A worker loaded from the page's origin takes its policy
from its own response headers, which a static host does not send. Measured 2026-12-06 in
Chromium and Firefox: an app fetching another origin reached it from a worker build with
the policy in its page, and was blocked from a main-thread build with the same policy. So
`build` refuses the policy for a worker build rather than appear to limit it.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import TYPE_CHECKING, Final
from urllib.parse import urlsplit

if TYPE_CHECKING:
    from collections.abc import Iterable

PYPI_ORIGINS: Final[tuple[str, ...]] = ("https://pypi.org", "https://files.pythonhosted.org")
"""Where micropip resolves and downloads a requirement Pyodide does not ship itself."""

_HEAD: Final[re.Pattern[str]] = re.compile(r"<head(\s[^>]*)?>", re.IGNORECASE)
_CHARSET: Final[re.Pattern[str]] = re.compile(r"\s*<meta\s+charset=[^>]*>", re.IGNORECASE)

ALLOWED_CONNECT_SCHEMES: Final[frozenset[str]] = frozenset({"https", "wss", "http", "ws"})


class PolicyError(ValueError):
    """An extra origin that a policy cannot name, or a page it cannot go into."""


def origin_of(url: str) -> str:
    """The `scheme://host[:port]` of an absolute URL, which is what a source list names."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def check_origin(origin: str) -> str:
    """An origin given for the policy (`--csp-connect`, `--csp-origin`), if it is one.

    Raises:
        PolicyError: For anything but a bare `scheme://host[:port]` with a web scheme. A path
            would silently narrow the source to that path in CSP, which is never what
            either option means, and a wildcard or keyword would undo the policy.
    """
    parts = urlsplit(origin)
    if parts.scheme not in ALLOWED_CONNECT_SCHEMES or not parts.netloc:
        raise PolicyError(
            f"{origin!r} is not an origin like https://api.example.com "
            f"(scheme one of {', '.join(sorted(ALLOWED_CONNECT_SCHEMES))})"
        )
    if "*" in parts.netloc or parts.path not in {"", "/"} or parts.query or parts.fragment:
        raise PolicyError(
            f"{origin!r} has a wildcard, path, query or fragment; give only the origin, "
            f"like {parts.scheme}://{parts.netloc.replace('*.', '')}"
        )
    return f"{parts.scheme}://{parts.netloc}"


@dataclass(frozen=True)
class PageLoads:
    """What a built page loads from other origins, as its manifest names it."""

    script_urls: tuple[str, ...]
    """Absolute URLs of every script or module the page imports."""

    style_urls: tuple[str, ...]
    """Absolute URLs of stylesheets the page links."""

    runtime_url: str
    """Pyodide's index URL, which it fetches its own files and packages from."""

    installs_packages: bool
    """Whether micropip installs anything from PyPI."""


def policy(loads: PageLoads, *, connect: Iterable[str] = (), site: Iterable[str] = ()) -> str:
    """The policy for a page that loads exactly `loads`.

    Args:
        loads: The page's scripts, stylesheets and runtime.
        connect: Further origins the app itself is allowed to request.
        site: Origins the site itself is served from, listed wherever `'self'` is. WebKit
            does not match `'self'` against the server of a page sandboxed into an opaque
            origin when the page fetches its own files (measured 2026-12-06, WebKit 27.2:
            the playground runner's `fetch("./app.json")` was refused under
            `connect-src 'self'` and allowed once its origin was listed); Chromium and
            Firefox match it against the page's URL.
    """
    scripts = sorted({origin_of(url) for url in loads.script_urls})
    styles = sorted({origin_of(url) for url in loads.style_urls})
    requests = [origin_of(loads.runtime_url)]
    if loads.installs_packages:
        requests.extend(PYPI_ORIGINS)
    requests.extend(check_origin(origin) for origin in connect)
    own = " ".join(["'self'", *(check_origin(origin) for origin in site)])
    directives = (
        "default-src 'none'",
        f"script-src {own} {' '.join(scripts)} 'wasm-unsafe-eval'",
        f"style-src {own} {' '.join(styles)} 'unsafe-inline'",
        f"connect-src {own} {' '.join(dict.fromkeys(requests))}",
        f"worker-src {own}",
        f"img-src {own} data:",
        f"font-src {own}",
        "base-uri 'none'",
        "form-action 'none'",
    )
    return "; ".join(directives)


def inject(page: str, content: str) -> str:
    """`page` with the policy first in its `<head>`, after a `<meta charset>` that opens it.

    The charset declaration may stay first: it loads nothing, and HTML wants it within the
    first 1024 bytes, which a policy of several hundred characters in front of it could
    push it past.

    Raises:
        PolicyError: If the page has no `<head>` start tag. A policy placed anywhere else
            would not cover what precedes it, so there is no safe fallback position.
    """
    match = _HEAD.search(page)
    if match is None:
        raise PolicyError("the page has no <head> element to put the policy in")
    at = match.end()
    if charset := _CHARSET.match(page, at):
        at = charset.end()
    element = f'\n    <meta http-equiv="Content-Security-Policy" content="{content}" />'
    return page[:at] + element + page[at:]
