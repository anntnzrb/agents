# Copyright (c) 2026
"""Check that the CLI entrypoint finds CA certificates on NixOS."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

CLI = Path(__file__).resolve().parents[1] / "scripts" / "cli.py"
SYSTEM_CA_BUNDLE = str(Path("/etc/ssl/certs/ca-certificates.crt"))

# Runs the real entrypoint with a faked OpenSSL store and system bundle, then
# reports the trust setting that later HTTPS requests in the process would use.
DRIVER = """
import os, runpy, ssl, sys
from pathlib import Path

cli, cafile, capath, bundle, has_bundle, *args = sys.argv[1:]
paths = ssl.get_default_verify_paths()._replace(
    cafile=cafile or None, capath=capath or None
)
ssl.get_default_verify_paths = lambda: paths
is_file = Path.is_file
Path.is_file = lambda self, **kwargs: (
    has_bundle == "yes" if str(self) == bundle else is_file(self, **kwargs)
)
sys.argv = [cli, *args]
sys.path.insert(0, str(Path(cli).parent))
try:
    runpy.run_path(cli, run_name="__main__")
except SystemExit:
    pass
print()
print(os.environ.get("SSL_CERT_FILE", "unset"))
"""


def _trust_file(
    *, cafile: str = "", capath: str = "", bundle: bool = True, **env: str
) -> str:
    """Return SSL_CERT_FILE as the entrypoint leaves it."""
    inherited = {
        key: value
        for key, value in os.environ.items()
        if key not in {"SSL_CERT_FILE", "SSL_CERT_DIR"}
    }
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            DRIVER,
            str(CLI),
            cafile,
            capath,
            SYSTEM_CA_BUNDLE,
            "yes" if bundle else "no",
            "trigger-eval",
            "--help",
        ],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
        env=inherited | env,
    )
    return proc.stdout.splitlines()[-1]


def test_empty_default_store_uses_system_bundle(tmp_path: Path) -> None:
    """NixOS has a capath directory without hashed certificates."""
    assert _trust_file(capath=str(tmp_path)) == SYSTEM_CA_BUNDLE


def test_explicit_trust_settings_win() -> None:
    """Never replace or widen trust that the user configured."""
    assert _trust_file(SSL_CERT_FILE="/explicit") == "/explicit"
    assert _trust_file(SSL_CERT_DIR="/explicit") == "unset"


@pytest.mark.parametrize("store", ["cafile", "hashed capath", "no bundle"])
def test_other_platforms_are_unchanged(tmp_path: Path, store: str) -> None:
    """A usable default store or a missing bundle leaves the setting alone."""
    if store == "hashed capath":
        (tmp_path / "0a1b2c3d.0").touch()
    trust_file = _trust_file(
        cafile="/default.pem" if store == "cafile" else "",
        capath=str(tmp_path),
        bundle=store != "no bundle",
    )
    assert trust_file == "unset"
