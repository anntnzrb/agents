"""Tests for scripts/transcript_harvest.py; network edges use a loopback fixture."""

import importlib.util
import json
import os
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from socketserver import TCPServer
from typing import (
    TYPE_CHECKING,
    ClassVar,
    Protocol,
    TypeIs,
    final,
    override,
    runtime_checkable,
)

if TYPE_CHECKING:
    from types import ModuleType

SCRIPT = Path(__file__).parent.parent / "scripts" / "transcript_harvest.py"


@final
class LoopbackServer(HTTPServer):
    """Skip HTTPServer's reverse DNS lookup, which can stall for 35 seconds."""

    @override
    def server_bind(self) -> None:
        TCPServer.server_bind(self)
        self.server_name = "127.0.0.1"
        self.server_port = self.server_address[1]


@runtime_checkable
class _HarvestModule(Protocol):
    def normalize_video_id(self, raw: str) -> str | None: ...

    def parse_timedtext_xml(self, xml_text: str) -> list[dict[str, object]]: ...

    def caption_track_url(self, player: dict[str, object]) -> str | None: ...

    def extract_meta(
        self, player: dict[str, object], video_id: str
    ) -> dict[str, object]: ...


def _is_str_dict(val: object) -> TypeIs[dict[str, object]]:
    return isinstance(val, dict)


def _load_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "transcript_harvest_under_test", SCRIPT
    )
    assert spec is not None, f"cannot load {SCRIPT}"
    assert spec.loader is not None, f"cannot load {SCRIPT}"
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _module() -> _HarvestModule:
    module = _load_module()
    if not isinstance(module, _HarvestModule):
        raise TypeError(f"{module} does not implement the harvest protocol")
    return module


def test_normalize_video_id_accepts_common_forms() -> None:
    mod = _module()
    assert mod.normalize_video_id("dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    assert (
        mod.normalize_video_id("https://www.youtube.com/watch?v=dQw4w9WgXcQ")
        == "dQw4w9WgXcQ"
    )
    assert mod.normalize_video_id("https://youtu.be/dQw4w9WgXcQ") == "dQw4w9WgXcQ"
    assert (
        mod.normalize_video_id("https://www.youtube.com/shorts/dQw4w9WgXcQ")
        == "dQw4w9WgXcQ"
    )
    assert mod.normalize_video_id("not a video id") is None


def test_parse_timedtext_xml_extracts_snippets_in_order() -> None:
    mod = _module()
    xml = (
        '<transcript><text start="1.5" dur="2.0">hello there</text>'
        '<text start="3.4" dur="1.0">world</text>'
        '<text start="4.4" dur="0.5"></text></transcript>'
    )
    snippets = mod.parse_timedtext_xml(xml)
    assert len(snippets) == 2, f"expected 2 non-empty snippets, got {len(snippets)}"
    assert snippets[0]["text"] == "hello there"
    assert snippets[0]["start"] == 1.5
    assert snippets[1]["duration"] == 1.0


def test_caption_track_url_prefers_english() -> None:
    mod = _module()
    player: dict[str, object] = {
        "captions": {
            "playerCaptionsTracklistRenderer": {
                "captionTracks": [
                    {"languageCode": "de", "baseUrl": "http://x/de"},
                    {"languageCode": "en", "baseUrl": "http://x/en"},
                ]
            }
        }
    }
    assert mod.caption_track_url(player) == "http://x/en"
    assert mod.caption_track_url({}) is None
    assert mod.caption_track_url({"captions": {}}) is None


def test_extract_meta_projects_video_details() -> None:
    mod = _module()
    player: dict[str, object] = {
        "videoDetails": {
            "title": "Title",
            "author": "Author",
            "lengthSeconds": "555",
            "viewCount": "1234",
            "keywords": ["a", "b"],
            "shortDescription": "desc",
        },
        "microformat": {
            "playerMicroformatRenderer": {
                "uploadDate": "2026-11-21",
                "category": "Gaming",
            }
        },
    }
    meta = mod.extract_meta(player, "vid00000000")
    assert meta["title"] == "Title"
    assert meta["duration_s"] == 555
    assert meta["views"] == 1234
    assert meta["upload_date"] == "2026-11-21"


class _FixtureHandler(BaseHTTPRequestHandler):
    """Serves the innertube and timedtext surface of a fake YouTube."""

    server_version: str = "FakeTube/1.0"
    fixture_port: ClassVar[int] = 0

    @override
    def log_message(self, format: str, *args: object) -> None:
        del format, args

    def do_GET(self) -> None:
        if self.path.startswith("/watch"):
            body = (
                '<html><script>ytcfg.set({"INNERTUBE_API_KEY":"testkey",'
                '"INNERTUBE_CONTEXT_CLIENT_VERSION":"2.999"})</script></html>'
            )
            self._respond(200, body, "text/html")
        elif self.path.startswith("/api/timedtext"):
            body = (
                '<transcript><text start="0.0" dur="1.5">hello transcript</text>'
                "</transcript>"
            )
            self._respond(200, body, "text/xml")
        else:
            self._respond(404, "not found", "text/plain")

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length)
        try:
            parsed: object = json.loads(raw) if raw else {}
        except json.JSONDecodeError:
            parsed = {}
        payload = parsed if _is_str_dict(parsed) else {}
        client_name: str | None = None
        context = payload.get("context")
        if _is_str_dict(context):
            inner = context.get("client")
            if _is_str_dict(inner):
                name = inner.get("clientName")
                client_name = name if isinstance(name, str) else None
        video_raw = payload.get("videoId")
        video_id = video_raw if isinstance(video_raw, str) else "unknown"
        if client_name == "ANDROID":
            base = f"http://127.0.0.1:{type(self).fixture_port}"
            body = json.dumps(
                {
                    "captions": {
                        "playerCaptionsTracklistRenderer": {
                            "captionTracks": [
                                {
                                    "languageCode": "en",
                                    "baseUrl": f"{base}/api/timedtext?v={video_id}",
                                }
                            ]
                        }
                    },
                    "playabilityStatus": {"status": "OK"},
                }
            )
        else:
            body = json.dumps(
                {
                    "videoDetails": {
                        "videoId": video_id,
                        "title": "Fixture Title",
                        "author": "Fixture Author",
                        "lengthSeconds": "60",
                        "viewCount": "42",
                        "shortDescription": "fixture",
                    },
                    "microformat": {
                        "playerMicroformatRenderer": {
                            "uploadDate": "2026-01-01",
                            "category": "Gaming",
                        }
                    },
                    "playabilityStatus": {"status": "OK"},
                }
            )
        self._respond(200, body, "application/json")

    def _respond(self, status: int, body: str, content_type: str) -> None:
        data = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        _ = self.wfile.write(data)


def _run_harvest(
    args: list[str], base: str, cwd: Path
) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ)
    env["TRANSCRIPT_HARVEST_BASE"] = base
    return subprocess.run(
        ["uv", "run", "--script", str(SCRIPT), *args],
        capture_output=True,
        text=True,
        cwd=cwd,
        env=env,
        timeout=120,
        check=False,
    )


def test_harvest_happy_path_both_modes(tmp_path: Path) -> None:
    server = LoopbackServer(("127.0.0.1", 0), _FixtureHandler)
    _FixtureHandler.fixture_port = server.server_address[1]
    thread = threading.Thread(
        target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
    )
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    try:
        ids = tmp_path / "ids.txt"
        _ = ids.write_text(
            "vid00000001\nhttps://www.youtube.com/watch?v=vid00000002\n",
            encoding="utf-8",
        )

        tr_out = tmp_path / "tr"
        result = _run_harvest(["transcripts", str(ids), str(tr_out)], base, tmp_path)
        assert result.returncode == 0, (
            f"transcripts failed: {result.stdout} {result.stderr}"
        )
        first_raw = (tr_out / "vid00000001.json").read_text(encoding="utf-8")
        assert "hello transcript" in first_raw, "transcript text missing from output"
        assert (tr_out / "vid00000002.json").exists(), "url-form id was not normalized"

        meta_out = tmp_path / "meta"
        result = _run_harvest(["meta", str(ids), str(meta_out)], base, tmp_path)
        assert result.returncode == 0, f"meta failed: {result.stdout} {result.stderr}"
        meta_raw = (meta_out / "vid00000001.json").read_text(encoding="utf-8")
        assert "Fixture Title" in meta_raw, "meta title missing"
        assert "2026-01-01" in meta_raw, "upload date missing"

        again = _run_harvest(["transcripts", str(ids), str(tr_out)], base, tmp_path)
        assert "already harvested" in again.stdout, "rerun did not skip existing files"
    finally:
        server.shutdown()
        thread.join(timeout=5)
