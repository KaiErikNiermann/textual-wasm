"""Which browser engines a browser suite drives, shared by every suite that drives several."""

from __future__ import annotations

import os
from typing import Final

ENGINE_VARIABLE: Final[str] = "TEXTUAL_WASM_BROWSER"
"""Names one engine to drive, instead of all of them.

CI sets it per matrix leg, because each leg installs only its own engine - a suite that
iterated engines internally would be duplicating an axis the matrix already has, and would
reach for a binary the runner it is on was never given. Unset, which is the local case, every
engine runs.
"""

DEFAULT_ENGINES: Final[tuple[str, ...]] = ("chromium", "firefox")
"""What a local run drives, and no more.

WebKit is deliberately absent from the *default* rather than from the suites. Playwright's
WebKit needs system libraries a non-Debian host does not have - this project's own `check`
fails the same way on the same machine - so defaulting to it would make `just test-browser`
fail for a reason that has nothing to do with what is tested. CI names it explicitly on the
leg that installed it, which is where the answer for WebKit actually comes from.
"""


def engines() -> tuple[str, ...]:
    """Which engines this run should drive."""
    chosen = os.environ.get(ENGINE_VARIABLE, "").strip()
    return (chosen,) if chosen else DEFAULT_ENGINES


ENDPOINT_VARIABLE: Final[str] = "TEXTUAL_WASM_BROWSER_ENDPOINT"
"""A Playwright browser server to connect to, instead of launching an engine here.

For an engine this machine cannot launch: Playwright's WebKit needs system libraries a
non-Debian host lacks, and its Docker image can serve it instead
(`npx playwright run-server`). Read only by the suites that pass it on to their harness.
"""


def endpoint() -> str | None:
    """The browser server to connect to, if one is set."""
    return os.environ.get(ENDPOINT_VARIABLE, "").strip() or None
