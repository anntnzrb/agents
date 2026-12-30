"""Open URLs with a typed response."""

import os
import ssl
import urllib.request
from pathlib import Path
from typing import TYPE_CHECKING, cast, override

if TYPE_CHECKING:
    from http.client import HTTPResponse


_SYSTEM_CA_BUNDLE = Path("/etc/ssl/certs/ca-certificates.crt")


def use_system_certificates() -> None:
    """Point OpenSSL to the system bundle when its own store is empty.

    uv's Python on NixOS looks for certificates in a directory that is not there.
    """
    if os.environ.get("SSL_CERT_FILE") or os.environ.get("SSL_CERT_DIR"):
        return
    paths = ssl.get_default_verify_paths()
    if paths.cafile or (paths.capath and any(Path(paths.capath).glob("*.[0-9]"))):
        return
    if _SYSTEM_CA_BUNDLE.is_file():
        os.environ["SSL_CERT_FILE"] = str(_SYSTEM_CA_BUNDLE)


class _SameHost(urllib.request.HTTPRedirectHandler):
    """Refuses redirects, because urllib would send the key along."""

    @override
    def redirect_request(self, *_args: object, **_kwargs: object) -> None:
        """Turn the redirect into an HTTPError."""


def fetch(url: str, wait_s: float) -> HTTPResponse:
    """Read a public URL. The caller closes the response."""
    return cast("HTTPResponse", urllib.request.urlopen(url, timeout=wait_s))


def fetch_private(request: urllib.request.Request, wait_s: float) -> HTTPResponse:
    """Send a request that carries a key, only to the host it names."""
    opener = urllib.request.build_opener(_SameHost)
    return cast("HTTPResponse", opener.open(request, timeout=wait_s))
