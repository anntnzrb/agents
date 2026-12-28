# /// script
# requires-python = ">=3.14"
# dependencies = ["librosa>=1.0.1", "mutagen>=1.48", "numpy>=2.5", "soundfile>=0.14"]
# ///
"""Split, mix, trim, analyze, and sort music and video files."""

import argparse
import io
import json
import sys
import tempfile
from dataclasses import asdict
from pathlib import Path
from typing import TYPE_CHECKING

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from lib.orfeo.analysis import analyze
from lib.orfeo.errors import OrfeoError, UsageError
from lib.orfeo.mixing import Change, mix, parse_gain
from lib.orfeo.naming import parse_time
from lib.orfeo.notes import write_notes
from lib.orfeo.progress import Progress, active_runs
from lib.orfeo.sorting import sort_song
from lib.orfeo.splitting import load_recipes, split
from lib.orfeo.trimming import trim

if TYPE_CHECKING:
    from collections.abc import Sequence


class Arguments(argparse.Namespace):
    """Typed command-line arguments of every command."""

    command: str = ""
    file: Path = Path()
    files: tuple[Path, ...] = ()
    recipe: str = "best"
    out: Path | None = None
    start: str | None = None
    end: str | None = None
    copy: bool = False
    dry_run: bool = False
    folder: Path = Path()
    without: tuple[str, ...] = ()
    only: tuple[str, ...] = ()
    gain: tuple[str, ...] = ()


def build_parser() -> argparse.ArgumentParser:
    """Create the public command grammar."""
    parser = argparse.ArgumentParser(prog="orfeo", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    item = commands.add_parser("split", help="Write instrumental and vocal stems")
    _ = item.add_argument("file", type=Path)
    _ = item.add_argument(
        "--recipe",
        default="best",
        help="best (default), fast, or layers; see models.toml",
    )
    _ = item.add_argument(
        "--out", type=Path, help="Song folder; default: Artist - Title"
    )

    item = commands.add_parser("mix", help="Combine layers into a new version")
    _ = item.add_argument("folder", type=Path, help="Song folder with Layers in it")
    _ = item.add_argument("--without", nargs="+", default=(), metavar="LAYER")
    _ = item.add_argument("--only", nargs="+", default=(), metavar="LAYER")
    _ = item.add_argument(
        "--gain",
        nargs="+",
        default=(),
        metavar="LAYER=DB",
        help="Louder or quieter, such as vocals=-6",
    )
    _ = item.add_argument("--start", help="Change only from here; default: 0")
    _ = item.add_argument("--end", help="Change only up to here; default: the end")
    _ = item.add_argument("--out", type=Path, help="Song folder; default: the same one")

    item = commands.add_parser("notes", help="Rewrite README.md and metadata.json")
    _ = item.add_argument("folder", type=Path, help="Song folder")

    _ = commands.add_parser("status", help="Print the progress of running splits")

    item = commands.add_parser("trim", help="Cut a time range")
    _ = item.add_argument("file", type=Path)
    _ = item.add_argument("--start", help="90, 1:30, or 1:02:03.5; default: 0")
    _ = item.add_argument("--end", help="Same formats; default: the end")
    _ = item.add_argument(
        "--copy",
        action="store_true",
        help="Never re-encode; a video then starts at the previous keyframe",
    )
    _ = item.add_argument("--out", type=Path, help="Output file")

    item = commands.add_parser("analyze", help="Print measurements as JSON")
    _ = item.add_argument("file", type=Path)
    _ = item.add_argument("--start", help="Same formats as trim")
    _ = item.add_argument("--end", help="Same formats as trim")

    item = commands.add_parser("sort", help="Move songs to Artist - Title folders")
    _ = item.add_argument("files", type=Path, nargs="+")
    _ = item.add_argument("--dry-run", action="store_true", help="Only print paths")
    return parser


def run_split(args: Arguments, scratch: Path) -> None:
    """Split one file and refresh the notes of its song folder."""
    recipes = load_recipes()
    if args.recipe not in recipes:
        names = ", ".join(recipes)
        raise UsageError(f"unknown recipe {args.recipe!r}; use {names}")
    recipe = recipes[args.recipe]
    with Progress(args.file.resolve(), recipe.name) as progress:
        written = split(args.file, scratch, recipe, progress, out=args.out)
    for path in [*written, *write_notes(written[0].parents[1], scratch)]:
        print(path)


def run_mix(args: Arguments, scratch: Path, start: float, end: float | None) -> None:
    """Mix one version and refresh the notes of its song folder."""
    change = Change(
        without=tuple(name.lower() for name in args.without),
        only=tuple(name.lower() for name in args.only),
        gains=tuple(parse_gain(item) for item in args.gain),
        start=start,
        end=end,
    )
    target = mix(args.folder, scratch, change, out=args.out)
    for path in [target, *write_notes(target.parents[1], scratch)]:
        print(path)


def run(args: Arguments, scratch: Path) -> None:
    """Run one command and print its result."""
    start = parse_time(args.start) if args.start else 0.0
    end = parse_time(args.end) if args.end else None
    match args.command:
        case "split":
            run_split(args, scratch)
        case "mix":
            run_mix(args, scratch, start, end)
        case "notes":
            for path in write_notes(args.folder.resolve(), scratch):
                print(path)
        case "status":
            print(json.dumps(active_runs(), ensure_ascii=False, indent=2))
        case "trim":
            print(
                trim(
                    args.file,
                    scratch,
                    start=start,
                    end=end,
                    copy=args.copy,
                    out=args.out,
                )
            )
        case "analyze":
            result = analyze(args.file, scratch, start=start, end=end)
            print(json.dumps(asdict(result), ensure_ascii=False, indent=2))
        case _:
            for index, path in enumerate(args.files):
                folder = scratch / str(index)
                folder.mkdir()
                print(sort_song(path, folder, dry_run=args.dry_run))


def main(argv: Sequence[str] | None = None) -> int:
    """Parse arguments, run the command, and return its exit code."""
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8")
    args = build_parser().parse_args(argv, namespace=Arguments())
    try:
        with tempfile.TemporaryDirectory(prefix="orfeo-") as scratch:
            run(args, Path(scratch))
    except OrfeoError as err:
        print(f"orfeo: {err}", file=sys.stderr)
        return err.exit_code
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
