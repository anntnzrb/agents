# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
# Copyright 2026 Vals-live contributors.
"""Run vals-live without installing a package."""

import os
import ssl
import sys
from pathlib import Path

SKILL_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_DIR / "lib"))

from vals_live.cli import main

SYSTEM_CA_BUNDLE = Path("/etc/ssl/certs/ca-certificates.crt")


def ensure_ca_bundle() -> None:
    """Use the system CA bundle when OpenSSL's default store has no certificates.

    uv's standalone Python looks for /etc/ssl/cert.pem and hashed files in
    /etc/ssl/certs. NixOS has neither, only a bundle file. An explicit trust
    setting or a usable default store is left alone.
    """
    if os.environ.get("SSL_CERT_FILE") or os.environ.get("SSL_CERT_DIR"):
        return
    paths = ssl.get_default_verify_paths()
    if paths.cafile or (paths.capath and any(Path(paths.capath).glob("*.[0-9]"))):
        return
    if SYSTEM_CA_BUNDLE.is_file():
        os.environ["SSL_CERT_FILE"] = str(SYSTEM_CA_BUNDLE)


if __name__ == "__main__":
    ensure_ca_bundle()
    raise SystemExit(main())
