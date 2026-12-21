"""The packages a playground program declares: finding the block, and what is refused.

Everything here guards input that arrives in someone else's link, so most of the file is
refusals, one per way an entry could make micropip fetch something other than a PyPI package.
"""

from __future__ import annotations

import contextlib
import random
import re
import time
from pathlib import Path
from typing import Any

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from playground_runner.dependencies import (
    MAX_BLOCK_BYTES,
    MAX_DEPENDENCIES,
    MAX_REQUIREMENT_CHARS,
    Block,
    MetadataError,
    ScriptMetadata,
    check_runtime,
    find_blocks,
    parse_requirement,
    read,
)
from textual_wasm import node

REFERENCE_REGEX = r"(?m)^# /// (?P<type>[a-zA-Z0-9-]+)$\s(?P<content>(^#(| .*)$\s)+)^# ///$"
"""PEP 723's reference implementation (peps/pep-0723.rst:203 at python/peps 8e4f0b0)."""


def _reference(source: str) -> tuple[Block, ...]:
    return tuple(
        Block(match.group("type"), match.group("content"))
        for match in re.finditer(REFERENCE_REGEX, source)
    )


HELLO_PROGRAM = "from textual.app import App\n\n\nclass Hello(App[None]):\n    pass\n"


def _program(*dependencies: str, extra: str = "") -> str:
    listed = ", ".join(f'"{entry}"' for entry in dependencies)
    return f"# /// script\n# dependencies = [{listed}]\n{extra}# ///\nimport textual\n"


# --- finding the block ------------------------------------------------------------------


def test_a_program_without_a_block_declares_nothing() -> None:
    assert read("from textual.app import App\n") is None


def test_dependencies_are_read() -> None:
    metadata = read(_program("pyfiglet==1.0.4", "humanize>=4"))
    assert metadata is not None
    assert [str(requirement) for requirement in metadata.dependencies] == [
        "pyfiglet==1.0.4",
        "humanize>=4",
    ]


def test_other_keys_are_ignored() -> None:
    metadata = read(_program("humanize", extra="# [tool.anything]\n# x = 1\n"))
    assert metadata is not None
    assert len(metadata.dependencies) == 1


def test_a_block_of_another_type_is_not_the_script_block() -> None:
    assert read('# /// other\n# dependencies = ["humanize"]\n# ///\n') is None


def test_two_script_blocks_are_refused() -> None:
    with pytest.raises(MetadataError, match="2 '# /// script' blocks"):
        read(_program("humanize") + _program("pyfiglet"))


def test_a_block_that_is_not_toml_is_refused() -> None:
    with pytest.raises(MetadataError, match="not valid TOML"):
        read("# /// script\n# dependencies = [\n# ///\n")


@pytest.mark.parametrize("value", ['"humanize"', "[1, 2]", '[["humanize"]]'])
def test_dependencies_must_be_a_list_of_strings(value: str) -> None:
    with pytest.raises(MetadataError, match="list of strings"):
        read(f"# /// script\n# dependencies = {value}\n# ///\n")


def test_an_oversized_block_is_refused() -> None:
    padding = "".join(f"# x{index} = {'0' * 40}\n" for index in range(MAX_BLOCK_BYTES // 40))
    with pytest.raises(MetadataError, match="over 4096 bytes"):
        read(_program("humanize", extra=padding))


def test_too_many_dependencies_are_refused() -> None:
    names = [f"package-{index}" for index in range(MAX_DEPENDENCIES + 1)]
    with pytest.raises(MetadataError, match="at most 10"):
        read(_program(*names))


# Lines that exercise every branch of the grammar: headers of two types, the closing line,
# both content shapes, a comment that is not content, code, and a carriage return.
_LINES = st.sampled_from(
    ["# /// script", "# /// a-b", "# ///", "#", "# x = 1", "#x", "code", "", "# ///\r", " # ///"]
)


@settings(max_examples=2000, deadline=None)
@given(st.lists(_LINES, max_size=14), st.booleans())
def test_the_reader_finds_what_the_reference_regex_finds(lines: list[str], newline: bool) -> None:
    source = "\n".join(lines) + ("\n" if newline else "")
    assert find_blocks(source) == _reference(source)


@settings(max_examples=300, deadline=None)
@given(st.text(max_size=300))
def test_any_text_is_read_or_refused_but_never_crashes(source: str) -> None:
    with contextlib.suppress(MetadataError):
        read(source)


def test_the_reader_is_linear_on_a_hostile_source() -> None:
    """The reference regex backtracks over every header below each header: on 120 000 lines
    of ``# /// a`` that is 10^10 steps. The reader has to stay well under a second."""
    source = "# /// a\n" * 120_000
    started = time.perf_counter()
    assert find_blocks(source) == ()
    assert time.perf_counter() - started < 1.0


# --- refusing what is not a plain PyPI requirement --------------------------------------


@pytest.mark.parametrize(
    "entry",
    [
        "https://evil.example/pkg-1.0-py3-none-any.whl",
        "pkg @ https://evil.example/pkg-1.0-py3-none-any.whl",
        "pkg-1.0-py3-none-any.whl",
        "emfs:/tmp/pkg-1.0-py3-none-any.whl",
        "--index-url https://evil.example/simple pkg",
        "-r requirements.txt",
        'pkg; sys_platform == "emscripten"',
        "../pkg",
        "",
        "pkg[bold]]",
        "[bold]red[/bold]",
    ],
)
def test_entries_that_are_not_a_pypi_requirement_are_refused(entry: str) -> None:
    with pytest.raises(MetadataError):
        parse_requirement(entry)


@pytest.mark.parametrize(
    "entry", ["humanize===4.12.3", "x===//evil.example/x-1.0-py3-none-any.whl"]
)
def test_arbitrary_equality_is_refused(entry: str) -> None:
    """`===` takes any string as its version, the one operator `packaging` does not check."""
    with pytest.raises(MetadataError, match="==="):
        parse_requirement(entry)


def test_an_overlong_entry_is_refused() -> None:
    with pytest.raises(MetadataError, match="over 200 characters"):
        parse_requirement("a" * (MAX_REQUIREMENT_CHARS + 1))


@pytest.mark.parametrize(
    "entry", ["humanize", "pyfiglet==1.0.4", "rich[jupyter]>=13", "Some.Package_name~=1.2"]
)
def test_plain_requirements_are_accepted(entry: str) -> None:
    assert (
        parse_requirement(entry).name
        == entry.partition("[")[0].split("=")[0].split(">")[0].split("~")[0]
    )


# --- the runtime the program has to fit -------------------------------------------------


def _metadata(*entries: str, requires_python: str | None = None) -> ScriptMetadata:
    source = _program(*entries)
    if requires_python is not None:
        source = source.replace("# ///\n", f'# requires-python = "{requires_python}"\n# ///\n', 1)
    metadata = read(source)
    assert metadata is not None
    return metadata


def _installed(name: str) -> str | None:
    return {"textual": "8.2.8", "rich": "15.0.0"}.get(name)


def test_a_dependency_the_runtime_satisfies_is_accepted() -> None:
    check_runtime(_metadata("textual", "rich>=15"), installed=_installed)


def test_a_dependency_that_would_replace_the_runtime_is_refused() -> None:
    with pytest.raises(MetadataError, match=r"rich==15\.0\.0"):
        check_runtime(_metadata("rich<14"), installed=_installed)


def test_requires_python_is_checked() -> None:
    check_runtime(
        _metadata(requires_python=">=3.12"), installed=_installed, python_version="3.14.2"
    )
    with pytest.raises(MetadataError, match="requires Python"):
        check_runtime(
            _metadata(requires_python="<3.10"), installed=_installed, python_version="3.14.2"
        )


def test_an_unusable_requires_python_is_refused() -> None:
    with pytest.raises(MetadataError, match="not a version specifier"):
        _metadata(requires_python="three")


# --- the page's reader agrees with this one ---------------------------------------------


def _page(sources: list[str], writes: list[dict[str, object]]) -> dict[str, Any]:
    """Run `playground/src/dependencies.mjs` over `sources` and `writes` in Node."""
    available = node.availability([])
    if available.node is None:
        pytest.skip(f"no Node binary: {available.reason}")
    result = node.run_harness(
        "dependencies-cases.mjs",
        {"sources": sources, "writes": writes},
        node=available.node,
        directory=Path(__file__).parent / "harness",
    )
    assert result.ok, result.stderr
    return result.payload


def _generated_sources(count: int) -> list[str]:
    """Sources from the same line alphabet as the property test, fixed by a seed so a
    failure names the same source on every run."""
    rng = random.Random(723)  # noqa: S311 - a fixed seed for test inputs, not a secret
    alphabet = ["# /// script", "# /// a-b", "# ///", "#", "# x = 1", "#x", "code", "", "# ///\r"]
    return [
        "\n".join(rng.choices(alphabet, k=rng.randrange(14))) + rng.choice(["", "\n"])
        for _ in range(count)
    ]


def test_the_page_finds_the_blocks_the_runner_finds() -> None:
    sources = _generated_sources(2000)
    page = _page(sources, [])
    for source, blocks in zip(sources, page["blocks"], strict=True):
        assert [Block(block["type"], block["content"]) for block in blocks] == list(
            find_blocks(source)
        ), source


def test_the_page_never_misses_a_block_the_runner_would_install_from() -> None:
    """The prompt before a link runs is decided by `doesDeclarePackages`; it must be true for
    every source in which the runner finds a script block."""
    sources = _generated_sources(2000)
    page = _page(sources, [])
    for source, declares in zip(sources, page["declares"], strict=True):
        if any(block.type == "script" for block in find_blocks(source)):
            assert declares, source


def test_the_page_lists_what_the_runner_installs() -> None:
    sources = [
        _program("humanize", "pyfiglet==1.0.4"),
        _program("rich[jupyter]>=13", extra="# requires-python = '>=3.12'\n"),
        HELLO_PROGRAM,
    ]
    page = _page(sources, [])
    for source, read_back in zip(sources, page["reads"], strict=True):
        metadata = read(source)
        expected = [] if metadata is None else [str(entry) for entry in metadata.dependencies]
        assert read_back == {"dependencies": expected, "problem": None}


@pytest.mark.parametrize(
    ("source", "dependencies"),
    [
        (HELLO_PROGRAM, ["humanize==4.12.0"]),
        (_program("humanize"), ["humanize", "pyfiglet==1.0.4"]),
        (_program("humanize", extra="# requires-python = '>=3.12'\n"), []),
        (_program("humanize"), []),
    ],
    ids=["insert", "extend", "empty-keeps-other-keys", "empty-removes-block"],
)
def test_what_the_page_writes_the_runner_reads(source: str, dependencies: list[str]) -> None:
    (written,) = _page([], [{"source": source, "dependencies": dependencies}])["written"]
    metadata = read(written)
    read_back = [] if metadata is None else [str(entry) for entry in metadata.dependencies]
    assert read_back == dependencies
    assert written.endswith("import textual\n" if source != HELLO_PROGRAM else HELLO_PROGRAM)
