"""Install more packages after boot, through the runtime's own installer.

A build installs its requirements before the application is imported. An application that
only learns what it needs once it runs - the playground, whose program names its own
packages - installs the rest here. The work is done by `installRequirements` in `boot.mjs`,
registered as a JavaScript module, so there is one retry policy and one idea of which
failures are permanent rather than a second copy of them in Python.

This adds no capability a program did not have: `micropip` is importable in every build.
What it adds is the runtime's retry and a status line while the download runs.
"""

from __future__ import annotations

import importlib
from collections.abc import Sequence
from typing import TYPE_CHECKING, Final, Protocol, cast

if TYPE_CHECKING:
    from collections.abc import Awaitable

PACKAGES_MODULE: Final[str] = "textual_wasm_packages"
"""Name the page registers its installer under via `pyodide.registerJsModule`. Duplicated in
`boot.mjs` as `PACKAGES_MODULE`; a test asserts the two agree."""


class InstallError(RuntimeError):
    """micropip could not install the requirements, after the runtime's one retry."""


class PackagesHost(Protocol):
    """The page's installer: `installRequirements` from `boot.mjs`, bound to this runtime."""

    def install(self, requirements: object, /) -> Awaitable[None]:
        """Resolve once every requirement is installed; reject with micropip's error."""
        ...


def _host() -> PackagesHost:
    """The page's installer.

    Raises:
        InstallError: Outside a browser build, where nothing registers it.
    """
    try:
        module = importlib.import_module(PACKAGES_MODULE)
    except ImportError as error:
        raise InstallError(
            f"no {PACKAGES_MODULE!r} module: installing packages at run time needs a browser "
            "build, whose boot registers it"
        ) from error
    return cast("PackagesHost", module)


async def install(requirements: Sequence[str]) -> None:
    """Install `requirements` with micropip, from PyPI and Pyodide's own package set.

    The requirements are passed to micropip as they are. Validating them is the caller's
    job, because only the caller knows how far they are trusted.

    Raises:
        InstallError: If the install failed, with micropip's message.
    """
    if not requirements:
        return
    from pyodide.ffi import JsException, to_js  # noqa: PLC0415 - exists only inside Pyodide

    try:
        await _host().install(to_js(list(requirements)))
    except JsException as error:
        raise InstallError(str(error)) from error
