"""The runtime's entry script: how it turns a `module:Attribute` reference into an app."""

from __future__ import annotations

import asyncio
import re
import runpy
from collections.abc import Callable, Coroutine
from pathlib import Path
from typing import Any, cast

from textual.app import App

import textual_wasm
from textual_wasm import packages

ENTRY = Path(textual_wasm.__file__).parent / "assets" / "entry.py"


class Plain(App[None]):
    """An app named by its class."""


def sync_factory() -> App[None]:
    return Plain()


async def async_factory() -> App[None]:
    await asyncio.sleep(0)
    return Plain()


def _build_app() -> Callable[[str], Coroutine[Any, Any, Any]]:
    """`build_app` from the shipped asset, run as the page runs it rather than imported."""
    namespace = runpy.run_path(str(ENTRY))
    return cast("Callable[[str], Coroutine[Any, Any, Any]]", namespace["build_app"])


def test_a_class_is_instantiated() -> None:
    assert isinstance(asyncio.run(_build_app()(f"{__name__}:Plain")), Plain)


def test_a_factory_is_called() -> None:
    assert isinstance(asyncio.run(_build_app()(f"{__name__}:sync_factory")), Plain)


def test_an_async_factory_is_awaited() -> None:
    assert isinstance(asyncio.run(_build_app()(f"{__name__}:async_factory")), Plain)


def test_the_page_registers_the_module_the_python_side_imports() -> None:
    """Two spellings of one name, in two languages: a rename on one side alone would only
    show as an install that cannot find its host, inside a browser."""
    boot = (ENTRY.parent / "boot.mjs").read_text(encoding="utf-8")
    match = re.search(r'^export const PACKAGES_MODULE = "([^"]+)";$', boot, re.MULTILINE)
    assert match is not None
    assert match.group(1) == packages.PACKAGES_MODULE
