import os
import subprocess
import sys

SERVICE = """
import os, sys
from shinbot import compat
compat.stop_with_parent()
print("input", os.fstat(0) is not None, repr(os.read(0, 1)), flush=True)
stopped = compat.stopping.wait(20)
print("stopped", stopped, flush=True)
"""


def test_a_service_can_use_its_input_and_still_ends_with_the_app():
    process = subprocess.Popen(
        [sys.executable, "-c", SERVICE],
        env={**os.environ, "SHINBOT_STOP_ON_STDIN_CLOSE": "1"},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
    )
    try:
        # A read that waits on the app's pipe would never print this line.
        assert process.stdout.readline().strip() == "input True b''"
        assert process.poll() is None
        process.stdin.close()
        process.wait(timeout=20)
    finally:
        process.kill()
        process.wait()
        process.stdout.close()
