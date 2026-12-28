"""Errors that carry the exit code of the command that raised them."""


class OrfeoError(Exception):
    """A runtime failure: exit code 1."""

    exit_code: int = 1


class UsageError(OrfeoError):
    """Invalid input or configuration: exit code 2."""

    exit_code: int = 2


class MissingToolError(OrfeoError):
    """A required external executable is not installed: exit code 127."""

    exit_code: int = 127
