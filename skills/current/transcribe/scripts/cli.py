# /// script
# requires-python = ">=3.14"
# dependencies = ["transcribe-cpp==0.6.0"]
# ///
"""Turn audio and video files into two draft transcripts."""

import argparse
import io
import json
import sys
import time
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lib.transcribe import groq, web
from lib.transcribe.audio import samples, seconds, upload_copy
from lib.transcribe.draft import clock, render
from lib.transcribe.errors import GroqUnavailableError, TranscribeError, UsageError
from lib.transcribe.local import Config, Engine, LocalModel, ensure, load_config
from lib.transcribe.probe import probe

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from lib.transcribe.draft import Line


class Arguments(argparse.Namespace):
    """Typed command-line arguments of every command."""

    command: str = ""
    files: tuple[Path, ...] = ()
    local: bool = False
    cpu: bool = False
    language: str | None = None
    context: str = ""


def build_parser() -> argparse.ArgumentParser:
    """Create the public command grammar."""
    parser = argparse.ArgumentParser(prog="transcribe", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    item = commands.add_parser("run", help="Print two drafts of every file")
    _ = item.add_argument("files", type=Path, nargs="+")
    _ = item.add_argument(
        "--local",
        action="store_true",
        help="Upload nothing; the backup model gives the second draft",
    )
    _ = item.add_argument(
        "--context",
        default="",
        help="One sentence with the names and terms to expect. Sent to Groq",
    )
    _ = item.add_argument(
        "--language", help="Code of the main language, such as es; default: detect it"
    )
    _ = item.add_argument("--cpu", action="store_true", help="Do not use the GPU")
    _ = commands.add_parser("probe", help="Check the pinned facts for drift")
    return parser


def say(message: str) -> None:
    """Report progress without touching the drafts on stdout."""
    print(f"transcribe: {message}", file=sys.stderr, flush=True)


def second_draft(
    pcm: bytes, length: float, args: Arguments, config: Config
) -> list[Line] | None:
    """Ask Groq, or return None when the backup model has to do it."""
    if args.local:
        return None
    try:
        _ = groq.key()
        if length > config.groq.max_seconds:
            limit = clock(config.groq.max_seconds)
            raise GroqUnavailableError(f"the file is longer than {limit}")
        return groq.transcribe(
            upload_copy(pcm),
            model=config.groq.model,
            language=args.language,
            context=args.context,
        )
    except UsageError:
        raise
    except TranscribeError as err:
        say(f"{err}; using {config.backup.name} instead")
        return None


def draft_file(
    source: Path,
    args: Arguments,
    config: Config,
    engine: Callable[[LocalModel], Engine],
) -> None:
    """Print both drafts of one file."""
    pcm = samples(source)
    length = seconds(pcm)
    main = engine(config.main)
    say(f"{source.name}: {clock(length)} of audio on {main.device}")
    began = time.monotonic()
    lines = main.transcribe(pcm, args.language)
    # Print each draft at once, so that a later failure cannot lose it.
    print(f"# {source.name} ({clock(length)})\n")
    print(render(config.main.name, lines), flush=True)
    second = second_draft(pcm, length, args, config)
    if second is None:
        backup = engine(config.backup)
        second = backup.transcribe(pcm, args.language)
        print(render(config.backup.name, second), flush=True)
    else:
        print(render("groq", second), flush=True)
    say(f"{source.name}: done in {clock(time.monotonic() - began)}")


def run(args: Arguments) -> int:
    """Draft every file and return the exit code."""
    if len(args.context) > groq.MAX_CONTEXT:
        raise UsageError(f"--context takes up to {groq.MAX_CONTEXT} characters")
    config = load_config()

    @cache
    def engine(model: LocalModel) -> Engine:
        return Engine(ensure(model), cpu=args.cpu)

    code = 0
    for source in args.files:
        try:
            draft_file(source, args, config, engine)
        except TranscribeError as err:
            say(str(err))
            code = max(code, err.exit_code)
    return code


def main(argv: Sequence[str] | None = None) -> int:
    """Parse arguments, run the command, and return its exit code."""
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8")
    web.use_system_certificates()
    args = build_parser().parse_args(argv, namespace=Arguments())
    try:
        if args.command == "run":
            return run(args)
        facts = probe(load_config())
        print(json.dumps(facts, ensure_ascii=False, indent=2))
        return 0 if all(fact["ok"] for fact in facts) else 1
    except TranscribeError as err:
        say(str(err))
        return err.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
