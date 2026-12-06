"""The page's Content Security Policy: what it allows, where it goes, and when it is refused.

That the policy blocks what it should in a real browser is `test_playground_browser.py`'s
job; this checks the policy text and the build options around it.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from typer.testing import CliRunner

from textual_wasm import bundler, csp
from textual_wasm.cli import app

ENTRY = "textual_wasm.app:SpikeApp"
PACKAGE = Path("src/textual_wasm")
CDN = "https://cdn.jsdelivr.net"


def _directives(content: str) -> dict[str, list[str]]:
    return {
        name: values for name, *values in (directive.split() for directive in content.split(";"))
    }


def _policy(
    *, installs_packages: bool = True, connect: tuple[str, ...] = (), site: tuple[str, ...] = ()
) -> dict[str, list[str]]:
    loads = csp.PageLoads(
        script_urls=(f"{CDN}/pyodide/v1/full/", f"{CDN}/npm/x/lib/x.mjs"),
        style_urls=(f"{CDN}/npm/x/css/x.css",),
        runtime_url=f"{CDN}/pyodide/v1/full/",
        installs_packages=installs_packages,
    )
    return _directives(csp.policy(loads, connect=connect, site=site))


def test_everything_not_named_falls_to_none() -> None:
    assert _policy()["default-src"] == ["'none'"]


def test_scripts_come_from_the_page_and_the_cdn_and_eval_stays_blocked() -> None:
    scripts = _policy()["script-src"]
    assert scripts == ["'self'", CDN, "'wasm-unsafe-eval'"]
    assert "'unsafe-eval'" not in scripts


def test_requests_reach_pypi_only_when_the_build_installs_packages() -> None:
    assert _policy()["connect-src"] == [
        "'self'",
        CDN,
        "https://pypi.org",
        "https://files.pythonhosted.org",
    ]
    assert _policy(installs_packages=False)["connect-src"] == ["'self'", CDN]


def test_extra_origins_are_added_once() -> None:
    connect = _policy(connect=("https://api.example.com", CDN))["connect-src"]
    assert connect.count(CDN) == 1
    assert connect[-1] == "https://api.example.com"


def test_the_site_origin_is_listed_wherever_self_is() -> None:
    site = "https://example.github.io"
    for name, values in _policy(site=(site,)).items():
        assert ("'self'" in values) == (site in values), name


def test_documents_cannot_be_rebased_or_submit_forms() -> None:
    directives = _policy()
    assert directives["base-uri"] == ["'none'"]
    assert directives["form-action"] == ["'none'"]
    assert directives["worker-src"] == ["'self'"]


@pytest.mark.parametrize(
    "origin", ["https://api.example.com", "wss://live.example.com:8443", "http://127.0.0.1:9000"]
)
def test_an_origin_is_accepted(origin: str) -> None:
    assert csp.check_origin(origin) == origin


@pytest.mark.parametrize(
    "origin",
    [
        "api.example.com",
        "*",
        "'unsafe-inline'",
        "https://*.example.com",
        "https://api.example.com/v1",
        "https://api.example.com?key=1",
        "ftp://files.example.com",
        "data:",
    ],
)
def test_anything_but_an_origin_is_refused(origin: str) -> None:
    with pytest.raises(csp.PolicyError):
        csp.check_origin(origin)


def test_the_policy_goes_right_after_the_charset() -> None:
    page = '<!doctype html><html><head>\n<meta charset="utf-8" />\n<link rel="x"></head></html>'
    injected = csp.inject(page, "default-src 'none'")
    charset = injected.index("charset")
    policy = injected.index("Content-Security-Policy")
    assert charset < policy < injected.index("<link")


def test_without_a_charset_the_policy_opens_the_head() -> None:
    injected = csp.inject('<html><head lang="en"><script src="x"></script></head>', "a")
    assert re.search(r'<head lang="en">\s*<meta http-equiv="Content-Security-Policy"', injected)


def test_a_page_without_a_head_is_refused() -> None:
    with pytest.raises(csp.PolicyError, match="no <head>"):
        csp.inject("<html><body></body></html>", "a")


# --- the build option --------------------------------------------------------------------


def _build(output: Path, **options: object) -> bundler.BuildResult:
    return bundler.build(
        bundler.BuildSpec(entry=ENTRY, package=PACKAGE, output=output, **options)  # pyright: ignore[reportArgumentType]
    )


def test_a_build_with_the_policy_puts_it_before_anything_the_page_loads(
    tmp_path: Path,
) -> None:
    page = _build(tmp_path / "site", content_security_policy=True).output / "index.html"
    text = page.read_text(encoding="utf-8")
    policy = text.index('http-equiv="Content-Security-Policy"')
    assert policy < text.index('<link rel="stylesheet"') < text.index("<script")
    content = re.search(r'Content-Security-Policy" content="([^"]+)"', text)
    assert content is not None
    connect = _directives(content.group(1))["connect-src"]
    # Derived from the manifest: Pyodide's CDN, and PyPI because every build installs Textual.
    assert connect == ["'self'", CDN, "https://pypi.org", "https://files.pythonhosted.org"]


def test_a_build_without_the_policy_has_none(tmp_path: Path) -> None:
    page = _build(tmp_path / "site").output / "index.html"
    assert "Content-Security-Policy" not in page.read_text(encoding="utf-8")


@pytest.mark.parametrize(
    ("options", "message"),
    [
        ({"content_security_policy": True, "worker": True}, "does not reach a worker"),
        ({"connect_origins": ("https://api.example.com",)}, "without a policy"),
        ({"site_origins": ("https://example.github.io",)}, "without a policy"),
        (
            {"content_security_policy": True, "site_origins": ("https://x.io/docs/",)},
            "path",
        ),
        (
            {"content_security_policy": True, "connect_origins": ("api.example.com",)},
            "is not an origin",
        ),
    ],
)
def test_contradictory_policy_options_are_refused_before_writing(
    tmp_path: Path, options: dict[str, object], message: str
) -> None:
    with pytest.raises(csp.PolicyError, match=message):
        _build(tmp_path / "site", **options)
    assert not (tmp_path / "site").exists()


def test_the_command_line_reports_a_refused_policy_option(tmp_path: Path) -> None:
    result = CliRunner().invoke(
        app,
        [
            "build",
            ENTRY,
            str(PACKAGE),
            "-o",
            str(tmp_path / "site"),
            "--csp-connect",
            "https://api.example.com",
        ],
    )
    assert result.exit_code == 2
    assert "without a policy" in result.output
