"""URL validation unit checks for web_fetch (no network)."""
from __future__ import annotations

import os
import sys

# Ensure repo root on path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from backend.web_fetch import validate_fetch_url  # noqa: E402


def expect_fail(url: str) -> None:
    try:
        validate_fetch_url(url)
    except ValueError:
        return
    raise AssertionError(f"expected failure for {url!r}")


def expect_ok(url: str, contains: str = "https://") -> None:
    out = validate_fetch_url(url)
    assert out.startswith(contains), out


def main() -> None:
    expect_fail("http://example.com/")
    expect_fail("https://127.0.0.1/")
    expect_fail("https://localhost/")
    expect_fail("https://192.168.1.1/")
    expect_fail("https://user:pass@example.com/")
    expect_fail("https://example.com:8443/")
    expect_ok("https://example.com/path?q=1")
    # Allowlist
    os.environ["WEB_FETCH_ALLOW_HOSTS"] = "example.com"
    # settings already constructed — re-import config field via module settings mutation
    from backend import config as cfg

    cfg.settings.web_fetch_allow_hosts = ["example.com"]
    expect_ok("https://example.com/a")
    expect_fail("https://other.com/")
    cfg.settings.web_fetch_allow_hosts = ["*.example.com"]
    expect_ok("https://www.example.com/")
    expect_ok("https://example.com/")
    expect_fail("https://notexample.com/")
    cfg.settings.web_fetch_allow_hosts = []
    print("ok")


if __name__ == "__main__":
    main()
