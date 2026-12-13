# Copyright (c) 2026
"""Command-line argument shape shared by the entrypoint and commands."""

import argparse

from devinctl.constants import DEFAULT_IDLE_TIMEOUT, DEFAULT_RUN_TIMEOUT


class Args(argparse.Namespace):
    """Arguments accepted by the command-line parser."""

    def __init__(self) -> None:
        """Initialize argparse-owned mutable defaults."""
        super().__init__()
        self.ids: list[str] = []

    command: str = ""
    efforts: list[str] | None = None
    cwd: str = "."
    name: str | None = None
    timeout: float = DEFAULT_RUN_TIMEOUT
    idle_timeout: float = DEFAULT_IDLE_TIMEOUT
    prompt: str | None = None
    prompt_file: str | None = None
    worker_id: str = ""
    wait_all: bool = False
    json_output: bool = False
    follow: bool = False
    raw: bool = False
    force: bool = False
    full: bool = False
    all_workers: bool = False
    reply_to: str | None = None
    events: int = 20
    lines: int = 50
    interval: float = 2.0
    until_done: bool = False
    fields: str | None = None
    output_format: str = "json"
    effort: str = "xhigh"
    access: str = "write"
    talk: str = "parent"
    mesh: bool = False
    allow_spawn: bool = False
    since: float | None = None
    to: str | None = None
    from_worker: str | None = None
