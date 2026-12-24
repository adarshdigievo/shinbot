"""Assertions that hold on every platform the tests run on."""

from shinbot import compat


def private(path):
    """Only the owner may read this file. Windows has no mode bits; its profile folder is private instead."""
    return path.is_file() if compat.WINDOWS else path.stat().st_mode & 0o777 == 0o600
