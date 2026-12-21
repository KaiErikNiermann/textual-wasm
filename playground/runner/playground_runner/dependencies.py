"""The packages a playground program declares, read and checked before anything is fetched.

A program names its packages in a PEP 723 inline script metadata block, the standard way a
single-file script says what it needs::

    # /// script
    # dependencies = ["pyfiglet==1.0.4"]
    # ///

The program arrives in a link, so all of this is someone else's input. Everything here runs
before a single request is made, and refuses rather than repairs: an entry that is not a plain
PyPI requirement is reported, never rewritten into one.

The block is found as PEP 723's reference implementation finds it (peps/pep-0723.rst, lines
203-219 at python/peps 8e4f0b0), but not with its regex. That regex,
``(?m)^# /// (?P<type>[a-zA-Z0-9-]+)$\\s(?P<content>(^#(| .*)$\\s)+)^# ///$``, lets the
content group swallow the closing line and backtrack, so a source of many ``# /// x`` lines
costs time quadratic in its length. `find_blocks` gives the same matches in one pass over the
lines; a property test holds the two to agreement.
"""

from __future__ import annotations

import dataclasses
import importlib.metadata
import platform
import re
import tomllib
from collections.abc import Callable
from typing import Final, cast

from packaging.requirements import InvalidRequirement, Requirement
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.utils import canonicalize_name

BLOCK_TYPE: Final[str] = "script"
"""The PEP 723 block type that carries dependencies."""

MAX_DEPENDENCIES: Final[int] = 10
"""More than any program written in a playground needs, and few enough to read in a prompt."""

MAX_REQUIREMENT_CHARS: Final[int] = 200
"""Longer than any real name with extras and a version range."""

MAX_BLOCK_BYTES: Final[int] = 4096
"""A block that size already holds far more than ten requirements."""

_HEADER: Final = re.compile(r"# /// ([a-zA-Z0-9-]+)")
_CLOSE: Final[str] = "# ///"


class MetadataError(ValueError):
    """The program's script metadata cannot be used. The message says why, for the reader."""


@dataclasses.dataclass(frozen=True, slots=True)
class Block:
    """One PEP 723 block: its type and its content with the comment prefixes still on."""

    type: str
    content: str


@dataclasses.dataclass(frozen=True, slots=True)
class ScriptMetadata:
    """What a program's ``script`` block declares, validated."""

    dependencies: tuple[Requirement, ...]
    requires_python: SpecifierSet | None


def _is_content(line: str) -> bool:
    """Matches ``^#(| .*)$`` from the reference regex (the line's newline is checked apart)."""
    return line == "#" or line.startswith("# ")


def find_blocks(source: str) -> tuple[Block, ...]:
    """Every PEP 723 block in ``source``, as ``re.finditer`` with the reference regex finds them.

    The regex needs each header and content line to end in a newline, and allows the closing
    line to end the string instead. Its greedy content group takes the longest run of comment
    lines and backtracks to the *last* ``# ///`` in that run, so that is the closing line here
    too. ``run_end`` and ``last_close`` are computed once, so no header rescans the lines below
    it.
    """
    lines = source.split("\n")
    count = len(lines)
    # A line ends in a newline unless it is the last; only such lines can be header or content.
    run_end = [count] * (count + 1)
    for index in range(count - 1, -1, -1):
        is_content = index < count - 1 and _is_content(lines[index])
        run_end[index] = run_end[index + 1] if is_content else index
    last_close: list[int] = [-1] * count
    previous = -1
    for index, line in enumerate(lines):
        if line == _CLOSE:
            previous = index
        last_close[index] = previous

    blocks: list[Block] = []
    index = 0
    while index < count - 1:
        header = _HEADER.fullmatch(lines[index])
        close = _closing_line(lines, index, run_end, last_close) if header else -1
        if header is None or close < 0:
            index += 1
            continue
        blocks.append(
            Block(header.group(1), "".join(f"{line}\n" for line in lines[index + 1 : close]))
        )
        index = close + 1
    return tuple(blocks)


def _closing_line(lines: list[str], header: int, run_end: list[int], last_close: list[int]) -> int:
    """The closing line of the block whose header is at ``header``, or -1 if it has none.

    The run of content lines starts right below the header; the closing line is the last
    ``# ///`` inside it, or the unterminated last line of the source if the run reaches it.
    At least one content line has to come first.
    """
    end = run_end[header + 1]
    if end == len(lines) - 1 and lines[end] == _CLOSE and end >= header + 2:
        return end
    close = last_close[end - 1] if end - 1 > header else -1
    return close if close >= header + 2 else -1


def _uncomment(content: str) -> str:
    """The block's TOML: each line without its ``# `` (or bare ``#``), as PEP 723 says."""
    return "".join(
        line[2:] if line.startswith("# ") else line[1:]
        for line in content.splitlines(keepends=True)
    )


def read(source: str) -> ScriptMetadata | None:
    """The program's ``script`` block, validated, or None if it has none.

    Raises:
        MetadataError: If there are two ``script`` blocks, the block is too large or not
            TOML, or a key PEP 723 defines has the wrong type or an unusable value.
    """
    blocks = [block for block in find_blocks(source) if block.type == BLOCK_TYPE]
    if not blocks:
        return None
    if len(blocks) > 1:
        raise MetadataError(
            f"the program has {len(blocks)} '# /// script' blocks; PEP 723 allows one"
        )
    content = blocks[0].content
    if len(content.encode()) > MAX_BLOCK_BYTES:
        raise MetadataError(f"the '# /// script' block is over {MAX_BLOCK_BYTES} bytes")
    try:
        table = tomllib.loads(_uncomment(content))
    except tomllib.TOMLDecodeError as error:
        raise MetadataError(f"the '# /// script' block is not valid TOML: {error}") from error
    return ScriptMetadata(
        dependencies=_dependencies(table.get("dependencies", [])),
        requires_python=_requires_python(table.get("requires-python")),
    )


def _dependencies(value: object) -> tuple[Requirement, ...]:
    items = cast("list[object]", value) if isinstance(value, list) else None
    entries = [item for item in items or () if isinstance(item, str)]
    if items is None or len(entries) != len(items):
        raise MetadataError("'dependencies' must be a list of strings")
    if len(entries) > MAX_DEPENDENCIES:
        raise MetadataError(
            f"the program declares {len(entries)} dependencies; the playground installs at most "
            f"{MAX_DEPENDENCIES}"
        )
    return tuple(parse_requirement(entry) for entry in entries)


def _requires_python(value: object) -> SpecifierSet | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise MetadataError("'requires-python' must be a string")
    try:
        return SpecifierSet(value)
    except InvalidSpecifier as error:
        raise MetadataError(f"'requires-python' is not a version specifier: {value!r}") from error


def parse_requirement(entry: str) -> Requirement:
    """One dependency, if it is a plain PyPI requirement: a name, extras and versions only.

    Raises:
        MetadataError: For anything micropip would fetch from somewhere other than PyPI or
            Pyodide's own package set, and for anything else this does not let through.
    """
    if len(entry) > MAX_REQUIREMENT_CHARS:
        raise MetadataError(
            f"dependency {entry[:40]!r}... is over {MAX_REQUIREMENT_CHARS} characters"
        )
    try:
        requirement = Requirement(entry)
    except InvalidRequirement as error:
        raise MetadataError(
            f"dependency {entry!r} is not a package name with an optional version: {error}"
        ) from error
    if requirement.url is not None:
        raise MetadataError(
            f"dependency {entry!r} names a URL; the playground installs only from PyPI"
        )
    if requirement.marker is not None:
        raise MetadataError(
            f"dependency {entry!r} has an environment marker, which is not supported"
        )
    # micropip fetches a requirement whose name ends in .whl as a URL relative to the page
    # (micropip 0.11.1, transaction.py:83-88), and PEP 508 allows that name.
    if requirement.name.lower().endswith(".whl"):
        raise MetadataError(f"dependency {entry!r} is a wheel file name, not a package name")
    # `===` compares as a raw string with no PEP 440 syntax, so its "version" can be a path
    # or a URL fragment. micropip would only look it up on the index, but nothing in the
    # playground needs it, and every other operator's version is checked by `packaging`.
    if any(specifier.operator == "===" for specifier in requirement.specifier):
        raise MetadataError(f"dependency {entry!r} uses '===', which is not supported")
    return requirement


def _installed_version(name: str) -> str | None:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def check_runtime(
    metadata: ScriptMetadata,
    *,
    installed: Callable[[str], str | None] = _installed_version,
    python_version: str | None = None,
) -> None:
    """Refuse what would need a different runtime from the one the playground has.

    A dependency on a package the build already installs is fine when the installed version
    satisfies it - ``dependencies = ["textual"]`` is how PEP 723 scripts are written. One
    that needs another version would mean replacing a package the runtime itself is running
    on, which micropip also refuses (``reinstall`` stays False), but only after fetching
    metadata; saying so here costs no request and names both sides.

    Raises:
        MetadataError: If ``requires-python`` excludes this interpreter, or a dependency
            excludes the installed version of a package the runtime has.
    """
    version = python_version or platform.python_version()
    if metadata.requires_python is not None and not metadata.requires_python.contains(
        version, prereleases=True
    ):
        raise MetadataError(
            f"the program requires Python {metadata.requires_python}; the playground runs {version}"
        )
    for requirement in metadata.dependencies:
        present = installed(canonicalize_name(requirement.name))
        if present is not None and not requirement.specifier.contains(present, prereleases=True):
            raise MetadataError(
                f"dependency {str(requirement)!r} conflicts with {requirement.name}=={present}, "
                "which the playground itself runs on and cannot replace"
            )
