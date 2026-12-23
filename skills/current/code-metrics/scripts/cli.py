# /// script
# requires-python = ">=3.14"
# dependencies = []
# ///
"""Run a pinned crapper, dryer, or mutator through uvx."""

import shutil
import subprocess
import sys
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from collections.abc import Sequence

OWNER = "unclebob"
PYTHON = "3.14"
# Tool name to upstream commit. Update by hand; see MAINTENANCE.md.
PINS = {
    "crapper": "fdd0c01387e4211c74b23c2cdd11c06d90883838",
    "dryer": "ad371d460854b937039410d2c3889a4da94a753a",
    "mutator": "264dc965fa79b60942018143e7e323b517635a69",
}
# mutator imports crapper for function names; install it into the same env.
COMPANIONS = {"mutator": ("crapper",)}
# The tools accept any 0.7+ release but call an API that only 1.x provides.
GRAMMARS = "tree-sitter-language-pack>=1,<2"
USAGE_ERROR = 2
MISSING_EXECUTABLE = 127

HELP = f"""code-metrics wrapper

Usage:
  uv run --script <skill-dir>/scripts/cli.py <tool> <tool-args>...

Tools: {", ".join(PINS)}

Delegates to:
  uvx --python {PYTHON} --from git+https://github.com/{OWNER}/<tool>@<sha>
    --with "{GRAMMARS}" <tool> ...

mutator also gets crapper at its pinned commit. Use `<tool> --help` for the
tool's own options. The child exit code is preserved.
"""


def source(tool: str) -> str:
    """Return the pinned uv source for `tool`."""
    return f"git+https://github.com/{OWNER}/{tool}@{PINS[tool]}"


def command(uvx: str, tool: str, args: Sequence[str]) -> list[str]:
    """Build the uvx argument vector for `tool`."""
    argv = [uvx, "--python", PYTHON, "--from", source(tool), "--with", GRAMMARS]
    for companion in COMPANIONS.get(tool, ()):
        argv += ["--with", source(companion)]
    return [*argv, tool, *args]


def run(argv: Sequence[str]) -> int:
    """Dispatch to the pinned tool and return its exit code."""
    if not argv or argv[0] in {"-h", "--help"}:
        print(HELP)
        return 0 if argv else USAGE_ERROR
    tool, *rest = argv
    if tool not in PINS:
        print(f"error: unknown tool {tool!r}; choose one of: {', '.join(PINS)}",
              file=sys.stderr)  # fmt: skip
        return USAGE_ERROR
    uvx = shutil.which("uvx")
    if uvx is None:
        print("error: required executable not found: uvx", file=sys.stderr)
        print("Install uv: https://docs.astral.sh/uv/", file=sys.stderr)
        return MISSING_EXECUTABLE
    return subprocess.run(command(uvx, tool, rest), shell=False, check=False).returncode


def main() -> int:
    """Run the wrapper with the process arguments."""
    return run(sys.argv[1:])


if __name__ == "__main__":
    raise SystemExit(main())
