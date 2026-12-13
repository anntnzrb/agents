# /// script
# requires-python = ">=3.14"
# dependencies = ["msgspec>=0.23"]
# ///
# Copyright (c) 2026
"""Fan out, steer, observe, and collect headless Devin CLI workers."""

import argparse
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Never, override

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))

from devinctl.arguments import Args
from devinctl.commands import (
    command_adopt,
    command_cancel,
    command_close,
    command_doctor,
    command_inspect,
    command_logs,
    command_messages,
    command_result,
    command_resume,
    command_retry,
    command_rm,
    command_run,
    command_runner,
    command_schema,
    command_send,
    command_set,
    command_stats,
    command_status,
    command_tail,
    command_wait,
    command_watch,
)
from devinctl.constants import (
    ACCESS_MODES,
    DEFAULT_IDLE_TIMEOUT,
    DEFAULT_RUN_TIMEOUT,
    DEFAULT_WAIT_TIMEOUT,
    EFFORTS,
    TALK_POLICIES,
)
from devinctl.output import emit_error, failure
from devinctl.procs import caller_worker_id, reap_workers

if TYPE_CHECKING:
    from collections.abc import Callable

    type AddParser = Callable[..., argparse.ArgumentParser]


class DevinctlArgumentParser(argparse.ArgumentParser):
    """Argument parser that emits machine-readable usage errors."""

    @override
    def error(self, message: str) -> Never:
        """Emit a JSON usage error instead of argparse's plain-text exit."""
        emit_error("usage", message)
        raise SystemExit(2)


class PositiveFloatError(argparse.ArgumentTypeError):
    """Reject a non-numeric positive-float argument."""

    def __init__(self) -> None:
        """Create the numeric conversion error."""
        super().__init__("expected a number")


def positive_float(value: str) -> float:
    """Parse a positive floating-point argument."""
    try:
        parsed = float(value)
    except ValueError as exc:
        raise PositiveFloatError from exc
    return parsed


def add_prompt_arguments(parser: argparse.ArgumentParser) -> None:
    """Add shared prompt arguments to a parser."""
    prompt = parser.add_mutually_exclusive_group(required=True)
    _ = prompt.add_argument("--prompt", help="prompt text")
    _ = prompt.add_argument("--prompt-file", help="UTF-8 prompt file, or - for stdin")


def add_targets(parser: argparse.ArgumentParser, verb: str) -> None:
    """Add optional worker ids and an --all flag to a parser."""
    _ = parser.add_argument("ids", nargs="*", metavar="ID", help="worker ids")
    _ = parser.add_argument(
        "--all", dest="all_workers", action="store_true", help=f"{verb} every worker"
    )


def add_run_parser(add_parser: AddParser) -> None:
    """Add the run command."""
    run = add_parser("run", help="launch one or more workers")
    _ = run.add_argument(
        "--effort",
        dest="efforts",
        action="append",
        choices=EFFORTS,
        help="worker effort (default xhigh); models do not consume plan quota",
    )
    _ = run.add_argument("--cwd", default=".", help="worker working directory")
    _ = run.add_argument("--name", help="worker name")
    _ = run.add_argument(
        "--timeout",
        type=positive_float,
        default=DEFAULT_RUN_TIMEOUT,
        help="turn wall timeout",
    )
    _ = run.add_argument(
        "--idle-timeout",
        type=positive_float,
        default=DEFAULT_IDLE_TIMEOUT,
        help="turn stall timeout",
    )
    _ = run.add_argument(
        "--access", choices=ACCESS_MODES, default="write", help="worker access"
    )
    _ = run.add_argument(
        "--talk", choices=TALK_POLICIES, default="parent", help="worker talk policy"
    )
    _ = run.add_argument(
        "--mesh", action="store_true", help="link workers in one mesh group"
    )
    _ = run.add_argument(
        "--allow-spawn", action="store_true", help="allow this worker to spawn"
    )
    add_prompt_arguments(run)


def add_control_parsers(add_parser: AddParser) -> None:
    """Add commands that message, interrupt, or reconfigure workers."""
    send = add_parser("send", help="send a prompt to workers or parent")
    _ = send.add_argument("ids", nargs="*", metavar="ID", help="recipient ids")
    _ = send.add_argument(
        "--all", dest="all_workers", action="store_true", help="send to every worker"
    )
    _ = send.add_argument("--reply-to", help="message id being answered")
    add_prompt_arguments(send)
    add_targets(add_parser("cancel", help="cancel active turns"), "cancel")
    add_targets(add_parser("close", help="close workers"), "close")
    add_targets(add_parser("resume", help="resume suspended workers"), "resume")
    add_targets(add_parser("adopt", help="bind workers to this owner"), "adopt")
    set_command = add_parser("set", help="change worker effort")
    _ = set_command.add_argument("ids", nargs="+", metavar="ID", help="worker ids")
    _ = set_command.add_argument(
        "--effort", required=True, choices=EFFORTS, help="new effort"
    )
    retry = add_parser("retry", help="retry the last finished turn")
    _ = retry.add_argument("worker_id", metavar="ID", help="worker id")
    rm = add_parser("rm", help="remove worker state")
    _ = rm.add_argument("ids", nargs="+", metavar="ID", help="worker ids")
    _ = rm.add_argument(
        "--force", action="store_true", help="close a live runner first"
    )


def add_status_parsers(add_parser: AddParser) -> None:
    """Add commands that report worker state."""
    status = add_parser("status", help="print worker status")
    _ = status.add_argument("ids", nargs="*", metavar="ID", help="worker ids")
    _ = status.add_argument("--fields", help="comma-separated output fields")
    _ = status.add_argument(
        "--format",
        dest="output_format",
        choices=("json", "tsv"),
        default="json",
        help="output format",
    )
    inspect = add_parser("inspect", help="inspect one worker")
    _ = inspect.add_argument("worker_id", metavar="ID", help="worker id")
    _ = inspect.add_argument(
        "--events", type=int, default=20, help="recent event count"
    )
    _ = inspect.add_argument("--fields", help="comma-separated output fields")
    watch = add_parser("watch", help="stream worker changes")
    _ = watch.add_argument("ids", nargs="*", metavar="ID", help="worker ids")
    _ = watch.add_argument(
        "--interval", type=positive_float, default=2.0, help="poll interval"
    )
    _ = watch.add_argument(
        "--until-done", action="store_true", help="exit when watched workers finish"
    )
    wait = add_parser("wait", help="wait for workers to finish")
    _ = wait.add_argument("ids", nargs="+", metavar="ID", help="worker ids")
    _ = wait.add_argument(
        "--all", dest="wait_all", action="store_true", help="wait for every worker"
    )
    _ = wait.add_argument(
        "--timeout",
        type=positive_float,
        default=DEFAULT_WAIT_TIMEOUT,
        help="wait timeout",
    )
    stats = add_parser("stats", help="aggregate worker usage")
    _ = stats.add_argument("ids", nargs="*", metavar="ID", help="worker ids")


def add_output_parsers(add_parser: AddParser) -> None:
    """Add commands that print worker output, logs, and diagnostics."""
    result = add_parser("result", help="print the last finished turn")
    _ = result.add_argument("worker_id", metavar="ID", help="worker id")
    _ = result.add_argument(
        "--json", dest="json_output", action="store_true", help="print turn JSON"
    )
    tail = add_parser("tail", help="print worker events")
    _ = tail.add_argument("worker_id", metavar="ID", help="worker id")
    _ = tail.add_argument("--follow", action="store_true", help="follow new events")
    _ = tail.add_argument(
        "--raw", action="store_true", help="print event JSON verbatim"
    )
    logs = add_parser("logs", help="print runner logs")
    _ = logs.add_argument("worker_id", metavar="ID", help="worker id")
    _ = logs.add_argument("--lines", type=int, default=50, help="number of lines")
    messages = add_parser("messages", help="print worker messages")
    _ = messages.add_argument("--to", help="filter recipient")
    _ = messages.add_argument("--from", dest="from_worker", help="filter sender")
    _ = messages.add_argument("--since", type=positive_float, help="filter timestamp")
    _ = messages.add_argument(
        "--follow", action="store_true", help="follow new messages"
    )
    doctor = add_parser("doctor", help="probe the live Devin setup")
    _ = doctor.add_argument(
        "--full", action="store_true", help="include every config option"
    )
    _ = add_parser("schema", help="print stdout JSON schemas")
    runner = add_parser("_runner", help=argparse.SUPPRESS)
    _ = runner.add_argument("worker_id", metavar="ID")


def build_parser() -> argparse.ArgumentParser:
    """Build the command-line argument parser."""
    parser = DevinctlArgumentParser(
        description=(
            "Run and steer headless Devin workers that do not consume plan quota."
        )
    )
    subparsers = parser.add_subparsers(
        dest="command", required=True, parser_class=DevinctlArgumentParser
    )
    add_run_parser(subparsers.add_parser)
    add_control_parsers(subparsers.add_parser)
    add_status_parsers(subparsers.add_parser)
    add_output_parsers(subparsers.add_parser)
    return parser


def worker_command_forbidden(command: str) -> bool:
    """Determine whether a worker may run a command."""
    caller = caller_worker_id()
    if caller is None or command == "run":
        return False
    return command not in {
        "send",
        "messages",
        "status",
        "inspect",
        "tail",
        "result",
        "schema",
    }


def main() -> int:
    """Dispatch one devinctl command."""
    args = build_parser().parse_args(namespace=Args())
    if args.command != "_runner":
        reap_workers()
    if worker_command_forbidden(args.command):
        return failure(
            "forbidden",
            f"command {args.command} is forbidden inside a worker",
            2,
            caller_worker_id(),
        )
    handlers: dict[str, Callable[[Args], int]] = {
        "run": command_run,
        "send": command_send,
        "cancel": command_cancel,
        "close": command_close,
        "status": command_status,
        "inspect": command_inspect,
        "watch": command_watch,
        "wait": command_wait,
        "result": command_result,
        "tail": command_tail,
        "stats": command_stats,
        "set": command_set,
        "retry": command_retry,
        "logs": command_logs,
        "resume": command_resume,
        "adopt": command_adopt,
        "messages": command_messages,
        "rm": command_rm,
        "doctor": command_doctor,
        "schema": command_schema,
        "_runner": command_runner,
    }
    handler = handlers.get(args.command)
    if handler is None:
        return failure("usage", f"unknown command: {args.command}", 2)
    try:
        return handler(args)
    except KeyboardInterrupt:
        return failure("interrupted", "interrupted", 130)


if __name__ == "__main__":
    raise SystemExit(main())
