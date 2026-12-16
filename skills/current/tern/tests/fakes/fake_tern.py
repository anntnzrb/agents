"""A stand-in for the `tern` command line, driven by environment variables.

State lives in the JSON file `FAKE_TERN_STATE`. Behavior knobs:

- `FAKE_TERN_SHELL`: the default shell's name (default `bash`).
- `FAKE_TERN_SHELL_PROMPT`: exit status of `wait --until prompt` on the shell.
- `FAKE_TERN_OSC_PROMPT`: the same for a block that prints a one-line OSC 133 prompt.
- `FAKE_TERN_TWO_LINE_PROMPT`: the same for a two-line OSC 133 prompt (default 0).
- `FAKE_TERN_DOWN`: `ls` fails as when no Tern runs.
- `FAKE_TERN_FAIL`: the first argument of a command that fails with status 1.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import TYPE_CHECKING, cast

if TYPE_CHECKING:
    from collections.abc import Callable

type Json = dict[str, object]


def load(path: Path) -> Json:
    """Read the fake's state."""
    if path.exists():
        return cast("Json", json.loads(path.read_text(encoding="utf-8")))
    return {"next": 100, "sessions": {}, "blocks": {}, "killed": [], "calls": []}


def new_id(state: Json) -> int:
    """Hand out the next id."""
    value = cast("int", state["next"])
    state["next"] = value + 1
    return value


def block_of(state: Json, selector: str) -> Json:
    """Resolve `SESSION/ID`."""
    blocks = cast("dict[str, Json]", state["blocks"])
    return blocks[selector.rpartition("/")[2]]


def command_after_dashes(argv: list[str]) -> str:
    """Return the launch command, or empty for the default shell."""
    return " ".join(argv[argv.index("--") + 1 :]) if "--" in argv else ""


def create(state: Json, argv: list[str]) -> Json:
    """Answer `new session NAME` or `new tab NAME`."""
    name = argv[2]
    sessions = cast("dict[str, list[int]]", state["sessions"])
    block = new_id(state)
    sessions.setdefault(name, []).append(block)
    blocks = cast("dict[str, Json]", state["blocks"])
    blocks[str(block)] = {"command": command_after_dashes(argv), "interrupted": False}
    return {"session": 1, "tab": 2, "block": block}


def wait(state: Json, argv: list[str]) -> int:
    """Answer `wait BLOCK --until MODE`."""
    block = block_of(state, argv[1])
    until = argv[argv.index("--until") + 1]
    command = cast("str", block["command"])
    if until == "exit":
        found = re.search(r"exit (\d+)", command)
        return int(found.group(1)) if found else 0
    if until == "prompt":
        if "133;A" not in command:
            return int(os.environ.get("FAKE_TERN_SHELL_PROMPT", "0"))
        if "\\n" in command:
            return int(os.environ.get("FAKE_TERN_TWO_LINE_PROMPT", "0"))
        return int(os.environ.get("FAKE_TERN_OSC_PROMPT", "0"))
    return 0


def process(state: Json, argv: list[str]) -> Json:
    """Answer `process BLOCK --json`; the shell is foreground once interrupted."""
    block = block_of(state, argv[1])
    child = {"pid": 10, "name": os.environ.get("FAKE_TERN_SHELL", "bash")}
    foreground = child if block["interrupted"] else {"pid": 11, "name": "sleep"}
    return {"child": child, "foreground": foreground}


def listing(state: Json) -> Json:
    """Answer `ls --json`: every probe session is hidden."""
    sessions = cast("dict[str, list[int]]", state["sessions"])
    killed = cast("list[str]", state["killed"])
    live = [n for n in sessions if n not in killed]
    return {"sessions": [{"name": n, "shown": False} for n in live]}


def inspect(state: Json) -> Json:
    """Answer `inspect --json`: every pane is 80x24."""
    blocks = cast("dict[str, Json]", state["blocks"])
    return {"panes": [{"pane": int(b), "cols": 80, "rows": 24} for b in blocks]}


def capture(state: Json, argv: list[str]) -> Json:
    """Answer `capture BLOCK --json` with the block's echoed marker."""
    command = cast("str", block_of(state, argv[1])["command"])
    marker = re.search(r"echo (\S+);", command)
    return {"text": f"{marker.group(1)}\n" if marker else "$ \n"}


def send(state: Json, argv: list[str]) -> int:
    """Answer `send BLOCK keys ctrl+c`; other input fails."""
    if argv[2:] != ["keys", "ctrl+c"]:
        return 1
    block_of(state, argv[1])["interrupted"] = True
    return 0


def type_line(state: Json, argv: list[str]) -> int:
    """Answer `run BLOCK COMMAND`: the typed command takes the terminal."""
    block_of(state, argv[1])["interrupted"] = False
    return 0


def kill(state: Json, argv: list[str]) -> int:
    """Answer `kill session NAME`."""
    cast("list[str]", state["killed"]).append(argv[2])
    return 0


def version(_state: Json, _argv: list[str]) -> int:
    """Answer `--version`."""
    print("tern 9.9.9 (abc1234)")
    return 0


def sessions(state: Json, _argv: list[str]) -> Json | int:
    """Answer `ls --json`, or fail as when no Tern runs."""
    if os.environ.get("FAKE_TERN_DOWN"):
        print("tern ls: no Tern is running", file=sys.stderr)
        return 1
    return listing(state)


PRINTING: dict[str, Callable[[Json, list[str]], Json | int]] = {
    "ls": sessions,
    "inspect": lambda state, _argv: inspect(state),
    "new": create,
    "capture": capture,
    "process": process,
}
STATUS: dict[str, Callable[[Json, list[str]], int]] = {
    "--version": version,
    "wait": wait,
    "send": send,
    "run": type_line,
    "kill": kill,
}


def help_page(argv: list[str]) -> int:
    """Answer help or a manual listing; only `--help` adds the shared paragraph."""
    words = [a for a in argv if a != "--help"]
    print(f"usage: tern {' '.join(words)}")
    print("  tern dev-usage line")
    if "--help" in argv:
        print("\nEvery command works on one window's sessions.")
    return 0


def dispatch(state: Json, argv: list[str]) -> int:
    """Answer one command line, printing JSON for the commands that do."""
    if argv == ["docs", "--json"]:
        print(json.dumps([{"path": "guide/remote", "title": "Remote"}]))
        return 0
    if "--help" in argv or argv[0] in {"help", "docs"}:
        return help_page(argv)
    if handler := STATUS.get(argv[0]):
        return handler(state, argv)
    answer = PRINTING[argv[0]](state, argv)
    if isinstance(answer, int):
        return answer
    print(json.dumps(answer))
    return 0


def main() -> int:
    """Record the call, answer it, and save the state."""
    path = Path(os.environ["FAKE_TERN_STATE"])
    state = load(path)
    argv = sys.argv[1:]
    cast("list[list[str]]", state["calls"]).append(argv)
    if argv and argv[0] == os.environ.get("FAKE_TERN_FAIL"):
        status = 1
        print(f"tern {argv[0]}: failed", file=sys.stderr)
    else:
        status = dispatch(state, argv)
    _ = path.write_text(json.dumps(state), encoding="utf-8")
    return status


if __name__ == "__main__":
    raise SystemExit(main())
